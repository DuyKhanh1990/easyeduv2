import { randomUUID } from "node:crypto";
import {
  db,
  eq, sql, and, inArray, asc,
  classes, classSessions, studentClasses, studentSessions,
  staff, students, studentLocations, shiftTemplates,
  courseFeePackages, financePromotions, invoices, invoiceItems,
} from "./base";
import { attendanceFeeRules, sessionContents, activityLogs, publicHolidays, classSessionTeacherAssignments, classGradeBooks, departments, roles, staffAssignments } from "@shared/schema";
import {
  studentWalletTransactions,
  teacherBookingBatches,
  teacherBookingSlots,
} from "@shared/schema";
import { teacherBookingSchemaIsReady } from "./teacher-booking-schema";
import { getPreferredSystemTrainingTeacherRoleId } from "@shared/teacher-role-priority";
import {
  buildTeacherTimeAssignments,
  resolveShiftScheduleKey,
  validateTeacherTimeCoverage,
} from "@shared/teacher-time-assignments";
import { calculateAutoInvoiceDepositTotals } from "@shared/invoice-deposit-accounting";
import { calculateInvoiceVatAmount, isInvoiceVatRate, NO_VAT_RATE } from "@shared/invoice-vat";
import { distributeInvoiceFeeToSessions } from "./invoice-session-allocation.storage";
import { getNextLocationCode } from "./finance.storage";
import { sendInvoiceCreatedNotification } from "../lib/invoice-notification";
import { buildClassVisibilityCondition, buildClassVisibilitySql, type ClassViewScope } from "../lib/class-access";
import { normalizeSearchText, normalizedSearchSql } from "../lib/search-text";
import { getBusinessDateString } from "../lib/business-date";

import type { Class } from "./base";

function formatInvoiceDate(value: string | Date | null | undefined): string {
  if (!value) return "";
  const raw = value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : String(value);
}

