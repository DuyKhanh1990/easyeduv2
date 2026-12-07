import type { Express } from "express";
import { z } from "zod";
import { storage } from "../storage";
import { db, eq, inArray } from "../storage/base";
import { invoices, invoiceItems, students } from "../storage/base";
import { courseFeePackages, financePromotions, invoicePaymentSchedule } from "@shared/schema";
import { matbao, type MatBaoAdjustment } from "../lib/matbao.service";
import {
  getMatBaoInvoiceItemName,
  getMatBaoInvoiceNote,
  getMatBaoInvoiceQuantity,
  getMatBaoInvoiceSourceName,
  isCoursePackageType,
} from "../lib/matbao-invoice-mapping";
import { getUniformInvoicePromotionVatRate } from "@shared/invoice-promotion-vat";
import { NO_VAT_RATE } from "@shared/invoice-vat";
import { getUniformScheduleVatRate, splitGrossScheduleAmount } from "../lib/matbao-schedule-vat";
import { getEInvoiceSendBlockReason } from "@shared/einvoice-send-eligibility";

const signSchema = z.object({
  invoiceIds: z.array(z.string().uuid()).min(1),
  isPublish: z.boolean(),
  useNoteAsTuitionItemName: z.boolean().optional().default(false),
});

const signSchedulesSchema = z.object({
  scheduleIds: z.array(z.string().uuid()).min(1),
  isPublish: z.boolean(),
  useNoteAsTuitionItemName: z.boolean().optional().default(false),
});

const configSchema = z.object({
  baseUrl: z.string().url(),
  mst: z.string().min(1),
  username: z.string().min(1),
  password: z.string().optional().default(""),
  khhDon: z.string().default(""),
  khmsHDon: z.string().default(""),
  signingType: z.enum(["usb", "central"]).default("usb"),
});

const testSchema = z.object({
  baseUrl: z.string().url(),
  mst: z.string().min(1),
  username: z.string().min(1),
  password: z.string().optional().default(""),
});

