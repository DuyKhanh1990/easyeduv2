import type { Express } from "express";
import { and, asc, desc, eq, exists, ilike, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { storage } from "../storage";
import {
  locations,
  organizationClientIncidentServices,
  organizationClientLocations,
  organizationClients,
  organizationPricingCatalog,
  staff,
  type OrganizationIncidentServiceSnapshot,
} from "@shared/schema";

const CRM_RESOURCE = "/customers";
class ClientRequestError extends Error {}

const clientSchema = z.object({
  classification: z.enum(["center", "business"]),
  code: z.string().trim().min(1).max(100).optional(),
  name: z.string().trim().min(1).max(255),
  domain: z.string().trim().max(255).nullable().optional(),
  accountStatus: z.enum(["active", "suspended"]).optional(),
  contactName: z.string().trim().max(255).nullable().optional(),
  phone: z.string().trim().max(50).nullable().optional(),
  email: z.string().trim().max(255).nullable().optional(),
  startDate: z.string().date(),
  durationMonths: z.number().int().positive().max(1200),
  servicePackage: z.string().nullable().optional(),
  additionalModuleIds: z.array(z.string().uuid()).max(100).optional(),
  incidentServices: z.array(z.object({
    pricingId: z.string().uuid(),
    quantity: z.number().finite().positive().max(1_000_000),
    months: z.number().int().positive().max(1200),
  }).strict()).max(100).optional(),
  internalNote: z.string().nullable().optional(),
  salesStaffIds: z.array(z.string().uuid()).optional(),
  managerStaffIds: z.array(z.string().uuid()).optional(),
  locationIds: z.array(z.string().uuid()).min(1),
  codeManuallyEdited: z.boolean().optional(),
}).strict();

const renewSchema = z.object({
  startDate: z.string().date(),
  durationMonths: z.number().int().positive().max(1200),
  servicePackage: z.string().trim().max(255).nullable().optional(),
  additionalModuleIds: z.array(z.string().uuid()).max(100).optional(),
  incidentServices: z.array(z.object({
    pricingId: z.string().uuid(),
    quantity: z.number().finite().positive().max(1_000_000),
    months: z.number().int().positive().max(1200),
  }).strict()).max(100).optional(),
}).strict();

const pricingCategorySchema = z.enum(["shared", "module", "incident"]);
const pricingCatalogSchema = z.object({
  category: pricingCategorySchema,
  code: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(255),
  price: z.coerce.number().finite().min(0).max(999999999999.99),
  billingType: z.enum(["one_time", "monthly", "annual"]),
  notes: z.string().trim().max(5000).nullable().optional(),
}).strict();

function bangkokToday(): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function addCalendarMonths(dateString: string, months: number): string {
  const [year, month, day] = dateString.split("-").map(Number);
  const targetMonth = month - 1 + months;
  const targetYear = year + Math.floor(targetMonth / 12);
  const normalizedMonth = ((targetMonth % 12) + 12) % 12;
  const finalDay = new Date(Date.UTC(targetYear, normalizedMonth + 1, 0)).getUTCDate();
  return `${targetYear}-${String(normalizedMonth + 1).padStart(2, "0")}-${String(Math.min(day, finalDay)).padStart(2, "0")}`;
}

function periodTab(startDate: string, endDate: string, today: string): string | null {
  if (startDate > today) return "not_due";
  if (endDate < today) return "expired";
  if (endDate === today) return "due";
  const oneMonth = addCalendarMonths(today, 1);
  const twoMonths = addCalendarMonths(today, 2);
  if (endDate <= oneMonth) return "upcoming_1";
  if (endDate <= twoMonths) return "upcoming_2";
  return null;
}

function prefixFor(locationCode: string, classification: "center" | "business") {
  return `${locationCode} - ${classification === "center" ? "TT" : "DN"} - `;
}

async function getPermissions(req: any) {
  if (req.isSuperAdmin) {
    return { canView: true, canViewAll: true, canCreate: true, canEdit: true, canDelete: true };
  }
  return storage.getEffectivePermissions(req.roleIds || [], CRM_RESOURCE);
}

function canAccessLocation(req: any, locationId: string) {
  return req.isSuperAdmin === true || (req.allowedLocationIds || []).includes(locationId);
}

async function validateLocations(tx: any, req: any, locationIds: string[]): Promise<Array<{ id: string; code: string }>> {
  const uniqueIds = [...new Set(locationIds)];
  if (uniqueIds.length !== locationIds.length) throw new ClientRequestError("Danh sách cơ sở bị trùng.");
  if (!req.isSuperAdmin && uniqueIds.some((id) => !canAccessLocation(req, id))) {
    throw new ClientRequestError("Bạn không có quyền truy cập một hoặc nhiều cơ sở đã chọn.");
  }
  const active = await tx.select({ id: locations.id, code: locations.code })
    .from(locations)
    .where(and(inArray(locations.id, uniqueIds), eq(locations.isActive, true)));
  if (active.length !== uniqueIds.length) throw new ClientRequestError("Một hoặc nhiều cơ sở không tồn tại hoặc đã ngừng hoạt động.");
  const byId = new Map<string, { id: string; code: string }>(
    active.map((location: { id: string; code: string }) => [location.id, location]),
  );
  return uniqueIds.map((id) => byId.get(id)!);
}

async function validateStaffIds(tx: any, staffIds: string[] | undefined) {
  if (!staffIds?.length) return [];
  const uniqueIds = [...new Set(staffIds)];
  if (uniqueIds.length !== staffIds.length) throw new ClientRequestError("Danh sách nhân sự bị trùng.");
  const rows = await tx.select({ id: staff.id }).from(staff).where(inArray(staff.id, uniqueIds));
  if (rows.length !== uniqueIds.length) throw new ClientRequestError("Một hoặc nhiều nhân sự không tồn tại.");
  return uniqueIds;
}

async function validateAdditionalModuleIds(tx: any, moduleIds: string[] | undefined) {
  if (!moduleIds?.length) return [];
  const uniqueIds = [...new Set(moduleIds)];
  if (uniqueIds.length !== moduleIds.length) throw new ClientRequestError("Danh sách gói bổ sung bị trùng.");
  const rows = await tx.select({ id: organizationPricingCatalog.id })
    .from(organizationPricingCatalog)
    .where(and(
      eq(organizationPricingCatalog.category, "module"),
      inArray(organizationPricingCatalog.id, uniqueIds),
    ));
  if (rows.length !== uniqueIds.length) {
    throw new ClientRequestError("Một hoặc nhiều gói bổ sung không tồn tại.");
  }
  return uniqueIds;
}

async function validateIncidentServices(
  tx: any,
  selections: Array<{ pricingId: string; quantity: number; months: number }> | undefined,
): Promise<OrganizationIncidentServiceSnapshot[]> {
  if (!selections?.length) return [];
  const uniqueIds = [...new Set(selections.map((item) => item.pricingId))];
  if (uniqueIds.length !== selections.length) {
    throw new ClientRequestError("Không thể chọn trùng dịch vụ phát sinh.");
  }
  const records = await tx.select({
    id: organizationPricingCatalog.id,
    code: organizationPricingCatalog.code,
    name: organizationPricingCatalog.name,
    price: organizationPricingCatalog.price,
  }).from(organizationPricingCatalog).where(and(
    eq(organizationPricingCatalog.category, "incident"),
    inArray(organizationPricingCatalog.id, uniqueIds),
  ));
  if (records.length !== uniqueIds.length) {
    throw new ClientRequestError("Một hoặc nhiều dịch vụ phát sinh không tồn tại.");
  }
  const recordsById = new Map(records.map((record: any) => [record.id, record]));
  return selections.map((selection) => {
    const record = recordsById.get(selection.pricingId) as {
      id: string;
      code: string;
      name: string;
      price: string;
    } | undefined;
    if (!record) throw new ClientRequestError("Một hoặc nhiều dịch vụ phát sinh không tồn tại.");
    return {
      pricingId: record.id,
      code: record.code,
      name: record.name,
      price: String(record.price),
      quantity: selection.quantity,
      months: selection.months,
    };
  });
}

async function replaceIncidentServices(
  tx: any,
  organizationClientId: string,
  services: OrganizationIncidentServiceSnapshot[],
) {
  await tx.delete(organizationClientIncidentServices)
    .where(eq(organizationClientIncidentServices.organizationClientId, organizationClientId));
  if (!services.length) return;
  await tx.insert(organizationClientIncidentServices).values(services.map((service, index) => ({
    organizationClientId,
    pricingId: service.pricingId,
    code: service.code,
    name: service.name,
    price: service.price,
    quantity: String(service.quantity),
    months: service.months,
    sortOrder: index,
  })));
}

async function getIncidentServices(
  executor: any,
  organizationClientId: string,
): Promise<OrganizationIncidentServiceSnapshot[]> {
  try {
    const rows = await executor.select().from(organizationClientIncidentServices)
      .where(eq(organizationClientIncidentServices.organizationClientId, organizationClientId))
      .orderBy(asc(organizationClientIncidentServices.sortOrder), asc(organizationClientIncidentServices.createdAt));
    return rows.map((row: any) => ({
      pricingId: row.pricingId,
      code: row.code,
      name: row.name,
      price: String(row.price),
      quantity: Number(row.quantity),
      months: Number(row.months),
    }));
  } catch (error: any) {
    if (error?.code === "42P01") return [];
    throw error;
  }
}

function isIncidentServiceTableMissing(error: any) {
  return error?.code === "42P01" &&
    String(error?.message || "").includes("organization_client_incident_services");
}

function visibleConditions(req: any, permissions: any) {
  const conditions: any[] = [sql`${organizationClients.deletedAt} IS NULL`];
  if (!req.isSuperAdmin && !permissions.canViewAll) {
    conditions.push(permissions.canView
      ? eq(organizationClients.createdBy, req.user.id)
      : sql`FALSE`);
  }
  if (!req.isSuperAdmin) {
    const allowedIds: string[] = req.allowedLocationIds || [];
    conditions.push(allowedIds.length
      ? exists(db.select({ one: sql`1` }).from(organizationClientLocations).where(and(
          eq(organizationClientLocations.organizationClientId, organizationClients.id),
          inArray(organizationClientLocations.locationId, allowedIds),
        )))
      : sql`FALSE`);
  }
  return conditions;
}

function recordIsInScope(req: any, permissions: any, record: any, locationIds: string[]) {
  if (record.deletedAt) return false;
  if (!req.isSuperAdmin && !permissions.canViewAll &&
      (!permissions.canView || record.createdBy !== req.user.id)) return false;
  return req.isSuperAdmin || locationIds.some((id) => canAccessLocation(req, id));
}

async function allocateCode(tx: any, prefix: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${prefix}))`);
  const rows = await tx.select({ code: organizationClients.code })
    .from(organizationClients)
    .where(sql`starts_with(${organizationClients.code}, ${prefix})`);
  const max = rows.reduce((current: number, row: { code: string }) => {
    const suffix = row.code.slice(prefix.length);
    return /^\d+$/.test(suffix) ? Math.max(current, Number(suffix)) : current;
  }, 0);
  return `${prefix}${String(max + 1).padStart(2, "0")}`;
}

async function getClientLocationIds(clientId: string) {
  const rows = await db.select({ locationId: organizationClientLocations.locationId })
    .from(organizationClientLocations)
    .where(eq(organizationClientLocations.organizationClientId, clientId));
  return rows.map((row) => row.locationId);
}

export function registerOrganizationClientRoutes(app: Express) {
  app.get("/api/organization-pricing", async (req: any, res) => {
    if (req.isStudent) return res.status(403).json({ message: "Tài khoản học viên không được phép truy cập." });
    try {
      const permissions = await getPermissions(req);
      if (!permissions.canView && !permissions.canViewAll) {
        return res.status(403).json({ message: "Bạn không có quyền xem cấu hình bảng giá tổ chức." });
      }
      const parsedCategory = pricingCategorySchema.safeParse(req.query.category);
      if (!parsedCategory.success) return res.status(400).json({ message: "Nhóm bảng giá không hợp lệ." });
      const records = await db.select().from(organizationPricingCatalog)
        .where(eq(organizationPricingCatalog.category, parsedCategory.data))
        .orderBy(organizationPricingCatalog.code, organizationPricingCatalog.createdAt);
      return res.json({ records, permissions: { canCreate: permissions.canCreate } });
    } catch (error) {
      console.error("[OrganizationPricing] list failed", error);
      return res.status(500).json({ message: "Không thể tải cấu hình bảng giá." });
    }
  });

  app.post("/api/organization-pricing", async (req: any, res) => {
    if (req.isStudent) return res.status(403).json({ message: "Tài khoản học viên không được phép truy cập." });
    try {
      const permissions = await getPermissions(req);
      if (!permissions.canCreate) return res.status(403).json({ message: "Bạn không có quyền thêm cấu hình bảng giá." });
      const parsed = pricingCatalogSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Thông tin cấu hình bảng giá chưa hợp lệ.", errors: parsed.error.flatten() });
      }
      const data = parsed.data;
      const [record] = await db.insert(organizationPricingCatalog).values({
        category: data.category,
        code: data.code.trim().toUpperCase(),
        name: data.name.trim(),
        price: data.price.toFixed(2),
        billingType: data.billingType,
        notes: data.notes?.trim() || null,
        createdBy: req.user.id,
        updatedBy: req.user.id,
      }).returning();
      return res.status(201).json(record);
    } catch (error: any) {
      if (error?.code === "23505") return res.status(409).json({ message: "Mã đã tồn tại trong nhóm này." });
      console.error("[OrganizationPricing] create failed", error);
      return res.status(500).json({ message: "Không thể lưu cấu hình bảng giá." });
    }
  });

  app.get("/api/organization-clients/next-code", async (req: any, res) => {
    if (req.isStudent) return res.status(403).json({ message: "Tài khoản học viên không được phép truy cập." });
    try {
      const permissions = await getPermissions(req);
      if (!permissions.canCreate) return res.status(403).json({ message: "Bạn không có quyền tạo khách hàng tổ chức." });
      const parsed = z.object({
        locationId: z.string().uuid(),
        classification: z.enum(["center", "business"]),
      }).safeParse(req.query);
      if (!parsed.success) return res.status(400).json({ message: "Thông tin cơ sở hoặc phân loại không hợp lệ." });
      const [location] = await db.select({ id: locations.id, code: locations.code, isActive: locations.isActive })
        .from(locations).where(eq(locations.id, parsed.data.locationId)).limit(1);
      if (!location || !location.isActive) return res.status(400).json({ message: "Cơ sở không tồn tại hoặc đã ngừng hoạt động." });
      if (!canAccessLocation(req, location.id)) return res.status(403).json({ message: "Bạn không có quyền truy cập cơ sở này." });
      const prefix = prefixFor(location.code, parsed.data.classification);
      const rows = await db.select({ code: organizationClients.code }).from(organizationClients)
        .where(sql`starts_with(${organizationClients.code}, ${prefix})`);
      const max = rows.reduce((current, row) => {
        const suffix = row.code.slice(prefix.length);
        return /^\d+$/.test(suffix) ? Math.max(current, Number(suffix)) : current;
      }, 0);
       return res.json({ code: `${prefix}${String(max + 1).padStart(2, "0")}` });
    } catch (error) {
      console.error("[OrganizationClients] next-code failed", error);
      return res.status(500).json({ message: "Không thể tạo mã khách hàng." });
    }
  });

  app.get("/api/organization-clients", async (req: any, res) => {
    if (req.isStudent) return res.status(403).json({ message: "Tài khoản học viên không được phép truy cập." });
    try {
      const permissions = await getPermissions(req);
      if (!permissions.canView && !permissions.canViewAll) return res.status(403).json({ message: "Bạn không có quyền xem khách hàng tổ chức." });
      const conditions = visibleConditions(req, permissions);
      const { search, status, tab, locationId } = req.query as Record<string, string | undefined>;
      if (status && ["active", "suspended"].includes(status)) conditions.push(eq(organizationClients.accountStatus, status));
      if (search?.trim()) {
        const pattern = `%${search.trim()}%`;
        conditions.push(or(
          ilike(organizationClients.name, pattern),
          ilike(organizationClients.code, pattern),
          ilike(organizationClients.domain, pattern),
          ilike(organizationClients.contactName, pattern),
          ilike(organizationClients.phone, pattern),
          ilike(organizationClients.email, pattern),
        )!);
      }
      if (locationId) {
        if (!req.isSuperAdmin && !canAccessLocation(req, locationId)) return res.json({ records: [], permissions });
        conditions.push(exists(db.select({ one: sql`1` }).from(organizationClientLocations)
          .where(and(
            eq(organizationClientLocations.organizationClientId, organizationClients.id),
            eq(organizationClientLocations.locationId, locationId),
          ))));
      }
      const rows = await db.select().from(organizationClients)
        .where(and(...conditions)).orderBy(desc(organizationClients.createdAt));
      const today = bangkokToday();
      let filtered = rows;
      if (tab && ["not_due", "upcoming_1", "upcoming_2", "due", "expired"].includes(tab)) {
        filtered = rows.filter((row) => periodTab(row.startDate, row.endDate, today) === tab);
      }
      const ids = filtered.map((row) => row.id);
      const locationRows = ids.length
        ? await db.select({ clientId: organizationClientLocations.organizationClientId, locationId: locations.id, locationName: locations.name })
            .from(organizationClientLocations)
            .innerJoin(locations, eq(locations.id, organizationClientLocations.locationId))
            .where(inArray(organizationClientLocations.organizationClientId, ids))
        : [];
      const locationsByClient = new Map<string, { id: string; name: string }[]>();
      for (const row of locationRows) {
        if (!req.isSuperAdmin && !canAccessLocation(req, row.locationId)) continue;
        const arr = locationsByClient.get(row.clientId) || [];
        arr.push({ id: row.locationId, name: row.locationName });
        locationsByClient.set(row.clientId, arr);
      }
      const records = filtered.filter((row) => req.isSuperAdmin || locationsByClient.has(row.id))
        .map((row) => ({ ...row, locations: locationsByClient.get(row.id) || [] }));
      return res.json({ records, permissions });
    } catch (error) {
      console.error("[OrganizationClients] list failed", error);
      return res.status(500).json({ message: "Không thể tải khách hàng tổ chức." });
    }
  });

  app.get("/api/organization-clients/:id", async (req: any, res) => {
    if (req.isStudent) return res.status(403).json({ message: "Tài khoản học viên không được phép truy cập." });
    try {
      const permissions = await getPermissions(req);
      if (!permissions.canView && !permissions.canViewAll) return res.status(403).json({ message: "Bạn không có quyền xem khách hàng tổ chức." });
      const [record] = await db.select().from(organizationClients)
        .where(eq(organizationClients.id, req.params.id)).limit(1);
      if (!record) return res.status(404).json({ message: "Không tìm thấy khách hàng tổ chức." });
      const locationIds = await getClientLocationIds(record.id);
      if (!recordIsInScope(req, permissions, record, locationIds)) return res.status(404).json({ message: "Không tìm thấy khách hàng tổ chức." });
      return res.json({
        ...record,
        incidentServices: await getIncidentServices(db, record.id),
        locationIds: req.isSuperAdmin ? locationIds : locationIds.filter((id) => canAccessLocation(req, id)),
      });
    } catch (error) {
      console.error("[OrganizationClients] detail failed", error);
      return res.status(500).json({ message: "Không thể tải khách hàng tổ chức." });
    }
  });

  app.post("/api/organization-clients", async (req: any, res) => {
    if (req.isStudent) return res.status(403).json({ message: "Tài khoản học viên không được phép truy cập." });
    try {
      const permissions = await getPermissions(req);
      if (!permissions.canCreate) return res.status(403).json({ message: "Bạn không có quyền tạo khách hàng tổ chức." });
      const parsed = clientSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "Dữ liệu khách hàng không hợp lệ.", errors: parsed.error.flatten() });
      const data = parsed.data;
      const created = await db.transaction(async (tx) => {
        const selectedLocations = await validateLocations(tx, req, data.locationIds);
        const prefix = prefixFor(selectedLocations[0].code, data.classification);
        const code = data.codeManuallyEdited
          ? data.code?.trim()
          : await allocateCode(tx, prefix);
        if (!code) throw new ClientRequestError("Mã khách hàng là bắt buộc.");
        const incidentServices = await validateIncidentServices(tx, data.incidentServices);
        const [record] = await tx.insert(organizationClients).values({
          classification: data.classification,
          code,
          name: data.name,
          domain: data.domain ?? null,
          accountStatus: data.accountStatus ?? "active",
          contactName: data.contactName ?? null,
          phone: data.phone ?? null,
          email: data.email ?? null,
          startDate: data.startDate,
          durationMonths: data.durationMonths,
          endDate: addCalendarMonths(data.startDate, data.durationMonths),
          servicePackage: data.servicePackage ?? null,
          additionalModuleIds: await validateAdditionalModuleIds(tx, data.additionalModuleIds),
          internalNote: data.internalNote ?? null,
          salesStaffIds: await validateStaffIds(tx, data.salesStaffIds),
          managerStaffIds: await validateStaffIds(tx, data.managerStaffIds),
          createdBy: req.user.id,
          updatedBy: req.user.id,
        }).returning();
        await tx.insert(organizationClientLocations).values(selectedLocations.map((location: any) => ({
          organizationClientId: record.id,
          locationId: location.id,
        })));
        if (incidentServices.length) {
          await replaceIncidentServices(tx, record.id, incidentServices);
        }
        return { ...record, incidentServices };
      });
      return res.status(201).json({ ...created, locationIds: data.locationIds });
    } catch (error: any) {
      if (error?.code === "23505") return res.status(409).json({ message: "Mã khách hàng đã tồn tại." });
      if (isIncidentServiceTableMissing(error)) {
        return res.status(503).json({ message: "Cần đồng bộ cấu trúc dữ liệu dịch vụ phát sinh trước khi lưu hồ sơ." });
      }
      console.error("[OrganizationClients] create failed", error);
      if (error instanceof ClientRequestError) return res.status(400).json({ message: error.message });
      return res.status(500).json({ message: "Không thể tạo khách hàng tổ chức." });
    }
  });

  app.patch("/api/organization-clients/:id", async (req: any, res) => {
    if (req.isStudent) return res.status(403).json({ message: "Tài khoản học viên không được phép truy cập." });
    try {
      const permissions = await getPermissions(req);
      if (!permissions.canEdit) return res.status(403).json({ message: "Bạn không có quyền chỉnh sửa khách hàng tổ chức." });
      const parsed = clientSchema.partial().safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "Dữ liệu khách hàng không hợp lệ.", errors: parsed.error.flatten() });
      const data = parsed.data;
      const result = await db.transaction(async (tx) => {
        const [old] = await tx.select().from(organizationClients).where(eq(organizationClients.id, req.params.id)).limit(1);
        if (!old || old.deletedAt) return { missing: true };
        const oldLocations = await tx.select({ locationId: organizationClientLocations.locationId })
          .from(organizationClientLocations).where(eq(organizationClientLocations.organizationClientId, old.id));
        if (!recordIsInScope(req, permissions, old, oldLocations.map((r: any) => r.locationId))) return { missing: true };
        const requestedLocationIds = data.locationIds ?? oldLocations.map((r: any) => r.locationId);
        if (data.locationIds !== undefined) await validateLocations(tx, req, data.locationIds);
        const preservedLocationIds = !req.isSuperAdmin && data.locationIds !== undefined
          ? oldLocations.map((row: any) => row.locationId).filter((id: string) => !canAccessLocation(req, id))
          : [];
        const storedLocationIds = [...new Set([...requestedLocationIds, ...preservedLocationIds])];
        const patch: any = { updatedBy: req.user.id, updatedAt: new Date() };
        for (const key of ["classification", "name", "domain", "accountStatus", "contactName", "phone", "email", "startDate", "durationMonths", "servicePackage", "internalNote"] as const) {
          if (data[key] !== undefined) patch[key] = data[key];
        }
        if (data.salesStaffIds !== undefined) patch.salesStaffIds = await validateStaffIds(tx, data.salesStaffIds);
        if (data.managerStaffIds !== undefined) patch.managerStaffIds = await validateStaffIds(tx, data.managerStaffIds);
        if (data.additionalModuleIds !== undefined) {
          patch.additionalModuleIds = await validateAdditionalModuleIds(tx, data.additionalModuleIds);
        }
        const incidentServices = data.incidentServices !== undefined
          ? await validateIncidentServices(tx, data.incidentServices)
          : [];
        if (data.startDate !== undefined || data.durationMonths !== undefined) {
          patch.endDate = addCalendarMonths(data.startDate ?? old.startDate, data.durationMonths ?? old.durationMonths);
        }
        if (data.codeManuallyEdited && data.code) {
          patch.code = data.code.trim();
        } else if (
          (data.classification !== undefined && data.classification !== old.classification) ||
          (data.locationIds !== undefined && data.locationIds[0] !== oldLocations[0]?.locationId)
        ) {
          const codeLocations = await tx.select({ id: locations.id, code: locations.code })
            .from(locations)
            .where(inArray(locations.id, requestedLocationIds));
          const firstLocation = codeLocations.find((location: any) => location.id === requestedLocationIds[0]);
          if (!firstLocation) throw new ClientRequestError("Không xác định được cơ sở để tạo mã.");
          const classification = data.classification ?? (old.classification === "business" ? "business" : "center");
          patch.code = await allocateCode(tx, prefixFor(firstLocation.code, classification));
        }
        const [updated] = await tx.update(organizationClients).set(patch)
          .where(eq(organizationClients.id, old.id)).returning();
        if (data.locationIds !== undefined) {
          await tx.delete(organizationClientLocations).where(eq(organizationClientLocations.organizationClientId, old.id));
          await tx.insert(organizationClientLocations).values(storedLocationIds.map((locationId) => ({
            organizationClientId: old.id,
            locationId,
          })));
        }
        if (data.incidentServices !== undefined) {
          await replaceIncidentServices(tx, old.id, incidentServices);
        }
        return { updated, locationIds: storedLocationIds, incidentServices };
      });
      if ("missing" in result) return res.status(404).json({ message: "Không tìm thấy khách hàng tổ chức." });
      return res.json({
        ...result.updated,
        incidentServices: result.incidentServices,
        locationIds: req.isSuperAdmin
          ? result.locationIds
          : result.locationIds.filter((id: string) => canAccessLocation(req, id)),
      });
    } catch (error: any) {
      if (error?.code === "23505") return res.status(409).json({ message: "Mã khách hàng đã tồn tại." });
      if (isIncidentServiceTableMissing(error)) {
        return res.status(503).json({ message: "Cần đồng bộ cấu trúc dữ liệu dịch vụ phát sinh trước khi lưu hồ sơ." });
      }
      console.error("[OrganizationClients] update failed", error);
      if (error instanceof ClientRequestError) return res.status(400).json({ message: error.message });
      return res.status(500).json({ message: "Không thể cập nhật khách hàng." });
    }
  });

  app.delete("/api/organization-clients/:id", async (req: any, res) => {
    if (req.isStudent) return res.status(403).json({ message: "Tài khoản học viên không được phép truy cập." });
    try {
      const permissions = await getPermissions(req);
      if (!permissions.canDelete) return res.status(403).json({ message: "Bạn không có quyền xóa khách hàng tổ chức." });
      const [record] = await db.select().from(organizationClients)
        .where(eq(organizationClients.id, req.params.id)).limit(1);
      if (!record || record.deletedAt) return res.status(404).json({ message: "Không tìm thấy khách hàng tổ chức." });
      const locationIds = await getClientLocationIds(record.id);
      if (!recordIsInScope(req, permissions, record, locationIds)) return res.status(404).json({ message: "Không tìm thấy khách hàng tổ chức." });
      await db.update(organizationClients).set({ deletedAt: new Date(), updatedAt: new Date(), updatedBy: req.user.id })
        .where(eq(organizationClients.id, record.id));
      return res.json({ success: true });
    } catch (error) {
      console.error("[OrganizationClients] delete failed", error);
      return res.status(500).json({ message: "Không thể xóa khách hàng tổ chức." });
    }
  });

  app.post("/api/organization-clients/:id/renew", async (req: any, res) => {
    if (req.isStudent) return res.status(403).json({ message: "Tài khoản học viên không được phép truy cập." });
    try {
      const permissions = await getPermissions(req);
      if (!permissions.canEdit) return res.status(403).json({ message: "Bạn không có quyền gia hạn khách hàng tổ chức." });
      const parsed = renewSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "Thông tin gia hạn không hợp lệ." });
      const result = await db.transaction(async (tx) => {
        const [record] = await tx.select().from(organizationClients)
          .where(eq(organizationClients.id, req.params.id)).limit(1);
        if (!record || record.deletedAt) return { missing: true as const };
        const locationRows = await tx.select({ locationId: organizationClientLocations.locationId })
          .from(organizationClientLocations)
          .where(eq(organizationClientLocations.organizationClientId, record.id));
        const locationIds = locationRows.map((row: any) => row.locationId);
        if (!recordIsInScope(req, permissions, record, locationIds)) return { missing: true as const };

        const previousIncidentServices = await getIncidentServices(tx, record.id);
        const additionalModuleIds = parsed.data.additionalModuleIds !== undefined
          ? await validateAdditionalModuleIds(tx, parsed.data.additionalModuleIds)
          : Array.isArray(record.additionalModuleIds) ? record.additionalModuleIds : [];
        const incidentServices = parsed.data.incidentServices !== undefined
          ? await validateIncidentServices(tx, parsed.data.incidentServices)
          : previousIncidentServices;
        const history = Array.isArray(record.renewalHistory) ? record.renewalHistory : [];
        const [updated] = await tx.update(organizationClients).set({
          renewalHistory: [...history, {
            startDate: record.startDate,
            durationMonths: record.durationMonths,
            endDate: record.endDate,
            servicePackage: record.servicePackage,
            additionalModuleIds: record.additionalModuleIds,
            incidentServices: previousIncidentServices,
            renewedAt: new Date().toISOString(),
            renewedBy: req.user.id,
          }],
          startDate: parsed.data.startDate,
          durationMonths: parsed.data.durationMonths,
          endDate: addCalendarMonths(parsed.data.startDate, parsed.data.durationMonths),
          ...(parsed.data.servicePackage !== undefined ? { servicePackage: parsed.data.servicePackage } : {}),
          ...(parsed.data.additionalModuleIds !== undefined ? { additionalModuleIds } : {}),
          updatedBy: req.user.id,
          updatedAt: new Date(),
        }).where(eq(organizationClients.id, record.id)).returning();
        if (parsed.data.incidentServices !== undefined) {
          await replaceIncidentServices(tx, record.id, incidentServices);
        }
        return { updated, incidentServices };
      });
      if ("missing" in result) return res.status(404).json({ message: "Không tìm thấy khách hàng tổ chức." });
      return res.json({ ...result.updated, incidentServices: result.incidentServices });
    } catch (error: any) {
      console.error("[OrganizationClients] renew failed", error);
      if (isIncidentServiceTableMissing(error)) {
        return res.status(503).json({ message: "Cần đồng bộ cấu trúc dữ liệu dịch vụ phát sinh trước khi gia hạn." });
      }
      if (error instanceof ClientRequestError) return res.status(400).json({ message: error.message });
      return res.status(500).json({ message: "Không thể gia hạn khách hàng tổ chức." });
    }
  });
}