function formatInvoiceSchedule(
  sessions: any[],
  shiftMap: Map<string, { startTime: string | null; endTime: string | null }>,
): string {
  const weekdayLabels = ["Chủ nhật", "Thứ 2", "Thứ 3", "Thứ 4", "Thứ 5", "Thứ 6", "Thứ 7"];
  const seen = new Set<string>();
  const entries: Array<{ weekday: number; text: string }> = [];

  for (const session of sessions) {
    const weekday = Number(session.weekday);
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 7) continue;

    const normalizedWeekday = weekday === 7 ? 0 : weekday;
    const shift = shiftMap.get(session.shiftTemplateId);
    const startTime = shift?.startTime?.trim();
    const endTime = shift?.endTime?.trim();
    const key = `${normalizedWeekday}_${startTime ?? ""}_${endTime ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const label = weekdayLabels[normalizedWeekday];
    const text = startTime && endTime
      ? `${label} (${startTime}-${endTime})`
      : label;
    entries.push({ weekday: normalizedWeekday, text });
  }

  entries.sort((a, b) => {
    const weekdayOrder = (weekday: number) => weekday === 0 ? 7 : weekday;
    return weekdayOrder(a.weekday) - weekdayOrder(b.weekday);
  });

  return entries.map(entry => entry.text).join(", ");
}

// ---------------------------------------------------------------------------
// batchGetClassCounts — helper: lấy counts cho nhiều lớp trong 2 queries
// ---------------------------------------------------------------------------
interface ClassCounts {
  waitingStudentsCount: number;
  activeStudentsCount: number;
  totalSessions: number;
  completedSessions: number;
}

async function batchGetClassCounts(classIds: string[]): Promise<Map<string, ClassCounts>> {
  const defaultCounts = (): ClassCounts => ({ waitingStudentsCount: 0, activeStudentsCount: 0, totalSessions: 0, completedSessions: 0 });

  if (classIds.length === 0) return new Map();

  const result = new Map<string, ClassCounts>(classIds.map(id => [id, defaultCounts()]));

  const [studentRows, sessionRows] = await Promise.all([
    db.select({
      classId: studentClasses.classId,
      status: studentClasses.status,
      count: sql<number>`count(*)::int`,
    })
    .from(studentClasses)
    .where(and(
      inArray(studentClasses.classId, classIds),
      inArray(studentClasses.status, ["waiting", "active"]),
    ))
    .groupBy(studentClasses.classId, studentClasses.status),

    db.select({
      classId: classSessions.classId,
      total: sql<number>`count(*)::int`,
      completed: sql<number>`count(*) filter (where ${classSessions.status} = ${'completed'})::int`,
    })
    .from(classSessions)
    .where(inArray(classSessions.classId, classIds))
    .groupBy(classSessions.classId),
  ]);

  for (const row of studentRows) {
    const entry = result.get(row.classId);
    if (!entry) continue;
    if (row.status === "waiting") entry.waitingStudentsCount = row.count;
    if (row.status === "active") entry.activeStudentsCount = row.count;
  }

  for (const row of sessionRows) {
    const entry = result.get(row.classId);
    if (!entry) continue;
    entry.totalSessions = row.total;
    entry.completedSessions = row.completed;
  }

  return result;
}

// ---------------------------------------------------------------------------
// getClasses
// ---------------------------------------------------------------------------
export async function getClasses(
  locationId?: string,
  allowedLocationIds?: string[] | null,
  viewScope?: ClassViewScope,
): Promise<any[]> {
  const whereFilters = [];
  if (locationId && locationId !== "all") {
    if (allowedLocationIds !== null && allowedLocationIds !== undefined && !allowedLocationIds.includes(locationId)) {
      return [];
    }
    whereFilters.push(eq(classes.locationId, locationId));
  } else if (allowedLocationIds !== null && allowedLocationIds !== undefined && allowedLocationIds.length > 0) {
    whereFilters.push(inArray(classes.locationId, allowedLocationIds));
  } else if (allowedLocationIds !== null && allowedLocationIds !== undefined && allowedLocationIds.length === 0) {
    return [];
  }
  if (viewScope) whereFilters.push(buildClassVisibilityCondition(viewScope));

  const result = await db.query.classes.findMany({
    where: whereFilters.length > 0 ? and(...whereFilters) : undefined,
    with: {
      location: true,
      program: true,
      course: true,
    },
    orderBy: (table, { desc }) => [desc(table.createdAt)],
  });

  const allStaffIds = Array.from(new Set(result.flatMap(c => [...(c.managerIds || []), ...(c.teacherIds || [])])));
  const staffMap = allStaffIds.length > 0
    ? Object.fromEntries((await db.select({ id: staff.id, fullName: staff.fullName, code: staff.code, phone: staff.phone, email: staff.email, status: staff.status }).from(staff).where(inArray(staff.id, allStaffIds))).map(s => [s.id, s]))
    : {};

  const allShiftIds = Array.from(new Set(result.flatMap(c => c.shiftTemplateIds || [])));
  const shiftMap = allShiftIds.length > 0
    ? Object.fromEntries((await db.select({ id: shiftTemplates.id, name: shiftTemplates.name, startTime: shiftTemplates.startTime, endTime: shiftTemplates.endTime, workUnits: shiftTemplates.workUnits, type: shiftTemplates.type, lunchBreakMinutes: shiftTemplates.lunchBreakMinutes }).from(shiftTemplates).where(inArray(shiftTemplates.id, allShiftIds))).map(s => [s.id, s]))
    : {};

  const classIds = result.map(c => c.id);
  const countsMap = await batchGetClassCounts(classIds);

  return result.map((cls) => {
    const counts = countsMap.get(cls.id) ?? { waitingStudentsCount: 0, activeStudentsCount: 0, totalSessions: 0, completedSessions: 0 };
    const clsShiftTemplates = (cls.shiftTemplateIds || []).map((id: string) => shiftMap[id]).filter(Boolean);

    return {
      ...cls,
      managers: (cls.managerIds || []).map((id: string) => staffMap[id]).filter(Boolean),
      teachers: (cls.teacherIds || []).map((id: string) => staffMap[id]).filter(Boolean),
      manager: staffMap[(cls.managerIds || [])[0]] || null,
      teacher: staffMap[(cls.teacherIds || [])[0]] || null,
      shiftTemplates: clsShiftTemplates,
      shiftTemplate: clsShiftTemplates[0] || null,
      ...counts,
    };
  });
}

// ---------------------------------------------------------------------------
// getClassesList
// ---------------------------------------------------------------------------
export async function getClassesList(
  locationId?: string,
  allowedLocationIds?: string[] | null,
  viewScope?: ClassViewScope,
): Promise<any[]> {
  const whereFilters = [];
  if (locationId && locationId !== "all") {
    if (allowedLocationIds !== null && allowedLocationIds !== undefined && !allowedLocationIds.includes(locationId)) {
      return [];
    }
    whereFilters.push(eq(classes.locationId, locationId));
  } else if (allowedLocationIds !== null && allowedLocationIds !== undefined && allowedLocationIds.length > 0) {
    whereFilters.push(inArray(classes.locationId, allowedLocationIds));
  } else if (allowedLocationIds !== null && allowedLocationIds !== undefined && allowedLocationIds.length === 0) {
    return [];
  }
  if (viewScope) whereFilters.push(buildClassVisibilityCondition(viewScope));

  const result = await db.query.classes.findMany({
    where: whereFilters.length > 0 ? and(...whereFilters) : undefined,
    columns: {
      id: true, classCode: true, name: true, status: true, weekdays: true,
      startDate: true, endDate: true, locationId: true, managerIds: true, teacherIds: true,
      shiftTemplateIds: true, scheduleGenerated: true,
    },
    with: {
      location: { columns: { name: true } },
    },
    orderBy: (table, { desc }) => [desc(table.createdAt)],
  });

  const allStaffIds = Array.from(new Set(result.flatMap(c => [...(c.managerIds || []), ...(c.teacherIds || [])])));
  const staffMap = allStaffIds.length > 0
    ? Object.fromEntries((await db.select({ id: staff.id, fullName: staff.fullName }).from(staff).where(inArray(staff.id, allStaffIds))).map(s => [s.id, s]))
    : {};

  const allShiftIds = Array.from(new Set(result.flatMap(c => c.shiftTemplateIds || [])));
  const shiftMap = allShiftIds.length > 0
    ? Object.fromEntries((await db.select({ id: shiftTemplates.id, name: shiftTemplates.name }).from(shiftTemplates).where(inArray(shiftTemplates.id, allShiftIds))).map(s => [s.id, s]))
    : {};

  const classIds = result.map(c => c.id);
  const countsMap = await batchGetClassCounts(classIds);

  return result.map((cls) => {
    const counts = countsMap.get(cls.id) ?? { waitingStudentsCount: 0, activeStudentsCount: 0, totalSessions: 0, completedSessions: 0 };
    const clsShiftTemplates = (cls.shiftTemplateIds || []).map((id: string) => shiftMap[id]).filter(Boolean);

    return {
      ...cls,
      managers: (cls.managerIds || []).map((id: string) => staffMap[id]).filter(Boolean),
      teachers: (cls.teacherIds || []).map((id: string) => staffMap[id]).filter(Boolean),
      manager: staffMap[(cls.managerIds || [])[0]] || null,
      teacher: staffMap[(cls.teacherIds || [])[0]] || null,
      shiftTemplates: clsShiftTemplates,
      shiftTemplate: clsShiftTemplates[0] || null,
      ...counts,
    };
  });
}

// ---------------------------------------------------------------------------
// getClassesListPaginated
// ---------------------------------------------------------------------------
export async function getClassesListPaginated(params: {
  locationId?: string;
  allowedLocationIds?: string[] | null;
  viewScope?: ClassViewScope;
  search?: string;
  status?: string;
  page: number;
  pageSize: number;
}): Promise<{ data: any[]; total: number; page: number; pageSize: number }> {
  const ALLOWED_SIZES = [20, 30, 50, 100];
  const page = Math.max(1, params.page);
  const pageSize = ALLOWED_SIZES.includes(params.pageSize) ? params.pageSize : 20;
  const offset = (page - 1) * pageSize;

  const whereFilters: any[] = [];

  if (params.locationId && params.locationId !== "all") {
    if (params.allowedLocationIds !== null && params.allowedLocationIds !== undefined && !params.allowedLocationIds.includes(params.locationId)) {
      return { data: [], total: 0, page, pageSize };
    }
    whereFilters.push(eq(classes.locationId, params.locationId));
  } else if (params.allowedLocationIds !== null && params.allowedLocationIds !== undefined && params.allowedLocationIds.length > 0) {
    whereFilters.push(inArray(classes.locationId, params.allowedLocationIds));
  } else if (params.allowedLocationIds !== null && params.allowedLocationIds !== undefined && params.allowedLocationIds.length === 0) {
    return { data: [], total: 0, page, pageSize };
  }
  if (params.viewScope) whereFilters.push(buildClassVisibilityCondition(params.viewScope));

  const today = new Date().toISOString().split("T")[0];
  if (params.status && params.status !== "all") {
    if (params.status === "recruiting") {
      whereFilters.push(sql`${classes.startDate} > ${today}::date`);
    } else if (params.status === "active") {
      whereFilters.push(sql`${classes.startDate} <= ${today}::date AND ${classes.endDate} >= ${today}::date`);
    } else if (params.status === "closed") {
      whereFilters.push(sql`${classes.endDate} < ${today}::date`);
    }
  }

  if (params.search && params.search.trim()) {
    const searchLower = `%${params.search.trim().toLowerCase()}%`;
    whereFilters.push(sql`(
      LOWER(${classes.name}) LIKE ${searchLower}
      OR LOWER(${classes.classCode}) LIKE ${searchLower}
      OR EXISTS (
        SELECT 1 FROM staff sf WHERE sf.id = ANY(${classes.teacherIds}) AND LOWER(sf.full_name) LIKE ${searchLower}
      )
    )`);
  }

  const whereClause = whereFilters.length > 0 ? and(...whereFilters) : undefined;

  const [countResult] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(classes)
    .where(whereClause);
  const total = countResult?.count ?? 0;

  const searchStr = params.search?.trim() ?? "";
  const result = await db.query.classes.findMany({
    where: whereClause,
    columns: {
      id: true, classCode: true, name: true, status: true, weekdays: true,
      startDate: true, endDate: true, locationId: true, managerIds: true, teacherIds: true,
      shiftTemplateIds: true, scheduleGenerated: true, classType: true,
    },
    with: {
      location: { columns: { name: true } },
    },
    orderBy: searchStr
      ? (table) => [
          sql`CASE
            WHEN LOWER(${table.name}) = LOWER(${searchStr}) OR LOWER(${table.classCode}) = LOWER(${searchStr}) THEN 0
            WHEN LOWER(${table.name}) LIKE LOWER(${searchStr + "%"}) OR LOWER(${table.classCode}) LIKE LOWER(${searchStr + "%"}) THEN 1
            ELSE 2
          END`,
          asc(table.name),
        ]
      : (table, { desc }) => [desc(table.createdAt)],
    limit: pageSize,
    offset,
  });

  const classIds = result.map(c => c.id);
  const scheduledTeacherIdsByClass = new Map<string, Set<string>>();
  if (classIds.length > 0) {
    const sessionTeacherRows = await db
      .select({ classId: classSessions.classId, teacherIds: classSessions.teacherIds })
      .from(classSessions)
      .where(and(
        inArray(classSessions.classId, classIds),
        sql`${classSessions.status} != 'cancelled'`,
      ));
    for (const row of sessionTeacherRows) {
      const teacherIds = row.teacherIds || [];
      if (teacherIds.length === 0) continue;
      let ids = scheduledTeacherIdsByClass.get(row.classId);
      if (!ids) {
        ids = new Set<string>();
        scheduledTeacherIdsByClass.set(row.classId, ids);
      }
      teacherIds.forEach((teacherId) => ids!.add(teacherId));
    }
  }

  const scheduledTeacherIds = Array.from(scheduledTeacherIdsByClass.values()).flatMap((ids) => [...ids]);
  const allStaffIds = Array.from(new Set([
    ...result.flatMap(c => [...(c.managerIds || []), ...(c.teacherIds || [])]),
    ...scheduledTeacherIds,
  ]));
  const staffMap = allStaffIds.length > 0
    ? Object.fromEntries((await db.select({ id: staff.id, fullName: staff.fullName }).from(staff).where(inArray(staff.id, allStaffIds))).map(s => [s.id, s]))
    : {};

  const allShiftIds = Array.from(new Set(result.flatMap(c => c.shiftTemplateIds || [])));
  const shiftMap = allShiftIds.length > 0
    ? Object.fromEntries((await db.select({ id: shiftTemplates.id, name: shiftTemplates.name }).from(shiftTemplates).where(inArray(shiftTemplates.id, allShiftIds))).map(s => [s.id, s]))
    : {};

  const countsMap = await batchGetClassCounts(classIds);

  const data = result.map((cls) => {
    const counts = countsMap.get(cls.id) ?? { waitingStudentsCount: 0, activeStudentsCount: 0, totalSessions: 0, completedSessions: 0 };
    const clsShiftTemplates = (cls.shiftTemplateIds || []).map((id: string) => shiftMap[id]).filter(Boolean);
    const scheduledTeacherIds = [...(scheduledTeacherIdsByClass.get(cls.id) || [])];
    return {
      ...cls,
      managers: (cls.managerIds || []).map((id: string) => staffMap[id]).filter(Boolean),
      teachers: (cls.teacherIds || []).map((id: string) => staffMap[id]).filter(Boolean),
      scheduleTeachers: scheduledTeacherIds.map((id) => staffMap[id]).filter(Boolean),
      manager: staffMap[(cls.managerIds || [])[0]] || null,
      teacher: staffMap[(cls.teacherIds || [])[0]] || null,
      shiftTemplates: clsShiftTemplates,
      shiftTemplate: clsShiftTemplates[0] || null,
      ...counts,
    };
  });

  return { data, total, page, pageSize };
}

// ---------------------------------------------------------------------------
// getClassesMinimal
// ---------------------------------------------------------------------------
export async function getClassesMinimal(
  locationId?: string,
  allowedLocationIds?: string[] | null,
  viewScope?: ClassViewScope,
): Promise<{ id: string; name: string; classCode: string; locationId: string }[]> {
  const conditions: any[] = [];
  if (locationId && locationId !== "all") {
    if (allowedLocationIds !== null && allowedLocationIds !== undefined && !allowedLocationIds.includes(locationId)) {
      return [];
    }
    conditions.push(eq(classes.locationId, locationId));
  } else if (allowedLocationIds !== null && allowedLocationIds !== undefined && allowedLocationIds.length > 0) {
    conditions.push(inArray(classes.locationId, allowedLocationIds));
  } else if (allowedLocationIds !== null && allowedLocationIds !== undefined && allowedLocationIds.length === 0) {
    return [];
  }
  if (viewScope) conditions.push(buildClassVisibilityCondition(viewScope));
  return await db
    .select({ id: classes.id, name: classes.name, classCode: classes.classCode, locationId: classes.locationId })
    .from(classes)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(classes.classCode);
}

// ---------------------------------------------------------------------------
// getMakeupClassEligibility
// ---------------------------------------------------------------------------
// Returns the best number of selected students that can share one future
// session in each candidate class. This is intentionally calculated against
// the same conflict rules used by the makeup dialog and the makeup mutation.
export async function getMakeupClassEligibility(params: {
  classIds: string[];
  studentIds: string[];
  excludeClassIds?: string[];
  allowedLocationIds?: string[] | null;
}): Promise<Array<{ classId: string; eligibleStudentCount: number; totalStudentCount: number }>> {
  const uniqueClassIds = [...new Set(params.classIds.filter(Boolean))];
  const uniqueStudentIds = [...new Set(params.studentIds.filter(Boolean))];
  if (uniqueClassIds.length === 0 || uniqueStudentIds.length === 0) return [];

  const conditions: any[] = [inArray(classes.id, uniqueClassIds)];
  const excluded = new Set(params.excludeClassIds ?? []);
  if (excluded.size > 0) {
    conditions.push(sql`${classes.id} NOT IN (${sql.join([...excluded].map((id) => sql`${id}::uuid`), sql`, `)})`);
  }
  if (params.allowedLocationIds !== null && params.allowedLocationIds !== undefined) {
    if (params.allowedLocationIds.length === 0) return [];
    conditions.push(inArray(classes.locationId, params.allowedLocationIds));
  }

  const candidateRows = await db
    .select({ id: classes.id })
    .from(classes)
    .where(and(...conditions));
  const candidateIds = candidateRows.map((row) => row.id);
  if (candidateIds.length === 0) return [];

  const [sessionRows, conflictRows] = await Promise.all([
    db
      .select({
        id: classSessions.id,
        classId: classSessions.classId,
        sessionDate: classSessions.sessionDate,
        status: classSessions.status,
      })
      .from(classSessions)
      .where(inArray(classSessions.classId, candidateIds)),
    db
      .select({
        studentId: studentSessions.studentId,
        classId: studentSessions.classId,
        classSessionId: studentSessions.classSessionId,
        sessionDate: classSessions.sessionDate,
        status: studentSessions.status,
        attendanceStatus: studentSessions.attendanceStatus,
      })
      .from(studentSessions)
      .innerJoin(classSessions, eq(studentSessions.classSessionId, classSessions.id))
      .where(and(
        inArray(studentSessions.classId, candidateIds),
        inArray(studentSessions.studentId, uniqueStudentIds),
      )),
  ]);

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const sessionsByClass = new Map<string, typeof sessionRows>();
  for (const session of sessionRows) {
    if (session.status === "cancelled" || new Date(session.sessionDate) < today) continue;
    const list = sessionsByClass.get(session.classId) ?? [];
    list.push(session);
    sessionsByClass.set(session.classId, list);
  }

  const conflictsByStudent = new Map<string, typeof conflictRows>();
  for (const conflict of conflictRows) {
    if (conflict.status === "cancelled" || conflict.attendanceStatus === "cancelled") continue;
    const list = conflictsByStudent.get(conflict.studentId) ?? [];
    list.push(conflict);
    conflictsByStudent.set(conflict.studentId, list);
  }

  return candidateIds.map((classId) => {
    const classSessionsForMakeup = sessionsByClass.get(classId) ?? [];
    let bestCount = 0;

    for (const targetSession of classSessionsForMakeup) {
      const targetDate = new Date(targetSession.sessionDate).toDateString();
      const count = uniqueStudentIds.filter((studentId) => {
        const conflicts = conflictsByStudent.get(studentId) ?? [];
        return !conflicts.some((conflict) =>
          conflict.classId === classId &&
          (conflict.classSessionId === targetSession.id ||
            new Date(conflict.sessionDate).toDateString() === targetDate)
        );
      }).length;
      bestCount = Math.max(bestCount, count);
      if (bestCount === uniqueStudentIds.length) break;
    }

    return {
      classId,
      eligibleStudentCount: bestCount,
      totalStudentCount: uniqueStudentIds.length,
    };
  });
}

// Returns valid start-session options for a selected makeup start date. A
// candidate is valid only when every selected student can attend the start
// session and then all of that student's required consecutive sessions.
export async function getMakeupStartOptions(params: {
  classIds: string[];
  studentNeeds: Array<{ studentId: string; count: number }>;
  startDate: string;
  excludeClassIds?: string[];
  allowedLocationIds?: string[] | null;
}): Promise<any[]> {
  const uniqueClassIds = [...new Set(params.classIds.filter(Boolean))];
  const needsByStudent = new Map<string, number>();
  for (const need of params.studentNeeds) {
    if (!need.studentId) continue;
    const count = Math.max(0, Math.floor(Number(need.count) || 0));
    if (count > 0) needsByStudent.set(need.studentId, Math.max(needsByStudent.get(need.studentId) ?? 0, count));
  }
  const uniqueStudentIds = [...needsByStudent.keys()];
  const startDate = String(params.startDate || "").slice(0, 10);
  if (
    uniqueClassIds.length === 0 ||
    uniqueStudentIds.length === 0 ||
    !/^\d{4}-\d{2}-\d{2}$/.test(startDate)
  ) return [];

  const conditions: any[] = [inArray(classes.id, uniqueClassIds)];
  const excluded = new Set(params.excludeClassIds ?? []);
  if (excluded.size > 0) {
    conditions.push(sql`${classes.id} NOT IN (${sql.join([...excluded].map((id) => sql`${id}::uuid`), sql`, `)})`);
  }
  if (params.allowedLocationIds !== null && params.allowedLocationIds !== undefined) {
    if (params.allowedLocationIds.length === 0) return [];
    conditions.push(inArray(classes.locationId, params.allowedLocationIds));
  }

  const candidateRows = await db
    .select({ id: classes.id, name: classes.name, classCode: classes.classCode })
    .from(classes)
    .where(and(...conditions));
  if (candidateRows.length === 0) return [];

  const candidateIds = candidateRows.map((row) => row.id);
  const classInfo = new Map(candidateRows.map((row) => [row.id, row]));
  const [sessionRows, conflictRows] = await Promise.all([
    db
      .select({
        id: classSessions.id,
        classId: classSessions.classId,
        sessionDate: classSessions.sessionDate,
        sessionIndex: classSessions.sessionIndex,
        weekday: classSessions.weekday,
        status: classSessions.status,
        shiftTemplateId: classSessions.shiftTemplateId,
        startTime: shiftTemplates.startTime,
        endTime: shiftTemplates.endTime,
      })
      .from(classSessions)
      .leftJoin(shiftTemplates, eq(classSessions.shiftTemplateId, shiftTemplates.id))
      .where(inArray(classSessions.classId, candidateIds)),
    db
      .select({
        studentId: studentSessions.studentId,
        classId: studentSessions.classId,
        classSessionId: studentSessions.classSessionId,
        sessionDate: classSessions.sessionDate,
        status: studentSessions.status,
        attendanceStatus: studentSessions.attendanceStatus,
      })
      .from(studentSessions)
      .innerJoin(classSessions, eq(studentSessions.classSessionId, classSessions.id))
      .where(and(
        inArray(studentSessions.classId, candidateIds),
        inArray(studentSessions.studentId, uniqueStudentIds),
      )),
  ]);

  const sessionsByClass = new Map<string, typeof sessionRows>();
  for (const session of sessionRows) {
    const sessionDate = String(session.sessionDate).slice(0, 10);
    if (session.status === "cancelled" || sessionDate < startDate) continue;
    const list = sessionsByClass.get(session.classId) ?? [];
    list.push(session);
    sessionsByClass.set(session.classId, list);
  }

  const conflictsByStudent = new Map<string, typeof conflictRows>();
  for (const conflict of conflictRows) {
    if (conflict.status === "cancelled" || conflict.attendanceStatus === "cancelled") continue;
    const list = conflictsByStudent.get(conflict.studentId) ?? [];
    list.push(conflict);
    conflictsByStudent.set(conflict.studentId, list);
  }

  const isAvailable = (studentId: string, classId: string, session: typeof sessionRows[number]) => {
    const targetDate = String(session.sessionDate).slice(0, 10);
    return !(conflictsByStudent.get(studentId) ?? []).some((conflict) =>
      conflict.classId === classId &&
      (conflict.classSessionId === session.id ||
        String(conflict.sessionDate).slice(0, 10) === targetDate)
    );
  };

  const options: any[] = [];
  for (const classId of candidateIds) {
    const classSessionsForMakeup = (sessionsByClass.get(classId) ?? []).sort((a, b) => {
      const aIndex = a.sessionIndex ?? Number.MAX_SAFE_INTEGER;
      const bIndex = b.sessionIndex ?? Number.MAX_SAFE_INTEGER;
      return aIndex - bIndex ||
        String(a.sessionDate).localeCompare(String(b.sessionDate)) ||
        String(a.id).localeCompare(String(b.id));
    });
    const classStartSessions = classSessionsForMakeup.filter(
      (session) => String(session.sessionDate).slice(0, 10) === startDate
    );

    for (const startSession of classStartSessions) {
      const startIndex = classSessionsForMakeup.findIndex((session) => session.id === startSession.id);
      const plans: any[] = [];
      let valid = true;

      for (const [studentId, requiredCount] of needsByStudent) {
        const plannedSessions = classSessionsForMakeup.slice(startIndex, startIndex + requiredCount);
        if (
          plannedSessions.length !== requiredCount ||
          plannedSessions.some((session) => !isAvailable(studentId, classId, session))
        ) {
          valid = false;
          break;
        }
        plans.push({
          studentId,
          requiredCount,
          sessionIds: plannedSessions.map((session) => session.id),
          sessions: plannedSessions.map((session) => ({
            id: session.id,
            sessionIndex: session.sessionIndex,
            sessionDate: session.sessionDate,
            weekday: session.weekday,
            startTime: session.startTime,
            endTime: session.endTime,
          })),
        });
      }

      if (valid) {
        const info = classInfo.get(classId);
        options.push({
          classId,
          className: info?.name ?? "",
          classCode: info?.classCode ?? "",
          startSessionId: startSession.id,
          startSession: {
            id: startSession.id,
            sessionIndex: startSession.sessionIndex,
            sessionDate: startSession.sessionDate,
            weekday: startSession.weekday,
            startTime: startSession.startTime,
            endTime: startSession.endTime,
          },
          plans,
        });
      }
    }
  }

  return options.sort((a, b) =>
    String(a.className).localeCompare(String(b.className)) ||
    String(a.startSession?.startTime ?? "").localeCompare(String(b.startSession?.startTime ?? ""))
  );
}

// ---------------------------------------------------------------------------
// getClass
// ---------------------------------------------------------------------------
export async function getClass(id: string): Promise<any> {
  const cls = await db.query.classes.findFirst({
    where: eq(classes.id, id),
    with: {
      location: { columns: { name: true } },
    },
  });

  if (!cls) return undefined;

  const allStaffIds = Array.from(new Set([...(cls.managerIds || []), ...(cls.teacherIds || [])]));
  const staffMap = allStaffIds.length > 0
    ? Object.fromEntries(
        (await db.select({ id: staff.id, fullName: staff.fullName })
          .from(staff).where(inArray(staff.id, allStaffIds))).map(s => [s.id, s])
      )
    : {};

  const clsShiftIds = cls.shiftTemplateIds || [];
  const clsShiftObjects = clsShiftIds.length > 0
    ? await db.select({
        id: shiftTemplates.id,
        name: shiftTemplates.name,
        startTime: shiftTemplates.startTime,
        endTime: shiftTemplates.endTime,
      }).from(shiftTemplates).where(inArray(shiftTemplates.id, clsShiftIds))
    : [];

  const countsMap = await batchGetClassCounts([cls.id]);
  const counts = countsMap.get(cls.id) ?? { waitingStudentsCount: 0, activeStudentsCount: 0, totalSessions: 0, completedSessions: 0 };

  // Compute actual start/end from class_sessions (not the stale stored value)
  const sessionRange = await db
    .select({
      actualStart: sql<string>`MIN(${classSessions.sessionDate})`,
      actualEnd: sql<string>`MAX(${classSessions.sessionDate})`,
    })
    .from(classSessions)
    .where(and(eq(classSessions.classId, cls.id), sql`${classSessions.status} != 'cancelled'`));

  const actualStart = sessionRange[0]?.actualStart ?? cls.startDate;
  const actualEnd = sessionRange[0]?.actualEnd ?? cls.endDate;

  return {
    ...cls,
    startDate: actualStart,
    endDate: actualEnd,
    managers: (cls.managerIds || []).map((sid: string) => staffMap[sid]).filter(Boolean),
    teachers: (cls.teacherIds || []).map((sid: string) => staffMap[sid]).filter(Boolean),
    shiftTemplates: clsShiftObjects,
    ...counts,
  };
}

// ---------------------------------------------------------------------------
// getClassAssignInfo
// ---------------------------------------------------------------------------
export async function getClassAssignInfo(id: string): Promise<any> {
  const cls = await db.select({
    id: classes.id,
    classCode: classes.classCode,
    name: classes.name,
    maxStudents: classes.maxStudents,
    weekdays: classes.weekdays,
    startDate: classes.startDate,
    endDate: classes.endDate,
    teacherIds: classes.teacherIds,
    shiftTemplateIds: classes.shiftTemplateIds,
    courseId: classes.courseId,
  }).from(classes).where(eq(classes.id, id)).limit(1);

  if (!cls[0]) return null;
  const c = cls[0];

  const [waitingCount, activeCount] = await Promise.all([
    db.$count(studentClasses, and(eq(studentClasses.classId, id), eq(studentClasses.status, "waiting"))),
    db.$count(studentClasses, and(eq(studentClasses.classId, id), eq(studentClasses.status, "active"))),
  ]);

  const teacherId = (c.teacherIds || [])[0];
  const shiftId = (c.shiftTemplateIds || [])[0];

  const [teacherRow, shiftRow, feePackagesRow, enrolledRows] = await Promise.all([
    teacherId
      ? db.select({ fullName: staff.fullName }).from(staff).where(eq(staff.id, teacherId)).limit(1)
      : Promise.resolve([]),
    shiftId
      ? db.select({ startTime: shiftTemplates.startTime, name: shiftTemplates.name }).from(shiftTemplates).where(eq(shiftTemplates.id, shiftId)).limit(1)
      : Promise.resolve([]),
    c.courseId
      ? db.select({
          id: courseFeePackages.id,
          name: courseFeePackages.name,
          type: courseFeePackages.type,
          fee: courseFeePackages.fee,
          totalAmount: courseFeePackages.totalAmount,
          sessions: courseFeePackages.sessions,
        }).from(courseFeePackages).where(eq(courseFeePackages.courseId, c.courseId))
      : Promise.resolve([]),
    db.select({
      studentId: studentClasses.studentId,
      status: studentClasses.status,
      fullName: students.fullName,
    })
    .from(studentClasses)
    .innerJoin(students, eq(studentClasses.studentId, students.id))
    .where(and(eq(studentClasses.classId, id), inArray(studentClasses.status, ["waiting", "active"]))),
  ]);

  return {
    id: c.id,
    classCode: c.classCode,
    name: c.name,
    maxStudents: c.maxStudents,
    weekdays: c.weekdays,
    startDate: c.startDate,
    endDate: c.endDate,
    teacher: teacherRow[0] || null,
    shiftTemplate: shiftRow[0] || null,
    waitingStudentsCount: waitingCount,
    activeStudentsCount: activeCount,
    course: { feePackages: feePackagesRow },
    enrolledStudents: enrolledRows.map(r => ({
      studentId: r.studentId,
      fullName: r.fullName,
      status: r.status,
    })),
  };
}

async function sortClassSessionRowsByDateAndTime<T extends {
  sessionDate: string | Date;
  shiftTemplateId?: string | null;
}>(tx: any, sessions: T[]): Promise<T[]> {
  if (sessions.length < 2) return sessions;

  const shiftIds = Array.from(new Set(
    sessions.map(session => session.shiftTemplateId).filter((id): id is string => !!id),
  ));
  const shiftRows = shiftIds.length > 0
    ? await tx.select({
        id: shiftTemplates.id,
        startTime: shiftTemplates.startTime,
      }).from(shiftTemplates).where(inArray(shiftTemplates.id, shiftIds))
    : [];
  const startTimeByShiftId = new Map<string, string>();
  for (const shift of shiftRows) {
    startTimeByShiftId.set(shift.id, String(shift.startTime ?? "99:99:99"));
  }

  return sessions
    .map((session, originalOrder) => ({ session, originalOrder }))
    .sort((a, b) =>
      String(a.session.sessionDate).slice(0, 10).localeCompare(String(b.session.sessionDate).slice(0, 10)) ||
      (startTimeByShiftId.get(a.session.shiftTemplateId ?? "") ?? "99:99:99")
        .localeCompare(startTimeByShiftId.get(b.session.shiftTemplateId ?? "") ?? "99:99:99") ||
      a.originalOrder - b.originalOrder
    )
    .map(({ session }) => session);
}

// ---------------------------------------------------------------------------
// createClass
// ---------------------------------------------------------------------------
export async function applyCourseProgramContentsToSessions(options: {
  programId: string;
  sessions: { id: string; sessionIndex: number | null }[];
  classCode: string;
  replaceSessionContents?: boolean;
  applyScoreSheets?: boolean;
}): Promise<void> {
  const { getCourseProgramContents } = await import("./course.storage");
  const { createSessionContent, deleteSessionContent, getSessionContents } = await import("./session-content.storage");
  const programContents = await getCourseProgramContents(options.programId);
  const sessionAssignments: {
    session: { id: string; sessionIndex: number | null };
    programSessionNumber: number;
    scoreSheetAssignment: typeof programContents[number] | undefined;
  }[] = [];

  for (let index = 0; index < options.sessions.length; index += 1) {
    const session = options.sessions[index];
    const programSessionNumber = index + 1;
    const contentsForSession = programContents.filter((content) =>
      Math.round(Number(content.sessionNumber)) === programSessionNumber
    );
    const existingContents = await getSessionContents(session.id);
    const shouldApplyContents = options.replaceSessionContents || existingContents.length === 0;

    if (options.replaceSessionContents) {
      for (const content of existingContents) {
        await deleteSessionContent(content.id);
      }
    }

    if (shouldApplyContents) {
      let displayOrder = 0;
      for (const content of contentsForSession) {
        if (content.scoreSheetId || content.scoreSheetAssessmentId || content.scoreSheetTemplateId) continue;
        await createSessionContent({
          classSessionId: session.id,
          contentType: content.type || "curriculum",
          title: content.title,
          description: content.content || null,
          resourceUrl: content.examId || content.id,
          displayOrder: displayOrder++,
        });
      }
    }

    sessionAssignments.push({
      session,
      programSessionNumber,
      scoreSheetAssignment: contentsForSession.find((content) =>
        content.scoreSheetId || content.scoreSheetAssessmentId || content.scoreSheetTemplateId
      ),
    });
  }

  if (!options.applyScoreSheets) return;

  const templateGroups = new Map<string, typeof sessionAssignments>();
  for (const assignment of sessionAssignments) {
    const content = assignment.scoreSheetAssignment;
    if (!content) continue;
    if (content.scoreSheetTemplateId) {
      const group = templateGroups.get(content.scoreSheetTemplateId) ?? [];
      group.push(assignment);
      templateGroups.set(content.scoreSheetTemplateId, group);
      continue;
    }

    await db.update(classSessions).set({
      scoreSheetId: content.scoreSheetId ?? null,
      scoreSheetAssessmentId: content.scoreSheetAssessmentId ?? null,
      updatedAt: new Date(),
    }).where(eq(classSessions.id, assignment.session.id));
  }

  if (templateGroups.size === 0) return;
  const { createScoreSheetAssessmentForTemplate } = await import("../lib/score-sheet-assignment");
  for (const [templateId, assignments] of templateGroups) {
    const sessionIds = assignments.map((assignment) => assignment.session.id);
    const currentSessionRows = await db.select({
      id: classSessions.id,
      scoreSheetAssessmentId: classSessions.scoreSheetAssessmentId,
    }).from(classSessions).where(inArray(classSessions.id, sessionIds));
    const currentAssessmentId = currentSessionRows[0]?.scoreSheetAssessmentId ?? null;
    const reuseAssessmentId = currentAssessmentId
      && currentSessionRows.length === assignments.length
      && currentSessionRows.every((session) => session.scoreSheetAssessmentId === currentAssessmentId)
      ? currentAssessmentId
      : null;
    const sessionIndexes = assignments
      .map((assignment) => assignment.session.sessionIndex ?? assignment.programSessionNumber)
      .sort((a, b) => a - b);
    const assessment = await createScoreSheetAssessmentForTemplate({
      templateId,
      reuseAssessmentId,
      classCode: options.classCode,
      fromSessionIndex: sessionIndexes[0],
      toSessionIndex: sessionIndexes[sessionIndexes.length - 1],
    });
    await Promise.all(assignments.map((assignment) =>
      db.update(classSessions).set({
        scoreSheetId: null,
        scoreSheetAssessmentId: assessment.id,
        updatedAt: new Date(),
      }).where(eq(classSessions.id, assignment.session.id))
    ));
  }
}

export async function createClass(data: any): Promise<Class> {
  const newClass = await db.transaction(async (tx) => {
    const scheduleConfig = data.schedule_config || [];
    const teachersConfig = data.teachers_config || [];
    const shiftIds: string[] = Array.from(new Set<string>(
      scheduleConfig.flatMap((day: any) => (day.shifts || [])
        .map((shift: any): string => String(shift.shift_template_id || shift.shiftTemplateId || ""))
        .filter((shiftId: string) => shiftId.length > 0)),
    ));
    const shiftRows = shiftIds.length > 0
      ? await tx.select({
          id: shiftTemplates.id,
          startTime: shiftTemplates.startTime,
          endTime: shiftTemplates.endTime,
        }).from(shiftTemplates).where(inArray(shiftTemplates.id, shiftIds))
      : [];
    const shiftTimeMap = new Map(shiftRows.map((shift) => [shift.id, shift]));
    if (data.requireTeacherCoverage === true && data.classType !== "free") {
      const coverageIssues = validateTeacherTimeCoverage(scheduleConfig, teachersConfig, shiftTimeMap);
      if (coverageIssues.length > 0) throw new Error(coverageIssues[0].message);
    }
    const skipHolidays: boolean = data.skipHolidays === true;
    const endType: string = data.endType || "date";
    const sessionCount: number = endType === "sessions" ? Number(data.sessionCount) : 0;

    // Load holidays if needed
    let holidays: { startDate: string; endDate: string }[] = [];
    if (skipHolidays) {
      holidays = await db.select({ startDate: publicHolidays.startDate, endDate: publicHolidays.endDate }).from(publicHolidays);
    }
    const inHoliday = (dateStr: string) => skipHolidays && holidays.some(h => dateStr >= h.startDate && dateStr <= h.endDate);

    // Generate sessions first to determine endDate when endType = "sessions"
    const start = new Date(data.startDate);
    const sessions: any[] = [];

    // Helper: build sessions for one calendar day (skips holidays automatically)
    const buildDay = (d: Date) => {
      const dbWeekday = d.getDay();
      const dateStr = new Date(d).toISOString().split("T")[0];
      if (inHoliday(dateStr)) return;
      const dayConfig = scheduleConfig.find((c: any) => Number(c.weekday) === dbWeekday);
      if (!dayConfig?.shifts) return;
       for (let shiftIndex = 0; shiftIndex < dayConfig.shifts.length; shiftIndex += 1) {
         const shift = dayConfig.shifts[shiftIndex];
         const shiftKey = `${dbWeekday}_shift${shiftIndex}`;
        const assignedTeacherIds: string[] = [];
        if (teachersConfig && Array.isArray(teachersConfig)) {
          for (const tConfig of teachersConfig) {
            if (!tConfig.teacher_id) continue;
            if (tConfig.mode === "all") assignedTeacherIds.push(tConfig.teacher_id);
            else if (tConfig.mode === "specific" && (tConfig.shift_keys?.includes(shiftKey) || tConfig.shiftKeys?.includes(shiftKey))) assignedTeacherIds.push(tConfig.teacher_id);
          }
        }
        if (shift.shift_template_id || shift.shiftTemplateId) {
           const shiftTemplateId = shift.shift_template_id || shift.shiftTemplateId;
           const shiftTimes = shiftTimeMap.get(shiftTemplateId);
          sessions.push({
            classId: "", // will be replaced after insert
            sessionDate: dateStr,
            weekday: dbWeekday,
             shiftTemplateId,
            roomId: shift.room_id || shift.roomId || "00000000-0000-0000-0000-000000000000",
            teacherIds: assignedTeacherIds.length > 0 ? assignedTeacherIds : null,
             scheduleKey: shiftKey,
             teacherTimeAssignments: buildTeacherTimeAssignments(
               teachersConfig,
               shiftKey,
               String(shiftTimes?.startTime || ""),
               String(shiftTimes?.endTime || ""),
             ),
            status: "scheduled",
          });
        }
      }
    };

    if (endType === "sessions") {
      // Loop until we hit the required session count (max 5 years safety)
      const maxDate = new Date(start);
      maxDate.setFullYear(maxDate.getFullYear() + 5);
      for (let d = new Date(start); d <= maxDate && sessions.length < sessionCount; d.setDate(d.getDate() + 1)) {
        buildDay(d);
        if (sessions.length > sessionCount) sessions.length = sessionCount;
      }
    } else {
      const end = new Date(data.endDate);
      if (skipHolidays) {
        // Compute target session count from the date range (without holiday skip) so we always fill the full count
        let targetCount = 0;
        for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
          const dbWeekday = d.getDay();
          const dayConfig = scheduleConfig.find((c: any) => Number(c.weekday) === dbWeekday);
          if (dayConfig?.shifts) {
            for (const shift of dayConfig.shifts) {
              if (shift.shift_template_id || shift.shiftTemplateId) targetCount++;
            }
          }
        }
        // Now generate targetCount sessions skipping holidays (endDate naturally pushed)
        const maxDate = new Date(start);
        maxDate.setFullYear(maxDate.getFullYear() + 5);
        for (let d = new Date(start); d <= maxDate && sessions.length < targetCount; d.setDate(d.getDate() + 1)) {
          buildDay(d);
          if (sessions.length > targetCount) sessions.length = targetCount;
        }
      } else {
        for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
          buildDay(d);
        }
      }
    }

    const orderedSessions = await sortClassSessionRowsByDateAndTime(tx, sessions);

    // Compute endDate: last session date when endType = "sessions", otherwise use data.endDate
    const computedEndDate = orderedSessions.length > 0 ? orderedSessions[orderedSessions.length - 1].sessionDate : (data.endDate || data.startDate);

    const [newClass] = await tx.insert(classes).values({
      classCode: data.classCode,
      name: data.name,
      locationId: data.locationId,
      createdBy: data.createdBy ?? null,
      programId: data.programId,
      courseId: data.courseId,
      managerIds: Array.isArray(data.managerIds) ? data.managerIds : (data.managerId ? [data.managerId] : []),
      maxStudents: data.maxStudents,
      description: data.description,
      status: "planning",
      startDate: data.startDate,
      endDate: computedEndDate,
      color: data.color || null,
      useFeePackageColor: data.useFeePackageColor === true,
      teacherIds: Array.isArray(data.teacherIds) ? data.teacherIds : (data.teacherId ? [data.teacherId] : null),
      shiftTemplateIds: data.schedule_config
        ? Array.from(new Set((data.schedule_config as any[]).flatMap((c: any) => (c.shifts || []).map((s: any) => s.shift_template_id || s.shiftTemplateId).filter(Boolean))))
        : (data.shiftTemplateId ? [data.shiftTemplateId] : null),
      feePackageId: data.feePackageId || null,
      scoreSheetId: data.scoreSheetId || null,
      weekdays: data.weekdays,
      scheduleConfig: data.schedule_config || null,
      teachersConfig: data.teachers_config || null,
      learningFormat: data.learningFormat || "offline",
      onlineLink: data.onlineLink || null,
      subjectId: data.subjectId || null,
      evaluationCriteriaIds: Array.isArray(data.evaluationCriteriaIds) && data.evaluationCriteriaIds.length > 0 ? data.evaluationCriteriaIds : null,
       classType: data.classType || "group",
       freeClassMode: data.classType === "free"
         ? (data.freeClassMode || (Array.isArray(data.teacherIds) && data.teacherIds.length > 0 ? "guided" : "self_practice"))
         : null,
    }).returning();

    if (orderedSessions.length > 0) {
      const sessionsWithIndex = orderedSessions.map((s, idx) => ({
        ...s,
        id: s.id || randomUUID(),
        classId: newClass.id,
        sessionIndex: idx + 1,
        subjectId: newClass.subjectId || null,
        evaluationCriteriaIds: newClass.evaluationCriteriaIds || null,
        programId: newClass.programId || null,
        scoreSheetId: newClass.scoreSheetId || null,
      }));
      const sessionRows = sessionsWithIndex.map((session: any) => {
        const { scheduleKey: _scheduleKey, teacherTimeAssignments: _teacherTimeAssignments, ...row } = session;
        return row;
      });
      await tx.insert(classSessions).values(sessionRows as any[]);
      const assignmentRows = sessionsWithIndex.flatMap((session: any) =>
        (session.teacherTimeAssignments || []).map((assignment: any) => ({
          classSessionId: session.id,
          teacherId: assignment.teacherId,
          scheduleKey: assignment.scheduleKey || session.scheduleKey,
          startTime: assignment.startTime,
          endTime: assignment.endTime,
        })),
      );
      if (assignmentRows.length > 0) {
        await tx.insert(classSessionTeacherAssignments).values(assignmentRows as any[]);
      }
      await tx.update(classes).set({ scheduleGenerated: true, updatedAt: new Date() }).where(eq(classes.id, newClass.id));
      const { recalculateClass } = await import("./session.storage");
      await recalculateClass(newClass.id, tx);
    }

    return newClass;
  });

  // Auto-apply program contents to sessions after transaction
  if (newClass.programId) {
    try {
      const createdSessions = await db
        .select({ id: classSessions.id, sessionIndex: classSessions.sessionIndex })
        .from(classSessions)
        .where(eq(classSessions.classId, newClass.id))
        .orderBy(asc(classSessions.sessionIndex));

      if (createdSessions.length > 0) {
        await applyCourseProgramContentsToSessions({
          programId: newClass.programId,
          sessions: createdSessions,
          classCode: newClass.classCode,
          applyScoreSheets: true,
        });
      }
    } catch (err) {
      console.error("Auto-apply program contents error:", err);
    }
  }

  return newClass;
}

export async function splitClassFromSession(data: {
  sourceClassId: string;
  classSessionId: string;
  classCode: string;
  name: string;
  createdBy: string;
}) {
  return db.transaction(async (tx) => {
    const [source] = await tx.select().from(classes).where(eq(classes.id, data.sourceClassId)).for("update");
    if (!source) throw new Error("Không tìm thấy lớp nguồn.");
    const duplicateCode = await tx.select({ id: classes.id }).from(classes).where(eq(classes.classCode, data.classCode)).limit(1);
    if (duplicateCode.length) throw new Error("Mã lớp này đã tồn tại.");

    const sessions = await tx.select({
      session: classSessions,
      startTime: shiftTemplates.startTime,
    }).from(classSessions)
      .leftJoin(shiftTemplates, eq(classSessions.shiftTemplateId, shiftTemplates.id))
      .where(eq(classSessions.classId, source.id))
      .orderBy(asc(classSessions.sessionDate), asc(shiftTemplates.startTime), asc(classSessions.sessionIndex), asc(classSessions.id));
    const startAt = sessions.findIndex((row) => row.session.id === data.classSessionId);
    if (startAt < 0) throw new Error("Buổi được chọn không thuộc lớp nguồn.");
    const suffix = sessions.slice(startAt).map((row) => row.session);
    const first = suffix[0];
    const today = getBusinessDateString();
    const currentTime = new Date().toLocaleTimeString("en-GB", {
      timeZone: "Asia/Bangkok",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    const selectedStartTime = String(sessions[startAt].startTime ?? "").slice(0, 5);
    if (
      first.status !== "scheduled"
      || first.sessionDate < today
      || (first.sessionDate === today && selectedStartTime && selectedStartTime <= currentTime)
      || suffix.some((session) => session.status === "completed")
    ) {
      throw new Error("Chỉ có thể tách từ buổi chưa diễn ra.");
    }
    const suffixIds = suffix.map((session) => session.id);
    const linkedRows = await tx.select().from(studentSessions).where(inArray(studentSessions.classSessionId, suffixIds));
    if (linkedRows.some((row) => row.attendanceStatus !== "pending" || ["attended", "absent"].includes(row.status))) {
      throw new Error("Không thể tách vì phần lịch được chọn đã có điểm danh.");
    }
    const [target] = await tx.insert(classes).values({
      classCode: data.classCode.trim(),
      name: data.name.trim(),
      locationId: source.locationId,
      createdBy: data.createdBy,
      programId: source.programId,
      courseId: source.courseId,
      managerIds: source.managerIds,
      teacherIds: source.teacherIds,
      shiftTemplateIds: source.shiftTemplateIds,
      feePackageId: source.feePackageId,
      useFeePackageColor: source.useFeePackageColor,
      weekdays: source.weekdays,
      scheduleConfig: source.scheduleConfig,
      teachersConfig: source.teachersConfig,
      startDate: first.sessionDate,
      endDate: suffix[suffix.length - 1].sessionDate,
      maxStudents: source.maxStudents,
      learningFormat: source.learningFormat,
      onlineLink: source.onlineLink,
      status: source.status,
      color: source.color,
      description: source.description,
      subjectId: source.subjectId,
      evaluationCriteriaIds: source.evaluationCriteriaIds,
      scoreSheetId: source.scoreSheetId,
      scheduleGenerated: true,
      classType: source.classType,
      freeClassMode: source.freeClassMode,
      cycleHistory: source.cycleHistory,
    }).returning();

    const affectedStudentClassIds = [...new Set(linkedRows.map((row) => row.studentClassId).filter((id): id is string => Boolean(id)))];
    const targetStudentClassIds: string[] = [];
    for (const studentClassId of affectedStudentClassIds) {
      const [enrollment] = await tx.select().from(studentClasses).where(eq(studentClasses.id, studentClassId)).for("update");
      if (!enrollment) continue;
      const prefixRows = await tx.select({ id: studentSessions.id }).from(studentSessions)
        .where(and(eq(studentSessions.studentClassId, studentClassId), sql`${studentSessions.classSessionId} NOT IN (${sql.join(suffixIds.map((id) => sql`${id}`), sql`, `)})`));
      let targetEnrollmentId = studentClassId;
      if (prefixRows.length > 0) {
        const [newEnrollment] = await tx.insert(studentClasses).values({
          studentId: enrollment.studentId,
          classId: target.id,
          status: enrollment.status === "active" ? "active" : enrollment.status,
          studentStatus: enrollment.studentStatus,
          scheduledWeekdays: enrollment.scheduledWeekdays,
          cycleHistory: enrollment.cycleHistory,
          createdBy: data.createdBy,
        }).returning({ id: studentClasses.id });
        targetEnrollmentId = newEnrollment.id;
        await tx.update(studentClasses).set({ status: "completed", endDate: first.sessionDate, updatedAt: new Date() })
          .where(eq(studentClasses.id, studentClassId));
      } else {
        await tx.update(studentClasses).set({ classId: target.id, updatedAt: new Date() })
          .where(eq(studentClasses.id, studentClassId));
      }
      await tx.update(studentSessions)
        .set({ classId: target.id, studentClassId: targetEnrollmentId, updatedAt: new Date() })
        .where(and(eq(studentSessions.studentClassId, studentClassId), inArray(studentSessions.classSessionId, suffixIds)));
      targetStudentClassIds.push(targetEnrollmentId);
    }

    await tx.update(studentSessions)
      .set({ classId: target.id, updatedAt: new Date() })
      .where(inArray(studentSessions.classSessionId, suffixIds));
    for (const [index, session] of suffix.entries()) {
      await tx.update(classSessions).set({
        classId: target.id,
        sessionIndex: index + 1,
        updatedAt: new Date(),
      }).where(eq(classSessions.id, session.id));
    }
    await tx.update(classGradeBooks)
      .set({ classId: target.id, updatedAt: new Date() })
      .where(and(eq(classGradeBooks.classId, source.id), inArray(classGradeBooks.sessionId, suffixIds)));
    const prefix = sessions.slice(0, startAt).map((row) => row.session);
    await tx.update(classes).set({
      startDate: prefix[0]?.sessionDate ?? null,
      endDate: prefix[prefix.length - 1]?.sessionDate ?? null,
      scheduleGenerated: prefix.length > 0,
      updatedAt: new Date(),
    }).where(eq(classes.id, source.id));
    const { recalculateStudentClass } = await import("./session.storage");
    await Promise.all([...new Set([...affectedStudentClassIds, ...targetStudentClassIds])]
      .map((id) => recalculateStudentClass(id, tx)));
    return { sourceClassId: source.id, sourceClassName: source.name, targetClass: target, movedSessions: suffix.length };
  });
}

// ---------------------------------------------------------------------------
// updateClass
// ---------------------------------------------------------------------------
async function updateClassTeacherTimeAssignments(id: string, data: any): Promise<void> {
  const [classRow] = await db
    .select({ scheduleConfig: classes.scheduleConfig })
    .from(classes)
    .where(eq(classes.id, id))
    .limit(1);
  const scheduleConfig = Array.isArray(data.schedule_config)
    ? data.schedule_config
    : Array.isArray(classRow?.scheduleConfig) ? classRow.scheduleConfig : [];
  const teachersConfig = Array.isArray(data.teachers_config) ? data.teachers_config : [];
  const sessionRows = await db
    .select({
      id: classSessions.id,
      sessionDate: classSessions.sessionDate,
      weekday: classSessions.weekday,
      shiftTemplateId: classSessions.shiftTemplateId,
      roomId: classSessions.roomId,
      teacherIds: classSessions.teacherIds,
      shiftStart: shiftTemplates.startTime,
      shiftEnd: shiftTemplates.endTime,
    })
    .from(classSessions)
    .leftJoin(shiftTemplates, eq(classSessions.shiftTemplateId, shiftTemplates.id))
    .where(eq(classSessions.classId, id));
  if (sessionRows.length === 0) return;

  const shiftTimeMap = new Map(sessionRows.map((session) => [
    session.shiftTemplateId,
    { startTime: session.shiftStart, endTime: session.shiftEnd },
  ]));
  const coverageIssues = validateTeacherTimeCoverage(scheduleConfig, teachersConfig, shiftTimeMap);
  if (coverageIssues.length > 0) throw new Error(coverageIssues[0].message);

  const candidates = sessionRows.map((session) => {
    const scheduleKey = resolveShiftScheduleKey(
      scheduleConfig,
      session.weekday,
      session.shiftTemplateId,
      session.roomId,
    ) || `${session.weekday}_shift0`;
    const allConfiguredAssignments = buildTeacherTimeAssignments(
      teachersConfig,
      scheduleKey,
      String(session.shiftStart || ""),
      String(session.shiftEnd || ""),
    );
    const configuredByTeacher = new Map(allConfiguredAssignments.map((assignment) => [assignment.teacherId, assignment]));
    const teacherIds = session.teacherIds || [];
    const teacherTimeAssignments = teacherIds.map((teacherId) => {
      const configured = configuredByTeacher.get(teacherId);
      return configured
        ? { teacherId, startTime: configured.startTime, endTime: configured.endTime }
        : {
            teacherId,
            startTime: String(session.shiftStart || ""),
            endTime: String(session.shiftEnd || ""),
          };
    });
    return {
      sessionDate: String(session.sessionDate),
      shiftTemplateId: session.shiftTemplateId,
      roomId: session.roomId,
      teacherIds,
      teacherTimeAssignments,
      scheduleKey,
    };
  });
  const { checkScheduleConflicts } = await import("../services/conflict-check.service");
  const teacherConflicts = (await checkScheduleConflicts(candidates, id))
    .filter((conflict) => conflict.type === "teacher");
  if (teacherConflicts.length > 0) {
    const conflict = teacherConflicts[0];
    throw new Error(
      `Giáo viên ${conflict.resourceName} bị trùng lịch với lớp ${conflict.conflictClassName} (${conflict.shiftTime}).`,
    );
  }

  const sessionIds = sessionRows.map((session) => session.id);
  const assignmentRows = candidates.flatMap((session, index) =>
    session.teacherTimeAssignments.map((assignment) => ({
      classSessionId: sessionRows[index].id,
      teacherId: assignment.teacherId,
      scheduleKey: session.scheduleKey,
      startTime: assignment.startTime,
      endTime: assignment.endTime,
    })),
  );
  await db.transaction(async (tx) => {
    await tx.delete(classSessionTeacherAssignments)
      .where(inArray(classSessionTeacherAssignments.classSessionId, sessionIds));
    if (assignmentRows.length > 0) {
      await tx.insert(classSessionTeacherAssignments).values(assignmentRows as any[]);
    }
  });
}

export async function updateClass(id: string, data: any): Promise<Class> {
  // Case: regenerate sessions (class had no schedule, now being set for the first time)
  if (data.regenerateSessions === true) {
    return await db.transaction(async (tx) => {
      const scheduleConfig = data.schedule_config || [];
      const teachersConfig = data.teachers_config || [];
      const shiftIds: string[] = Array.from(new Set<string>(
        scheduleConfig.flatMap((day: any) => (day.shifts || [])
          .map((shift: any): string => String(shift.shift_template_id || shift.shiftTemplateId || ""))
          .filter((shiftId: string) => shiftId.length > 0)),
      ));
      const shiftRows = shiftIds.length > 0
        ? await tx.select({
            id: shiftTemplates.id,
            startTime: shiftTemplates.startTime,
            endTime: shiftTemplates.endTime,
          }).from(shiftTemplates).where(inArray(shiftTemplates.id, shiftIds))
        : [];
      const shiftTimeMap = new Map(shiftRows.map((shift) => [shift.id, shift]));
      if (data.requireTeacherCoverage === true && data.classType !== "free") {
        const coverageIssues = validateTeacherTimeCoverage(scheduleConfig, teachersConfig, shiftTimeMap);
        if (coverageIssues.length > 0) throw new Error(coverageIssues[0].message);
      }
      const skipHolidays: boolean = data.skipHolidays === true;
      const endType: string = data.endType || "date";
      const sessionCount: number = endType === "sessions" ? Number(data.sessionCount) : 0;

      // Load holidays if needed
      let holidays: { startDate: string; endDate: string }[] = [];
      if (skipHolidays) {
        holidays = await db.select({ startDate: publicHolidays.startDate, endDate: publicHolidays.endDate }).from(publicHolidays);
      }
      const inHoliday = (dateStr: string) => skipHolidays && holidays.some(h => dateStr >= h.startDate && dateStr <= h.endDate);

      const start = new Date(data.startDate);
      const sessions: any[] = [];

      // Helper: build sessions for one calendar day (skips holidays automatically)
      const buildDay = (d: Date) => {
        const dbWeekday = d.getDay();
        const dateStr = new Date(d).toISOString().split("T")[0];
        if (inHoliday(dateStr)) return;
        const dayConfig = scheduleConfig.find((c: any) => Number(c.weekday) === dbWeekday);
        if (!dayConfig?.shifts) return;
         for (let shiftIndex = 0; shiftIndex < dayConfig.shifts.length; shiftIndex += 1) {
           const shift = dayConfig.shifts[shiftIndex];
           const shiftKey = `${dbWeekday}_shift${shiftIndex}`;
          const assignedTeacherIds: string[] = [];
          if (teachersConfig && Array.isArray(teachersConfig)) {
            for (const tConfig of teachersConfig) {
              if (!tConfig.teacher_id) continue;
              if (tConfig.mode === "all") assignedTeacherIds.push(tConfig.teacher_id);
              else if (tConfig.mode === "specific" && (tConfig.shift_keys?.includes(shiftKey) || tConfig.shiftKeys?.includes(shiftKey))) assignedTeacherIds.push(tConfig.teacher_id);
            }
          }
          if (shift.shift_template_id || shift.shiftTemplateId) {
             const shiftTemplateId = shift.shift_template_id || shift.shiftTemplateId;
             const shiftTimes = shiftTimeMap.get(shiftTemplateId);
            sessions.push({
              classId: id,
              sessionDate: dateStr,
              weekday: dbWeekday,
               shiftTemplateId,
              roomId: shift.room_id || shift.roomId || "00000000-0000-0000-0000-000000000000",
              teacherIds: assignedTeacherIds.length > 0 ? assignedTeacherIds : null,
               scheduleKey: shiftKey,
               teacherTimeAssignments: buildTeacherTimeAssignments(
                 teachersConfig,
                 shiftKey,
                 String(shiftTimes?.startTime || ""),
                 String(shiftTimes?.endTime || ""),
               ),
              status: "scheduled",
            });
          }
        }
      };

      if (endType === "sessions") {
        const maxDate = new Date(start);
        maxDate.setFullYear(maxDate.getFullYear() + 5);
        for (let d = new Date(start); d <= maxDate && sessions.length < sessionCount; d.setDate(d.getDate() + 1)) {
          buildDay(d);
          if (sessions.length > sessionCount) sessions.length = sessionCount;
        }
      } else {
        const end = new Date(data.endDate);
        if (skipHolidays) {
          // Compute target session count from the date range (without holiday skip) so we always fill the full count
          let targetCount = 0;
          for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
            const dbWeekday = d.getDay();
            const dayConfig = scheduleConfig.find((c: any) => Number(c.weekday) === dbWeekday);
            if (dayConfig?.shifts) {
              for (const shift of dayConfig.shifts) {
                if (shift.shift_template_id || shift.shiftTemplateId) targetCount++;
              }
            }
          }
          // Generate targetCount sessions skipping holidays (endDate naturally pushed)
          const maxDate = new Date(start);
          maxDate.setFullYear(maxDate.getFullYear() + 5);
          for (let d = new Date(start); d <= maxDate && sessions.length < targetCount; d.setDate(d.getDate() + 1)) {
            buildDay(d);
            if (sessions.length > targetCount) sessions.length = targetCount;
          }
        } else {
          for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
            buildDay(d);
          }
        }
      }

      const orderedSessions = await sortClassSessionRowsByDateAndTime(tx, sessions);
      const computedEndDate = orderedSessions.length > 0
        ? orderedSessions[orderedSessions.length - 1].sessionDate
        : (data.endDate || data.startDate);

      const updateData: any = {};
       const allowed = ["classCode", "name", "locationId", "programId", "courseId", "managerIds", "teacherIds", "shiftTemplateIds", "feePackageId", "useFeePackageColor", "scoreSheetId", "maxStudents", "learningFormat", "onlineLink", "description", "status", "weekdays", "color", "subjectId", "evaluationCriteriaIds", "freeClassMode"];
      for (const key of allowed) {
        if (data[key] !== undefined) updateData[key] = data[key];
      }
      updateData.startDate = data.startDate;
      updateData.endDate = computedEndDate;
      updateData.scheduleConfig = data.schedule_config || null;
      updateData.teachersConfig = data.teachers_config || null;
      updateData.scheduleGenerated = sessions.length > 0;
      updateData.updatedAt = new Date();

      const [updated] = await tx.update(classes).set(updateData).where(eq(classes.id, id)).returning();

      if (orderedSessions.length > 0) {
        const sessionsWithIndex = orderedSessions.map((s, idx) => ({
          ...s,
          id: s.id || randomUUID(),
          sessionIndex: idx + 1,
          subjectId: updated.subjectId || null,
          evaluationCriteriaIds: updated.evaluationCriteriaIds || null,
          scoreSheetId: updated.scoreSheetId || null,
        }));
        const sessionRows = sessionsWithIndex.map((session: any) => {
          const { scheduleKey: _scheduleKey, teacherTimeAssignments: _teacherTimeAssignments, ...row } = session;
          return row;
        });
        await tx.insert(classSessions).values(sessionRows as any[]);
        const assignmentRows = sessionsWithIndex.flatMap((session: any) =>
          (session.teacherTimeAssignments || []).map((assignment: any) => ({
            classSessionId: session.id,
            teacherId: assignment.teacherId,
            scheduleKey: assignment.scheduleKey || session.scheduleKey,
            startTime: assignment.startTime,
            endTime: assignment.endTime,
          })),
        );
        if (assignmentRows.length > 0) {
          await tx.insert(classSessionTeacherAssignments).values(assignmentRows as any[]);
        }
      }

      const { recalculateClass } = await import("./session.storage");
      await recalculateClass(id, tx);

      return updated;
    });
  }

  // Default: update class fields only (schedule already generated — do not touch session schedule structure)
  if (
    data.requireTeacherCoverage === true &&
    data.teachers_config !== undefined &&
    data.classType !== "free"
  ) {
    await updateClassTeacherTimeAssignments(id, data);
  }

  const [classBeforeUpdate] = await db.select({ programId: classes.programId })
    .from(classes)
    .where(eq(classes.id, id))
    .limit(1);
  const programChanged = data.programId !== undefined
    && (data.programId || null) !== (classBeforeUpdate?.programId ?? null);

  const updateData: any = {};
   const allowed = ["classCode", "name", "locationId", "programId", "courseId", "managerIds", "teacherIds", "shiftTemplateIds", "feePackageId", "useFeePackageColor", "scoreSheetId", "maxStudents", "learningFormat", "onlineLink", "description", "status", "startDate", "endDate", "weekdays", "color", "subjectId", "evaluationCriteriaIds", "freeClassMode"];
  for (const key of allowed) {
    if (data[key] !== undefined) updateData[key] = data[key];
  }
  if (data.schedule_config !== undefined) updateData.scheduleConfig = data.schedule_config;
  if (data.teachers_config !== undefined) updateData.teachersConfig = data.teachers_config;
  updateData.updatedAt = new Date();
  const [updated] = await db.update(classes).set(updateData).where(eq(classes.id, id)).returning();

  // Sync metadata fields to existing sessions so they reflect the latest class info
  const sessionSyncData: any = { updatedAt: new Date() };
  if (data.programId !== undefined) sessionSyncData.programId = data.programId || null;
  if (data.subjectId !== undefined) sessionSyncData.subjectId = data.subjectId || null;
  if (data.evaluationCriteriaIds !== undefined) sessionSyncData.evaluationCriteriaIds = Array.isArray(data.evaluationCriteriaIds) && data.evaluationCriteriaIds.length > 0 ? data.evaluationCriteriaIds : null;
  if (data.scoreSheetId !== undefined) sessionSyncData.scoreSheetId = data.scoreSheetId || null;

  if (Object.keys(sessionSyncData).length > 1) {
    await db.update(classSessions).set(sessionSyncData).where(eq(classSessions.classId, id));
  }

  // Auto-apply program contents to sessions when programId is set/changed
  if (data.programId) {
    try {
      const existingSessions = await db
        .select({ id: classSessions.id, sessionIndex: classSessions.sessionIndex })
        .from(classSessions)
        .where(eq(classSessions.classId, id))
        .orderBy(asc(classSessions.sessionIndex));

      if (existingSessions.length > 0) {
        await applyCourseProgramContentsToSessions({
          programId: data.programId,
          sessions: existingSessions,
          classCode: updated.classCode,
          applyScoreSheets: programChanged,
        });
      }
    } catch (err) {
      console.error("Auto-apply program contents on update error:", err);
    }
  }

  return updated;
}

// ---------------------------------------------------------------------------
// deleteClass
// ---------------------------------------------------------------------------
export async function countClassInvoices(ids: string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const result = await db.select({ count: sql<number>`COUNT(*)::int` })
    .from(invoices)
    .where(inArray(invoices.classId, ids));
  return result[0]?.count ?? 0;
}

export async function deleteClass(id: string): Promise<void> {
  const sessions = await db.select({ id: classSessions.id }).from(classSessions).where(eq(classSessions.classId, id));
  if (sessions.length > 0) {
    const sessionIds = sessions.map(s => s.id);
    await db.delete(studentSessions).where(inArray(studentSessions.classSessionId, sessionIds));
    await db.delete(classSessions).where(inArray(classSessions.id, sessionIds));
  }
  await db.delete(studentClasses).where(eq(studentClasses.classId, id));
  // Null out classId on invoices and activity_logs before deleting to avoid FK constraint violation
  await db.update(invoices).set({ classId: null }).where(eq(invoices.classId, id));
  await db.update(activityLogs).set({ classId: null }).where(eq(activityLogs.classId, id));
  await db.delete(classes).where(eq(classes.id, id));
}

// ---------------------------------------------------------------------------
// deleteClasses
// ---------------------------------------------------------------------------
export async function deleteClasses(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await db.transaction(async (tx) => {
    const sessions = await tx
      .select({ id: classSessions.id })
      .from(classSessions)
      .where(inArray(classSessions.classId, ids));

    if (sessions.length > 0) {
      const sessionIds = sessions.map(s => s.id);
      await tx.delete(studentSessions).where(inArray(studentSessions.classSessionId, sessionIds));
      await tx.delete(classSessions).where(inArray(classSessions.id, sessionIds));
    }

    await tx.delete(studentClasses).where(inArray(studentClasses.classId, ids));
    // Null out classId on invoices and activity_logs before deleting to avoid FK constraint violation
    await tx.update(invoices).set({ classId: null }).where(inArray(invoices.classId, ids));
    await tx.update(activityLogs).set({ classId: null }).where(inArray(activityLogs.classId, ids));
    await tx.delete(classes).where(inArray(classes.id, ids));
  });
}

// ---------------------------------------------------------------------------
// getClassStudents
// ---------------------------------------------------------------------------
export async function getClassStudents(classId: string, status: string): Promise<any[]> {
  const studentClassesWithDetails = await db.query.studentClasses.findMany({
    where: and(eq(studentClasses.classId, classId), eq(studentClasses.status, status)),
    with: {
      student: { columns: { id: true, fullName: true, code: true } },
    },
  });

  if (studentClassesWithDetails.length === 0) return [];

  const studentIds = studentClassesWithDetails.map(sc => sc.studentId);

  // Batch query 1: tất cả student sessions trong lớp này (bao gồm classSessionId để filter xếp bù)
  // Batch query 2: tất cả invoices trong lớp này cho các học sinh này
  const [allSessionRows, allInvoiceRows] = await Promise.all([
    db.select({
      studentId: studentSessions.studentId,
      id: studentSessions.id,
      classSessionId: studentSessions.classSessionId,
      status: studentSessions.status,
      attendanceStatus: studentSessions.attendanceStatus,
      sessionDate: classSessions.sessionDate,
    })
    .from(studentSessions)
    .innerJoin(classSessions, eq(studentSessions.classSessionId, classSessions.id))
    .where(and(
      eq(studentSessions.classId, classId),
      inArray(studentSessions.studentId, studentIds),
    ))
    .orderBy(asc(classSessions.sessionDate)),

    db.select({
      studentId: invoices.studentId,
      remainingAmount: invoices.remainingAmount,
    })
    .from(invoices)
    .where(and(
      eq(invoices.classId, classId),
      inArray(invoices.studentId, studentIds),
    )),
  ]);

  const feeRules = await db
    .select({ attendanceStatus: attendanceFeeRules.attendanceStatus })
    .from(attendanceFeeRules)
    .where(eq(attendanceFeeRules.deductsFee, true));
  const attendedStatuses = new Set(feeRules.map((rule) => rule.attendanceStatus));
  if (attendedStatuses.size === 0) attendedStatuses.add("present");

  // Build per-student maps
  type SessionRow = { id: string; classSessionId: string; status: string; attendanceStatus: string; sessionDate: string };
  const sessionsByStudent = new Map<string, SessionRow[]>();
  for (const row of allSessionRows) {
    if (!sessionsByStudent.has(row.studentId)) sessionsByStudent.set(row.studentId, []);
    sessionsByStudent.get(row.studentId)!.push({
      id: row.id,
      classSessionId: row.classSessionId,
      status: row.status,
      attendanceStatus: row.attendanceStatus,
      sessionDate: row.sessionDate,
    });
  }

  const invoicesByStudent = new Map<string, Array<{ remainingAmount: string | null }>>();
  for (const row of allInvoiceRows) {
    if (!invoicesByStudent.has(row.studentId)) invoicesByStudent.set(row.studentId, []);
    invoicesByStudent.get(row.studentId)!.push(row);
  }

  return studentClassesWithDetails.map((sc) => {
    const allSessions = sessionsByStudent.get(sc.studentId) ?? [];
    const sessions = allSessions.filter(
      (session) => session.status !== "transferred" && session.status !== "cancelled",
    );
    const dates = sessions.map(s => s.sessionDate);
    const actualStartDate = dates.length > 0 ? dates[0] : allSessions.length > 0 ? null : sc.startDate;
    const actualEndDate = dates.length > 0 ? dates[dates.length - 1] : allSessions.length > 0 ? null : sc.endDate;
    const attendedSessions = sessions.filter((session) => attendedStatuses.has(session.attendanceStatus)).length;
    const totalSessions = sessions.length;

    const studentInvoices = invoicesByStudent.get(sc.studentId) ?? [];
    const hasInvoice = studentInvoices.length > 0;
    const debt = studentInvoices.reduce((sum, inv) => sum + parseFloat(inv.remainingAmount ?? "0"), 0);

    return {
      ...sc,
      startDate: actualStartDate,
      endDate: actualEndDate,
      hasInvoice,
      debt,
      // Counts and dates come only from sessions still belonging to this enrollment.
      totalSessions,
      attendedSessions,
      remainingSessions: Math.max(0, totalSessions - attendedSessions),
      // Full session list for makeup filter (classSessionId, status, attendanceStatus)
      studentSessions: sessions,
    };
  });
}

// ---------------------------------------------------------------------------
// getAvailableStudentsForClass
// ---------------------------------------------------------------------------
export async function getAvailableStudentsForClass(
  classId: string,
  searchTerm?: string,
  includeEnrolled = false,
): Promise<any[]> {
  const normalizedSearchTerm = normalizeSearchText(searchTerm);
  const [cls] = await db
    .select({ locationId: classes.locationId })
    .from(classes)
    .where(eq(classes.id, classId))
    .limit(1);
  if (!cls) return [];

  const existingIdsQuery = db.select({ id: studentClasses.studentId }).from(studentClasses).where(eq(studentClasses.classId, classId));
  const baseConditions = [
    eq(studentLocations.locationId, cls.locationId),
    ...(includeEnrolled ? [] : [sql`${students.id} NOT IN (${existingIdsQuery})`]),
  ];

  if (!normalizedSearchTerm) {
    // Keep the initial list small; searching below returns every match at this location.
    return db.select({
      id: students.id,
      fullName: students.fullName,
      code: students.code,
      accountStatus: students.accountStatus,
      isEnrolled: sql<boolean>`${students.id} IN (${existingIdsQuery})`,
    })
    .from(students)
    .innerJoin(studentLocations, eq(students.id, studentLocations.studentId))
    .where(and(
      ...baseConditions,
      sql`(${students.accountStatus} IS NULL OR ${students.accountStatus} != 'Không hoạt động')`,
    ))
    .orderBy(students.fullName)
    .limit(10);
  }

  // With search term: include inactive but push them to the bottom
  // Sort: active+exact > active+prefix > active+contains > inactive+exact > inactive+prefix > inactive+contains
  return db.select({
    id: students.id,
    fullName: students.fullName,
    code: students.code,
    accountStatus: students.accountStatus,
    isEnrolled: sql<boolean>`${students.id} IN (${existingIdsQuery})`,
  })
  .from(students)
  .innerJoin(studentLocations, eq(students.id, studentLocations.studentId))
  .where(and(
    ...baseConditions,
    sql`(${normalizedSearchSql(students.fullName)} LIKE ${`%${normalizedSearchTerm}%`} OR ${normalizedSearchSql(students.code)} LIKE ${`%${normalizedSearchTerm}%`})`,
  ))
  .orderBy(
    sql`CASE WHEN (${students.accountStatus} IS NULL OR ${students.accountStatus} != 'Không hoạt động') THEN 0 ELSE 1 END`,
    sql`CASE
      WHEN ${normalizedSearchSql(students.fullName)} = ${normalizedSearchTerm} OR ${normalizedSearchSql(students.code)} = ${normalizedSearchTerm} THEN 0
      WHEN ${normalizedSearchSql(students.fullName)} LIKE ${normalizedSearchTerm + "%"} OR ${normalizedSearchSql(students.code)} LIKE ${normalizedSearchTerm + "%"} THEN 1
      ELSE 2
    END`,
    students.fullName
  );
}

// ---------------------------------------------------------------------------
// findClassByCode
// ---------------------------------------------------------------------------
export async function findClassByCode(classCode: string): Promise<{ id: string; classCode: string; name: string } | null> {
  const [cls] = await db
    .select({ id: classes.id, classCode: classes.classCode, name: classes.name })
    .from(classes)
    .where(eq(classes.classCode, classCode))
    .limit(1);
  return cls ?? null;
}

// createMinimalClass
// ---------------------------------------------------------------------------
export async function createMinimalClass(data: {
  classCode: string;
  name: string;
  locationId: string;
  createdBy?: string | null;
}): Promise<{ id: string; classCode: string; name: string }> {
  const [newClass] = await db
    .insert(classes)
    .values({
      classCode: data.classCode,
      name: data.name,
      locationId: data.locationId,
      createdBy: data.createdBy ?? null,
      managerIds: [],
      status: "planning",
      learningFormat: "offline",
    })
    .returning({ id: classes.id, classCode: classes.classCode, name: classes.name });
  return newClass;
}

// addClassStudents
// ---------------------------------------------------------------------------
export async function addClassStudents(classId: string, studentIds: string[], userId: string, status: string = "waiting"): Promise<void> {
  const values = studentIds.map(sid => ({
    studentId: sid,
    classId,
    status,
    createdBy: userId,
  }));
  if (values.length > 0) {
    await db.transaction(async (tx) => {
      await tx.insert(studentClasses).values(values);

      // Single UPDATE replaces the previous N×2-query loop (1 SELECT + 1 UPDATE per student).
      // Uses PostgreSQL array_append with @> containment check so classId is only added
      // when not already present — equivalent logic, zero N+1.
      await tx.update(students)
        .set({ classIds: sql`array_append(COALESCE(class_ids, ARRAY[]::uuid[]), ${classId}::uuid)` })
        .where(
          and(
            inArray(students.id, studentIds),
            sql`NOT (COALESCE(class_ids, ARRAY[]::uuid[]) @> ARRAY[${classId}::uuid])`
          )
        );
    });
  }
}

// ---------------------------------------------------------------------------
// getClassSessions (dùng bởi scheduleClassStudents)
// ---------------------------------------------------------------------------
export async function getClassSessions(classId: string): Promise<any[]> {
  const results = await db.query.classSessions.findMany({
    where: eq(classSessions.classId, classId),
    with: {
      shiftTemplate: { columns: { id: true, name: true, startTime: true, endTime: true } },
    },
    // sessionIndex is the canonical lesson order. Dates are editable and may
    // intentionally be moved before/after neighboring sessions.
    orderBy: (table, { asc }) => [
      sql`${table.sessionIndex} ASC NULLS LAST`,
      asc(table.id),
    ],
  });

  const allTeacherIds = Array.from(new Set(results.flatMap(s => s.teacherIds || [])));
  const [classInfo] = await db.select({
    locationId: classes.locationId,
    teachersConfig: classes.teachersConfig,
  }).from(classes).where(eq(classes.id, classId)).limit(1);
  const teachersConfig = Array.isArray(classInfo?.teachersConfig) ? classInfo.teachersConfig as any[] : [];
  const configuredRoleIds = new Map<string, string>(
    teachersConfig
      .filter((teacher) => teacher?.teacher_id && (teacher?.role_id || teacher?.roleId))
      .map((teacher) => [String(teacher.teacher_id), String(teacher.role_id || teacher.roleId)]),
  );
  let staffMap: Record<string, { id: string; fullName: string }> = {};
  if (allTeacherIds.length > 0) {
    const staffList = await db.select({ id: staff.id, fullName: staff.fullName }).from(staff).where(inArray(staff.id, allTeacherIds));
    staffMap = Object.fromEntries(staffList.map(s => [s.id, s]));
  }
  const roleAssignments = allTeacherIds.length > 0 && classInfo?.locationId
    ? await db.select({
        staffId: staffAssignments.staffId,
        roleId: staffAssignments.roleId,
      })
      .from(staffAssignments)
      .where(and(
        inArray(staffAssignments.staffId, allTeacherIds),
        eq(staffAssignments.locationId, classInfo.locationId),
      ))
    : [];
  const roleIdsForLookup = Array.from(new Set([
    ...roleAssignments.map((assignment) => assignment.roleId).filter(Boolean),
    ...configuredRoleIds.values(),
    ...results.flatMap((session) => {
      const overrides = (session as any).teacherRoleIds;
      return overrides && typeof overrides === "object" && !Array.isArray(overrides)
        ? Object.values(overrides).filter((roleId): roleId is string => typeof roleId === "string" && !!roleId)
        : [];
    }),
  ] as string[]));
  const roleRows = roleIdsForLookup.length > 0
    ? await db.select({
        id: roles.id,
        name: roles.name,
        isSystemRole: roles.isSystem,
        departmentName: departments.name,
        isSystemDepartment: departments.isSystem,
      })
      .from(roles)
      .leftJoin(departments, eq(roles.departmentId, departments.id))
      .where(inArray(roles.id, roleIdsForLookup))
    : [];
  const roleById = new Map(roleRows.map((role) => [role.id, role]));
  const roleOptionsByStaffId = new Map<string, {
    roleId: string;
    roleName: string;
    isSystemRole: boolean;
    departmentName: string;
    isSystemDepartment: boolean;
  }[]>();
  for (const assignment of roleAssignments) {
    if (!assignment.roleId) continue;
    const role = roleById.get(assignment.roleId);
    const options = roleOptionsByStaffId.get(assignment.staffId) || [];
    if (!options.some((option) => option.roleId === assignment.roleId)) {
      options.push({
        roleId: assignment.roleId,
        roleName: role?.name || "",
        isSystemRole: role?.isSystemRole === true,
        departmentName: role?.departmentName || "",
        isSystemDepartment: role?.isSystemDepartment === true,
      });
      roleOptionsByStaffId.set(assignment.staffId, options);
    }
  }

  const allProgramIds = Array.from(new Set(results.map(s => (s as any).programId).filter(Boolean)));
  let programMap: Record<string, { id: string; name: string }> = {};
  if (allProgramIds.length > 0) {
    const { coursePrograms } = await import("@shared/schema");
    const programList = await db.select({ id: coursePrograms.id, name: coursePrograms.name }).from(coursePrograms).where(inArray(coursePrograms.id, allProgramIds));
    programMap = Object.fromEntries(programList.map(p => [p.id, p]));
  }

  const sessionIds = results.map(s => s.id);
  const teacherTimeAssignmentsBySession = new Map<string, Array<{
    teacherId: string;
    startTime: string;
    endTime: string;
  }>>();
  if (sessionIds.length > 0) {
    const assignments = await db.select({
      classSessionId: classSessionTeacherAssignments.classSessionId,
      teacherId: classSessionTeacherAssignments.teacherId,
      startTime: classSessionTeacherAssignments.startTime,
      endTime: classSessionTeacherAssignments.endTime,
    })
      .from(classSessionTeacherAssignments)
      .where(inArray(classSessionTeacherAssignments.classSessionId, sessionIds));
    for (const assignment of assignments) {
      const sessionAssignments = teacherTimeAssignmentsBySession.get(assignment.classSessionId) ?? [];
      sessionAssignments.push({
        teacherId: assignment.teacherId,
        startTime: String(assignment.startTime),
        endTime: String(assignment.endTime),
      });
      teacherTimeAssignmentsBySession.set(assignment.classSessionId, sessionAssignments);
    }
  }
  let contentsMap: Record<string, any[]> = {};
  if (sessionIds.length > 0) {
    const contentsList = await db.select({
      id: sessionContents.id,
      classSessionId: sessionContents.classSessionId,
      contentType: sessionContents.contentType,
      title: sessionContents.title,
      displayOrder: sessionContents.displayOrder,
    }).from(sessionContents).where(inArray(sessionContents.classSessionId, sessionIds));
    for (const c of contentsList) {
      if (!contentsMap[c.classSessionId]) contentsMap[c.classSessionId] = [];
      contentsMap[c.classSessionId].push(c);
    }
  }

  return results.map(s => ({
    ...s,
    teachers: (s.teacherIds || []).map((id: string) => {
      const teacher = staffMap[id];
      if (!teacher) return null;
      const roleOptions = roleOptionsByStaffId.get(id) || [];
      const preferredSystemTeacherRoleId = getPreferredSystemTrainingTeacherRoleId(
        roleOptions.map((option) => ({
          id: option.roleId,
          name: option.roleName,
          isSystemRole: option.isSystemRole,
          departmentName: option.departmentName,
          isSystemDepartment: option.isSystemDepartment,
        })),
      );
      const defaultRoleId = configuredRoleIds.get(id) ||
        preferredSystemTeacherRoleId ||
        (roleOptions.length === 1 ? roleOptions[0].roleId : "");
      const overrides = (s as any).teacherRoleIds;
      const sessionRoleId = overrides && typeof overrides === "object" && !Array.isArray(overrides)
        ? String(overrides[id] ?? "")
        : "";
      const selectedRoleId = sessionRoleId || defaultRoleId;
      return {
        ...teacher,
        roleId: selectedRoleId || null,
        roleName: selectedRoleId ? roleById.get(selectedRoleId)?.name || null : null,
        defaultRoleId: defaultRoleId || null,
      };
    }).filter(Boolean),
    teacherTimeAssignments: (s.teacherIds || []).map((id: string) => {
      const assignment = teacherTimeAssignmentsBySession.get(s.id)?.find((item) => item.teacherId === id);
      return {
        teacherId: id,
        startTime: assignment?.startTime || s.shiftTemplate?.startTime || null,
        endTime: assignment?.endTime || s.shiftTemplate?.endTime || null,
      };
    }),
    program: (s as any).programId ? (programMap[(s as any).programId] || null) : null,
    sessionContents: (contentsMap[s.id] || []).sort((a: any, b: any) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0)),
  }));
}

// ---------------------------------------------------------------------------
// scheduleClassStudents
// ---------------------------------------------------------------------------
export async function scheduleClassStudents(classId: string, configs: any[], userId?: string): Promise<void> {
  const cls = await getClass(classId);
  if (!cls) return;

  const allSessions = await getClassSessions(classId);

  const autoCreatedInvoices: Array<{
    id: string;
    studentId: string;
    classId: string;
    code: string | null;
    grandTotal: string | number | null;
    note: string | null;
    status: string | null;
  }> = [];

  await db.transaction(async (tx) => {
    for (const config of configs) {
      const sid = config.studentId;
      let [sc] = await tx.select().from(studentClasses).where(and(eq(studentClasses.classId, classId), eq(studentClasses.studentId, sid)));

      // Auto-enroll student into the class if not already enrolled
      if (!sc) {
        const [newSc] = await tx.insert(studentClasses).values({
          studentId: sid,
          classId,
          status: "waiting",
          createdBy: userId || null,
        } as any).returning();
        sc = newSc;
      }

      if (!sc) continue;

      let filteredSessions = allSessions;
      if (config.shiftType === "specific") {
        // Preferred: explicit (weekday, shiftId) pairs — supports cases where the
        // same shift template is used across different weekdays and a student
        // should only attend on certain weekdays.
        const shiftKeys: string[] = Array.isArray(config.selectedShiftKeys) ? config.selectedShiftKeys : [];
        const shiftIds: string[] = Array.isArray(config.selectedShifts) ? config.selectedShifts : [];
        if (shiftKeys.length > 0) {
          const keySet = new Set(shiftKeys);
          filteredSessions = allSessions.filter((s: any) =>
            keySet.has(`${s.weekday}_${s.shiftTemplateId}`),
          );
        } else if (shiftIds.length > 0) {
          filteredSessions = allSessions.filter((s: any) => shiftIds.includes(s.shiftTemplateId));
        }
      }

      const start = new Date(config.startDate);
      let sessions = filteredSessions
        .filter((s: any) => new Date(s.sessionDate) >= start)
        .sort((a: any, b: any) =>
          new Date(a.sessionDate).getTime() - new Date(b.sessionDate).getTime() ||
          String(a.shiftTemplate?.startTime ?? "99:99:99").localeCompare(
            String(b.shiftTemplate?.startTime ?? "99:99:99"),
          ) ||
          (a.sessionIndex ?? Number.MAX_SAFE_INTEGER) - (b.sessionIndex ?? Number.MAX_SAFE_INTEGER) ||
          String(a.id).localeCompare(String(b.id))
        );

      if (config.endType === "date") {
        const end = new Date(config.endDate);
        sessions = sessions.filter((s: any) => new Date(s.sessionDate) <= end);
      } else {
        sessions = sessions.slice(0, config.totalSessions);

        // If student registered for more sessions than the class currently has,
        // extend the class schedule to cover the student's required session count.
        if (sessions.length < config.totalSessions) {
          const schedCfg: any[] = (cls as any).scheduleConfig || [];
          const tchCfg: any[] = (cls as any).teachersConfig || [];

          if (schedCfg.length > 0) {
            const needed = config.totalSessions - sessions.length;

            // Find the last class session date to extend from
            const sortedAll = [...allSessions].sort((a: any, b: any) =>
              new Date(b.sessionDate).getTime() - new Date(a.sessionDate).getTime()
            );
            const lastDate = sortedAll.length > 0
              ? new Date(sortedAll[0].sessionDate)
              : new Date(config.startDate);

            const maxIdx = allSessions.reduce(
              (mx: number, s: any) => Math.max(mx, s.sessionIndex || 0), 0
            );

            const startFrom = new Date(lastDate);
            startFrom.setDate(startFrom.getDate() + 1);
            const ceiling = new Date(startFrom);
            ceiling.setFullYear(ceiling.getFullYear() + 5);

            // Pre-compute shift filter sets to apply during generation
            const extShiftKeys: string[] = Array.isArray(config.selectedShiftKeys) ? config.selectedShiftKeys : [];
            const extShiftIds: string[] = Array.isArray(config.selectedShifts) ? config.selectedShifts : [];
            const extShiftKeySet = new Set(extShiftKeys);

            // Generate exactly `needed` sessions that pass the shift filter,
            // so we insert only the sessions that will actually be assigned to the student.
            const rawNew: any[] = [];

            for (let d = new Date(startFrom); d <= ceiling && rawNew.length < needed; d.setDate(d.getDate() + 1)) {
              const wd = d.getDay();
              const dayCfg = schedCfg.find((c: any) => Number(c.weekday) === wd);
              if (!dayCfg?.shifts) continue;
              for (const shift of dayCfg.shifts) {
                if (rawNew.length >= needed) break;
                const stId = shift.shift_template_id || shift.shiftTemplateId;
                if (!stId) continue;

                // Apply shift filter early so we only generate sessions the student will attend
                if (config.shiftType === "specific") {
                  if (extShiftKeys.length > 0 && !extShiftKeySet.has(`${wd}_${stId}`)) continue;
                  else if (extShiftKeys.length === 0 && extShiftIds.length > 0 && !extShiftIds.includes(stId)) continue;
                }

                const shiftKey = `${wd}_shift${dayCfg.shifts.indexOf(shift)}`;
                const teacherIds: string[] = [];
                for (const tc of tchCfg) {
                  if (!tc.teacher_id) continue;
                  if (tc.mode === "all") teacherIds.push(tc.teacher_id);
                  else if (tc.mode === "specific" && (tc.shift_keys?.includes(shiftKey) || tc.shiftKeys?.includes(shiftKey))) {
                    teacherIds.push(tc.teacher_id);
                  }
                }
                rawNew.push({
                  classId,
                  sessionDate: new Date(d).toISOString().split("T")[0],
                  weekday: wd,
                  shiftTemplateId: stId,
                  roomId: shift.room_id || shift.roomId || "00000000-0000-0000-0000-000000000000",
                  teacherIds: teacherIds.length > 0 ? teacherIds : null,
                  status: "scheduled",
                  sessionIndex: maxIdx + rawNew.length + 1,
                  subjectId: (cls as any).subjectId || null,
                  evaluationCriteriaIds: (cls as any).evaluationCriteriaIds || null,
                  scoreSheetId: (cls as any).scoreSheetId || null,
                });
              }
            }

            if (rawNew.length > 0) {
              const inserted = await tx.insert(classSessions).values(rawNew as any[]).returning();
              sessions = [...sessions, ...inserted];
            }
          }
        }
      }

      if (sessions.length === 0) {
        throw new Error(`Không tìm thấy buổi học phù hợp cho học viên ${config.fullName}`);
      }

      // Skip sessions where the student already has a record (no duplicate)
      const sessionIds = sessions.map((s: any) => s.id);
      const existingSessionRows = await tx
        .select({ classSessionId: studentSessions.classSessionId })
        .from(studentSessions)
        .where(and(
          eq(studentSessions.studentClassId, sc.id),
          inArray(studentSessions.classSessionId, sessionIds),
        ));
      const existingSessionIdSet = new Set(existingSessionRows.map((r: any) => r.classSessionId));
      const newSessions = sessions.filter((s: any) => !existingSessionIdSet.has(s.id));

      const feePackage = config.packageId
        ? await tx.select().from(courseFeePackages).where(eq(courseFeePackages.id, config.packageId)).then((r: any[]) => r[0])
        : null;

      if (newSessions.length > 0) {
        const sSessions = newSessions.map((s: any, idx: number) => ({
          studentId: sid,
          classId,
          studentClassId: sc.id,
          classSessionId: s.id,
          status: "scheduled",
          packageId: config.packageId || null,
          packageType: feePackage?.type || null,
          sessionPrice: feePackage
            ? (feePackage.type === 'khoá' && feePackage.sessions
                ? parseFloat((parseFloat(feePackage.fee.toString()) / parseFloat(feePackage.sessions.toString())).toFixed(2))
                : parseFloat(feePackage.fee.toString()))
            : null,
          sessionSource: "normal",
          isPaid: config.packageId ? true : null,
          sessionOrder: idx + 1,
        }));
        await tx.insert(studentSessions).values(sSessions as any[]);
      }

      const stats = await tx.select({
        minDate: sql<string>`MIN(${classSessions.sessionDate})`,
        maxDate: sql<string>`MAX(${classSessions.sessionDate})`,
        total: sql<number>`COUNT(*)::int`,
        attended: sql<number>`COUNT(CASE WHEN ${studentSessions.attendanceStatus} = 'present' THEN 1 END)::int`,
      })
      .from(studentSessions)
      .innerJoin(classSessions, eq(studentSessions.classSessionId, classSessions.id))
      .where(eq(studentSessions.studentClassId, sc.id));

      const result = stats[0];

      // Compute scheduled weekdays: if student is on specific shifts, derive weekdays from those sessions
      let scheduledWeekdays: number[] | null = null;
      if (config.shiftType === "specific" && config.selectedShifts.length > 0) {
        const weekdaySet = new Set<number>(
          filteredSessions
            .map((s: any) => s.weekday)
            .filter((wd: any) => wd !== undefined && wd !== null)
        );
        scheduledWeekdays = weekdaySet.size > 0 ? [...weekdaySet].sort((a, b) => a - b) : null;
      }

      await tx.update(studentClasses)
        .set({
          status: "active",
          startDate: result.minDate,
          endDate: result.maxDate,
          totalSessions: result.total || 0,
          attendedSessions: result.attended || 0,
          remainingSessions: (result.total || 0) - (result.attended || 0),
          updatedAt: new Date(),
          ...(scheduledWeekdays !== null ? { scheduledWeekdays } : {}),
        })
        .where(eq(studentClasses.id, sc.id));

      if (config.autoInvoice && config.packageId && newSessions.length > 0) {
        const [pkg] = await tx.select().from(courseFeePackages).where(eq(courseFeePackages.id, config.packageId));
        if (pkg) {
          const feePerSession = parseFloat(pkg.fee.toString());
          const totalAmountFixed = parseFloat(pkg.totalAmount.toString());
          const baseAmount = pkg.type === "buổi"
            ? newSessions.length * feePerSession
            : totalAmountFixed;

          let totalPromotion = 0;
          let promoRecords: any[] = [];
          if (Array.isArray(config.promotionKeys) && config.promotionKeys.length > 0) {
            promoRecords = await tx.select().from(financePromotions)
              .where(and(
                inArray(financePromotions.id, config.promotionKeys),
                eq(financePromotions.type, "promotion"),
              ));
            totalPromotion = promoRecords.reduce((sum, p) => {
              const val = parseFloat(p.valueAmount?.toString() || "0");
              return sum + (p.valueType === "percent" ? Math.round(baseAmount * val / 100) : val);
            }, 0);
          }

          let totalSurcharge = 0;
          let surchargeRecords: any[] = [];
          if (Array.isArray(config.surchargeKeys) && config.surchargeKeys.length > 0) {
            surchargeRecords = await tx.select().from(financePromotions)
              .where(and(
                inArray(financePromotions.id, config.surchargeKeys),
                eq(financePromotions.type, "surcharge"),
              ));
            totalSurcharge = surchargeRecords.reduce((sum, s) => {
              const val = parseFloat(s.valueAmount?.toString() || "0");
              return sum + (s.valueType === "percent" ? Math.round(baseAmount * val / 100) : val);
            }, 0);
          }

          const beforeVat = Math.max(0, baseAmount - totalPromotion + totalSurcharge);
          const vatRate = Number(config.vatRate ?? NO_VAT_RATE);
          if (!isInvoiceVatRate(vatRate)) throw new Error("Tỷ lệ VAT không hợp lệ.");
          const vatAmount = calculateInvoiceVatAmount(beforeVat, vatRate);
          const grandTotal = beforeVat + vatAmount;

          const startDateFmt = formatInvoiceDate(newSessions[0].sessionDate);
          const endDateFmt = formatInvoiceDate(newSessions[newSessions.length - 1].sessionDate);
          const scheduleShiftIds = Array.from(new Set(
            filteredSessions
              .map((session: any) => session.shiftTemplateId)
              .filter(Boolean),
          ));
          const scheduleShiftRows = scheduleShiftIds.length > 0
            ? await tx.select({
                id: shiftTemplates.id,
                startTime: shiftTemplates.startTime,
                endTime: shiftTemplates.endTime,
              }).from(shiftTemplates).where(inArray(shiftTemplates.id, scheduleShiftIds))
            : [];
          const scheduleShiftMap = new Map(
            scheduleShiftRows.map(shift => [shift.id, shift]),
          );
          const scheduleText = formatInvoiceSchedule(filteredSessions, scheduleShiftMap);
          const promoNames = promoRecords.map((p: any) => p.name).join(", ");
          const surchargeNames = surchargeRecords.map((s: any) => s.name).join(", ");
          const descParts = [
            `Học phí từ ngày ${startDateFmt} đến ${endDateFmt}`,
            `Lớp ${cls.name}`,
            `Gói học phí: ${pkg.name}`,
            scheduleText ? `Thời gian: ${scheduleText}` : null,
            promoNames ? `Khuyến mãi: ${promoNames}` : null,
            surchargeNames ? `Phụ thu: ${surchargeNames}` : null,
          ].filter(Boolean);
          const description = descParts.join(", ");

          const invoiceCode = await getNextLocationCode(cls.locationId, "PT", tx);

          const [newInvoice] = await tx.insert(invoices).values({
            code: invoiceCode,
            studentId: sid,
            classId,
            locationId: cls.locationId,
            category: "Học phí",
            totalAmount: baseAmount.toString(),
            totalPromotion: totalPromotion.toString(),
            totalSurcharge: totalSurcharge.toString(),
            grandTotal: grandTotal.toString(),
            remainingAmount: grandTotal.toString(),
            paidAmount: "0",
            status: "unpaid",
            dueDate: getBusinessDateString(),
            description,
            createdBy: userId || null,
          }).returning();

          if (newInvoice) {
            let notificationGrandTotal = grandTotal;
            let notificationStatus = "unpaid";
            const qty = sessions.length > 0 ? sessions.length : 1;
            const unitPrice = pkg.type === "buổi" ? feePerSession : totalAmountFixed;
            const tuitionSubtotal = Math.max(0, beforeVat - totalSurcharge);
            const tuitionVatAmount = calculateInvoiceVatAmount(tuitionSubtotal, vatRate);
            const surchargeVatAmount = Math.max(0, vatAmount - tuitionVatAmount);
            await tx.insert(invoiceItems).values([
              {
                invoiceId: newInvoice.id,
                packageId: pkg.id,
                packageName: pkg.name,
                packageType: pkg.type,
                unitPrice: unitPrice.toString(),
                quantity: qty,
                promotionKeys: config.promotionKeys ?? [],
                surchargeKeys: [],
                promotionAmount: totalPromotion.toString(),
                surchargeAmount: "0",
                subtotal: tuitionSubtotal.toString(),
                vatRate,
                vatAmount: tuitionVatAmount.toString(),
                category: "Học phí",
                sortOrder: 0,
              },
              ...(totalSurcharge > 0
                ? [{
                    invoiceId: newInvoice.id,
                    packageName: surchargeNames || "Phụ thu",
                    packageType: null,
                    unitPrice: totalSurcharge.toString(),
                    quantity: 1,
                    promotionKeys: [],
                    surchargeKeys: config.surchargeKeys ?? [],
                    promotionAmount: "0",
                    surchargeAmount: "0",
                    subtotal: totalSurcharge.toString(),
                    vatRate,
                    vatAmount: surchargeVatAmount.toString(),
                    category: "Phụ thu",
                    sortOrder: 1,
                  }]
                : []),
            ]);

            // Handle deposit deduction if requested
            if (config.useDeposit && grandTotal > 0) {
              // Calculate current deposit balance within the transaction
              const walletRows = await tx.select().from(studentWalletTransactions)
                .where(eq(studentWalletTransactions.studentId, sid));
              let depositBalance = 0;
              for (const row of walletRows) {
                const amt = parseFloat(row.amount as any ?? "0") || 0;
                const cat = (row.category ?? "").trim();
                if (cat === "Đặt cọc") {
                  depositBalance += row.type === "credit" ? amt : -amt;
                }
              }
              const pendingBookingReservations = await teacherBookingSchemaIsReady()
                ? await tx
                  .select({ amount: teacherBookingSlots.sessionPrice })
                  .from(teacherBookingSlots)
                  .innerJoin(teacherBookingBatches, eq(teacherBookingBatches.id, teacherBookingSlots.batchId))
                  .where(and(
                    eq(teacherBookingBatches.studentId, sid),
                    eq(teacherBookingBatches.packageSource, "new"),
                    eq(teacherBookingSlots.status, "pending"),
                  ))
                : [];
              const reservedDeposit = pendingBookingReservations.reduce(
                (sum, reservation) => sum + (Number(reservation.amount) || 0),
                0,
              );
              depositBalance = Math.max(0, depositBalance - reservedDeposit);
              if (depositBalance > 0) {
                const deductionAmt = Math.min(depositBalance, grandTotal);
                const fmtAmt = deductionAmt.toLocaleString("vi-VN") + " đ";

                // 1. Debit "Đặt cọc"
                await tx.insert(studentWalletTransactions).values({
                  studentId: sid,
                  invoiceId: newInvoice.id,
                  type: "debit",
                  amount: deductionAmt.toFixed(2),
                  category: "Đặt cọc",
                  action: `Trừ tiền đặt cọc do thanh toán hoá đơn ${newInvoice.code}: ${fmtAmt}`,
                  classId,
                  className: cls.name,
                  invoiceCode: newInvoice.code,
                  invoiceDescription: description,
                  createdBy: userId || null,
                });

                // 2. Credit "Học phí"
                await tx.insert(studentWalletTransactions).values({
                  studentId: sid,
                  invoiceId: newInvoice.id,
                  type: "credit",
                  amount: deductionAmt.toFixed(2),
                  category: "Học phí",
                  action: `Chuyển tiền từ ví đặt cọc sang Ví học phí do thanh toán hoá đơn ${newInvoice.code}: ${fmtAmt}`,
                  classId,
                  className: cls.name,
                  invoiceCode: newInvoice.code,
                  invoiceDescription: description,
                  createdBy: userId || null,
                });

                // The deposit reduces the invoice total; it is not a second
                // payment against the already-reduced amount.
                const depositTotals = calculateAutoInvoiceDepositTotals(grandTotal, depositBalance);
                notificationGrandTotal = depositTotals.grandTotal;
                notificationStatus = depositTotals.status;
                await tx.update(invoices)
                  .set({
                    grandTotal: depositTotals.grandTotal.toFixed(2),
                    deduction: depositTotals.deduction.toFixed(2),
                    paidAmount: depositTotals.paidAmount.toFixed(2),
                    remainingAmount: depositTotals.remainingAmount.toFixed(2),
                    status: depositTotals.status,
                  })
                  .where(eq(invoices.id, newInvoice.id));
              }
            }

            autoCreatedInvoices.push({
              id: newInvoice.id,
              studentId: sid,
              classId,
              code: newInvoice.code ?? null,
              grandTotal: notificationGrandTotal.toString(),
              note: newInvoice.description ?? null,
              status: notificationStatus,
            });
          }
        }
      }
    }
  });

  for (const inv of autoCreatedInvoices) {
    await distributeInvoiceFeeToSessions(inv.id, inv.studentId, inv.classId);
  }

  // The schedule flow creates invoices inside this transaction, so use the
  // same post-commit notification path as manual invoices. This covers the
  // "Xếp lịch" screens (including bulk assignment) without sending a push
  // before the invoice is committed.
  const notificationResults = await Promise.allSettled(
    autoCreatedInvoices.map((invoice) =>
      sendInvoiceCreatedNotification(
        invoice.code,
        invoice.grandTotal,
        invoice.studentId,
        userId,
        invoice.id,
        null,
        invoice.note,
        invoice.status,
      ),
    ),
  );
  notificationResults.forEach((result, index) => {
    if (result.status === "rejected") {
      console.error(
        "[InvoiceNotify] AUTO schedule creation error:",
        autoCreatedInvoices[index]?.code,
        result.reason,
      );
    }
  });
}

// ==========================================
// CLASS FORMAT SUMMARY (Tổng số lớp học - online vs offline)
// ==========================================
function buildClassLocationWhere(isSuperAdmin: boolean, allowedLocationIds: string[] | null, locationId?: string): string {
  if (locationId && locationId !== "all") {
    const safe = locationId.replace(/[^a-zA-Z0-9\-]/g, "");
    return `c.location_id = '${safe}'::uuid`;
  }
  if (isSuperAdmin || allowedLocationIds === null) return "1=1";
  if (allowedLocationIds.length === 0) return "1=0";
  const ids = allowedLocationIds.map(id => `'${id.replace(/[^a-zA-Z0-9\-]/g, "")}'`).join(",");
  return `c.location_id = ANY(ARRAY[${ids}]::uuid[])`;
}

export async function getClassFormatSummary(params: {
  isSuperAdmin: boolean;
  allowedLocationIds: string[] | null;
  locationId?: string;
  viewScope?: ClassViewScope;
}): Promise<{
  total: number;
  offline: number;
  offlinePct: number;
  online: number;
  onlinePct: number;
}> {
  const where = `${buildClassLocationWhere(params.isSuperAdmin, params.allowedLocationIds, params.locationId)} AND ${params.viewScope ? buildClassVisibilitySql(params.viewScope) : "1=1"}`;
  const queryStr = `
    SELECT
      COUNT(*) AS total,
      COUNT(*) FILTER (WHERE c.learning_format = 'offline') AS offline,
      COUNT(*) FILTER (WHERE c.learning_format = 'online')  AS online
    FROM classes c
    WHERE ${where}
  `;
  const result = await db.execute(sql.raw(queryStr));
  const row: any = result.rows[0] ?? {};
  const total   = parseInt(row.total ?? "0", 10);
  const offline = parseInt(row.offline ?? "0", 10);
  const online  = parseInt(row.online ?? "0", 10);
  return {
    total,
    offline,
    offlinePct: total > 0 ? Math.round((offline / total) * 100) : 0,
    online,
    onlinePct:  total > 0 ? Math.round((online  / total) * 100) : 0,
  };
}

// ==========================================
// CLASS STATUS SUMMARY (Trạng thái lớp học)
// ==========================================
export async function getClassStatusSummary(params: {
  isSuperAdmin: boolean;
  allowedLocationIds: string[] | null;
  locationId?: string;
  viewScope?: ClassViewScope;
}): Promise<{
  planning: number;
  recruiting: number;
  active: number;
  closed: number;
  total: number;
}> {
  const where = `${buildClassLocationWhere(params.isSuperAdmin, params.allowedLocationIds, params.locationId)} AND ${params.viewScope ? buildClassVisibilitySql(params.viewScope) : "1=1"}`;
  const queryStr = `
    SELECT
      COUNT(*) FILTER (WHERE c.status = 'planning')   AS planning,
      COUNT(*) FILTER (WHERE c.status = 'recruiting') AS recruiting,
      COUNT(*) FILTER (WHERE c.status = 'active')     AS active,
      COUNT(*) FILTER (WHERE c.status = 'closed')     AS closed,
      COUNT(*) AS total
    FROM classes c
    WHERE ${where}
  `;
  const result = await db.execute(sql.raw(queryStr));
  const row: any = result.rows[0] ?? {};
  return {
    planning:   parseInt(row.planning   ?? "0", 10),
    recruiting: parseInt(row.recruiting ?? "0", 10),
    active:     parseInt(row.active     ?? "0", 10),
    closed:     parseInt(row.closed     ?? "0", 10),
    total:      parseInt(row.total      ?? "0", 10),
  };
}

// ==========================================
// NEW CLASSES SUMMARY (Lớp học mới)
// ==========================================
export async function getNewClassesSummary(params: {
  isSuperAdmin: boolean;
  allowedLocationIds: string[] | null;
  locationId?: string;
  viewScope?: ClassViewScope;
}): Promise<{
  today: number;
  thisMonth: number;
}> {
  const where = `${buildClassLocationWhere(params.isSuperAdmin, params.allowedLocationIds, params.locationId)} AND ${params.viewScope ? buildClassVisibilitySql(params.viewScope) : "1=1"}`;
  const queryStr = `
    SELECT
      COUNT(*) FILTER (WHERE DATE(c.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh') = CURRENT_DATE) AS today,
      COUNT(*) FILTER (
        WHERE DATE_TRUNC('month', c.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')
            = DATE_TRUNC('month', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')
      ) AS this_month
    FROM classes c
    WHERE ${where}
  `;
  const result = await db.execute(sql.raw(queryStr));
  const row: any = result.rows[0] ?? {};
  return {
    today:     parseInt(row.today      ?? "0", 10),
    thisMonth: parseInt(row.this_month ?? "0", 10),
  };
}

// ==========================================
// CLASSES BY LOCATION SUMMARY (Tổng số lớp theo cơ sở)
// ==========================================
export async function getClassesByLocationSummary(params: {
  isSuperAdmin: boolean;
  allowedLocationIds: string[] | null;
  locationId?: string;
  dateFrom?: string;
  dateTo?: string;
  viewScope?: ClassViewScope;
}): Promise<{ name: string; count: number; pct: number }[]> {
  const { isSuperAdmin, allowedLocationIds, locationId, dateFrom, dateTo } = params;
  const classScopeWhere = params.viewScope ? buildClassVisibilitySql(params.viewScope) : "1=1";

  let locWhere = "1=1";
  if (locationId && locationId !== "all") {
    const safe = locationId.replace(/[^a-zA-Z0-9\-]/g, "");
    locWhere = `l.id = '${safe}'::uuid`;
  } else if (!isSuperAdmin && allowedLocationIds !== null) {
    if (allowedLocationIds.length === 0) locWhere = "1=0";
    else {
      const ids = allowedLocationIds.map(id => `'${id.replace(/[^a-zA-Z0-9\-]/g, "")}'`).join(",");
      locWhere = `l.id = ANY(ARRAY[${ids}]::uuid[])`;
    }
  }

  const dateConds: string[] = [];
  if (dateFrom) dateConds.push(`c.created_at >= '${dateFrom.replace(/[^0-9\-]/g, "")}'::date`);
  if (dateTo) dateConds.push(`c.created_at <= ('${dateTo.replace(/[^0-9\-]/g, "")}'::date + INTERVAL '1 day')`);
  const dateWhere = dateConds.length > 0 ? `AND ${dateConds.join(" AND ")}` : "";

  const queryStr = `
    SELECT l.name, COUNT(c.id)::int AS count
    FROM locations l
     LEFT JOIN classes c ON c.location_id = l.id ${dateWhere} AND ${classScopeWhere}
    WHERE ${locWhere}
    GROUP BY l.id, l.name
    ORDER BY count DESC, l.name ASC
  `;
  const result = await db.execute(sql.raw(queryStr));
  const rows = result.rows as any[];
  const total = rows.reduce((s, r) => s + (parseInt(r.count, 10) || 0), 0);
  return rows.map(r => ({
    name: r.name,
    count: parseInt(r.count, 10) || 0,
    pct: total > 0 ? Math.round(((parseInt(r.count, 10) || 0) / total) * 100) : 0,
  }));
}

// ==========================================
// MONTHLY ATTENDANCE RATE (Tỷ lệ điểm danh theo tháng — 6 tháng gần nhất)
// ==========================================
export async function getMonthlyAttendanceRate(params: {
  isSuperAdmin: boolean;
  allowedLocationIds: string[] | null;
  locationId?: string;
  months?: number;
  viewScope?: ClassViewScope;
}): Promise<{ monthKey: string; label: string; total: number; present: number; rate: number }[]> {
  const months = Math.max(1, Math.min(24, params.months ?? 6));
  const where = `${buildClassLocationWhere(params.isSuperAdmin, params.allowedLocationIds, params.locationId)} AND ${params.viewScope ? buildClassVisibilitySql(params.viewScope) : "1=1"}`;

  const queryStr = `
    WITH month_series AS (
      SELECT TO_CHAR(d, 'YYYY-MM') AS month_key,
             TO_CHAR(d, 'MM/YYYY') AS label,
             d AS month_start
      FROM generate_series(
        DATE_TRUNC('month', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh') - INTERVAL '${months - 1} months',
        DATE_TRUNC('month', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh'),
        INTERVAL '1 month'
      ) d
    ),
    session_counts AS (
      SELECT TO_CHAR(cs.session_date, 'YYYY-MM') AS month_key,
             COUNT(*)::int AS total,
             COUNT(*) FILTER (WHERE ss.attendance_status = 'present')::int AS present,
             COUNT(*) FILTER (WHERE ss.attendance_status = 'absent')::int AS absent
      FROM student_sessions ss
      JOIN class_sessions cs ON cs.id = ss.class_session_id
      JOIN classes c ON c.id = ss.class_id
      WHERE ${where}
        AND cs.session_date >= (DATE_TRUNC('month', NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh') - INTERVAL '${months - 1} months')::date
      GROUP BY month_key
    )
    SELECT m.month_key, m.label,
           COALESCE(sc.total,   0) AS total,
           COALESCE(sc.present, 0) AS present,
           COALESCE(sc.absent,  0) AS absent
    FROM month_series m
    LEFT JOIN session_counts sc ON sc.month_key = m.month_key
    ORDER BY m.month_start ASC
  `;
  const result = await db.execute(sql.raw(queryStr));
  return (result.rows as any[]).map(r => {
    const total   = parseInt(r.total   ?? "0", 10);
    const present = parseInt(r.present ?? "0", 10);
    const absent  = parseInt(r.absent  ?? "0", 10);
    const marked  = present + absent;
    const rate    = marked > 0 ? Math.round((present / marked) * 100) : 0;
    return { monthKey: r.month_key, label: r.label, total, present, rate };
  });
}

// ==========================================
// CLASSES BY TEACHER (Tổng số lớp của từng giáo viên)
// ==========================================
export async function getClassesByTeacherSummary(params: {
  isSuperAdmin: boolean;
  allowedLocationIds: string[] | null;
  locationId?: string;
  limit?: number;
  dateFrom?: string;
  dateTo?: string;
  viewScope?: ClassViewScope;
}): Promise<{ name: string; count: number; pct: number }[]> {
  const where = `${buildClassLocationWhere(params.isSuperAdmin, params.allowedLocationIds, params.locationId)} AND ${params.viewScope ? buildClassVisibilitySql(params.viewScope) : "1=1"}`;
  const limit = Math.max(1, Math.min(50, params.limit ?? 10));
  const dateConds: string[] = [];
  if (params.dateFrom) dateConds.push(`c.created_at >= '${params.dateFrom.replace(/[^0-9\-]/g, "")}'::date`);
  if (params.dateTo) dateConds.push(`c.created_at <= ('${params.dateTo.replace(/[^0-9\-]/g, "")}'::date + INTERVAL '1 day')`);
  const dateWhere = dateConds.length > 0 ? `AND ${dateConds.join(" AND ")}` : "";
  const queryStr = `
    SELECT s.full_name AS name, COUNT(c.id)::int AS count
    FROM staff s
    JOIN classes c ON s.id = ANY(c.teacher_ids) AND ${where} ${dateWhere}
    GROUP BY s.id, s.full_name
    HAVING COUNT(c.id) > 0
    ORDER BY count DESC, s.full_name ASC
    LIMIT ${limit}
  `;
  const result = await db.execute(sql.raw(queryStr));
  const rows = result.rows as any[];
  const total = rows.reduce((s, r) => s + (parseInt(r.count, 10) || 0), 0);
  return rows.map(r => ({
    name: r.name,
    count: parseInt(r.count, 10) || 0,
    pct: total > 0 ? Math.round(((parseInt(r.count, 10) || 0) / total) * 100) : 0,
  }));
}

// ==========================================
// SESSIONS BY TEACHER (Tổng số ca dạy của từng giáo viên)
// ==========================================
export async function getSessionsByTeacherSummary(params: {
  isSuperAdmin: boolean;
  allowedLocationIds: string[] | null;
  locationId?: string;
  limit?: number;
  dateFrom?: string;
  dateTo?: string;
  viewScope?: ClassViewScope;
}): Promise<{ name: string; count: number; pct: number }[]> {
  const where = `${buildClassLocationWhere(params.isSuperAdmin, params.allowedLocationIds, params.locationId)} AND ${params.viewScope ? buildClassVisibilitySql(params.viewScope) : "1=1"}`;
  const limit = Math.max(1, Math.min(50, params.limit ?? 10));
  const dateConds: string[] = [];
  if (params.dateFrom) dateConds.push(`cs.session_date >= '${params.dateFrom.replace(/[^0-9\-]/g, "")}'::date`);
  if (params.dateTo) dateConds.push(`cs.session_date <= '${params.dateTo.replace(/[^0-9\-]/g, "")}'::date`);
  const dateWhere = dateConds.length > 0 ? `AND ${dateConds.join(" AND ")}` : "";
  const queryStr = `
    SELECT s.full_name AS name, COUNT(cs.id)::int AS count
    FROM staff s
    JOIN class_sessions cs ON s.id = ANY(cs.teacher_ids) ${dateWhere}
    JOIN classes c ON c.id = cs.class_id AND ${where}
    GROUP BY s.id, s.full_name
    HAVING COUNT(cs.id) > 0
    ORDER BY count DESC, s.full_name ASC
    LIMIT ${limit}
  `;
  const result = await db.execute(sql.raw(queryStr));
  const rows = result.rows as any[];
  const total = rows.reduce((s, r) => s + (parseInt(r.count, 10) || 0), 0);
  return rows.map(r => ({
    name: r.name,
    count: parseInt(r.count, 10) || 0,
    pct: total > 0 ? Math.round(((parseInt(r.count, 10) || 0) / total) * 100) : 0,
  }));
}