export function registerEInvoiceRoutes(app: Express) {
  // GET /api/einvoice/config — Lấy cấu hình hiện tại (ẩn password)
  app.get("/api/einvoice/config", async (_req, res) => {
    try {
      const cfg = await matbao.getConfig();
      res.json({
        baseUrl: cfg.baseUrl,
        mst: cfg.mst,
        username: cfg.username,
        hasPassword: Boolean(cfg.password),
        khhDon: cfg.khhDon,
        khmsHDon: cfg.khmsHDon,
        signingType: cfg.signingType || "usb",
      });
    } catch (err: any) {
      res.status(500).json({ message: err?.message || "Lỗi đọc cấu hình" });
    }
  });

  // GET /api/einvoice/config/password — Trả password thật (chỉ admin)
  app.get("/api/einvoice/config/password", async (_req, res) => {
    try {
      const cfg = await matbao.getConfig();
      res.json({ password: cfg.password || "" });
    } catch (err: any) {
      res.status(500).json({ message: err?.message || "Lỗi đọc mật khẩu" });
    }
  });

  // POST /api/einvoice/config — Lưu cấu hình
  app.post("/api/einvoice/config", async (req, res) => {
    const parsed = configSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Dữ liệu không hợp lệ", errors: parsed.error.errors });
    }
    try {
      let { password } = parsed.data;
      if (!password) {
        const cur = await matbao.getConfig();
        if (!cur.password) {
          return res.status(400).json({ message: "Vui lòng nhập mật khẩu" });
        }
        password = cur.password;
      }
      await matbao.saveConfig({ ...parsed.data, password });
      res.json({ ok: true });
    } catch (err: any) {
      res.status(500).json({ message: err?.message || "Lỗi lưu cấu hình" });
    }
  });

  // POST /api/einvoice/test-connection — Kiểm tra đăng nhập + tải mẫu hoá đơn
  app.post("/api/einvoice/test-connection", async (req, res) => {
    const parsed = testSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Dữ liệu không hợp lệ", errors: parsed.error.errors });
    }
    try {
      const templates = await matbao.fetchTemplates({ creds: parsed.data });
      res.json({
        ok: true,
        templates: templates.map((t: any) => ({
          khmsHDon: String(t.khmshDon ?? t.KHMSHDon ?? ""),
          khhDon: String(t.khhDon ?? t.KHHDon ?? ""),
          name: t.thDon ?? t.THDon ?? "",
          remaining: t.cLai ?? t.CLai ?? null,
        })),
      });
    } catch (err: any) {
      res.status(400).json({ ok: false, message: err?.message || "Kết nối thất bại" });
    }
  });

  // POST /api/einvoice/sign — Gửi danh sách hoá đơn sang Mắt Bão
  app.post("/api/einvoice/sign", async (req, res) => {
    const invoicePermissions = req.isSuperAdmin
      ? { canEdit: true }
      : await storage.getEffectivePermissions(req.roleIds || [], "/invoices");
    if (!invoicePermissions.canEdit) {
      return res.status(403).json({ message: "Bạn cần quyền Sửa hóa đơn để gửi hóa đơn điện tử." });
    }

    if (!(await matbao.isConfigured())) {
      return res.status(500).json({
        message: "Hệ thống chưa cấu hình kết nối Mắt Bão. Vui lòng vào Cấu hình hệ thống → Hoá đơn điện tử.",
      });
    }

    const parsed = signSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Dữ liệu gửi không hợp lệ", errors: parsed.error.errors });
    }
    const { invoiceIds, isPublish, useNoteAsTuitionItemName } = parsed.data;

    const invRows = await db
      .select({
        invoice: invoices,
        studentName: students.fullName,
        studentEmail: students.email,
        studentPhone: students.phone,
      })
      .from(invoices)
      .leftJoin(students, eq(invoices.studentId, students.id))
      .where(inArray(invoices.id, invoiceIds));

    const itemsRows = await db
      .select()
      .from(invoiceItems)
      .where(inArray(invoiceItems.invoiceId, invoiceIds));

    const itemsByInv = new Map<string, typeof itemsRows>();
    for (const it of itemsRows) {
      const arr = itemsByInv.get(it.invoiceId) ?? [];
      arr.push(it);
      itemsByInv.set(it.invoiceId, arr);
    }
    const packageIds = Array.from(new Set(
      itemsRows.map(item => item.packageId).filter((id): id is string => Boolean(id)),
    ));
    const currentFeePackages = packageIds.length > 0
      ? await db
          .select({ id: courseFeePackages.id, name: courseFeePackages.name })
          .from(courseFeePackages)
          .where(inArray(courseFeePackages.id, packageIds))
      : [];
    const currentPackageNameById = new Map(currentFeePackages.map(pkg => [pkg.id, pkg.name]));

    // Lookup tên KM/Phụ thu theo id (cả theo SP lẫn theo toàn đơn)
    const promoCodes = new Set<string>();
    for (const it of itemsRows) {
      (it.promotionKeys ?? []).forEach(k => k && promoCodes.add(k));
      (it.surchargeKeys ?? []).forEach(k => k && promoCodes.add(k));
    }
    for (const r of invRows) {
      const inv: any = r.invoice;
      (inv.invoicePromotionKeys ?? []).forEach((k: string) => k && promoCodes.add(k));
      (inv.invoiceSurchargeKeys ?? []).forEach((k: string) => k && promoCodes.add(k));
    }
    const promoRows = promoCodes.size > 0
      ? await db.select().from(financePromotions).where(inArray(financePromotions.id, Array.from(promoCodes)))
      : [];
    const promoByCode = new Map(promoRows.map(p => [p.id, p]));

    const results: Array<{ invoiceId: string; success: boolean; fkey?: string; message: string }> = [];

    for (const r of invRows) {
      const inv = r.invoice;
      const sendBlockReason = getEInvoiceSendBlockReason(inv.einvoiceStatus, isPublish);
      if (sendBlockReason) {
        results.push({
          invoiceId: inv.id,
          success: false,
          message: sendBlockReason === "already_draft"
            ? "Hóa đơn đã gửi nháp trước đó, không thể gửi nháp lặp lại."
            : "Hóa đơn đã gửi Đồng ý trước đó, không thể gửi lại.",
        });
        continue;
      }
      const studentName = r.studentName || inv.subjectName || "Khách lẻ";
      const items = itemsByInv.get(inv.id) ?? [];

      // Helper tính phân bổ amount theo danh sách KM/PT đã match
      const distributeAdjustments = (
        keys: string[] | null | undefined,
        type: "promotion" | "surcharge",
        totalAmount: number,
        baseAmount: number,
      ): MatBaoAdjustment[] => {
        const codes = (keys ?? []).filter(Boolean);
        if (codes.length === 0 || totalAmount <= 0) return [];
        const matched = codes
          .map(c => promoByCode.get(c))
          .filter((p): p is NonNullable<typeof p> => Boolean(p) && p!.type === type);
        if (matched.length === 0) {
          return [{ name: type === "promotion" ? "Khuyến mãi" : "Phụ thu", amount: Math.round(totalAmount) }];
        }
        const result: MatBaoAdjustment[] = matched.map(p => {
          const v = parseFloat(p.valueAmount ?? "0");
          const amt = p.valueType === "vnd"
            ? v
            : (baseAmount * v) / 100;
          return { name: p.name, amount: Math.max(0, Math.round(amt)) };
        });
        // Hiệu chỉnh dòng cuối để tổng khớp totalAmount
        const sum = result.reduce((s, r) => s + r.amount, 0);
        const diff = Math.round(totalAmount) - sum;
        if (diff !== 0 && result.length > 0) {
          result[result.length - 1].amount = Math.max(0, result[result.length - 1].amount + diff);
        }
        return result.filter(r => r.amount > 0);
      };

      const matbaoItems = items.length > 0
        ? items.flatMap(it => {
            const price = parseFloat(it.unitPrice ?? "0");
            const qty = it.quantity ?? 1;
            const isCoursePackage = isCoursePackageType(it.packageType);
            const exportQty = getMatBaoInvoiceQuantity(it.packageType, qty);
            const base = price * exportQty;
            const isSurchargeLine = String(it.category ?? "").toLowerCase() === "phụ thu";
            const configuredVatRate = Number(it.vatRate ?? 0);
            const taxRate = it.packageType === "buổi" || it.packageType === "Kho" || isSurchargeLine
              || configuredVatRate === NO_VAT_RATE
              ? configuredVatRate
              : 0;
            const legacySurchargeAmount = Math.max(0, parseFloat(it.surchargeAmount ?? "0") || 0);
            const legacySurcharges = legacySurchargeAmount > 0
              ? distributeAdjustments(it.surchargeKeys, "surcharge", legacySurchargeAmount, base)
              : [];
            const surchargeLines = legacySurchargeAmount > 0
              ? (legacySurcharges.length > 0
                  ? legacySurcharges
                  : [{ name: "Phụ thu", amount: Math.round(legacySurchargeAmount) }]
                ).map(surcharge => ({
                  name: surcharge.name,
                  price: surcharge.amount,
                  quantity: 1,
                  unit: "Khoản",
                  taxRate,
                }))
              : [];
            const itemLine = {
              name: getMatBaoInvoiceItemName(
                it.category || inv.category,
                getMatBaoInvoiceSourceName(
                  it.category || inv.category,
                  it.packageName,
                  it.packageId ? currentPackageNameById.get(it.packageId) : undefined,
                ),
                getMatBaoInvoiceNote(inv.note, inv.description),
                useNoteAsTuitionItemName,
              ),
              price,
              quantity: exportQty,
              unit: isSurchargeLine ? "Khoản" : it.packageType === "buổi" ? "Buổi" : "Khóa",
              taxRate,
              promotions: distributeAdjustments(it.promotionKeys, "promotion", parseFloat(it.promotionAmount ?? "0"), base),
            };
            return [itemLine, ...surchargeLines];
          })
        : [{
            name: getMatBaoInvoiceItemName(
              inv.category || inv.description || "Học phí",
              inv.category || inv.description || "Học phí",
              getMatBaoInvoiceNote(inv.note, inv.description),
              useNoteAsTuitionItemName,
            ),
            price: parseFloat(inv.grandTotal ?? "0"),
            quantity: 1,
            unit: "Khóa",
          }];

      const invAny: any = inv;
      const invoicePromotionAmount = parseFloat(invAny.invoicePromotionAmount ?? "0");
      const invoicePromotionVatRate = getUniformInvoicePromotionVatRate(items.map((item: any) => ({
        category: item.category,
        vatRate: item.vatRate,
        subtotal: item.subtotal,
      })));
      const invoicePromotions: MatBaoAdjustment[] = invoicePromotionAmount > 0
        ? invAny.invoicePromotionName
          ? [{
              name: String(invAny.invoicePromotionName),
              amount: Math.round(invoicePromotionAmount),
              taxRate: invoicePromotionVatRate ?? 0,
              tChat: 3,
            }]
          : distributeAdjustments(
              invAny.invoicePromotionKeys,
              "promotion",
              invoicePromotionAmount,
              parseFloat(inv.totalAmount ?? "0"),
            )
        : [];
      const invoiceSurcharges = distributeAdjustments(
        invAny.invoiceSurchargeKeys,
        "surcharge",
        parseFloat(invAny.invoiceSurchargeAmount ?? "0"),
        parseFloat(inv.totalAmount ?? "0"),
      );

      try {
        const out = await matbao.processInvoice(
          {
            studentName,
            email: r.studentEmail,
            phone: r.studentPhone,
            items: matbaoItems,
            invoicePromotions,
            invoiceSurcharges,
          },
          isPublish,
        );

        const newStatus = isPublish ? "published" : "draft";
        await db.update(invoices)
          .set({
            einvoiceStatus: newStatus,
            einvoiceFkey: out.fkey,
            einvoiceMaTraCuu: out.maTraCuu,
            einvoiceMessage: out.message,
            einvoiceUpdatedAt: new Date(),
          })
          .where(eq(invoices.id, inv.id));

        results.push({ invoiceId: inv.id, success: true, fkey: out.fkey, message: out.message });
      } catch (err: any) {
        const msg = err?.message ?? "Lỗi không xác định";
        await db.update(invoices)
          .set({
            einvoiceMessage: msg,
            einvoiceUpdatedAt: new Date(),
          })
          .where(eq(invoices.id, inv.id));
        results.push({ invoiceId: inv.id, success: false, message: msg });
      }
    }

    const okCount = results.filter(r => r.success).length;
    res.json({
      total: results.length,
      success: okCount,
      failed: results.length - okCount,
      results,
    });
  });

  // POST /api/einvoice/sign-schedules — Ký số cho từng đợt thanh toán
  app.post("/api/einvoice/sign-schedules", async (req, res) => {
    const invoicePermissions = req.isSuperAdmin
      ? { canEdit: true }
      : await storage.getEffectivePermissions(req.roleIds || [], "/invoices");
    if (!invoicePermissions.canEdit) {
      return res.status(403).json({ message: "Bạn cần quyền Sửa hóa đơn để gửi hóa đơn điện tử." });
    }

    if (!(await matbao.isConfigured())) {
      return res.status(500).json({
        message: "Hệ thống chưa cấu hình kết nối Mắt Bão. Vui lòng vào Cấu hình hệ thống → Hoá đơn điện tử.",
      });
    }

    const parsed = signSchedulesSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: "Dữ liệu gửi không hợp lệ", errors: parsed.error.errors });
    }
    const { scheduleIds, isPublish, useNoteAsTuitionItemName } = parsed.data;

    const schedRows = await db
      .select()
      .from(invoicePaymentSchedule)
      .where(inArray(invoicePaymentSchedule.id, scheduleIds));

    const invIds = Array.from(new Set(schedRows.map(s => s.invoiceId)));
    const invRows = invIds.length > 0
      ? await db
          .select({
            invoice: invoices,
            studentName: students.fullName,
            studentEmail: students.email,
            studentPhone: students.phone,
          })
          .from(invoices)
          .leftJoin(students, eq(invoices.studentId, students.id))
          .where(inArray(invoices.id, invIds))
      : [];
    const invById = new Map(invRows.map(r => [r.invoice.id, r]));
    const scheduleVatRows = invIds.length > 0
      ? await db
          .select()
          .from(invoiceItems)
          .where(inArray(invoiceItems.invoiceId, invIds))
      : [];
    const scheduleItemsByInvoice = new Map<string, typeof scheduleVatRows>();
    for (const item of scheduleVatRows) {
      const rows = scheduleItemsByInvoice.get(item.invoiceId) ?? [];
      rows.push(item);
      scheduleItemsByInvoice.set(item.invoiceId, rows);
    }

    const results: Array<{ scheduleId: string; success: boolean; fkey?: string; message: string }> = [];

    for (const sched of schedRows) {
      const sendBlockReason = getEInvoiceSendBlockReason(sched.einvoiceStatus, isPublish);
      if (sendBlockReason) {
        results.push({
          scheduleId: sched.id,
          success: false,
          message: sendBlockReason === "already_draft"
            ? `Đợt ${sched.label} đã gửi nháp trước đó, không thể gửi nháp lặp lại.`
            : `Đợt ${sched.label} đã gửi Đồng ý trước đó, không thể gửi lại.`,
        });
        continue;
      }
      const r = invById.get(sched.invoiceId);
      if (!r) {
        results.push({ scheduleId: sched.id, success: false, message: "Không tìm thấy hoá đơn gốc" });
        continue;
      }
      const inv = r.invoice;
      const studentName = r.studentName || (inv as any).subjectName || "Khách lẻ";
      const amount = parseFloat(sched.amount ?? "0");
      let taxRate: number;
      let lineAmounts: { price: number; taxAmount: number };
      try {
        taxRate = getUniformScheduleVatRate(scheduleItemsByInvoice.get(inv.id) ?? []) ?? 0;
        lineAmounts = splitGrossScheduleAmount(amount, taxRate);
      } catch (err: any) {
        const message = err?.message ?? "Không xác định được VAT cho đợt thanh toán.";
        await db.update(invoicePaymentSchedule)
          .set({
            einvoiceMessage: message,
            einvoiceUpdatedAt: new Date(),
          })
          .where(eq(invoicePaymentSchedule.id, sched.id));
        results.push({
          scheduleId: sched.id,
          success: false,
          message,
        });
        continue;
      }
      const baseLineName = inv.category || inv.description || "Học phí";
      const lineName = `${getMatBaoInvoiceItemName(
        baseLineName,
        baseLineName,
        getMatBaoInvoiceNote(inv.note, inv.description),
        useNoteAsTuitionItemName,
      )} — ${sched.label}`;

      try {
        const out = await matbao.processInvoice(
          {
            studentName,
            email: r.studentEmail,
            phone: r.studentPhone,
            items: [{
              name: lineName,
              price: lineAmounts.price,
              quantity: 1,
              unit: "Đợt",
              taxRate,
              taxAmount: lineAmounts.taxAmount,
            }],
          },
          isPublish,
        );

        const newStatus = isPublish ? "published" : "draft";
        await db.update(invoicePaymentSchedule)
          .set({
            einvoiceStatus: newStatus,
            einvoiceFkey: out.fkey,
            einvoiceMaTraCuu: out.maTraCuu,
            einvoiceMessage: out.message,
            einvoiceUpdatedAt: new Date(),
          })
          .where(eq(invoicePaymentSchedule.id, sched.id));

        results.push({ scheduleId: sched.id, success: true, fkey: out.fkey, message: out.message });
      } catch (err: any) {
        const msg = err?.message ?? "Lỗi không xác định";
        await db.update(invoicePaymentSchedule)
          .set({
            einvoiceMessage: msg,
            einvoiceUpdatedAt: new Date(),
          })
          .where(eq(invoicePaymentSchedule.id, sched.id));
        results.push({ scheduleId: sched.id, success: false, message: msg });
      }
    }

    const okCount = results.filter(r => r.success).length;
    res.json({
      total: results.length,
      success: okCount,
      failed: results.length - okCount,
      results,
    });
  });

  // GET /api/einvoice/schedule-pdf/:scheduleId — Tải PDF của đợt
  app.get("/api/einvoice/schedule-pdf/:scheduleId", async (req, res) => {
    const scheduleId = req.params.scheduleId;
    try {
      const rows = await db.select().from(invoicePaymentSchedule).where(eq(invoicePaymentSchedule.id, scheduleId)).limit(1);
      const sched = rows[0];
      if (!sched) return res.status(404).json({ message: "Không tìm thấy đợt" });
      if (!sched.einvoiceFkey) {
        return res.status(400).json({ message: "Đợt chưa được gửi sang Mắt Bão" });
      }
      const pdf = await matbao.downloadInvoicePdf({
        maSoHDon: sched.einvoiceFkey,
        maTraCuu: sched.einvoiceMaTraCuu,
      });
      const isDraft = sched.einvoiceStatus === "draft";
      const filename = `${isDraft ? "nhap" : "hoadon"}-dot-${sched.code || scheduleId}.pdf`;
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="${filename}"`);
      res.setHeader("Cache-Control", "no-store");
      res.send(pdf);
    } catch (err: any) {
      res.status(500).json({ message: err?.message || "Lỗi tải PDF" });
    }
  });

  // GET /api/einvoice/pdf/:invoiceId — Tải PDF nháp / đã ký từ Mắt Bão
  app.get("/api/einvoice/pdf/:invoiceId", async (req, res) => {
    const invoiceId = req.params.invoiceId;
    try {
      const rows = await db.select().from(invoices).where(eq(invoices.id, invoiceId)).limit(1);
      const inv = rows[0];
      if (!inv) return res.status(404).json({ message: "Không tìm thấy hoá đơn" });
      if (!inv.einvoiceFkey) {
        return res.status(400).json({ message: "Hoá đơn chưa được gửi sang Mắt Bão" });
      }
      const pdf = await matbao.downloadInvoicePdf({
        maSoHDon: inv.einvoiceFkey,
        maTraCuu: inv.einvoiceMaTraCuu,
      });
      const isDraft = inv.einvoiceStatus === "draft";
      const filename = `${isDraft ? "nhap" : "hoadon"}-${inv.code || invoiceId}.pdf`;
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="${filename}"`);
      res.setHeader("Cache-Control", "no-store");
      res.send(pdf);
    } catch (err: any) {
      res.status(500).json({ message: err?.message || "Lỗi tải PDF" });
    }
  });
}
