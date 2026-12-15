import type { Express } from "express";
import { storage } from "../storage";
import { splitClassFromSession } from "../storage/class.storage";
import { createActivityLog, getActivityLogs } from "../storage/activity-log.storage";
import { applyCourseProgramContentsToSessions, getClassFormatSummary, getClassStatusSummary, getNewClassesSummary, getClassesByLocationSummary, getMonthlyAttendanceRate, getClassesByTeacherSummary, getSessionsByTeacherSummary, getMakeupClassEligibility, getMakeupStartOptions } from "../storage/class.storage";
import {
  studentSessionClassJoinCondition,
  studentSessionClassRangeJoinCondition,
} from "../lib/student-session-schedule-range";
import { api } from "@shared/routes";
import { z } from "zod";
import { scoreSheetAssessmentSchema } from "@shared/score-sheet-assessment";
import { scoreSheetTemplateSchema } from "@shared/score-sheet-template";
import { createScoreSheetAssessmentForTemplate as createScoreSheetAssessmentFromTemplate } from "../lib/score-sheet-assignment";
import { db, pool } from "../db";
import { classSessions, classSessionTeacherAssignments, studentSessions, freeClassRegistrations, freeClassDayAssignments, students, classes, studentClasses, staff, staffAssignments, departments, studentLocations, classGradeBooks, classGradeBookScores, classGradeBookStudentComments, users, roles, scoreSheets, scoreSheetItems, scoreCategories, locations, invoiceSessionAllocations, sessionContents, studentSessionContents, shiftTemplates, invoices, invoiceItems, courseFeePackages, financePromotions, evaluationCriteria, evaluationSubCriteria, courseProgramContents, examSubmissions, centerConfig, publicHolidays } from "@shared/schema";
import { eq, and, sql, inArray, avg, between, gte, lte, gt, desc, asc, or, ilike, isNotNull, isNull, ne } from "drizzle-orm";
import {
  formatEvaluationExclusionViolation,
  formatEvaluationCheckboxGroupViolation,
  getEvaluationCheckboxGroupStates,
  getEvaluationExclusionViolation,
} from "@shared/evaluation-checkbox-limits";
import { sendAttendanceNotificationWithLimit, sendReviewNotification, sendContentNotification } from "../lib/attendance-notification";
import { enforceAttendanceTimeLimit, getStaffRoleIds } from "../lib/attendance-limit";
import { sendNotificationToMany } from "../lib/notification";
import { emitToUser } from "../lib/ws-hub";
import { sendUpdateSessionNotification, sendCancelSessionNotification, sendUpdateCycleNotification, sendExcludeDatesNotification } from "../lib/schedule-notification";
import { notificationService } from "../application/notification/services/NotificationService";
import { buildClassVisibilityCondition, buildClassVisibilitySql, canViewClass, resolveClassViewAccess, type ClassViewScope } from "../lib/class-access";
import { sendInvoiceCreatedNotification } from "../lib/invoice-notification";
import { formatClassLabel } from "../lib/class-label";
import { getBusinessDateString } from "../lib/business-date";
import { getNextLocationCode } from "../storage/finance.storage";
import { recordFreeClassWalletTransition } from "../storage/free-class-wallet.storage";
import { buildTeacherTimeAssignments, getShiftScheduleKey } from "@shared/teacher-time-assignments";
import { resolveTeacherAttendanceScope } from "../lib/teacher-attendance-access";
import { canScheduleWrite, isScheduleEntryVisible } from "@shared/schedule-access";
import { getPreferredSystemTrainingTeacherRoleId } from "@shared/teacher-role-priority";
import { canUseMySpaceCalendarAction } from "@shared/my-space-calendar-permissions";
import { mergeSelectedTeacherRoleIds } from "../storage/teacher-role-updates";
import { getAutoInvoicePolicy, resolveAutoInvoiceValue } from "../lib/auto-invoice-policy";
import { calculateInvoiceVatAmount, isInvoiceVatRate, NO_VAT_RATE } from "@shared/invoice-vat";
import {
  canRunPastScheduleForRequest,
  isPastScheduleDate,
} from "../lib/past-schedule-policy";
import {
  canToggleSessionReviewPublication,
  getSessionReviewPublicationPolicy,
} from "../lib/session-review-publication-policy";

async function resolveStaffFullName(userId: string | undefined | null): Promise<string | null> {
  if (!userId) return null;
  const [row] = await db.select({ fullName: staff.fullName }).from(staff).where(eq(staff.userId, userId)).limit(1);
  return row?.fullName ?? null;
}

/** Thin wrapper: resolves roleIds from req then delegates to the shared enforcer. */
async function checkAttendanceLimitForSession(classSessionId: string, req: any): Promise<void> {
  const userRoleIds: string[] = req.roleIds ?? [];
  await enforceAttendanceTimeLimit(classSessionId, userRoleIds, req.isSuperAdmin ?? false);
}

async function getStaffAssignedClassSessionIds(req: any, classSessionIds: string[]): Promise<Set<string>> {
  const staffId = req.staffId as string | null | undefined;
  const sessionIds = [...new Set(classSessionIds.filter(Boolean))];
  if (!staffId || sessionIds.length === 0) return new Set();

  const rows = await db
    .select({ id: classSessions.id })
    .from(classSessions)
    .leftJoin(
      classSessionTeacherAssignments,
      eq(classSessionTeacherAssignments.classSessionId, classSessions.id),
    )
    .where(and(
      inArray(classSessions.id, sessionIds),
      or(
        sql`${staffId} = ANY(COALESCE(${classSessions.teacherIds}, ARRAY[]::uuid[]))`,
        eq(classSessionTeacherAssignments.teacherId, staffId),
      ),
    ));

  return new Set(rows.map((row) => row.id));
}

const CLASSES_RESOURCE = "/classes";
const MY_SPACE_CALENDAR_RESOURCE = "/my-space/calendar";
const SCORE_SHEET_TEMPLATE_SETTINGS_KEY = "scoreSheetTemplates";
const SCORE_SHEET_ASSESSMENTS_SETTINGS_KEY = "scoreSheetAssessments";

function isMySpaceCalendarClassSessionRoute(req: any): boolean {
  return String(req.path ?? "").startsWith("/api/my-space/calendar/class-sessions/");
}

async function assertMySpaceCalendarSessionPermission(
  req: any,
  res: any,
  classSessionId: string,
  action: "canView" | "canCreate" | "canEdit" | "canDelete",
): Promise<boolean> {
  const user = req.user as { username?: string } | undefined;
  if (req.isSuperAdmin === true || user?.username === "admin") return true;

  const [session] = await db
    .select({ id: classSessions.id })
    .from(classSessions)
    .where(eq(classSessions.id, classSessionId))
    .limit(1);
  if (!session) {
    res.status(404).json({ message: "Không tìm thấy buổi học." });
    return false;
  }

  const assignedSessionIds = await getStaffAssignedClassSessionIds(req, [classSessionId]);
  if (!assignedSessionIds.has(classSessionId)) {
    res.status(403).json({ message: "Bạn không được phân công buổi học này." });
    return false;
  }

  const permissions = await storage.getEffectivePermissions(
    req.roleIds ?? [],
    MY_SPACE_CALENDAR_RESOURCE,
  );
  const allowed = canUseMySpaceCalendarAction(permissions, action);
  if (allowed) return true;

  res.status(403).json({
    message: action === "canCreate"
      ? "Bạn không có quyền thêm học viên trong Lịch cá nhân."
      : action === "canEdit"
        ? "Bạn không có quyền sửa nội dung trong Lịch cá nhân."
        : action === "canDelete"
          ? "Bạn không có quyền xóa nội dung trong Lịch cá nhân."
        : "Bạn không có quyền xem Lịch cá nhân.",
  });
  return false;
}

async function createScoreSheetAssessmentForTemplate(options: {
  templateId: string;
  reuseAssessmentId: string | null;
  classCode: string;
  fromSessionIndex: number;
  toSessionIndex: number;
}) {
  return createScoreSheetAssessmentFromTemplate(options);
}

function getBangkokDateString(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

async function assertNoPastScheduleDates(
  req: any,
  res: any,
  dates: unknown[],
): Promise<boolean> {
  if (await canRunPastScheduleForRequest(req)) return true;
  if (!dates.some((date) => isPastScheduleDate(date))) return true;
  res.status(403).json({
    message: "Bạn không có quyền thao tác với lịch học trước hôm nay.",
  });
  return false;
}

async function assertNoPastClassSessions(
  req: any,
  res: any,
  classId: string,
  fromIndex: number,
  toIndex: number,
): Promise<boolean> {
  const sessions = await db.select({ sessionDate: classSessions.sessionDate })
    .from(classSessions)
    .where(and(
      eq(classSessions.classId, classId),
      between(classSessions.sessionIndex, Math.min(fromIndex, toIndex), Math.max(fromIndex, toIndex)),
    ));
  return assertNoPastScheduleDates(req, res, sessions.map((session) => session.sessionDate));
}

async function assertTransferHasNoPastSessions(req: any, res: any, data: {
  studentId: string;
  fromClassId: string;
  toClassId: string;
  fromSessionIndex: number;
  toSessionIndex: number;
  transferCount: number;
  targetTransferCount?: number;
}): Promise<boolean> {
  if (await canRunPastScheduleForRequest(req)) return true;
  const sourceSessions = await db.select({ sessionDate: classSessions.sessionDate })
    .from(studentSessions)
    .innerJoin(classSessions, eq(studentSessions.classSessionId, classSessions.id))
    .where(and(
      eq(studentSessions.studentId, data.studentId),
      eq(studentSessions.classId, data.fromClassId),
      sql`${classSessions.sessionIndex} >= ${data.fromSessionIndex}`,
      sql`${studentSessions.status} NOT IN ('transferred', 'cancelled')`,
    ))
    .orderBy(asc(classSessions.sessionIndex))
    .limit(data.transferCount);

  const targetPool = await db.select({
    id: classSessions.id,
    sessionDate: classSessions.sessionDate,
  })
    .from(classSessions)
    .where(and(
      eq(classSessions.classId, data.toClassId),
      eq(classSessions.status, "scheduled"),
      sql`${classSessions.sessionIndex} >= ${data.toSessionIndex}`,
    ))
    .orderBy(asc(classSessions.sessionIndex));
  const existingTargets = targetPool.length
    ? await db.select({ classSessionId: studentSessions.classSessionId })
      .from(studentSessions)
      .where(and(
        eq(studentSessions.studentId, data.studentId),
        inArray(studentSessions.classSessionId, targetPool.map((session) => session.id)),
        sql`${studentSessions.status} NOT IN ('transferred', 'cancelled')`,
      ))
    : [];
  const occupiedIds = new Set(existingTargets.map((session) => session.classSessionId));
  const targetSessions = targetPool
    .filter((session) => !occupiedIds.has(session.id))
    .slice(0, data.targetTransferCount ?? data.transferCount);
  return assertNoPastScheduleDates(req, res, [
    ...sourceSessions.map((session) => session.sessionDate),
    ...targetSessions.map((session) => session.sessionDate),
  ]);
}

async function getClassReadScope(
  req: any,
  includeSchedulePermissions = false,
): Promise<{ scope: ClassViewScope; canView: boolean; canViewAll: boolean }> {
  return resolveClassViewAccess(req, includeSchedulePermissions);
}

async function assertClassReadable(
  req: any,
  res: any,
  classId: string,
  includeSchedulePermissions = false,
): Promise<boolean> {
  // Student routes use their existing enrollment-based access rules.
  if (req.isStudent) return true;

  const access = await getClassReadScope(req, includeSchedulePermissions);
  if (!access.canView && !access.canViewAll) {
    res.status(403).json({ message: "Bạn không có quyền xem lớp học." });
    return false;
  }
  if (!(await canViewClass(access.scope, classId))) {
    res.status(403).json({ message: "Bạn không có quyền xem lớp học này." });
    return false;
  }
  return true;
}

type FreeClassAccessContext = {
  registrationId?: string;
  studentClassId?: string;
  date?: string;
};

async function isAssignedToFreeClass(
  req: any,
  classId: string,
  context: FreeClassAccessContext = {},
): Promise<boolean> {
  if (req.isSuperAdmin || (req.user as any)?.username === "admin") return true;
  const staffId = req.staffId as string | null | undefined;
  if (!staffId) return false;

  const registrationConditions = [
    eq(freeClassRegistrations.classId, classId),
    eq(freeClassRegistrations.teacherId, staffId),
  ];
  if (context.registrationId) {
    registrationConditions.push(eq(freeClassRegistrations.id, context.registrationId));
  }
  if (context.studentClassId) {
    registrationConditions.push(eq(freeClassRegistrations.studentClassId, context.studentClassId));
  }
  if (context.date) {
    registrationConditions.push(eq(freeClassRegistrations.registrationDate, context.date));
  }

  const [row] = await db
    .select({ id: classes.id })
    .from(classes)
    .leftJoin(freeClassRegistrations, eq(freeClassRegistrations.classId, classes.id))
    .where(and(
      eq(classes.id, classId),
      eq(classes.classType, "free"),
      or(
        sql`${staffId} = ANY(COALESCE(${classes.teacherIds}, ARRAY[]::uuid[]))`,
        and(...registrationConditions),
      ),
    ))
    .limit(1);

  return !!row;
}

async function isAssignedToEffectiveFreeClassContext(
  req: any,
  classId: string,
  context: FreeClassAccessContext = {},
): Promise<boolean> {
  const staffId = req.staffId as string | null | undefined;
  if (!staffId) return false;

  let registration:
    | { studentClassId: string; registrationDate: string; teacherId: string | null }
    | undefined;
  if (context.registrationId) {
    [registration] = await db
      .select({
        studentClassId: freeClassRegistrations.studentClassId,
        registrationDate: freeClassRegistrations.registrationDate,
        teacherId: freeClassRegistrations.teacherId,
      })
      .from(freeClassRegistrations)
      .where(and(
        eq(freeClassRegistrations.id, context.registrationId),
        eq(freeClassRegistrations.classId, classId),
      ))
      .limit(1);
    if (!registration) return false;
  } else if (context.studentClassId && context.date) {
    [registration] = await db
      .select({
        studentClassId: freeClassRegistrations.studentClassId,
        registrationDate: freeClassRegistrations.registrationDate,
        teacherId: freeClassRegistrations.teacherId,
      })
      .from(freeClassRegistrations)
      .where(and(
        eq(freeClassRegistrations.classId, classId),
        eq(freeClassRegistrations.studentClassId, context.studentClassId),
        eq(freeClassRegistrations.registrationDate, context.date),
      ))
      .limit(1);
    if (!registration) return false;
  }

  if (registration?.teacherId) return registration.teacherId === staffId;

  const date = registration?.registrationDate ?? context.date;
  if (date) {
    const [dayAssignment] = await db
      .select({ teacherId: freeClassDayAssignments.teacherId })
      .from(freeClassDayAssignments)
      .where(and(
        eq(freeClassDayAssignments.classId, classId),
        eq(freeClassDayAssignments.assignmentDate, date),
      ))
      .limit(1);
    if (dayAssignment?.teacherId) return dayAssignment.teacherId === staffId;
  }

  const [classRow] = await db
    .select({ teacherIds: classes.teacherIds })
    .from(classes)
    .where(and(eq(classes.id, classId), eq(classes.classType, "free")))
    .limit(1);
  return (classRow?.teacherIds ?? []).includes(staffId);
}

async function assertFreeClassReadable(
  req: any,
  res: any,
  classId: string,
  context: FreeClassAccessContext = {},
  includeSchedulePermissions = false,
): Promise<boolean> {
  if (req.isStudent) return true;

  const access = await getClassReadScope(req, includeSchedulePermissions);
  const hasRegularReadAccess =
    (access.canView || access.canViewAll) &&
    await canViewClass(access.scope, classId);
  let assignedToFreeClassDay = false;
  if (includeSchedulePermissions && req.staffId) {
    const assignmentConditions = [
      eq(freeClassDayAssignments.classId, classId),
      eq(freeClassDayAssignments.teacherId, req.staffId),
    ];
    if (context.date) {
      assignmentConditions.push(eq(freeClassDayAssignments.assignmentDate, context.date));
    }
    const [assignment] = await db
      .select({ id: freeClassDayAssignments.id })
      .from(freeClassDayAssignments)
      .where(and(...assignmentConditions))
      .limit(1);
    assignedToFreeClassDay = !!assignment;
  }
  if (
    hasRegularReadAccess ||
    assignedToFreeClassDay ||
    await isAssignedToFreeClass(req, classId, context)
  ) {
    return true;
  }

  res.status(403).json({ message: "Bạn không có quyền xem lớp học." });
  return false;
}

async function assertFreeClassEditable(
  req: any,
  res: any,
  classId: string,
  context: FreeClassAccessContext = {},
  action: "canCreate" | "canEdit" | "canDelete" = "canEdit",
  allowAssignedDayTeacher = false,
): Promise<boolean> {
  if (!(await assertFreeClassReadable(req, res, classId, context, true))) return false;

  const [schedulePermissions, classPermissions] = await Promise.all([
    storage.getEffectivePermissions(req.roleIds ?? [], "/schedule"),
    getClassPermissions(req),
  ]);
  const assignedTeacherCanWrite = allowAssignedDayTeacher
    ? await isAssignedToEffectiveFreeClassContext(req, classId, context)
    : await isAssignedToFreeClass(req, classId, context);
  if (
    canScheduleWrite(schedulePermissions, action)
    || canScheduleWrite(classPermissions, action)
    || assignedTeacherCanWrite
  ) {
    return true;
  }

  res.status(403).json({ message: "Bạn không có quyền cập nhật lịch lớp." });
  return false;
}

async function assertClassSessionReadable(
  req: any,
  res: any,
  classSessionId: string,
  includeSchedulePermissions = false,
): Promise<boolean> {
  if (req.isStudent) return true;
  const [row] = await db
    .select({ classId: classSessions.classId })
    .from(classSessions)
    .where(eq(classSessions.id, classSessionId))
    .limit(1);
  if (!row) {
    res.status(404).json({ message: "Không tìm thấy buổi học." });
    return false;
  }
  return assertClassReadable(req, res, row.classId, includeSchedulePermissions);
}

async function getClassPermissions(req: any) {
  if (req.isSuperAdmin) {
    return { canView: true, canViewAll: true, canCreate: true, canEdit: true, canDelete: true };
  }
  return storage.getEffectivePermissions(req.roleIds || [], CLASSES_RESOURCE);
}

async function assertScheduleMutationPermission(
  req: any,
  res: any,
  action: "canCreate" | "canEdit" | "canDelete",
  legacyPermissions: Array<{ resource: string; action: "canCreate" | "canEdit" | "canDelete" }> = [],
  scopeClassId?: string,
): Promise<boolean> {
  const user = req.user as { username?: string } | undefined;
  if (req.isSuperAdmin === true || user?.username === "admin") return true;
  let resolvedClassId = scopeClassId ?? req.params?.classId;
  if (!resolvedClassId && String(req.originalUrl ?? req.path ?? "").startsWith("/api/classes/")) {
    resolvedClassId = req.params?.id;
  }
  if (!resolvedClassId) {
    const classSessionId = req.params?.classSessionId ?? req.params?.sessionId;
    if (classSessionId) {
      const [session] = await db.select({ classId: classSessions.classId })
        .from(classSessions).where(eq(classSessions.id, classSessionId)).limit(1);
      if (session) resolvedClassId = session.classId;
    }
  }
  if (resolvedClassId && !(await assertClassReadable(req, res, resolvedClassId, true))) return false;

  const [schedulePermissions, classPermissions, ...legacyPermissionSets] = await Promise.all([
    storage.getEffectivePermissions(req.roleIds ?? [], "/schedule"),
    getClassPermissions(req),
    ...legacyPermissions.map(({ resource }) =>
      storage.getEffectivePermissions(req.roleIds ?? [], resource),
    ),
  ]);
  if (
    canScheduleWrite(schedulePermissions, action)
    || canScheduleWrite(classPermissions, action)
    || legacyPermissions.some((permission, index) => (
      legacyPermissionSets[index]?.[permission.action] === true
    ))
  ) return true;

  res.status(403).json({ message: "Bạn không có quyền chỉnh sửa lịch học." });
  return false;
}

function isMySpaceScoreSheetGradeBookRoute(req: any): boolean {
  return String(req.path ?? "").startsWith("/api/my-space/score-sheet/classes/");
}

async function assertMySpaceScoreSheetPermission(
  req: any,
  res: any,
  action: "canView" | "canCreate" | "canEdit" | "canDelete",
  classId: string,
): Promise<boolean> {
  const user = req.user as { username?: string } | undefined;
  if (req.isSuperAdmin === true || user?.username === "admin") return true;

  if (!(await assertClassReadable(req, res, classId, true))) return false;

  const permissions = await storage.getEffectivePermissions(
    req.roleIds ?? [],
    "/my-space/score-sheet",
  );
  const allowed = action === "canView"
    ? true
    : action === "canCreate"
      ? permissions.canCreate
      : action === "canEdit"
        ? permissions.canEdit
        : false;

  if (allowed) return true;

  const actionLabel = {
    canView: "xem",
    canCreate: "thêm",
    canEdit: "sửa",
    canDelete: "xóa",
  }[action];
  res.status(403).json({ message: `Bạn không có quyền ${actionLabel} bảng điểm trong My Space.` });
  return false;
}

const SCHEDULE_WEEKDAY_LABELS = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];

function formatScheduleDate(dateStr: string | null | undefined): string {
  if (!dateStr) return "";
  const parts = dateStr.split("-");
  if (parts.length !== 3) return dateStr;
  const [y, m, d] = parts;
  return `${d}/${m}/${y.slice(2)}`;
}

async function resolveStaffUserIds(staffIds: string[]): Promise<string[]> {
  if (!staffIds.length) return [];
  const rows = await db.select({ userId: staff.userId }).from(staff).where(inArray(staff.id, staffIds));
  return rows.map(r => r.userId).filter(Boolean) as string[];
}

async function resolveEnrolledStudentUserIds(classId: string): Promise<string[]> {
  const scs = await db.select({ studentId: studentClasses.studentId }).from(studentClasses).where(eq(studentClasses.classId, classId));
  if (!scs.length) return [];
  const studentIds = scs.map(s => s.studentId);
  const rows = await db.select({ userId: students.userId }).from(students).where(inArray(students.id, studentIds));
  return rows.map(r => r.userId).filter(Boolean) as string[];
}

async function resolveStudentUserIdsInSessionRange(classId: string, fromIndex: number, toIndex: number): Promise<string[]> {
  const sessions = await db.select({ id: classSessions.id }).from(classSessions).where(and(
    eq(classSessions.classId, classId),
    between(classSessions.sessionIndex, fromIndex, toIndex),
  ));
  if (!sessions.length) return [];
  const sessionIds = sessions.map(s => s.id);
  const sRows = await db.selectDistinct({ studentId: studentSessions.studentId }).from(studentSessions).where(inArray(studentSessions.classSessionId, sessionIds));
  if (!sRows.length) return [];
  const studentIds = sRows.map(r => r.studentId).filter(Boolean) as string[];
  const uRows = await db.select({ userId: students.userId }).from(students).where(inArray(students.id, studentIds));
  return uRows.map(r => r.userId).filter(Boolean) as string[];
}

/**
 * Fire-and-forget: push "calendar_updated" qua WebSocket đến tất cả giáo viên
 * và học viên của một lớp để client tự invalidate cache lịch cá nhân.
 * Không bao giờ throw — mọi lỗi được nuốt im lặng.
 */
async function emitCalendarUpdateForClass(classId: string): Promise<void> {
  try {
    const [classData] = await db
      .select({ teacherIds: classes.teacherIds })
      .from(classes)
      .where(eq(classes.id, classId))
      .limit(1);

    // Gom teacher IDs từ class + từ các sessions (sessions có thể có GV khác với class default)
    const sessionTeacherRows = await db
      .select({ teacherIds: classSessions.teacherIds })
      .from(classSessions)
      .where(and(eq(classSessions.classId, classId), sql`${classSessions.status} != 'cancelled'`))
      .limit(100);
    const freeDayTeacherRows = await db
      .select({ teacherId: freeClassDayAssignments.teacherId })
      .from(freeClassDayAssignments)
      .where(and(
        eq(freeClassDayAssignments.classId, classId),
        isNotNull(freeClassDayAssignments.teacherId),
      ));
    const freeRegistrationTeacherRows = await db
      .select({ teacherId: freeClassRegistrations.teacherId })
      .from(freeClassRegistrations)
      .where(and(
        eq(freeClassRegistrations.classId, classId),
        isNotNull(freeClassRegistrations.teacherId),
      ));

    const allStaffIds = [
      ...(classData?.teacherIds ?? []),
      ...sessionTeacherRows.flatMap(s => s.teacherIds ?? []),
      ...freeDayTeacherRows.map(row => row.teacherId).filter(Boolean),
      ...freeRegistrationTeacherRows.map(row => row.teacherId).filter(Boolean),
    ];
    const uniqueStaffIds = [...new Set(allStaffIds)];

    const [staffUserIds, studentUserIds] = await Promise.all([
      uniqueStaffIds.length > 0 ? resolveStaffUserIds(uniqueStaffIds) : Promise.resolve([]),
      resolveEnrolledStudentUserIds(classId),
    ]);

    const allUserIds = [...new Set([...staffUserIds, ...studentUserIds])];
    const payload = { type: "calendar_updated" };
    for (const uid of allUserIds) emitToUser(uid, payload);
  } catch {
    // fire-and-forget — không bao giờ ảnh hưởng đến response chính
  }
}

type CycleTeacherInfo = { name: string; code: string };
type CycleSessionInfo = { sessionIndex: number | null; weekday: number; sessionDate: string; startTime: string | null; teachers: CycleTeacherInfo[] };

type StudentCycleSessionLog = {
  sessionIndex: number | null;
  sessionDate: string;
  weekday: number;
  startTime: string | null;
  endTime: string | null;
  attendanceStatus: string | null;
};

type StudentCycleSessionRow = StudentCycleSessionLog & {
  id: string;
  classSessionId: string;
};

async function fetchStudentCycleSessionRows(
  studentClassId: string,
  fromSessionOrder: number,
): Promise<StudentCycleSessionRow[]> {
  const rows = await db.select({
    id: studentSessions.id,
    classSessionId: studentSessions.classSessionId,
    sessionIndex: classSessions.sessionIndex,
    sessionDate: classSessions.sessionDate,
    weekday: classSessions.weekday,
    startTime: shiftTemplates.startTime,
    endTime: shiftTemplates.endTime,
    attendanceStatus: studentSessions.attendanceStatus,
  })
    .from(studentSessions)
    .innerJoin(classSessions, eq(classSessions.id, studentSessions.classSessionId))
    .leftJoin(shiftTemplates, eq(shiftTemplates.id, classSessions.shiftTemplateId))
    .where(and(
      eq(studentSessions.studentClassId, studentClassId),
      gte(studentSessions.sessionOrder, fromSessionOrder),
    ))
    .orderBy(asc(classSessions.sessionIndex), asc(classSessions.sessionDate));

  return rows.map((row) => ({
    id: row.id,
    classSessionId: row.classSessionId,
    sessionIndex: row.sessionIndex ?? null,
    sessionDate: row.sessionDate,
    // The activity-log UI uses JavaScript's 0–6 weekday convention.
    weekday: row.weekday === 7 ? 0 : (row.weekday ?? 0),
    startTime: row.startTime ?? null,
    endTime: row.endTime ?? null,
    attendanceStatus: row.attendanceStatus ?? null,
  }));
}

async function fetchSessionsWithTeachers(classId: string, fromIndex: number, toIndex: number): Promise<CycleSessionInfo[]> {
  const rows = await db.select({
    sessionIndex: classSessions.sessionIndex,
    weekday: classSessions.weekday,
    sessionDate: classSessions.sessionDate,
    startTime: shiftTemplates.startTime,
    teacherIds: classSessions.teacherIds,
  }).from(classSessions)
    .leftJoin(shiftTemplates, eq(classSessions.shiftTemplateId, shiftTemplates.id))
    .where(and(eq(classSessions.classId, classId), between(classSessions.sessionIndex, fromIndex, toIndex)))
    .orderBy(asc(classSessions.sessionIndex));

  const allIds = new Set<string>();
  for (const r of rows) { (r.teacherIds ?? []).forEach(id => allIds.add(id)); }
  const staffMap = new Map<string, CycleTeacherInfo>();
  if (allIds.size > 0) {
    const staffRows = await db.select({ id: staff.id, fullName: staff.fullName, code: staff.code })
      .from(staff).where(inArray(staff.id, [...allIds]));
    for (const s of staffRows) staffMap.set(s.id, { name: s.fullName ?? "", code: s.code ?? "" });
  }

  return rows.map(s => ({
    sessionIndex: s.sessionIndex,
    weekday: s.weekday,
    sessionDate: s.sessionDate,
    startTime: s.startTime ?? null,
    teachers: (s.teacherIds ?? []).map(id => staffMap.get(id)).filter(Boolean) as CycleTeacherInfo[],
  }));
}

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

async function sendGradeBookPublishedNotification(
  classId: string,
  gradeBookId: string,
  title: string,
  creatorUserId: string | null,
  studentIds: string[]
): Promise<void> {
  const uniqueStudentIds = [...new Set(studentIds)].filter(Boolean);
  if (!uniqueStudentIds.length) return;

  const [classRow] = await db.select({ name: classes.name, classCode: classes.classCode })
    .from(classes).where(eq(classes.id, classId)).limit(1);
  const className = formatClassLabel(classRow?.name, classRow?.classCode, "");

  let teacherLabel = "Giáo viên";
  if (creatorUserId) {
    const [staffRow] = await db.select({ fullName: staff.fullName, code: staff.code })
      .from(staff).where(eq(staff.userId, creatorUserId)).limit(1);
    if (staffRow) teacherLabel = `Giáo viên: ${staffRow.fullName} (${staffRow.code})`;
  }

  const studentRows = await db
    .select({ id: students.id, userId: students.userId, fullName: students.fullName })
    .from(students).where(inArray(students.id, uniqueStudentIds));

  const recipientUserIds = studentRows.map(r => r.userId).filter(Boolean) as string[];
  if (recipientUserIds.length > 0) {
    await sendNotificationToMany(recipientUserIds, {
      title: "Thông báo bảng điểm",
      content: `${teacherLabel} vừa gửi Bảng điểm: ${title}, Lớp ${className}`,
      category: "schedule",
      referenceId: classId,
      referenceType: "score_sheet",
      deeplink: {
        screen: "ScoreSheet",
        params: { classId },
      },
    });
  }

  // Notification Engine — per student with individual score
  try {
    const [center] = await db.select({ id: centerConfig.id }).from(centerConfig).limit(1);
    if (!center?.id) return;

    // Get the gradeBook's scoreSheetId to find formula-based (computed) categories
    const [gradeBookRow] = await db
      .select({ scoreSheetId: classGradeBooks.scoreSheetId })
      .from(classGradeBooks)
      .where(eq(classGradeBooks.id, gradeBookId))
      .limit(1);

    // Find categoryIds that are truly computed (e.g. "tong") — exclude from sum
    // Mirror the frontend logic: a category is computed only if it has a non-empty formula
    // that is NOT a self-reference like "= code" or "=code"
    const formulaCategoryIds = new Set<string>();
    if (gradeBookRow?.scoreSheetId) {
      const sheetItems = await db
        .select({
          categoryId: scoreSheetItems.categoryId,
          formula: scoreSheetItems.formula,
          categoryCode: scoreCategories.code,
        })
        .from(scoreSheetItems)
        .leftJoin(scoreCategories, eq(scoreSheetItems.categoryId, scoreCategories.id))
        .where(eq(scoreSheetItems.scoreSheetId, gradeBookRow.scoreSheetId));
      for (const item of sheetItems) {
        const f = (item.formula || "").trim();
        const code = item.categoryCode || "";
        const isSelfRef = f === `= ${code}` || f === `=${code}`;
        if (f && !isSelfRef) {
          formulaCategoryIds.add(item.categoryId);
        }
      }
    }

    // Query all scores for this grade book, excluding formula/computed categories
    const allScores = await db
      .select({ studentId: classGradeBookScores.studentId, categoryId: classGradeBookScores.categoryId, score: classGradeBookScores.score })
      .from(classGradeBookScores)
      .where(eq(classGradeBookScores.gradeBookId, gradeBookId));

    const scoreSumByStudent = new Map<string, number>();
    for (const row of allScores) {
      if (formulaCategoryIds.has(row.categoryId)) continue; // skip computed categories
      const num = parseFloat(row.score ?? "");
      if (!isNaN(num)) {
        scoreSumByStudent.set(row.studentId, (scoreSumByStudent.get(row.studentId) ?? 0) + num);
      }
    }

    // Query student comments
    const commentRows = await db
      .select({ studentId: classGradeBookStudentComments.studentId, comment: classGradeBookStudentComments.comment })
      .from(classGradeBookStudentComments)
      .where(eq(classGradeBookStudentComments.gradeBookId, gradeBookId));
    const commentByStudent = new Map<string, string>();
    for (const row of commentRows) {
      commentByStudent.set(row.studentId, row.comment);
    }

    for (const student of studentRows) {
      const totalScore = scoreSumByStudent.has(student.id)
        ? String(scoreSumByStudent.get(student.id))
        : "—";

      const comment = stripHtml(commentByStudent.get(student.id) ?? "");

      await notificationService.send({
        centerId: center.id,
        studentId: student.id,
        type: "score_sheet",
        data: {
          sheetName: title,
          className,
          studentName: student.fullName ?? "",
          totalScore,
          ...(comment ? { comment } : {}),
        },
      });
    }
  } catch (err) {
    console.error("[GradeBookNotify] Notification Engine error:", err);
  }
}

async function sendTeacherAssignedNotification(
  cls: { id: string; name: string },
  scheduleConfig: any[],
  teachersConfig: any[]
): Promise<void> {
  if (!teachersConfig?.length) return;

  const weekdayLabels: Record<number, string> = { 0: "CN", 1: "T2", 2: "T3", 3: "T4", 4: "T5", 5: "T6", 6: "T7" };

  const weekdays: number[] = [...new Set(scheduleConfig.map((c: any) => Number(c.weekday)))].sort();
  const chuKy = weekdays.map(w => weekdayLabels[w] ?? `T${w}`).join(",");

  const allShiftTemplateIds = new Set<string>();
  for (const tc of teachersConfig) {
    if (tc.mode === "specific" && tc.shift_keys?.length) {
      for (const key of tc.shift_keys) {
        const [wdStr, idxStr] = key.split("_shift");
        const wd = Number(wdStr);
        const idx = Number(idxStr);
        const dayConfig = scheduleConfig.find((c: any) => Number(c.weekday) === wd);
        const shift = dayConfig?.shifts?.[idx];
        const tplId = shift?.shift_template_id || shift?.shiftTemplateId;
        if (tplId) allShiftTemplateIds.add(tplId);
      }
    }
  }

  const shiftTemplateMap = new Map<string, { name: string; startTime: string; endTime: string }>();
  if (allShiftTemplateIds.size > 0) {
    const rows = await db.select({ id: shiftTemplates.id, name: shiftTemplates.name, startTime: shiftTemplates.startTime, endTime: shiftTemplates.endTime })
      .from(shiftTemplates).where(inArray(shiftTemplates.id, [...allShiftTemplateIds]));
    rows.forEach(r => shiftTemplateMap.set(r.id, { name: r.name, startTime: r.startTime, endTime: r.endTime }));
  }

  const teacherIds = [...new Set(teachersConfig.map((tc: any) => tc.teacher_id).filter(Boolean))];
  if (!teacherIds.length) return;

  const staffRows = await db.select({ id: staff.id, userId: staff.userId }).from(staff).where(inArray(staff.id, teacherIds));
  const staffMap = new Map(staffRows.map(r => [r.id, r.userId]));

  // Lấy buổi học đầu tiên từ hôm nay trở đi để deeplink Calendar mở đúng ngày.
  // Nếu không có buổi nào sắp tới (lớp chưa tạo session) thì fallback về buổi sớm nhất.
  const today = new Date().toISOString().slice(0, 10);
  const [firstUpcoming] = await db
    .select({ sessionDate: classSessions.sessionDate })
    .from(classSessions)
    .where(and(eq(classSessions.classId, cls.id), gte(classSessions.sessionDate, today)))
    .orderBy(asc(classSessions.sessionDate))
    .limit(1);
  let firstSessionDate: string | undefined = firstUpcoming?.sessionDate ?? undefined;
  if (!firstSessionDate) {
    const [earliest] = await db
      .select({ sessionDate: classSessions.sessionDate })
      .from(classSessions)
      .where(eq(classSessions.classId, cls.id))
      .orderBy(asc(classSessions.sessionDate))
      .limit(1);
    firstSessionDate = earliest?.sessionDate ?? undefined;
  }

  for (const tc of teachersConfig) {
    if (!tc.teacher_id) continue;
    const userId = staffMap.get(tc.teacher_id);
    if (!userId) continue;

    let caDayLabel: string;
    if (tc.mode === "all") {
      caDayLabel = "Tất cả các buổi";
    } else {
      const parts: string[] = [];
      for (const key of (tc.shift_keys || [])) {
        const [wdStr, idxStr] = key.split("_shift");
        const wd = Number(wdStr);
        const idx = Number(idxStr);
        const dayConfig = scheduleConfig.find((c: any) => Number(c.weekday) === wd);
        const shift = dayConfig?.shifts?.[idx];
        const tplId = shift?.shift_template_id || shift?.shiftTemplateId;
        const tpl = tplId ? shiftTemplateMap.get(tplId) : undefined;
        const dayLabel = weekdayLabels[wd] ?? `T${wd}`;
        if (tpl) {
          parts.push(`${dayLabel} ${tpl.name} (${tpl.startTime} - ${tpl.endTime})`);
        } else {
          parts.push(`${dayLabel} ca ${idx + 1}`);
        }
      }
      caDayLabel = parts.join(", ") || "Tất cả các buổi";
    }

    await sendNotificationToMany([userId], {
      title: "Thông báo lịch dạy",
      content: `Bạn vừa được xếp lịch dạy lớp ${cls.name}, Chu kỳ: ${chuKy}, Ca dạy: ${caDayLabel}`,
      category: "schedule",
      referenceType: "class",
      referenceId: cls.id,
      referenceDate: firstSessionDate,
      deeplink: {
        screen: "Calendar",
        params: {
          classId: cls.id,
          ...(firstSessionDate ? { date: firstSessionDate } : {}),
        },
      },
    });
  }
}

async function getAllowedLocationIds(req: any): Promise<string[] | null> {
  const user = req.user as any;
  if (!user) return [];
  if (user.username === "admin") return null;
  // Single LEFT JOIN replaces previous 2-query pattern (SELECT staff + SELECT assignments)
  const rows = await db
    .select({ locationId: staffAssignments.locationId })
    .from(staff)
    .leftJoin(staffAssignments, eq(staffAssignments.staffId, staff.id))
    .where(eq(staff.userId, user.id));
  if (!rows.length) return [];
  return rows.map(r => r.locationId).filter((id): id is string => !!id);
}

// ─── Activity Log Helpers ────────────────────────────────────────────────────

const WD_LABELS = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];

async function getClassForLog(id: string): Promise<any | null> {
  const [cls] = await db
    .select({
      id: classes.id,
      name: classes.name,
      classCode: classes.classCode,
      locationId: classes.locationId,
      weekdays: classes.weekdays,
      teacherIds: classes.teacherIds,
      shiftTemplateIds: classes.shiftTemplateIds,
      startDate: classes.startDate,
      endDate: classes.endDate,
      status: classes.status,
      maxStudents: classes.maxStudents,
      onlineLink: classes.onlineLink,
      evaluationCriteriaIds: classes.evaluationCriteriaIds,
    })
    .from(classes)
    .where(eq(classes.id, id))
    .limit(1);

  if (!cls) return null;

  let locationName = "";
  if (cls.locationId) {
    const [loc] = await db.select({ name: locations.name }).from(locations).where(eq(locations.id, cls.locationId)).limit(1);
    locationName = loc?.name ?? "";
  }

  let teachers: { fullName: string; code: string }[] = [];
  if (cls.teacherIds && cls.teacherIds.length > 0) {
    teachers = await db.select({ fullName: staff.fullName, code: staff.code }).from(staff).where(inArray(staff.id, cls.teacherIds));
  }

  let shifts: { name: string; startTime: string | null; endTime: string | null }[] = [];
  if (cls.shiftTemplateIds && cls.shiftTemplateIds.length > 0) {
    shifts = await db.select({ name: shiftTemplates.name, startTime: shiftTemplates.startTime, endTime: shiftTemplates.endTime }).from(shiftTemplates).where(inArray(shiftTemplates.id, cls.shiftTemplateIds));
  }

  return { ...cls, locationName, teachers, shifts };
}

function fmtShifts(arr: { name: string; startTime?: string | null; endTime?: string | null }[]): string {
  return arr.map(s => `${s.name}${s.startTime && s.endTime ? ` (${s.startTime} - ${s.endTime})` : ""}`).join(", ");
}

function fmtTeachers(arr: { fullName: string; code?: string }[]): string {
  return arr.map(t => `${t.fullName}${t.code ? ` (${t.code})` : ""}`).join(", ");
}

function fmtWeekdays(wds: number[]): string {
  const sorted = [...wds].sort((a, b) => (a === 0 ? 7 : a) - (b === 0 ? 7 : b));
  return sorted.map(d => WD_LABELS[d]).join(", ");
}

function buildClassSummary(cls: any): string {
  const lines: string[] = [`Lớp ${cls.name} (${cls.classCode})`];
  if (cls.locationName) lines.push(`Cơ sở: ${cls.locationName}`);
  if (cls.weekdays && cls.weekdays.length > 0) lines.push(`Chu kỳ: ${fmtWeekdays(cls.weekdays)}`);
  if (cls.shifts && cls.shifts.length > 0) lines.push(`Ca học: ${fmtShifts(cls.shifts)}`);
  if (cls.teachers && cls.teachers.length > 0) lines.push(`Giáo viên: ${fmtTeachers(cls.teachers)}`);
  return lines.join("\n");
}

async function buildClassEditDiff(
  oldCls: any,
  body: any
): Promise<{ oldContent: string; newContent: string } | null> {
  const header = `Lớp ${oldCls.name} (${oldCls.classCode})`;
  const oldLines: string[] = [header];
  const newLines: string[] = [header];

  if (body.name !== undefined && body.name !== oldCls.name) {
    oldLines.push(`Tên lớp: ${oldCls.name}`);
    newLines.push(`Tên lớp: ${body.name}`);
  }
  if (body.classCode !== undefined && body.classCode !== oldCls.classCode) {
    oldLines.push(`Mã lớp: ${oldCls.classCode}`);
    newLines.push(`Mã lớp: ${body.classCode}`);
  }
  if (body.locationId !== undefined && body.locationId !== oldCls.locationId) {
    let newLocName = body.locationId;
    const [loc] = await db.select({ name: locations.name }).from(locations).where(eq(locations.id, body.locationId)).limit(1);
    newLocName = loc?.name ?? body.locationId;
    oldLines.push(`Cơ sở: ${oldCls.locationName}`);
    newLines.push(`Cơ sở: ${newLocName}`);
  }
  if (body.weekdays !== undefined) {
    const oldWd = [...(oldCls.weekdays || [])].sort().join(",");
    const newWd = [...(body.weekdays || [])].map(Number).sort().join(",");
    if (oldWd !== newWd) {
      oldLines.push(`Chu kỳ: ${fmtWeekdays(oldCls.weekdays || [])}`);
      newLines.push(`Chu kỳ: ${fmtWeekdays(body.weekdays.map(Number))}`);
    }
  }
  if (body.shiftTemplateIds !== undefined) {
    const oldIds = [...(oldCls.shiftTemplateIds || [])].sort().join(",");
    const newIds = [...(body.shiftTemplateIds || [])].sort().join(",");
    if (oldIds !== newIds) {
      let newShifts: any[] = [];
      if (body.shiftTemplateIds.length > 0) {
        newShifts = await db.select({ name: shiftTemplates.name, startTime: shiftTemplates.startTime, endTime: shiftTemplates.endTime }).from(shiftTemplates).where(inArray(shiftTemplates.id, body.shiftTemplateIds));
      }
      oldLines.push(`Ca học: ${fmtShifts(oldCls.shifts || [])}`);
      newLines.push(`Ca học: ${fmtShifts(newShifts)}`);
    }
  }
  if (body.teacherIds !== undefined) {
    const oldIds = [...(oldCls.teacherIds || [])].sort().join(",");
    const newIds = [...(body.teacherIds || [])].sort().join(",");
    if (oldIds !== newIds) {
      let newTeachers: any[] = [];
      if (body.teacherIds.length > 0) {
        newTeachers = await db.select({ fullName: staff.fullName, code: staff.code }).from(staff).where(inArray(staff.id, body.teacherIds));
      }
      oldLines.push(`Giáo viên: ${fmtTeachers(oldCls.teachers || [])}`);
      newLines.push(`Giáo viên: ${fmtTeachers(newTeachers)}`);
    }
  }
  if (body.startDate !== undefined && body.startDate !== oldCls.startDate) {
    oldLines.push(`Ngày bắt đầu: ${oldCls.startDate || "—"}`);
    newLines.push(`Ngày bắt đầu: ${body.startDate}`);
  }
  if (body.endDate !== undefined && body.endDate !== oldCls.endDate) {
    oldLines.push(`Ngày kết thúc: ${oldCls.endDate || "—"}`);
    newLines.push(`Ngày kết thúc: ${body.endDate}`);
  }
  if (body.status !== undefined && body.status !== oldCls.status) {
    oldLines.push(`Trạng thái: ${oldCls.status || "—"}`);
    newLines.push(`Trạng thái: ${body.status}`);
  }
  if (body.maxStudents !== undefined && body.maxStudents !== oldCls.maxStudents) {
    oldLines.push(`Sĩ số: ${oldCls.maxStudents ?? "—"}`);
    newLines.push(`Sĩ số: ${body.maxStudents}`);
  }

  if (oldLines.length === 1) return null; // Only header, nothing changed
  return { oldContent: oldLines.join("\n"), newContent: newLines.join("\n") };
}

async function getUserLocationId(req: any): Promise<string | null> {
  const user = req.user as any;
  if (!user) return null;
  // Single LEFT JOIN replaces previous 2-query pattern (SELECT staff + SELECT assignments)
  const [row] = await db
    .select({ locationId: staffAssignments.locationId })
    .from(staff)
    .leftJoin(staffAssignments, eq(staffAssignments.staffId, staff.id))
    .where(eq(staff.userId, user.id))
    .limit(1);
  return row?.locationId ?? null;
}

async function getSessionInfoForLog(classSessionId: string): Promise<{ index: number | null; date: string; dayOfWeek: string; startTime: string; endTime: string } | null> {
  try {
    const [row] = await db
      .select({
        sessionIndex: classSessions.sessionIndex,
        sessionDate: classSessions.sessionDate,
        startTime: shiftTemplates.startTime,
        endTime: shiftTemplates.endTime,
      })
      .from(classSessions)
      .leftJoin(shiftTemplates, eq(classSessions.shiftTemplateId, shiftTemplates.id))
      .where(eq(classSessions.id, classSessionId))
      .limit(1);
    if (!row) return null;
    const d = new Date(row.sessionDate);
    const day = d.getDay();
    const dayOfWeek = day === 0 ? "CN" : `T${day + 1}`;
    const dd = d.getDate();
    const mm = d.getMonth() + 1;
    const yyyy = d.getFullYear();
    return {
      index: row.sessionIndex,
      date: `${dd}/${mm}/${yyyy}`,
      dayOfWeek,
      startTime: (row.startTime ?? "").slice(0, 5),
      endTime: (row.endTime ?? "").slice(0, 5),
    };
  } catch {
    return null;
  }
}

function buildContentWithSession(
  items: { title: string; type: string }[],
  sessionInfo: { index: number | null; date: string; dayOfWeek: string; startTime: string; endTime: string } | null
): string {
  return JSON.stringify({ session: sessionInfo, items });
}

const deleteSessionsSchema = z.object({
  classId: z.string().uuid(),
  sessionId: z.string().uuid(),
  deleteType: z.enum(["single", "next", "all"]),
  mode: z.enum(["force", "skip_attended"]),
  orphanAction: z.enum(["remove", "waiting"]).optional().default("remove"),
});

export function registerClassesRoutes(app: Express): void {
  // Makeup
  app.post(api.classes.makeup.path, async (req, res) => {
    const classId = String(req.params.id);
    const userId = (req.user as any).id;
    try {
      const makeupDates: unknown[] = [];
      if (req.body?.selectedTargetSessionId) {
        const [target] = await db.select({ sessionDate: classSessions.sessionDate })
          .from(classSessions)
          .where(eq(classSessions.id, String(req.body.selectedTargetSessionId)))
          .limit(1);
        if (target) makeupDates.push(target.sessionDate);
      }
      if (req.body?.option === "new_schedule") {
        makeupDates.push(
          req.body?.startDate,
          req.body?.sessionDate,
          req.body?.targetDate,
          ...(Array.isArray(req.body?.newSchedule?.scheduleConfig)
            ? req.body.newSchedule.scheduleConfig.map((config: any) => config?.date)
            : []),
        );
      }
      if (makeupDates.some((date) => isPastScheduleDate(date))) {
        return res.status(400).json({
          message: "Không thể xếp buổi bù vào ngày trước hôm nay.",
        });
      }
      if (!(await assertNoPastScheduleDates(req, res, makeupDates))) return;
      await storage.makeupClassStudents(classId, req.body, userId);

      // ── Activity log ──────────────────────────────────────────────────────
      try {
        const { option, subOption, selectedTargetSessionId, selectedTargetClassId, students } = req.body;

        const [clsInfo] = await db.select({ name: classes.name, classCode: classes.classCode, locationId: classes.locationId })
          .from(classes).where(eq(classes.id, classId));

        let targetCS: { sessionIndex: number | null; sessionDate: string; weekday: number | null; shiftTemplateId: string | null } | null = null;
        if (selectedTargetSessionId && (option === "current_class" || option === "other_class")) {
          const [ts] = await db.select({
            sessionIndex: classSessions.sessionIndex,
            sessionDate: classSessions.sessionDate,
            weekday: classSessions.weekday,
            shiftTemplateId: classSessions.shiftTemplateId,
          }).from(classSessions).where(eq(classSessions.id, selectedTargetSessionId));
          targetCS = ts ?? null;
        }

        let targetClsInfo: { name: string; classCode: string | null } | null = null;
        if (option === "other_class" && selectedTargetClassId) {
          const [tc] = await db.select({ name: classes.name, classCode: classes.classCode })
            .from(classes).where(eq(classes.id, selectedTargetClassId));
          targetClsInfo = tc ?? null;
        }

        let targetStartTime: string | null = null;
        if (targetCS?.shiftTemplateId) {
          const [st] = await db.select({ startTime: shiftTemplates.startTime })
            .from(shiftTemplates).where(eq(shiftTemplates.id, targetCS.shiftTemplateId));
          targetStartTime = st?.startTime ?? null;
        }

        const userLocId = await getUserLocationId(req);

        const logStudents = await Promise.all((students || []).map(async (s: any) => {
          const studentName = s.student?.fullName || s.fullName || s.name || "";
          const studentCode = s.student?.studentCode || s.studentCode || s.code || "";

          let fromSessionIndex: number | null = s.sessionIndex ?? null;
          let fromSessionDate: string = s.sessionDate || "";
          let fromWeekday: number = fromSessionDate ? new Date(fromSessionDate).getDay() : 0;
          const fromStartTime: string | null = s.startTime || null;

          if (s.classSessionId) {
            const [origCS] = await db.select({
              sessionIndex: classSessions.sessionIndex,
              sessionDate: classSessions.sessionDate,
              weekday: classSessions.weekday,
            }).from(classSessions).where(eq(classSessions.id, s.classSessionId));
            if (origCS) {
              fromSessionIndex = origCS.sessionIndex ?? fromSessionIndex;
              fromSessionDate = origCS.sessionDate || fromSessionDate;
              fromWeekday = origCS.weekday ?? new Date(origCS.sessionDate).getDay();
            }
          }

          const toSession = targetCS ? {
            sessionIndex: targetCS.sessionIndex ?? null,
            sessionDate: targetCS.sessionDate,
            weekday: targetCS.weekday ?? (targetCS.sessionDate ? new Date(targetCS.sessionDate).getDay() : 0),
            startTime: targetStartTime,
            className: option === "other_class" ? (targetClsInfo?.name || "") : (clsInfo?.name || ""),
            classCode: option === "other_class" ? (targetClsInfo?.classCode || "") : (clsInfo?.classCode || ""),
          } : null;

          return {
            name: studentName,
            code: studentCode,
            fromSession: {
              sessionIndex: fromSessionIndex,
              sessionDate: fromSessionDate,
              weekday: fromWeekday,
              startTime: fromStartTime,
              className: clsInfo?.name || "",
              classCode: clsInfo?.classCode || "",
            },
            toSession,
          };
        }));

        const newContent = JSON.stringify({
          option,
          subOption: subOption || null,
          students: logStudents,
        });

        await createActivityLog({
          userId,
          locationId: userLocId ?? clsInfo?.locationId ?? null,
          classId,
          action: "Xếp bù",
          oldContent: null,
          newContent,
        });
      } catch (logErr) {
        console.error("[MakeupClassStudents] Activity log error:", logErr);
      }

      res.json({ success: true });
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  // Check class code uniqueness
  app.get("/api/classes/check-code", async (req, res) => {
    const code = (req.query.code as string || "").trim();
    if (!code) return res.json({ exists: false });
    const [existing] = await db.select({ id: classes.id }).from(classes).where(eq(classes.classCode, code));
    res.json({ exists: !!existing });
  });

  // Returns the best shared-session eligibility for the selected students
  // across the candidate classes used by the makeup dialog.
  app.get("/api/classes/makeup-eligibility", async (req, res) => {
    try {
      const classIds = String(req.query.classIds || "")
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean);
      const studentIds = String(req.query.studentIds || "")
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean);
      const excludeClassIds = String(req.query.excludeClassIds || "")
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean);

      const result = await getMakeupClassEligibility({
        classIds,
        studentIds,
        excludeClassIds,
        allowedLocationIds: await getAllowedLocationIds(req),
      });
      res.json(result);
    } catch (err: any) {
      console.error("[MakeupClassEligibility] error:", err);
      res.status(400).json({ message: err.message || "Không thể tính điều kiện xếp bù" });
    }
  });

  app.get("/api/classes/makeup-start-options", async (req, res) => {
    try {
      const classIds = String(req.query.classIds || "")
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean);
      const excludeClassIds = String(req.query.excludeClassIds || "")
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean);
      const studentNeeds = JSON.parse(String(req.query.studentNeeds || "[]"));
      if (!Array.isArray(studentNeeds)) throw new Error("Danh sách số buổi xếp bù không hợp lệ");

      const result = await getMakeupStartOptions({
        classIds,
        studentNeeds: studentNeeds.map((need: any) => ({
          studentId: String(need.studentId || ""),
          count: Number(need.count || 0),
        })),
        startDate: String(req.query.startDate || ""),
        excludeClassIds,
        allowedLocationIds: await getAllowedLocationIds(req),
      });
      res.json(result);
    } catch (err: any) {
      console.error("[MakeupStartOptions] error:", err);
      res.status(400).json({ message: err.message || "Không thể tìm lịch xếp bù" });
    }
  });

  // Classes - GET
  app.get(api.classes.list.path, async (req, res) => {
    if (req.isStudent) return res.status(403).json({ message: "Bạn không có quyền xem danh sách lớp học." });
    const minimal = req.query.minimal === "true";
    const readAccess = await getClassReadScope(req, minimal);
    if (!readAccess.canView && !readAccess.canViewAll) {
      return res.status(403).json({ message: "Bạn không có quyền xem lớp học." });
    }
    const locationId = req.query.locationId as string | undefined;
    const view = req.query.view as string | undefined;
    const allowedLocationIds = await getAllowedLocationIds(req);
    if (minimal) {
      const results = await storage.getClassesMinimal(locationId, allowedLocationIds, readAccess.scope);
      return res.json(results);
    }
    if (view === "list") {
      try {
        const page = parseInt((req.query.page as string) || "1", 10);
        const pageSize = parseInt((req.query.pageSize as string) || "20", 10);
        const search = (req.query.search as string) || undefined;
        const status = (req.query.status as string) || undefined;
        const results = await storage.getClassesListPaginated({ locationId, allowedLocationIds, viewScope: readAccess.scope, search, status, page, pageSize });
        return res.json(results);
      } catch (err: any) {
        console.error("[getClassesListPaginated] error:", err);
        return res.status(500).json({ message: err.message || "Lỗi server" });
      }
    }
    const results = await storage.getClasses(locationId, allowedLocationIds, readAccess.scope);
    res.json(results);
  });

  // Classes ending soon - must be BEFORE /api/classes/:id to avoid route conflict
  app.get(api.classes.endingSoon.path, async (req, res) => {
    try {
      const readAccess = await getClassReadScope(req);
      if (!readAccess.canView && !readAccess.canViewAll) {
        return res.status(403).json({ message: "Bạn không có quyền xem lớp học." });
      }
      const {
        page = "1", pageSize = "20", search = "",
        classes: classesParam, maxRemaining, dateFrom = "", dateTo = "", statusFilter = "",
      } = req.query as Record<string, string | string[]>;

      const pageNum = Math.max(1, parseInt(String(page)));
      const pageSizeNum = Math.min(50, Math.max(20, parseInt(String(pageSize))));
      const offsetNum = (pageNum - 1) * pageSizeNum;
      const selectedClasses = classesParam
        ? (Array.isArray(classesParam) ? classesParam : [classesParam]) as string[]
        : [] as string[];

      const allowedLocationIds = req.allowedLocationIds;
      const isSuperAdmin = req.isSuperAdmin;
      const visibilityClause = sql.raw(buildClassVisibilitySql(readAccess.scope));

      if (!isSuperAdmin && allowedLocationIds && allowedLocationIds.length === 0) {
        return res.json({ data: [], total: 0, page: pageNum, pageSize: pageSizeNum, availableClasses: [] });
      }

      const today = new Date().toISOString().split("T")[0];

      let locationClause = sql`1=1`;
      if (!isSuperAdmin && allowedLocationIds && allowedLocationIds.length > 0) {
        locationClause = sql`c.location_id = ANY(ARRAY[${sql.raw(allowedLocationIds.map(id => `'${id}'`).join(','))}]::uuid[])`;
      }

      const searchStr = String(search);
      let searchCond = sql``;
      if (searchStr) {
        const like = `%${searchStr}%`;
        searchCond = sql`AND (b.class_code ILIKE ${like} OR b.class_name ILIKE ${like})`;
      }
      let classCond = sql``;
      if (selectedClasses.length > 0) {
        classCond = sql`AND b.class_code = ANY(ARRAY[${sql.join(selectedClasses.map((c) => sql`${c}`), sql`, `)}])`;
      }
      let maxRemainingCond = sql``;
      if (maxRemaining) {
        maxRemainingCond = sql`AND b.remaining_sessions <= ${parseInt(String(maxRemaining))}`;
      }
      let dateFromCond = sql``;
      if (dateFrom) dateFromCond = sql`AND b.end_date >= ${String(dateFrom)}::date`;
      let dateToCond = sql``;
      if (dateTo) dateToCond = sql`AND b.end_date <= ${String(dateTo)}::date`;
      let statusCond = sql``;
      if (statusFilter === "ending-soon") {
        statusCond = sql`AND b.end_date >= ${today}::date AND b.remaining_sessions < 5`;
      } else if (statusFilter === "active") {
        statusCond = sql`AND b.end_date >= ${today}::date AND b.remaining_sessions >= 5`;
      } else if (statusFilter === "ended") {
        statusCond = sql`AND b.end_date < ${today}::date`;
      }

      const result = await db.execute(sql`
        WITH base AS (
          SELECT
            c.id,
            c.class_code,
            c.name AS class_name,
            c.weekdays,
            c.teacher_ids,
            (
              SELECT MAX(cs_end.session_date)
              FROM class_sessions cs_end
              WHERE cs_end.class_id = c.id
                AND cs_end.status != 'cancelled'
            ) AS end_date,
            l.name AS location_name,
            (
              SELECT COUNT(*)::int FROM class_sessions cs
              WHERE cs.class_id = c.id AND cs.session_date >= ${today}::date AND cs.status != 'cancelled'
            ) AS remaining_sessions
          FROM classes c
          INNER JOIN locations l ON c.location_id = l.id
          WHERE c.status IN ('active', 'planning')
            AND ${locationClause}
            AND ${visibilityClause}
            AND EXISTS (
              SELECT 1
              FROM class_sessions cs_scheduled
              WHERE cs_scheduled.class_id = c.id
                AND cs_scheduled.status != 'cancelled'
            )
            AND (
              SELECT COUNT(*)::int FROM class_sessions cs
              WHERE cs.class_id = c.id AND cs.session_date >= ${today}::date AND cs.status != 'cancelled'
            ) <= 10
        )
        SELECT
          b.id,
          b.class_code AS "classCode",
          b.class_name AS "className",
          b.weekdays,
          b.teacher_ids AS "teacherIds",
          b.end_date AS "endDate",
          b.location_name AS "locationName",
          b.remaining_sessions AS "remainingSessions",
          CASE WHEN b.end_date < ${today}::date THEN 2 WHEN b.remaining_sessions < 5 THEN 0 ELSE 1 END AS status_priority,
          COUNT(*) OVER() AS total_count
        FROM base b
        WHERE 1=1
          ${searchCond}
          ${classCond}
          ${maxRemainingCond}
          ${dateFromCond}
          ${dateToCond}
          ${statusCond}
        ORDER BY status_priority ASC, b.remaining_sessions ASC, b.end_date ASC
        LIMIT ${pageSizeNum} OFFSET ${offsetNum}
      `);

      const classesResult = await db.execute(sql`
        SELECT DISTINCT c.class_code, c.name AS class_name
        FROM classes c
        WHERE c.status IN ('active', 'planning')
          AND ${locationClause}
          AND ${visibilityClause}
          AND EXISTS (
            SELECT 1
            FROM class_sessions cs_scheduled
            WHERE cs_scheduled.class_id = c.id
              AND cs_scheduled.status != 'cancelled'
          )
          AND (
            SELECT COUNT(*)::int FROM class_sessions cs
            WHERE cs.class_id = c.id AND cs.session_date >= ${today}::date AND cs.status != 'cancelled'
          ) <= 10
        ORDER BY c.class_code
      `);

      const allStaff = await db.select({ id: staff.id, fullName: staff.fullName }).from(staff);
      const staffMap = new Map(allStaff.map((s) => [s.id, s.fullName]));

      const rows = result.rows as any[];
      const total = rows.length > 0 ? parseInt(rows[0].total_count) : 0;
      const data = rows.map(({ status_priority, total_count, ...rest }) => ({
        ...rest,
        teacherNames: Array.isArray(rest.teacherIds)
          ? rest.teacherIds.map((id: string) => staffMap.get(id) || "").filter(Boolean).join(", ")
          : "",
      }));
      const availableClasses = (classesResult.rows as any[]).map((r) => ({
        code: r.class_code,
        label: r.class_name || r.class_code,
      }));

      res.json({ data, total, page: pageNum, pageSize: pageSizeNum, availableClasses });
    } catch (err: any) {
      console.error("Classes ending soon error:", err);
      res.status(400).json({ message: err.message || "Lỗi khi tải dữ liệu" });
    }
  });

  // ── GET /api/classes/format-summary ────────────────────────────────────────
  // Trả về tổng số lớp học và phân bố theo hình thức (online/offline)
  // Query params: locationId (optional)
  app.get("/api/classes/format-summary", async (req, res) => {
    try {
      const user = (req as any).user;
      if (!user) return res.status(401).json({ message: "Unauthorized" });

      const isSuperAdmin = (req as any).isSuperAdmin ?? false;
      const allowedLocationIds = await getAllowedLocationIds(req);
      const locationId = typeof req.query.locationId === "string" ? req.query.locationId : undefined;
      const readAccess = await getClassReadScope(req);
      if (!readAccess.canView && !readAccess.canViewAll) return res.status(403).json({ message: "Bạn không có quyền xem lớp học." });

      const summary = await getClassFormatSummary({ isSuperAdmin, allowedLocationIds, locationId, viewScope: readAccess.scope });
      res.json(summary);
    } catch (err: any) {
      console.error("Class format summary error:", err);
      res.status(500).json({ message: err.message || "Lỗi khi tải tổng số lớp học" });
    }
  });

  // ── GET /api/classes/status-summary ────────────────────────────────────────
  // Trả về số lượng lớp học theo từng trạng thái (planning, recruiting, active, closed)
  // Query params: locationId (optional)
  app.get("/api/classes/status-summary", async (req, res) => {
    try {
      const user = (req as any).user;
      if (!user) return res.status(401).json({ message: "Unauthorized" });

      const isSuperAdmin = (req as any).isSuperAdmin ?? false;
      const allowedLocationIds = await getAllowedLocationIds(req);
      const locationId = typeof req.query.locationId === "string" ? req.query.locationId : undefined;
      const readAccess = await getClassReadScope(req);
      if (!readAccess.canView && !readAccess.canViewAll) return res.status(403).json({ message: "Bạn không có quyền xem lớp học." });

      const summary = await getClassStatusSummary({ isSuperAdmin, allowedLocationIds, locationId, viewScope: readAccess.scope });
      res.json(summary);
    } catch (err: any) {
      console.error("Class status summary error:", err);
      res.status(500).json({ message: err.message || "Lỗi khi tải trạng thái lớp học" });
    }
  });

  // ── GET /api/classes/by-location ──────────────────────────────────────────
  app.get("/api/classes/by-location", async (req, res) => {
    try {
      const user = (req as any).user;
      if (!user) return res.status(401).json({ message: "Unauthorized" });
      const isSuperAdmin = (req as any).isSuperAdmin ?? false;
      const allowedLocationIds = await getAllowedLocationIds(req);
      const locationId = typeof req.query.locationId === "string" ? req.query.locationId : undefined;
      const dateFrom = typeof req.query.dateFrom === "string" ? req.query.dateFrom : undefined;
      const dateTo = typeof req.query.dateTo === "string" ? req.query.dateTo : undefined;
      const readAccess = await getClassReadScope(req);
      if (!readAccess.canView && !readAccess.canViewAll) return res.status(403).json({ message: "Bạn không có quyền xem lớp học." });
      const data = await getClassesByLocationSummary({ isSuperAdmin, allowedLocationIds, locationId, dateFrom, dateTo, viewScope: readAccess.scope });
      res.json(data);
    } catch (err: any) {
      console.error("Classes by location error:", err);
      res.status(500).json({ message: err.message || "Lỗi" });
    }
  });

  // ── GET /api/classes/monthly-attendance ────────────────────────────────────
  app.get("/api/classes/monthly-attendance", async (req, res) => {
    try {
      const user = (req as any).user;
      if (!user) return res.status(401).json({ message: "Unauthorized" });
      const isSuperAdmin = (req as any).isSuperAdmin ?? false;
      const allowedLocationIds = await getAllowedLocationIds(req);
      const locationId = typeof req.query.locationId === "string" ? req.query.locationId : undefined;
      const months = req.query.months ? parseInt(String(req.query.months), 10) : 6;
      const readAccess = await getClassReadScope(req);
      if (!readAccess.canView && !readAccess.canViewAll) return res.status(403).json({ message: "Bạn không có quyền xem lớp học." });
      const data = await getMonthlyAttendanceRate({ isSuperAdmin, allowedLocationIds, locationId, months, viewScope: readAccess.scope });
      res.json(data);
    } catch (err: any) {
      console.error("Monthly attendance rate error:", err);
      res.status(500).json({ message: err.message || "Lỗi" });
    }
  });

  // ── GET /api/classes/by-teacher ────────────────────────────────────────────
  app.get("/api/classes/by-teacher", async (req, res) => {
    try {
      const user = (req as any).user;
      if (!user) return res.status(401).json({ message: "Unauthorized" });
      const isSuperAdmin = (req as any).isSuperAdmin ?? false;
      const allowedLocationIds = await getAllowedLocationIds(req);
      const locationId = typeof req.query.locationId === "string" ? req.query.locationId : undefined;
      const dateFrom = typeof req.query.dateFrom === "string" ? req.query.dateFrom : undefined;
      const dateTo = typeof req.query.dateTo === "string" ? req.query.dateTo : undefined;
      const readAccess = await getClassReadScope(req);
      if (!readAccess.canView && !readAccess.canViewAll) return res.status(403).json({ message: "Bạn không có quyền xem lớp học." });
      const data = await getClassesByTeacherSummary({ isSuperAdmin, allowedLocationIds, locationId, dateFrom, dateTo, viewScope: readAccess.scope });
      res.json(data);
    } catch (err: any) {
      console.error("Classes by teacher error:", err);
      res.status(500).json({ message: err.message || "Lỗi" });
    }
  });

  // ── GET /api/classes/sessions-by-teacher ───────────────────────────────────
  app.get("/api/classes/sessions-by-teacher", async (req, res) => {
    try {
      const user = (req as any).user;
      if (!user) return res.status(401).json({ message: "Unauthorized" });
      const isSuperAdmin = (req as any).isSuperAdmin ?? false;
      const allowedLocationIds = await getAllowedLocationIds(req);
      const locationId = typeof req.query.locationId === "string" ? req.query.locationId : undefined;
      const dateFrom = typeof req.query.dateFrom === "string" ? req.query.dateFrom : undefined;
      const dateTo = typeof req.query.dateTo === "string" ? req.query.dateTo : undefined;
      const readAccess = await getClassReadScope(req);
      if (!readAccess.canView && !readAccess.canViewAll) return res.status(403).json({ message: "Bạn không có quyền xem lớp học." });
      const data = await getSessionsByTeacherSummary({ isSuperAdmin, allowedLocationIds, locationId, dateFrom, dateTo, viewScope: readAccess.scope });
      res.json(data);
    } catch (err: any) {
      console.error("Sessions by teacher error:", err);
      res.status(500).json({ message: err.message || "Lỗi" });
    }
  });

  // ── GET /api/classes/new-summary ──────────────────────────────────────────
  // Trả về số lớp học mới được tạo trong hôm nay và trong tháng hiện tại
  // Query params: locationId (optional)
  app.get("/api/classes/new-summary", async (req, res) => {
    try {
      const user = (req as any).user;
      if (!user) return res.status(401).json({ message: "Unauthorized" });

      const isSuperAdmin = (req as any).isSuperAdmin ?? false;
      const allowedLocationIds = await getAllowedLocationIds(req);
      const locationId = typeof req.query.locationId === "string" ? req.query.locationId : undefined;
      const readAccess = await getClassReadScope(req);
      if (!readAccess.canView && !readAccess.canViewAll) return res.status(403).json({ message: "Bạn không có quyền xem lớp học." });

      const summary = await getNewClassesSummary({ isSuperAdmin, allowedLocationIds, locationId, viewScope: readAccess.scope });
      res.json(summary);
    } catch (err: any) {
      console.error("New classes summary error:", err);
      res.status(500).json({ message: err.message || "Lỗi khi tải lớp học mới" });
    }
  });

  app.get(api.classes.get.path, async (req, res) => {
    const classId = String(req.params.id);
    if (!(await assertClassReadable(req, res, classId, true))) return;
    const cls = await storage.getClass(classId);
    if (!cls) return res.status(404).json({ message: "Not found" });
    res.json(cls);
  });

  app.get(api.classes.assignInfo.path, async (req, res) => {
    const classId = String(req.params.id);
    if (!(await assertClassReadable(req, res, classId))) return;
    const info = await storage.getClassAssignInfo(classId);
    if (!info) return res.status(404).json({ message: "Not found" });
    res.json(info);
  });

  app.get(api.classes.waitingStudents.path, async (req, res) => {
    const classId = String(req.params.id);
    if (!(await assertClassReadable(req, res, classId, true))) return;
    const studentList = await storage.getClassStudents(classId, "waiting");
    res.json(studentList);
  });

  app.get(api.classes.activeStudents.path, async (req, res) => {
    const classId = String(req.params.id);
    if (!(await assertClassReadable(req, res, classId, true))) return;
    const studentList = await storage.getClassStudents(classId, "active");
    res.json(studentList);
  });

  app.get([
    api.classes.availableStudents.path,
    "/api/my-space/calendar/class-sessions/:classSessionId/available-students",
  ], async (req: any, res: any) => {
    let classId: string;
    if (isMySpaceCalendarClassSessionRoute(req)) {
      const classSessionId = String(req.params.classSessionId);
      if (!(await assertMySpaceCalendarSessionPermission(req, res, classSessionId, "canCreate"))) return;
      const [session] = await db
        .select({ classId: classSessions.classId })
        .from(classSessions)
        .where(eq(classSessions.id, classSessionId))
        .limit(1);
      if (!session) return res.status(404).json({ message: "Không tìm thấy buổi học." });
      classId = session.classId;
    } else {
      classId = String(req.params.id);
      if (!(await assertClassReadable(req, res, classId))) return;
    }
    const searchTerm = req.query.searchTerm as string;
    const includeEnrolled = req.query.includeEnrolled === "true";
    const studentList = await storage.getAvailableStudentsForClass(classId, searchTerm, includeEnrolled);
    res.json(studentList);
  });

  app.post(api.classes.addStudents.path, async (req, res) => {
    const { studentIds, status } = req.body;
    const classId = String(req.params.id);
    await storage.addClassStudents(classId, studentIds, (req.user as any).id, status);
    res.status(201).json({ success: true });

    // Fire-and-forget: sync newly-active students to class-linked custom chat groups
    if (status === "active" && Array.isArray(studentIds) && studentIds.length > 0) {
      (async () => {
        try {
          const { syncStudentsToClassChatGroups } = await import("../lib/chat-sync");
          await syncStudentsToClassChatGroups(classId, studentIds);
        } catch (err) {
          console.error("[ChatSync] addClassStudents trigger:", err);
        }
      })();
    }
  });

  app.delete("/api/classes/:id/waiting-students/:studentClassId", async (req, res) => {
    try {
      const { id: classId, studentClassId } = req.params;
      const [sc] = await db
        .select({ id: studentClasses.id, status: studentClasses.status })
        .from(studentClasses)
        .where(and(eq(studentClasses.id, studentClassId), eq(studentClasses.classId, classId)));
      if (!sc) return res.status(404).json({ message: "Không tìm thấy học viên trong lớp" });
      if (sc.status !== "waiting") return res.status(400).json({ message: "Chỉ có thể xoá học viên đang chờ" });
      await db.delete(studentClasses).where(eq(studentClasses.id, studentClassId));
      res.json({ success: true });
    } catch (err: any) {
      console.error("Remove waiting student error:", err);
      res.status(500).json({ message: err.message || "Lỗi khi xoá học viên" });
    }
  });

  app.post(api.classes.scheduleStudents.path, async (req, res) => {
    try {
      const { classScheduleConfig } = req.body;
      const submittedConfigs = req.body?.configs;
      if (!Array.isArray(submittedConfigs)) {
        return res.status(400).json({ message: "Thiếu danh sách cấu hình xếp lịch." });
      }
      const autoInvoicePolicy = await getAutoInvoicePolicy();
      const configs = submittedConfigs.map((config: any) => ({
        ...config,
        autoInvoice: resolveAutoInvoiceValue(req, autoInvoicePolicy, config?.autoInvoice),
      }));
      const userId = (req.user as any)?.id;
      const classId = String(req.params.id);
      if (!(await assertScheduleMutationPermission(req, res, "canCreate"))) return;
      const [classRow] = await db
        .select({
          id: classes.id,
          name: classes.name,
          locationId: classes.locationId,
          classType: classes.classType,
          startDate: classes.startDate,
          endDate: classes.endDate,
          evaluationCriteriaIds: classes.evaluationCriteriaIds,
          teacherIds: classes.teacherIds,
        })
        .from(classes)
        .where(eq(classes.id, classId))
        .limit(1);
      if (!classRow) return res.status(404).json({ message: "Không tìm thấy lớp học" });

      const submittedScheduleDates = configs.flatMap((config: any) => [
        config?.startDate,
        config?.sessionDate,
        classRow.classType === "free" ? classRow.startDate : undefined,
      ]);
      if (classScheduleConfig) {
        submittedScheduleDates.push(
          classScheduleConfig.startDate,
          classScheduleConfig.sessionDate,
        );
      }
      if (!(await assertNoPastScheduleDates(req, res, submittedScheduleDates))) return;
      if (classRow.classType !== "free") {
        const scheduleWindows = configs
          .map((config: any) => ({
            start: String(config?.startDate || classScheduleConfig?.startDate || "").slice(0, 10),
            end: String(config?.endDate || classScheduleConfig?.endDate || "").slice(0, 10),
          }))
          .filter((window: any) => /^\d{4}-\d{2}-\d{2}$/.test(window.start));
        const affectedSessions = scheduleWindows.length > 0
          ? (await Promise.all(scheduleWindows.map((window: any) =>
              db.select({ sessionDate: classSessions.sessionDate })
                .from(classSessions)
                .where(and(
                  eq(classSessions.classId, classId),
                  gte(classSessions.sessionDate, window.start),
                  ...( /^\d{4}-\d{2}-\d{2}$/.test(window.end)
                    ? [lte(classSessions.sessionDate, window.end)]
                    : []),
                )),
            ))).flat()
          : await db.select({ sessionDate: classSessions.sessionDate })
              .from(classSessions)
              .where(eq(classSessions.classId, classId));
        if (!(await assertNoPastScheduleDates(
          req,
          res,
          affectedSessions.map((session) => session.sessionDate),
        ))) return;
      }

      // Free classes do not have fixed class_sessions. Scheduling a student
      // activates their enrollment and stores the configured allowance/window
      // on student_classes; actual consumption is recorded per calendar day.
      if (classRow.classType === "free") {
        if (!Array.isArray(configs) || configs.length === 0) {
          return res.status(400).json({ message: "Chưa có học viên để xếp lịch" });
        }
        const autoCreatedInvoices: Array<{ id: string; code: string | null; grandTotal: string; studentId: string; description: string | null; status: string }> = [];
        await db.transaction(async (tx) => {
          for (const config of configs) {
            const studentId = String(config.studentId || "");
            if (!studentId) throw new Error("Thiếu học viên trong cấu hình xếp lịch");
            let [sc] = await tx
              .select()
              .from(studentClasses)
              .where(and(eq(studentClasses.classId, classId), eq(studentClasses.studentId, studentId)))
              .limit(1);
            if (!sc) {
              [sc] = await tx.insert(studentClasses).values({
                classId,
                studentId,
                status: "waiting",
                createdBy: userId || null,
              } as any).returning();
            }
            if (!sc) continue;
            const startDate = String(config.startDate || classRow.startDate || "").slice(0, 10);
            const endDate = String(config.endDate || classRow.endDate || "").slice(0, 10);
            const totalSessions = Math.max(1, Number(config.totalSessions ?? config.sessionCount ?? 0));
            if (!startDate || !endDate) {
              throw new Error("Lớp tự do cần ngày bắt đầu và ngày kết thúc");
            }
            if (endDate < startDate) {
              throw new Error("Ngày kết thúc phải sau hoặc bằng ngày bắt đầu");
            }
            const [attended] = await tx
              .select({ count: sql<number>`count(*)::int` })
              .from(freeClassRegistrations)
              .where(and(
                eq(freeClassRegistrations.studentClassId, sc.id),
                eq(freeClassRegistrations.status, "attended"),
              ));
            const attendedCount = Number(attended?.count || 0);
            await tx.update(studentClasses).set({
              status: "active",
              startDate,
              endDate,
              totalSessions,
              attendedSessions: attendedCount,
              remainingSessions: Math.max(0, totalSessions - attendedCount),
              updatedAt: new Date(),
            }).where(eq(studentClasses.id, sc.id));

            // Free classes have no student_sessions to carry a package. When
            // requested, create the same tuition invoice shape as normal
            // scheduling and keep the package on invoice_items.
            if (config.autoInvoice === true && config.packageId) {
              const [pkg] = await tx
                .select()
                .from(courseFeePackages)
                .where(eq(courseFeePackages.id, String(config.packageId)))
                .limit(1);
              if (!pkg) throw new Error(`Không tìm thấy gói học phí của học viên ${config.fullName || studentId}`);

              const promotionKeys = Array.isArray(config.promotionKeys)
                ? config.promotionKeys.filter(Boolean).map(String)
                : [];
              const surchargeKeys = Array.isArray(config.surchargeKeys)
                ? config.surchargeKeys.filter(Boolean).map(String)
                : [];
              const adjustmentRows = [...promotionKeys, ...surchargeKeys].length > 0
                ? await tx
                    .select()
                    .from(financePromotions)
                    .where(inArray(financePromotions.id, [...promotionKeys, ...surchargeKeys]))
                : [];
              const promotionRows = adjustmentRows.filter((row: any) =>
                row.type === "promotion" && promotionKeys.includes(row.id),
              );
              const surchargeRows = adjustmentRows.filter((row: any) =>
                row.type === "surcharge" && surchargeKeys.includes(row.id),
              );
              const fee = Number(pkg.fee || 0);
              const packageTotal = Number(pkg.totalAmount || 0);
              const baseAmount = pkg.type === "buổi" ? totalSessions * fee : packageTotal;
              const totalPromotion = promotionRows.reduce((sum: number, row: any) => {
                const value = Number(row.valueAmount || 0);
                return sum + (row.valueType === "percent" ? Math.round(baseAmount * value / 100) : value);
              }, 0);
              const totalSurcharge = surchargeRows.reduce((sum: number, row: any) => {
                const value = Number(row.valueAmount || 0);
                return sum + (row.valueType === "percent" ? Math.round(baseAmount * value / 100) : value);
              }, 0);
              const beforeVat = Math.max(0, baseAmount - totalPromotion + totalSurcharge);
              const vatRate = Number(config.vatRate ?? NO_VAT_RATE);
              if (!isInvoiceVatRate(vatRate)) throw new Error("Tỷ lệ VAT không hợp lệ.");
              const vatAmount = calculateInvoiceVatAmount(beforeVat, vatRate);
              const grandTotal = beforeVat + vatAmount;
              const adjustmentDescription = [
                promotionRows.length > 0
                  ? `Khuyến mãi: ${promotionRows.map((row: any) => row.name).join(", ")}`
                  : null,
                surchargeRows.length > 0
                  ? `Phụ thu: ${surchargeRows.map((row: any) => row.name).join(", ")}`
                  : null,
              ].filter(Boolean).join(", ");

              const [existingInvoice] = await tx
                .select({ id: invoices.id })
                .from(invoices)
                .innerJoin(invoiceItems, eq(invoiceItems.invoiceId, invoices.id))
                .where(and(
                  eq(invoices.classId, classId),
                  eq(invoices.studentId, studentId),
                  eq(invoices.category, "Học phí"),
                  eq(invoiceItems.packageId, pkg.id),
                ))
                .limit(1);
              if (!existingInvoice) {
                const invoiceCode = await getNextLocationCode(classRow.locationId, "PT", tx);
                const description = [
                  `Học phí lớp ${classRow.name || ""}, gói ${pkg.name}, từ ${startDate} đến ${endDate}`,
                  adjustmentDescription || null,
                ].filter(Boolean).join(", ");
                const [invoice] = await tx.insert(invoices).values({
                  code: invoiceCode,
                  studentId,
                  classId,
                  locationId: classRow.locationId,
                  category: "Học phí",
                  totalAmount: String(baseAmount),
                  totalPromotion: String(totalPromotion),
                  totalSurcharge: String(totalSurcharge),
                  grandTotal: String(grandTotal),
                  remainingAmount: String(grandTotal),
                  paidAmount: "0",
                  status: "unpaid",
                  dueDate: getBusinessDateString(),
                  description,
                  createdBy: userId || null,
                }).returning();
                if (invoice) {
                  await tx.insert(invoiceItems).values({
                    invoiceId: invoice.id,
                    packageId: pkg.id,
                    packageName: pkg.name,
                    packageType: pkg.type,
                    unitPrice: String(pkg.type === "buổi" ? fee : packageTotal),
                    quantity: pkg.type === "buổi" ? totalSessions : 1,
                    promotionKeys,
                    surchargeKeys,
                    promotionAmount: String(totalPromotion),
                    surchargeAmount: String(totalSurcharge),
                    subtotal: String(beforeVat),
                    vatRate,
                    vatAmount: String(vatAmount),
                    sortOrder: 0,
                  });
                  autoCreatedInvoices.push({
                    id: invoice.id,
                    code: invoice.code,
                    grandTotal: String(invoice.grandTotal || baseAmount),
                    studentId,
                    description: invoice.description,
                    status: invoice.status,
                  });
                }
              }
            }
          }
        });
        await Promise.allSettled(autoCreatedInvoices.map((invoice) =>
          sendInvoiceCreatedNotification(
            invoice.code,
            invoice.grandTotal,
            invoice.studentId,
            userId,
            invoice.id,
            null,
            invoice.description,
            invoice.status,
          ),
        ));
        res.status(200).json({ success: true, freeClass: true });
        return;
      }

      // If classScheduleConfig is provided, generate class sessions first (one-step flow)
      if (classScheduleConfig) {
        const existingSessions = await storage.getClassSessions(classId);
        if (!existingSessions || existingSessions.length === 0) {
          await storage.updateClass(classId, {
            ...classScheduleConfig,
            regenerateSessions: true,
          });
        }
      }

      await storage.scheduleClassStudents(classId, configs, userId);
      res.status(200).json({ success: true });

      // Fire-and-forget: sync all newly-active students to class-linked custom chat groups
      (async () => {
        try {
          const { syncAllActiveStudentsToChatGroups } = await import("../lib/chat-sync");
          await syncAllActiveStudentsToChatGroups(classId);
        } catch (err) {
          console.error("[ChatSync] scheduleStudents trigger:", err);
        }
      })();
    } catch (err: any) {
      res.status(400).json({ message: err.message || "Không thể xếp lịch cho học viên" });
    }
  });

  app.get(api.classes.freeSchedule.path, async (req, res) => {
    const classId = String(req.params.id);
    if (!(await assertFreeClassReadable(req, res, classId, {}, true))) return;
    try {
      const [classRow] = await db
        .select({
          id: classes.id,
          classType: classes.classType,
          startDate: classes.startDate,
          endDate: classes.endDate,
          evaluationCriteriaIds: classes.evaluationCriteriaIds,
          teacherIds: classes.teacherIds,
        })
        .from(classes)
        .where(eq(classes.id, classId))
        .limit(1);
      if (!classRow) return res.status(404).json({ message: "Không tìm thấy lớp học" });
      if (classRow.classType !== "free") return res.status(400).json({ message: "Lớp này không phải lớp tự do" });

      const month = String(req.query.month || "");
      if (!/^\d{4}-\d{2}$/.test(month)) {
        return res.status(400).json({ message: "Tháng không hợp lệ" });
      }
      const monthStart = `${month}-01`;
      const [year, monthNumber] = month.split("-").map(Number);
      const nextMonth = new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 10);
      const studentsInClass = await db
        .select({
          id: studentClasses.id,
          studentId: studentClasses.studentId,
          status: studentClasses.status,
          startDate: studentClasses.startDate,
          endDate: studentClasses.endDate,
          totalSessions: studentClasses.totalSessions,
          attendedSessions: studentClasses.attendedSessions,
          remainingSessions: studentClasses.remainingSessions,
          fullName: students.fullName,
          code: students.code,
        })
        .from(studentClasses)
        .innerJoin(students, eq(students.id, studentClasses.studentId))
        .where(and(
          eq(studentClasses.classId, classId),
          inArray(studentClasses.status, ["active", "waiting"]),
        ))
        .orderBy(asc(students.fullName));
      const registrations = await db
        .select({
          id: freeClassRegistrations.id,
          studentClassId: freeClassRegistrations.studentClassId,
          studentId: freeClassRegistrations.studentId,
          registrationDate: freeClassRegistrations.registrationDate,
          teacherId: freeClassRegistrations.teacherId,
          shiftTemplateId: freeClassRegistrations.shiftTemplateId,
          status: freeClassRegistrations.status,
          registeredBy: freeClassRegistrations.registeredBy,
          registeredAt: freeClassRegistrations.registeredAt,
          attendedBy: freeClassRegistrations.attendedBy,
          attendedAt: freeClassRegistrations.attendedAt,
          note: freeClassRegistrations.note,
          reviewData: freeClassRegistrations.reviewData,
          reviewPublished: freeClassRegistrations.reviewPublished,
        })
        .from(freeClassRegistrations)
        .where(and(
          eq(freeClassRegistrations.classId, classId),
          gte(freeClassRegistrations.registrationDate, monthStart),
          sql`${freeClassRegistrations.registrationDate} < ${nextMonth}`,
        ))
        .orderBy(asc(freeClassRegistrations.registrationDate));
      const dayAssignments = await db
        .select({
          id: freeClassDayAssignments.id,
          assignmentDate: freeClassDayAssignments.assignmentDate,
          teacherId: freeClassDayAssignments.teacherId,
          teacherName: staff.fullName,
          shiftTemplateId: freeClassDayAssignments.shiftTemplateId,
          shiftName: shiftTemplates.name,
          shiftStart: shiftTemplates.startTime,
          shiftEnd: shiftTemplates.endTime,
        })
        .from(freeClassDayAssignments)
        .leftJoin(staff, eq(staff.id, freeClassDayAssignments.teacherId))
        .leftJoin(shiftTemplates, eq(shiftTemplates.id, freeClassDayAssignments.shiftTemplateId))
        .where(and(
          eq(freeClassDayAssignments.classId, classId),
          gte(freeClassDayAssignments.assignmentDate, monthStart),
          sql`${freeClassDayAssignments.assignmentDate} < ${nextMonth}`,
        ))
        .orderBy(asc(freeClassDayAssignments.assignmentDate));
      res.json({
        month,
        students: studentsInClass,
        registrations,
        dayAssignments,
        evaluationCriteriaIds: classRow.evaluationCriteriaIds ?? [],
        teacherIds: classRow.teacherIds ?? [],
      });
    } catch (err: any) {
      res.status(400).json({ message: err.message || "Không thể tải lịch lớp tự do" });
    }
  });

  app.get("/api/classes/:classId/free-schedule/student-history", async (req, res) => {
    const classId = String(req.params.classId);
    const studentClassId = String(req.query.studentClassId || "");
    const includeRegistered = String(req.query.includeRegistered || "") === "true";
    if (!studentClassId) {
      return res.status(400).json({ message: "Thiếu học viên cần xem lịch" });
    }
    if (!(await assertFreeClassReadable(req, res, classId, { studentClassId }, true))) return;

    try {
      const [studentClass] = await db
        .select({
          id: studentClasses.id,
          studentId: studentClasses.studentId,
          fullName: students.fullName,
          code: students.code,
          totalSessions: studentClasses.totalSessions,
          attendedSessions: studentClasses.attendedSessions,
        })
        .from(studentClasses)
        .innerJoin(students, eq(students.id, studentClasses.studentId))
        .where(and(
          eq(studentClasses.id, studentClassId),
          eq(studentClasses.classId, classId),
        ))
        .limit(1);
      if (!studentClass) {
        return res.status(404).json({ message: "Không tìm thấy học viên trong lớp" });
      }

      const registrationConditions = [
        eq(freeClassRegistrations.classId, classId),
        eq(freeClassRegistrations.studentClassId, studentClassId),
      ];
      if (!includeRegistered) {
        registrationConditions.push(or(
          eq(freeClassRegistrations.status, "attended"),
          eq(freeClassRegistrations.status, "reserved"),
        ));
      }
      const registrations = await db
        .select({
          id: freeClassRegistrations.id,
          sessionDate: freeClassRegistrations.registrationDate,
          status: freeClassRegistrations.status,
          note: freeClassRegistrations.note,
          shiftTemplateId: freeClassRegistrations.shiftTemplateId,
          shiftName: shiftTemplates.name,
          shiftStart: shiftTemplates.startTime,
          shiftEnd: shiftTemplates.endTime,
        })
        .from(freeClassRegistrations)
        .leftJoin(shiftTemplates, eq(shiftTemplates.id, freeClassRegistrations.shiftTemplateId))
        .where(and(...registrationConditions))
        .orderBy(asc(freeClassRegistrations.registrationDate));

      const assignments = await db
        .select({
          sessionDate: freeClassDayAssignments.assignmentDate,
          shiftTemplateId: freeClassDayAssignments.shiftTemplateId,
          shiftName: shiftTemplates.name,
          shiftStart: shiftTemplates.startTime,
          shiftEnd: shiftTemplates.endTime,
        })
        .from(freeClassDayAssignments)
        .leftJoin(shiftTemplates, eq(shiftTemplates.id, freeClassDayAssignments.shiftTemplateId))
        .where(eq(freeClassDayAssignments.classId, classId));
      const assignmentByDate = new Map(
        assignments.map((assignment) => [String(assignment.sessionDate).slice(0, 10), assignment]),
      );

      res.json({
        student: studentClass,
        sessions: registrations.map((registration, index) => {
          const assignment = assignmentByDate.get(String(registration.sessionDate).slice(0, 10));
          return {
            id: registration.id,
            sessionIndex: index + 1,
            sessionDate: registration.sessionDate,
            status: registration.status,
            note: registration.note,
            shiftTemplateId: registration.shiftTemplateId || assignment?.shiftTemplateId || null,
            shiftName: registration.shiftName || assignment?.shiftName || null,
            shiftStart: registration.shiftStart || assignment?.shiftStart || null,
            shiftEnd: registration.shiftEnd || assignment?.shiftEnd || null,
          };
        }),
      });
    } catch (err: any) {
      res.status(400).json({ message: err.message || "Không thể tải lịch học của học viên" });
    }
  });

  app.patch("/api/classes/:classId/free-schedule/assignment", async (req, res) => {
    const classId = String(req.params.classId);
    const body = req.body || {};
    const scope = body.scope === "student" ? "student" : body.scope === "day" ? "day" : null;
    const date = String(body.date || "");
    const teacherId = body.teacherId ? String(body.teacherId) : null;
    const shiftTemplateId = body.shiftTemplateId ? String(body.shiftTemplateId) : null;
    const studentClassId = body.studentClassId ? String(body.studentClassId) : null;
    if (!scope || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({ message: "Thiếu phạm vi hoặc ngày phân công hợp lệ" });
    }
    if (scope === "student" && !studentClassId) {
      return res.status(400).json({ message: "Thiếu học viên cần phân công" });
    }
    try {
      const [classRow] = await db
        .select({ classType: classes.classType, locationId: classes.locationId, startDate: classes.startDate, endDate: classes.endDate })
        .from(classes)
        .where(eq(classes.id, classId))
        .limit(1);
      if (!classRow) return res.status(404).json({ message: "Không tìm thấy lớp học" });
      if (classRow.classType !== "free") return res.status(400).json({ message: "Lớp này không phải lớp tự do" });
      if ((classRow.startDate && date < classRow.startDate) || (classRow.endDate && date > classRow.endDate)) {
        return res.status(400).json({ message: "Ngày phân công nằm ngoài thời hạn của lớp" });
      }

      if (scope === "student") {
        if (!(await assertFreeClassEditable(req, res, classId, { studentClassId: studentClassId!, date }))) return;
        const [studentClass] = await db
          .select({ id: studentClasses.id, startDate: studentClasses.startDate, endDate: studentClasses.endDate })
          .from(studentClasses)
          .where(and(eq(studentClasses.id, studentClassId!), eq(studentClasses.classId, classId)))
          .limit(1);
        if (!studentClass) return res.status(404).json({ message: "Không tìm thấy học viên trong lớp" });
        if ((studentClass.startDate && date < studentClass.startDate) || (studentClass.endDate && date > studentClass.endDate)) {
          return res.status(400).json({ message: "Ngày phân công nằm ngoài khoảng thời gian của học viên" });
        }
        const [registration] = await db
          .select({ id: freeClassRegistrations.id })
          .from(freeClassRegistrations)
          .where(and(
            eq(freeClassRegistrations.studentClassId, studentClassId!),
            eq(freeClassRegistrations.registrationDate, date),
          ))
          .limit(1);
        if (!registration) return res.status(400).json({ message: "Học viên chưa đăng ký ngày này" });
      } else if (!(await assertFreeClassEditable(req, res, classId))) {
        return;
      }

      if (teacherId) {
        const [teacher] = await db.select({ id: staff.id }).from(staff).where(eq(staff.id, teacherId)).limit(1);
        if (!teacher) return res.status(400).json({ message: "Giáo viên không hợp lệ" });
      }
      if (shiftTemplateId) {
        const [shift] = await db
          .select({ id: shiftTemplates.id })
          .from(shiftTemplates)
          .where(and(
            eq(shiftTemplates.id, shiftTemplateId),
            eq(shiftTemplates.type, "class"),
            classRow.locationId ? eq(shiftTemplates.locationId, classRow.locationId) : sql`true`,
          ))
          .limit(1);
        if (!shift) return res.status(400).json({ message: "Ca dạy không hợp lệ với cơ sở của lớp" });
      }

      const actorId = (req.user as any)?.id || null;
      if (scope === "day") {
        const [existing] = await db
          .select({ id: freeClassDayAssignments.id })
          .from(freeClassDayAssignments)
          .where(and(
            eq(freeClassDayAssignments.classId, classId),
            eq(freeClassDayAssignments.assignmentDate, date),
          ))
          .limit(1);
        if (!teacherId && !shiftTemplateId) {
          if (existing) {
            await db.delete(freeClassDayAssignments).where(eq(freeClassDayAssignments.id, existing.id));
          }
        } else if (existing) {
          await db.update(freeClassDayAssignments).set({
            teacherId,
            shiftTemplateId,
            updatedBy: actorId,
            updatedAt: new Date(),
          }).where(eq(freeClassDayAssignments.id, existing.id));
        } else {
          await db.insert(freeClassDayAssignments).values({
            classId,
            assignmentDate: date,
            teacherId,
            shiftTemplateId,
            createdBy: actorId,
            updatedBy: actorId,
          });
        }
      } else {
        await db.update(freeClassRegistrations).set({
          teacherId,
          shiftTemplateId,
          updatedAt: new Date(),
        }).where(and(
          eq(freeClassRegistrations.studentClassId, studentClassId!),
          eq(freeClassRegistrations.registrationDate, date),
        ));
      }

      await emitCalendarUpdateForClass(classId);
      res.json({ success: true, scope, date, studentClassId, teacherId, shiftTemplateId });
    } catch (err: any) {
      res.status(400).json({ message: err.message || "Không thể lưu phân công giáo viên" });
    }
  });

  app.post("/api/classes/:classId/free-schedule/bulk-register", async (req, res) => {
    const classId = String(req.params.classId);
    const body = req.body || {};
    const studentClassIds = Array.from(new Set(
      (Array.isArray(body.studentClassIds) ? body.studentClassIds : [])
        .map((value: unknown) => String(value || "").trim())
        .filter(Boolean),
    ));
    const dates = Array.from(new Set(
      (Array.isArray(body.dates) ? body.dates : [])
        .map((value: unknown) => String(value || "").trim())
        .filter(Boolean),
    ));
    if (studentClassIds.length === 0 || dates.length === 0) {
      return res.status(400).json({ message: "Cần chọn ít nhất một học viên và một ngày đăng ký" });
    }
    if (studentClassIds.length * dates.length > 2000) {
      return res.status(400).json({ message: "Số lượt đăng ký trong một lần quá lớn" });
    }
    if (dates.some((date) => !/^\d{4}-\d{2}-\d{2}$/.test(date))) {
      return res.status(400).json({ message: "Có ngày đăng ký không hợp lệ" });
    }
    if (!(await assertFreeClassEditable(req, res, classId, {}, "canCreate"))) return;

    try {
      const [classRow] = await db
        .select({
          classType: classes.classType,
          freeClassMode: classes.freeClassMode,
          teacherIds: classes.teacherIds,
          startDate: classes.startDate,
          endDate: classes.endDate,
        })
        .from(classes)
        .where(eq(classes.id, classId))
        .limit(1);
      if (!classRow) return res.status(404).json({ message: "Không tìm thấy lớp học" });
      if (classRow.classType !== "free") {
        return res.status(400).json({ message: "Lớp này không phải lớp tự do" });
      }
      const isSelfPractice =
        classRow.freeClassMode === "self_practice"
        || (classRow.freeClassMode == null && (classRow.teacherIds ?? []).length === 0);
      if (isSelfPractice) {
        return res.status(400).json({ message: "Lớp tự tập không cần đăng ký trước" });
      }

      const studentRows = await db
        .select({
          id: studentClasses.id,
          studentId: studentClasses.studentId,
          totalSessions: studentClasses.totalSessions,
          startDate: studentClasses.startDate,
          endDate: studentClasses.endDate,
        })
        .from(studentClasses)
        .where(and(
          eq(studentClasses.classId, classId),
          inArray(studentClasses.id, studentClassIds),
          inArray(studentClasses.status, ["active", "waiting"]),
        ));
      if (studentRows.length !== studentClassIds.length) {
        return res.status(400).json({ message: "Có học viên không còn thuộc lớp hoặc không ở trạng thái hợp lệ" });
      }

      const actorId = (req.user as any)?.id || null;
      const today = getBangkokDateString();
      const result = await db.transaction(async (tx) => {
        const existingRows = await tx
          .select({
            studentClassId: freeClassRegistrations.studentClassId,
            registrationDate: freeClassRegistrations.registrationDate,
          })
          .from(freeClassRegistrations)
          .where(and(
            eq(freeClassRegistrations.classId, classId),
            inArray(freeClassRegistrations.studentClassId, studentClassIds),
            inArray(freeClassRegistrations.registrationDate, dates),
          ));
        const existingKeys = new Set(
          existingRows.map((row) => `${row.studentClassId}:${String(row.registrationDate).slice(0, 10)}`),
        );

        const attendedRows = await tx
          .select({
            studentClassId: freeClassRegistrations.studentClassId,
            count: sql<number>`count(*)::int`,
          })
          .from(freeClassRegistrations)
          .where(and(
            eq(freeClassRegistrations.classId, classId),
            inArray(freeClassRegistrations.studentClassId, studentClassIds),
            eq(freeClassRegistrations.status, "attended"),
          ))
          .groupBy(freeClassRegistrations.studentClassId);
        const attendedByStudent = new Map(
          attendedRows.map((row) => [row.studentClassId, Number(row.count || 0)]),
        );
        const studentById = new Map(studentRows.map((row) => [row.id, row]));
        const rowsToInsert: Array<typeof freeClassRegistrations.$inferInsert> = [];
        let alreadyRegisteredCount = 0;
        let skippedCount = 0;

        for (const studentClassId of studentClassIds) {
          const student = studentById.get(studentClassId)!;
          const totalSessions = Number(student.totalSessions || 0);
          const attendedSessions = attendedByStudent.get(studentClassId) || 0;
          for (const date of dates) {
            const key = `${studentClassId}:${date}`;
            if (existingKeys.has(key)) {
              alreadyRegisteredCount += 1;
              continue;
            }
            if (
              (classRow.startDate && date < classRow.startDate)
              || (classRow.endDate && date > classRow.endDate)
              || (student.startDate && date < student.startDate)
              || (student.endDate && date > student.endDate)
              || date < today
              || (totalSessions > 0 && attendedSessions >= totalSessions)
            ) {
              skippedCount += 1;
              continue;
            }
            rowsToInsert.push({
              classId,
              studentClassId,
              studentId: student.studentId,
              registrationDate: date,
              status: "registered",
              registeredBy: actorId,
            });
            existingKeys.add(key);
          }
        }

        if (rowsToInsert.length > 0) {
          await tx.insert(freeClassRegistrations).values(rowsToInsert);
        }
        return {
          createdCount: rowsToInsert.length,
          alreadyRegisteredCount,
          skippedCount,
        };
      });
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ message: err.message || "Không thể đăng ký lịch hàng loạt" });
    }
  });

  app.patch(api.classes.updateFreeSchedule.path, async (req, res) => {
    const classId = String(req.params.id);
    try {
      const requestBody = req.body || {};
      const { studentClassId, date, action, value, status, teacherId, shiftTemplateId, note } = requestBody;
      const hasNote = Object.prototype.hasOwnProperty.call(requestBody, "note");
      if (!studentClassId || !/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
        return res.status(400).json({ message: "Thiếu học viên hoặc ngày học hợp lệ" });
      }
      if (action !== "register" && action !== "attend") {
        return res.status(400).json({ message: "Thao tác lịch không hợp lệ" });
      }
      const permissionAction = action === "attend"
        ? "canEdit"
        : value === false
          ? "canDelete"
          : "canCreate";
      if (!(await assertFreeClassEditable(req, res, classId, {
        studentClassId: String(studentClassId),
        date: String(date),
      }, permissionAction, action === "attend"))) return;
      const [classRow] = await db
        .select({
          classType: classes.classType,
          freeClassMode: classes.freeClassMode,
          teacherIds: classes.teacherIds,
          startDate: classes.startDate,
          endDate: classes.endDate,
        })
        .from(classes)
        .where(eq(classes.id, classId))
        .limit(1);
      if (!classRow) return res.status(404).json({ message: "Không tìm thấy lớp học" });
      if (classRow.classType !== "free") return res.status(400).json({ message: "Lớp này không phải lớp tự do" });
      const [sc] = await db
        .select({
          id: studentClasses.id,
          studentId: studentClasses.studentId,
          totalSessions: studentClasses.totalSessions,
          startDate: studentClasses.startDate,
          endDate: studentClasses.endDate,
        })
        .from(studentClasses)
        .where(and(eq(studentClasses.id, String(studentClassId)), eq(studentClasses.classId, classId)))
        .limit(1);
      if (!sc) return res.status(404).json({ message: "Không tìm thấy học viên trong lớp" });
      const requestedDate = String(date);
      if ((classRow.startDate && requestedDate < classRow.startDate) || (classRow.endDate && requestedDate > classRow.endDate)) {
        return res.status(400).json({ message: "Ngày học nằm ngoài thời hạn của lớp" });
      }
      if ((sc.startDate && requestedDate < sc.startDate) || (sc.endDate && requestedDate > sc.endDate)) {
        return res.status(400).json({ message: "Ngày học nằm ngoài khoảng thời gian của học viên" });
      }
      const actorId = (req.user as any)?.id || null;

      await db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(freeClassRegistrations)
          .where(and(
            eq(freeClassRegistrations.studentClassId, sc.id),
            eq(freeClassRegistrations.registrationDate, String(date)),
          ))
          .limit(1);
        const oldWalletStatus = existing?.status ?? "registered";
        let newWalletStatus = oldWalletStatus;
        if (action === "register") {
          const isSelfPractice =
            classRow.freeClassMode === "self_practice"
            || (classRow.freeClassMode == null && (classRow.teacherIds ?? []).length === 0);
          if (value !== false && !existing && !isSelfPractice && Number(sc.totalSessions || 0) > 0) {
            const [attendedBefore] = await tx
              .select({ count: sql<number>`count(*)::int` })
              .from(freeClassRegistrations)
              .where(and(
                eq(freeClassRegistrations.studentClassId, sc.id),
                eq(freeClassRegistrations.status, "attended"),
              ));
            if (Number(attendedBefore?.count || 0) >= Number(sc.totalSessions)) {
              throw new Error("Học viên đã sử dụng hết số buổi, không thể đăng ký thêm");
            }
          }
          if (value === false) {
            if (existing?.status === "attended") {
              throw new Error("Ngày đã điểm danh không thể hủy đăng ký");
            }
            if (existing) await tx.delete(freeClassRegistrations).where(eq(freeClassRegistrations.id, existing.id));
          } else if (existing) {
            if (existing.status !== "attended") {
              await tx.update(freeClassRegistrations).set({
                teacherId: Object.prototype.hasOwnProperty.call(requestBody, "teacherId")
                  ? (teacherId || null)
                  : existing.teacherId || null,
                shiftTemplateId: Object.prototype.hasOwnProperty.call(requestBody, "shiftTemplateId")
                  ? (shiftTemplateId || null)
                  : existing.shiftTemplateId || null,
                updatedAt: new Date(),
              }).where(eq(freeClassRegistrations.id, existing.id));
            }
          } else {
            await tx.insert(freeClassRegistrations).values({
              classId,
              studentClassId: sc.id,
              studentId: sc.studentId,
              registrationDate: String(date),
              teacherId: teacherId || null,
              shiftTemplateId: shiftTemplateId || null,
              status: "registered",
              registeredBy: actorId,
            });
          }
        } else {
          const requestedStatus = ["registered", "attended", "reserved"].includes(String(status))
            ? String(status)
            : value === false
            ? "registered"
            : "attended";
          newWalletStatus = requestedStatus;
          if (!existing) {
            const isSelfPractice =
              classRow.freeClassMode === "self_practice"
              || (classRow.freeClassMode == null && (classRow.teacherIds ?? []).length === 0);
            if (!isSelfPractice) {
              throw new Error("Học viên chưa đăng ký ngày này");
            }
            // A self-practice row is virtual while it is still pending. Avoid
            // persisting a meaningless "registered" row unless the caller
            // supplied data that must be retained.
            if (requestedStatus === "registered" && !hasNote && !teacherId && !shiftTemplateId) {
              return;
            }
            if (requestedStatus === "attended" && Number(sc.totalSessions || 0) > 0) {
              const [attendedBefore] = await tx
                .select({ count: sql<number>`count(*)::int` })
                .from(freeClassRegistrations)
                .where(and(
                  eq(freeClassRegistrations.studentClassId, sc.id),
                  eq(freeClassRegistrations.status, "attended"),
                ));
              if (Number(attendedBefore?.count || 0) >= Number(sc.totalSessions)) {
                throw new Error("Học viên đã sử dụng hết số buổi");
              }
            }
            await tx.insert(freeClassRegistrations).values({
              classId,
              studentClassId: sc.id,
              studentId: sc.studentId,
              registrationDate: String(date),
              teacherId: teacherId || null,
              shiftTemplateId: shiftTemplateId || null,
              status: requestedStatus,
              registeredBy: actorId,
              ...(hasNote ? { note: typeof note === "string" ? note.trim() || null : null } : {}),
              ...(requestedStatus === "attended"
                ? { attendedBy: actorId, attendedAt: new Date() }
                : {}),
            });
          } else {
          if (requestedStatus === "attended" && existing.status !== "attended" && Number(sc.totalSessions || 0) > 0) {
            const [attendedBefore] = await tx
              .select({ count: sql<number>`count(*)::int` })
              .from(freeClassRegistrations)
              .where(and(
                eq(freeClassRegistrations.studentClassId, sc.id),
                eq(freeClassRegistrations.status, "attended"),
              ));
            if (Number(attendedBefore?.count || 0) >= Number(sc.totalSessions)) {
              throw new Error("Học viên đã sử dụng hết số buổi");
            }
          }
          await tx.update(freeClassRegistrations).set({
            status: requestedStatus,
            teacherId: Object.prototype.hasOwnProperty.call(requestBody, "teacherId")
              ? (teacherId || null)
              : existing.teacherId || null,
            shiftTemplateId: Object.prototype.hasOwnProperty.call(requestBody, "shiftTemplateId")
              ? (shiftTemplateId || null)
              : existing.shiftTemplateId || null,
            attendedBy: requestedStatus === "attended" ? actorId : null,
            attendedAt: requestedStatus === "attended" ? new Date() : null,
            ...(hasNote ? { note: typeof note === "string" ? note.trim() || null : null } : {}),
            updatedAt: new Date(),
          }).where(eq(freeClassRegistrations.id, existing.id));
          }
        }
        await recordFreeClassWalletTransition(tx, {
          studentId: sc.studentId,
          classId,
          registrationDate: requestedDate,
          totalSessions: sc.totalSessions,
          oldStatus: oldWalletStatus,
          newStatus: newWalletStatus,
          createdBy: actorId,
          createdByName: (req.user as any)?.fullName ?? (req.user as any)?.username ?? null,
        });
        const [attended] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(freeClassRegistrations)
          .where(and(
            eq(freeClassRegistrations.studentClassId, sc.id),
            eq(freeClassRegistrations.status, "attended"),
          ));
        const attendedCount = Number(attended?.count || 0);
        await tx.update(studentClasses).set({
          attendedSessions: attendedCount,
          remainingSessions: Math.max(0, Number(sc.totalSessions || 0) - attendedCount),
          updatedAt: new Date(),
        }).where(eq(studentClasses.id, sc.id));
      });
      res.json({ success: true });
    } catch (err: any) {
      res.status(400).json({ message: err.message || "Không thể cập nhật lịch lớp tự do" });
    }
  });

  app.post("/api/classes/:classId/free-schedule/review", async (req, res) => {
    const classId = String(req.params.classId);
    try {
      const body = z.object({
        registrationId: z.string().uuid(),
        reviewData: z.record(z.any()),
        published: z.boolean().optional().default(false),
      }).parse(req.body);
      if (!(await assertFreeClassEditable(req, res, classId, {
        registrationId: body.registrationId,
      }, "canEdit", true))) return;

      const [registration] = await db
        .select({
          id: freeClassRegistrations.id,
          reviewData: freeClassRegistrations.reviewData,
          reviewPublished: freeClassRegistrations.reviewPublished,
        })
        .from(freeClassRegistrations)
        .where(and(
          eq(freeClassRegistrations.id, body.registrationId),
          eq(freeClassRegistrations.classId, classId),
        ))
        .limit(1);
      if (!registration) return res.status(404).json({ message: "Không tìm thấy đăng ký lớp tự do" });
      const hasExistingReview = !!registration.reviewData
        && Object.keys(registration.reviewData as Record<string, unknown>).length > 0;
      if (!(await assertFreeClassEditable(
        req,
        res,
        classId,
        { registrationId: body.registrationId },
        hasExistingReview ? "canEdit" : "canCreate",
        true,
      ))) return;

      const publicationPolicy = await getSessionReviewPublicationPolicy();
      const effectivePublished = canToggleSessionReviewPublication(req, publicationPolicy)
        ? body.published
        : hasExistingReview
          ? registration.reviewPublished ?? false
          : publicationPolicy.defaultPublished;

      const [classConfig] = await db
        .select({ evaluationCriteriaIds: classes.evaluationCriteriaIds })
        .from(classes)
        .where(eq(classes.id, classId))
        .limit(1);
      const criteriaIds = (classConfig?.evaluationCriteriaIds ?? []) as string[];
      const configuredSubCriteria = criteriaIds.length > 0
        ? await db.select().from(evaluationSubCriteria).where(inArray(evaluationSubCriteria.criteriaId, criteriaIds))
        : [];
      const checkboxViolation = getEvaluationCheckboxGroupStates(body.reviewData, configuredSubCriteria)
        .find((state) => !state.isValid);
      if (checkboxViolation) {
        return res.status(400).json({ message: formatEvaluationCheckboxGroupViolation(checkboxViolation) });
      }
      const exclusionViolation = getEvaluationExclusionViolation(body.reviewData, configuredSubCriteria);
      if (exclusionViolation) {
        return res.status(400).json({ message: formatEvaluationExclusionViolation(exclusionViolation) });
      }

      const [updated] = await db
        .update(freeClassRegistrations)
        .set({
          reviewData: body.reviewData,
          reviewPublished: effectivePublished,
          updatedAt: new Date(),
        })
        .where(eq(freeClassRegistrations.id, body.registrationId))
        .returning({
          reviewData: freeClassRegistrations.reviewData,
          reviewPublished: freeClassRegistrations.reviewPublished,
        });

      res.json({ success: true, ...updated, published: effectivePublished });
    } catch (err: any) {
      if (err instanceof z.ZodError) return res.status(400).json(err.errors);
      res.status(500).json({ message: err.message || "Không thể lưu nhận xét" });
    }
  });

  app.get(api.classes.sessions.path, async (req, res) => {
    const classId = String(req.params.id);
    if (!(await assertClassReadable(req, res, classId, true))) return;
    const sessions = await storage.getClassSessions(classId);
    const user = req.user as { username?: string } | undefined;
    const canSeeSessionNotes = Boolean(req.staffId || req.isSuperAdmin || user?.username === "admin");
    res.json(canSeeSessionNotes
      ? sessions
      : sessions.map(({ sessionNote: _sessionNote, ...session }) => session));
  });

  app.get(api.classes.studentSessions.path, async (req, res) => {
    const classId = String(req.params.id);
    if (!(await assertClassReadable(req, res, classId))) return;
    const sessions = await storage.getStudentSessionsForClass(classId, String(req.params.studentId));
    res.json(sessions);
  });

  // GET /api/classes/:classId/student-allocated-fees?fromOrder=N&toOrder=N
  // Returns average allocatedAmount per session per student in the given session index range.
  // Falls back to session_price when no invoice allocation exists yet (provisional).
  app.get("/api/classes/:classId/student-allocated-fees", async (req, res) => {
    if (!(await assertClassReadable(req, res, String(req.params.classId)))) return;
    try {
      const { classId } = req.params;
      const fromOrder = req.query.fromOrder ? parseInt(req.query.fromOrder as string) : null;
      const toOrder = req.query.toOrder ? parseInt(req.query.toOrder as string) : null;

      const rows = await db.execute(sql`
        WITH invoice_amounts AS (
          SELECT student_session_id, SUM(allocated_amount)::numeric AS amount
          FROM invoice_session_allocations
          GROUP BY student_session_id
        ),
        package_adjustments AS (
          SELECT DISTINCT ON (student_session_id)
            student_session_id,
            effective_amount::numeric AS amount
          FROM tuition_package_session_adjustments
          ORDER BY student_session_id, applied_sequence DESC
        ),
        per_session AS (
          SELECT
            ss.id,
            ss.student_id,
            COALESCE(MAX(tpa.amount), MAX(ia.amount), MAX(ss.session_price), 0)::numeric AS amount
          FROM student_sessions ss
          JOIN class_sessions cs ON cs.id = ss.class_session_id
          LEFT JOIN invoice_amounts ia ON ia.student_session_id = ss.id
          LEFT JOIN package_adjustments tpa ON tpa.student_session_id = ss.id
          WHERE ss.class_id = ${classId}
            ${fromOrder !== null && toOrder !== null
              ? sql`AND cs.session_index BETWEEN ${fromOrder} AND ${toOrder}`
              : sql``}
          GROUP BY ss.id, ss.student_id
        )
        SELECT
          student_id AS "studentId",
          ROUND(SUM(amount), 2) AS "totalAllocatedAmount",
          ROUND(AVG(amount), 2) AS "avgAllocatedAmount",
          COUNT(*)::int AS "sessionCount"
        FROM per_session
        GROUP BY student_id
      `);

      const result: Record<string, { total: string; average: string; count: number }> = {};
      for (const row of rows.rows as any[]) {
        result[row.studentId] = {
          total: row.totalAllocatedAmount ?? "0",
          average: row.avgAllocatedAmount ?? "0",
          count: Number(row.sessionCount ?? 0),
        };
      }
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  // GET /api/classes/:classId/invoice-summary
  // Returns aggregated invoice info per student for the given class.
  app.get("/api/classes/:classId/invoice-summary", async (req, res) => {
    if (!(await assertClassReadable(req, res, String(req.params.classId)))) return;
    try {
      const { classId } = req.params;
      const rows = await db
        .select({
          studentId: invoices.studentId,
          grandTotal: sql<string>`COALESCE(SUM(${invoices.grandTotal}),0)`,
          paidAmount: sql<string>`COALESCE(SUM(${invoices.paidAmount}),0)`,
          remainingAmount: sql<string>`COALESCE(SUM(${invoices.remainingAmount}),0)`,
          count: sql<number>`COUNT(*)::int`,
          statuses: sql<string[]>`ARRAY_AGG(DISTINCT ${invoices.status})`,
        })
        .from(invoices)
        .where(and(eq(invoices.classId, classId), sql`${invoices.status} <> 'cancelled'`))
        .groupBy(invoices.studentId);

      const statusPriority: Record<string, number> = { debt: 4, unpaid: 3, partial: 2, paid: 1 };
      const result = rows.map((r) => {
        const worstStatus = (r.statuses ?? []).sort((a, b) => (statusPriority[b] ?? 0) - (statusPriority[a] ?? 0))[0] ?? "unpaid";
        return {
          studentId: r.studentId,
          grandTotal: parseFloat(r.grandTotal),
          paidAmount: parseFloat(r.paidAmount),
          remainingAmount: parseFloat(r.remainingAmount),
          count: r.count,
          status: worstStatus,
        };
      });
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  // Transfer class (legacy + current endpoint)
  app.post("/api/students/transfer-class", async (req, res) => {
    try {
      const transferSchema = z.object({
        studentId: z.string().uuid(),
        fromClassId: z.string().uuid(),
        toClassId: z.string().uuid(),
        fromSessionIndex: z.number().int().min(1),
        toSessionIndex: z.number().int().min(1),
        transferCount: z.number().int().min(1),
        targetTransferCount: z.number().int().min(1).optional(),
        targetPackageId: z.string().uuid().nullable().optional(),
        targetSessionPrice: z.number().min(0).optional(),
        sourcePricingMode: z.enum(["invoice", "class"]).optional(),
        sourceSessionPriceOverride: z.number().min(0).optional(),
        excludeSourceSurcharge: z.boolean().optional(),
        roundingMode: z.enum(["none", "down", "up"]).optional(),
        refundToDepositAmount: z.number().positive().optional(),
        refundDescription: z.string().max(1000).optional(),
      });

      const data = transferSchema.parse(req.body);
      if (!(await assertTransferHasNoPastSessions(req, res, data))) return;
      const userId = (req.user as any).id;
      const transferResult = await storage.transferStudentClass({
        ...data,
        userId,
        createdByName: await resolveStaffFullName(userId),
      });

      // ── Activity log ──────────────────────────────────────────────────────
      try {
         const { studentId, fromClassId, toClassId, fromSessionIndex, toSessionIndex } = data;
         const actualTransferCount = transferResult.transferCount;
        const [studentInfo] = await db.select({ fullName: students.fullName, code: students.code })
          .from(students).where(eq(students.id, studentId)).limit(1);
        const [fromClassInfo] = await db.select({ name: classes.name, classCode: classes.classCode, locationId: classes.locationId })
          .from(classes).where(eq(classes.id, fromClassId)).limit(1);
        const [toClassInfo] = await db.select({ name: classes.name, classCode: classes.classCode })
          .from(classes).where(eq(classes.id, toClassId)).limit(1);
         const fromSessions = await db.select({ sessionIndex: classSessions.sessionIndex, sessionDate: classSessions.sessionDate, weekday: classSessions.weekday })
           .from(classSessions).where(inArray(classSessions.id, transferResult.fromSessionIds))
            .orderBy(asc(classSessions.sessionIndex));
         const toSessions = await db.select({ sessionIndex: classSessions.sessionIndex, sessionDate: classSessions.sessionDate, weekday: classSessions.weekday })
           .from(classSessions).where(inArray(classSessions.id, transferResult.toSessionIds))
            .orderBy(asc(classSessions.sessionIndex));
         const sessionPairs = fromSessions.slice(0, Math.min(fromSessions.length, toSessions.length)).map((fs, i) => ({
          fromSessionIndex: fs.sessionIndex,
          fromSessionDate: fs.sessionDate,
          fromWeekday: fs.weekday ?? (fs.sessionDate ? new Date(fs.sessionDate).getDay() : 0),
          toSessionIndex: toSessions[i]?.sessionIndex ?? null,
          toSessionDate: toSessions[i]?.sessionDate ?? "",
          toWeekday: toSessions[i]?.weekday ?? (toSessions[i]?.sessionDate ? new Date(toSessions[i].sessionDate).getDay() : 0),
        }));
        const userLocId = await getUserLocationId(req);
        await createActivityLog({
          userId,
          locationId: userLocId ?? fromClassInfo?.locationId ?? null,
          classId: fromClassId,
          action: "Chuyển lớp",
          oldContent: null,
          newContent: JSON.stringify({
            student: { name: studentInfo?.fullName ?? "", code: studentInfo?.code ?? "" },
            fromClass: { name: fromClassInfo?.name ?? "", classCode: fromClassInfo?.classCode ?? "" },
            toClass: { name: toClassInfo?.name ?? "", classCode: toClassInfo?.classCode ?? "" },
              fromSessionIndex, toSessionIndex, transferCount: actualTransferCount,
             targetTransferCount: transferResult.targetTransferCount,
             sourceCreditAmount: transferResult.sourceCreditAmount,
              sourcePricingMode: transferResult.sourcePricingMode,
              sourceInvoiceCodes: transferResult.sourceInvoiceCodes,
              excludeSourceSurcharge: data.excludeSourceSurcharge ?? false,
             fromSessions: fromSessions.map((session) => ({
               sessionIndex: session.sessionIndex,
               sessionDate: session.sessionDate ?? "",
               weekday: session.weekday ?? (session.sessionDate ? new Date(session.sessionDate).getDay() : 0),
             })),
             toSessions: toSessions.map((session) => ({
               sessionIndex: session.sessionIndex,
               sessionDate: session.sessionDate ?? "",
               weekday: session.weekday ?? (session.sessionDate ? new Date(session.sessionDate).getDay() : 0),
             })),
            sessions: sessionPairs,
          }),
        });
      } catch (logErr) { console.error("[Activity log] Chuyển lớp:", logErr); }

      res.json({ success: true });
    } catch (err: any) {
      if (err instanceof z.ZodError) return res.status(400).json(err.errors);
      res.status(400).json({ message: err.message || "Không thể chuyển lớp" });
    }
  });

  app.post(api.students.transferClass.path, async (req, res) => {
    try {
      const data = api.students.transferClass.input.parse(req.body);
      if (!(await assertTransferHasNoPastSessions(req, res, data))) return;
      const userId = (req.user as any).id;
      const transferResult = await storage.transferStudentClass({
        ...data,
        userId,
        createdByName: await resolveStaffFullName(userId),
      });

      // ── Activity log ──────────────────────────────────────────────────────
      try {
         const { studentId, fromClassId, toClassId, fromSessionIndex, toSessionIndex } = data;
         const actualTransferCount = transferResult.transferCount;
        const [studentInfo] = await db.select({ fullName: students.fullName, code: students.code })
          .from(students).where(eq(students.id, studentId)).limit(1);
        const [fromClassInfo] = await db.select({ name: classes.name, classCode: classes.classCode, locationId: classes.locationId })
          .from(classes).where(eq(classes.id, fromClassId)).limit(1);
        const [toClassInfo] = await db.select({ name: classes.name, classCode: classes.classCode })
          .from(classes).where(eq(classes.id, toClassId)).limit(1);
         const fromSessions = await db.select({ sessionIndex: classSessions.sessionIndex, sessionDate: classSessions.sessionDate, weekday: classSessions.weekday })
           .from(classSessions).where(inArray(classSessions.id, transferResult.fromSessionIds))
            .orderBy(asc(classSessions.sessionIndex));
         const toSessions = await db.select({ sessionIndex: classSessions.sessionIndex, sessionDate: classSessions.sessionDate, weekday: classSessions.weekday })
           .from(classSessions).where(inArray(classSessions.id, transferResult.toSessionIds))
            .orderBy(asc(classSessions.sessionIndex));
         const sessionPairs = fromSessions.slice(0, Math.min(fromSessions.length, toSessions.length)).map((fs, i) => ({
          fromSessionIndex: fs.sessionIndex,
          fromSessionDate: fs.sessionDate,
          fromWeekday: fs.weekday ?? (fs.sessionDate ? new Date(fs.sessionDate).getDay() : 0),
          toSessionIndex: toSessions[i]?.sessionIndex ?? null,
          toSessionDate: toSessions[i]?.sessionDate ?? "",
          toWeekday: toSessions[i]?.weekday ?? (toSessions[i]?.sessionDate ? new Date(toSessions[i].sessionDate).getDay() : 0),
        }));
        const userLocId = await getUserLocationId(req);
        await createActivityLog({
          userId,
          locationId: userLocId ?? fromClassInfo?.locationId ?? null,
          classId: fromClassId,
          action: "Chuyển lớp",
          oldContent: null,
          newContent: JSON.stringify({
            student: { name: studentInfo?.fullName ?? "", code: studentInfo?.code ?? "" },
            fromClass: { name: fromClassInfo?.name ?? "", classCode: fromClassInfo?.classCode ?? "" },
            toClass: { name: toClassInfo?.name ?? "", classCode: toClassInfo?.classCode ?? "" },
              fromSessionIndex, toSessionIndex, transferCount: actualTransferCount,
             targetTransferCount: transferResult.targetTransferCount,
             sourceCreditAmount: transferResult.sourceCreditAmount,
             sourcePricingMode: transferResult.sourcePricingMode,
             sourceInvoiceCodes: transferResult.sourceInvoiceCodes,
              excludeSourceSurcharge: data.excludeSourceSurcharge ?? false,
             fromSessions: fromSessions.map((session) => ({
               sessionIndex: session.sessionIndex,
               sessionDate: session.sessionDate ?? "",
               weekday: session.weekday ?? (session.sessionDate ? new Date(session.sessionDate).getDay() : 0),
             })),
             toSessions: toSessions.map((session) => ({
               sessionIndex: session.sessionIndex,
               sessionDate: session.sessionDate ?? "",
               weekday: session.weekday ?? (session.sessionDate ? new Date(session.sessionDate).getDay() : 0),
             })),
            sessions: sessionPairs,
          }),
        });
      } catch (logErr) { console.error("[Activity log] Chuyển lớp:", logErr); }

      res.json({ success: true });
    } catch (err: any) {
      if (err instanceof z.ZodError) return res.status(400).json(err.errors);
      res.status(400).json({ message: err.message || "Không thể chuyển lớp" });
    }
  });

  // Class Sessions - student sessions
  app.get(api.classSessions.studentSessions.path, async (req, res) => {
    const classSessionId = String(req.params.id);
    if (!(await assertClassSessionReadable(req, res, classSessionId, true))) return;
    const sessions = await storage.getStudentSessionsByClassSession(classSessionId);
    res.json(sessions);
  });

  // GET /api/classes/:classId/enrolled-students
  // Returns all enrolled students (waiting + active) with invoice summaries — used by revenue report.
  app.get("/api/classes/:classId/enrolled-students", async (req, res) => {
    if (!(await assertClassReadable(req, res, String(req.params.classId)))) return;
    try {
      const { classId } = req.params;

      const enrollments = await db
        .select({
          id:                studentClasses.id,
          studentId:         studentClasses.studentId,
          enrollmentStatus:  studentClasses.status,
          startDate:         studentClasses.startDate,
          endDate:           studentClasses.endDate,
          totalSessions:     studentClasses.totalSessions,
          attendedSessions:  studentClasses.attendedSessions,
          remainingSessions: studentClasses.remainingSessions,
          fullName:          students.fullName,
          code:              students.code,
        })
        .from(studentClasses)
        .leftJoin(students, eq(studentClasses.studentId, students.id))
        .where(and(
          eq(studentClasses.classId, classId),
          inArray(studentClasses.status, ["waiting", "active"]),
        ));

      const invRows = await db
        .select({
          studentId:       invoices.studentId,
          grandTotal:      sql<string>`COALESCE(SUM(${invoices.grandTotal}::numeric), 0)`,
          paidAmount:      sql<string>`COALESCE(SUM(${invoices.paidAmount}::numeric), 0)`,
          remainingAmount: sql<string>`COALESCE(SUM(${invoices.remainingAmount}::numeric), 0)`,
          statuses:        sql<string[]>`ARRAY_AGG(DISTINCT ${invoices.status})`,
        })
        .from(invoices)
        .where(and(eq(invoices.classId, classId), sql`${invoices.status} <> 'cancelled'`))
        .groupBy(invoices.studentId);

      const invMap = Object.fromEntries(invRows.map(r => [r.studentId ?? "", r]));
      const statusPriority: Record<string, number> = { debt: 4, unpaid: 3, partial: 2, paid: 1 };

      const result = enrollments.map(e => {
        const inv = invMap[e.studentId ?? ""];
        const statuses: string[] = inv?.statuses ?? [];
        const worstStatus = [...statuses].sort(
          (a, b) => (statusPriority[b] ?? 0) - (statusPriority[a] ?? 0),
        )[0] ?? "unpaid";
        return {
          id:                e.id,
          studentId:         e.studentId,
          fullName:          e.fullName,
          code:              e.code,
          enrollmentStatus:  e.enrollmentStatus,
          startDate:         e.startDate,
          endDate:           e.endDate,
          totalSessions:     e.totalSessions,
          attendedSessions:  e.attendedSessions,
          remainingSessions: e.remainingSessions,
          invoice: inv ? {
            grandTotal:      parseFloat(inv.grandTotal),
            paidAmount:      parseFloat(inv.paidAmount),
            remainingAmount: parseFloat(inv.remainingAmount),
            status:          worstStatus,
          } : null,
        };
      });

      res.json(result);
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  // GET /api/classes/:classId/all-student-sessions
  // Returns all student sessions for the class (used for attendance overview tab)
  app.get("/api/classes/:classId/all-student-sessions", async (req, res) => {
    if (!(await assertClassReadable(req, res, String(req.params.classId)))) return;
    try {
      const { classId } = req.params;
      const { db: baseDb, eq: baseEq, studentSessions: baseSs, students: baseStudents } = await import("../storage/base");
      const rows = await baseDb
        .select({
          id: baseSs.id,
          classSessionId: baseSs.classSessionId,
          studentId: baseSs.studentId,
          attendanceStatus: baseSs.attendanceStatus,
          studentName: baseStudents.fullName,
          studentCode: baseStudents.code,
        })
        .from(baseSs)
        .innerJoin(baseStudents, baseEq(baseSs.studentId, baseStudents.id))
        .where(baseEq(baseSs.classId, classId));
      res.json(rows);
    } catch (err: any) {
      res.status(500).json({ message: err.message || "Lỗi khi lấy dữ liệu điểm danh" });
    }
  });

  // Customers' class-roster calendar: load only this month's scheduled student sessions.
  app.get("/api/classes/:classId/monthly-attendance-grid", async (req, res) => {
    const classId = String(req.params.classId);
    if (!(await assertClassReadable(req, res, classId))) return;

    const month = String(req.query.month ?? "");
    const match = /^(\d{4})-(\d{2})$/.exec(month);
    if (!match) return res.status(400).json({ message: "Tháng không hợp lệ. Dùng định dạng YYYY-MM." });

    const year = Number(match[1]);
    const monthNumber = Number(match[2]);
    if (monthNumber < 1 || monthNumber > 12) {
      return res.status(400).json({ message: "Tháng không hợp lệ. Dùng định dạng YYYY-MM." });
    }

    try {
      const startDate = `${match[1]}-${match[2]}-01`;
      const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
      const endDate = `${match[1]}-${match[2]}-${String(lastDay).padStart(2, "0")}`;
      const sessions = await db
        .select({
          studentId: studentSessions.studentId,
          classSessionId: studentSessions.classSessionId,
          sessionDate: classSessions.sessionDate,
          attendanceStatus: studentSessions.attendanceStatus,
        })
        .from(studentSessions)
        .innerJoin(classSessions, eq(studentSessions.classSessionId, classSessions.id))
        .where(and(
          eq(studentSessions.classId, classId),
          eq(classSessions.classId, classId),
          between(classSessions.sessionDate, startDate, endDate),
          ne(classSessions.status, "cancelled"),
          ne(studentSessions.status, "cancelled"),
          ne(studentSessions.status, "transferred"),
        ))
        .orderBy(asc(classSessions.sessionDate), asc(studentSessions.studentId));

      res.json({ month, sessions });
    } catch (err: any) {
      res.status(500).json({ message: err.message || "Không thể tải lịch điểm danh theo tháng." });
    }
  });

  // Get all student sessions for a specific student in a specific class
  app.get("/api/classes/:classId/student/:studentId/sessions", async (req, res) => {
    if (!(await assertClassReadable(req, res, String(req.params.classId)))) return;
    try {
      const { classId, studentId } = req.params;
      const { db: baseDb, eq: baseEq, and: baseAnd, asc: baseAsc, studentSessions: baseSs, classSessions: baseCs } = await import("../storage/base");
      const rows = await baseDb
        .select({
          id: baseSs.id,
          classSessionId: baseSs.classSessionId,
          sessionOrder: baseSs.sessionOrder,
          status: baseSs.status,
          attendanceStatus: baseSs.attendanceStatus,
          sessionDate: baseCs.sessionDate,
          weekday: baseCs.weekday,
        })
        .from(baseSs)
        .innerJoin(baseCs, baseEq(baseSs.classSessionId, baseCs.id))
        .where(baseAnd(baseEq(baseSs.classId, classId), baseEq(baseSs.studentId, studentId)))
        .orderBy(baseAsc(baseCs.sessionDate));
      res.json(rows);
    } catch (err: any) {
      res.status(500).json({ message: err.message || "Lỗi khi lấy danh sách buổi học" });
    }
  });

  // POST /api/classes/:classId/students/sessions-batch
  // Batch: lấy existing sessions cho nhiều học viên cùng lúc — thay thế N lần GET /student/:id/sessions
  app.post("/api/classes/:classId/students/sessions-batch", async (req, res) => {
    try {
      const { classId } = req.params;
      const { studentIds } = req.body as { studentIds: string[] };
      if (!Array.isArray(studentIds) || studentIds.length === 0) {
        return res.json({});
      }
      const { db: baseDb, eq: baseEq, and: baseAnd, asc: baseAsc, inArray: baseIn, studentSessions: baseSs, classSessions: baseCs } = await import("../storage/base");
      const rows = await baseDb
        .select({
          id: baseSs.id,
          studentId: baseSs.studentId,
          classSessionId: baseSs.classSessionId,
          sessionOrder: baseSs.sessionOrder,
          attendanceStatus: baseSs.attendanceStatus,
          sessionDate: baseCs.sessionDate,
          weekday: baseCs.weekday,
        })
        .from(baseSs)
        .innerJoin(baseCs, baseEq(baseSs.classSessionId, baseCs.id))
        .where(baseAnd(baseEq(baseSs.classId, classId), baseIn(baseSs.studentId, studentIds)))
        .orderBy(baseAsc(baseCs.sessionDate));

      // Group by studentId
      const result: Record<string, typeof rows> = {};
      for (const row of rows) {
        if (!result[row.studentId]) result[row.studentId] = [];
        result[row.studentId].push(row);
      }
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ message: err.message || "Lỗi khi lấy danh sách buổi học batch" });
    }
  });

  app.post([
    "/api/class-sessions/:sessionId/add-students",
    "/api/my-space/calendar/class-sessions/:sessionId/add-students",
  ], async (req: any, res: any) => {
    try {
      const { sessionId } = req.params;
      const { studentIds } = req.body;
      if (!Array.isArray(studentIds) || studentIds.length === 0) {
        return res.status(400).json({ message: "Thiếu danh sách học viên" });
      }
      const { db: baseDb, eq: baseEq, and: baseAnd, classSessions: baseSessions, studentClasses: baseSc, studentSessions: baseSs } = await import("../storage/base");
      const [session] = await baseDb.select().from(baseSessions).where(baseEq(baseSessions.id, sessionId));
      if (!session) return res.status(404).json({ message: "Không tìm thấy buổi học" });
      if (isMySpaceCalendarClassSessionRoute(req)) {
        if (!(await assertMySpaceCalendarSessionPermission(req, res, sessionId, "canCreate"))) return;
      } else if (!(await assertScheduleMutationPermission(req, res, "canCreate"))) return;

      for (const studentId of studentIds) {
        const [existing] = await baseDb.select({ id: baseSs.id }).from(baseSs)
          .where(baseAnd(baseEq(baseSs.classSessionId, sessionId), baseEq(baseSs.studentId, studentId)));
        if (existing) continue;

        const [sc] = await baseDb.select().from(baseSc)
          .where(baseAnd(baseEq(baseSc.classId, session.classId), baseEq(baseSc.studentId, studentId)));
        if (!sc) continue;

        await baseDb.insert(baseSs).values({
          studentId,
          classId: session.classId,
          studentClassId: sc.id,
          classSessionId: sessionId,
          status: "scheduled",
          attendanceStatus: "pending",
        });
      }
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ message: err.message || "Lỗi khi thêm học viên vào buổi học" });
    }
  });

  // Change student cycle from a specific session onwards
  app.post("/api/student-classes/:id/change-cycle", async (req, res) => {
    try {
      const { id } = req.params;
      const { fromSessionOrder, weekdays, mode, scheduleMode } = req.body;
      if (!fromSessionOrder || !weekdays || !mode) {
        return res.status(400).json({ message: "Thiếu thông tin bắt buộc" });
      }
      const userId = (req as any).user?.id ?? null;

      // Pre-fetch data for activity log
      let logMeta: {
        classId: string;
        locationId: string | null;
        studentName: string;
        studentCode: string;
        oldWeekdays: number[] | null;
        deletedSessions: StudentCycleSessionLog[];
        keptClassSessionIds: Set<string>;
      } | null = null;
      try {
        const [scRow] = await db
          .select({ classId: studentClasses.classId, studentId: studentClasses.studentId, scheduledWeekdays: studentClasses.scheduledWeekdays })
          .from(studentClasses).where(eq(studentClasses.id, id)).limit(1);
        if (scRow) {
          const [studentRow] = await db.select({ fullName: students.fullName, code: students.code })
            .from(students).where(eq(students.id, scRow.studentId)).limit(1);
          const [clsRow] = await db.select({ locationId: classes.locationId })
            .from(classes).where(eq(classes.id, scRow.classId)).limit(1);
          logMeta = {
            classId: scRow.classId,
            locationId: clsRow?.locationId ?? null,
            studentName: studentRow?.fullName ?? "",
            studentCode: studentRow?.code ?? "",
            oldWeekdays: scRow.scheduledWeekdays as number[] | null,
             deletedSessions: [],
             keptClassSessionIds: new Set<string>(),
          };
           const oldSessionRows = await fetchStudentCycleSessionRows(id, parseInt(String(fromSessionOrder)));
           const sessionsToDelete = mode === "all"
             ? oldSessionRows
             : oldSessionRows.filter((session) => !session.attendanceStatus || session.attendanceStatus === "pending");
           logMeta.deletedSessions = sessionsToDelete.map(({ id: _id, classSessionId: _classSessionId, ...session }) => session);
           logMeta.keptClassSessionIds = new Set(
             oldSessionRows
               .filter((session) => !sessionsToDelete.some((deleted) => deleted.id === session.id))
               .map((session) => session.classSessionId),
           );
        }
      } catch (prefetchErr) {
        console.error("[ChangeCycle] Pre-fetch log error:", prefetchErr);
      }

      const result = await storage.changeStudentCycle({
        studentClassId: id,
        fromSessionOrder: parseInt(String(fromSessionOrder)),
        weekdays,
        mode,
        scheduleMode: scheduleMode === "within_range" ? "within_range" : "keep_count",
      });

      if (logMeta && userId) {
        try {
          const afterSessionRows = await fetchStudentCycleSessionRows(id, parseInt(String(fromSessionOrder)));
          const createdSessions = afterSessionRows
            .filter((session) => !logMeta!.keptClassSessionIds.has(session.classSessionId))
            .map(({ id: _id, classSessionId: _classSessionId, ...session }) => session);
          const formatDays = (days: number[] | null) =>
            !days || days.length === 0 ? "Tất cả" : days.sort((a, b) => a - b).map((w) => SCHEDULE_WEEKDAY_LABELS[w] ?? w).join(", ");
          await createActivityLog({
            userId,
            locationId: logMeta.locationId,
            classId: logMeta.classId,
            action: "Đổi chu kỳ",
            oldContent: JSON.stringify({ weekdays: formatDays(logMeta.oldWeekdays) }),
            newContent: JSON.stringify({
              student: { name: logMeta.studentName, code: logMeta.studentCode },
              fromSessionOrder,
              oldWeekdays: formatDays(logMeta.oldWeekdays),
              newWeekdays: formatDays(weekdays),
              scheduleMode: scheduleMode === "within_range" ? "within_range" : "keep_count",
              mode,
              deleted: result.deleted,
              created: result.created,
               deletedSessions: logMeta.deletedSessions,
               createdSessions,
            }),
          });
        } catch (logErr) {
          console.error("[ChangeCycle] Activity log error:", logErr);
        }
      }

      res.json(result);
    } catch (err: any) {
      res.status(500).json({ message: err.message || "Lỗi khi thay đổi chu kỳ" });
    }
  });

  // Bulk change cycle for multiple students at once from a specific session
  app.post("/api/class-sessions/:sessionId/bulk-change-cycle", async (req, res) => {
    try {
      const { sessionId } = req.params;
      const { students, mode } = req.body as {
        students: Array<{ studentClassId: string; weekdays: number[] | null }>;
        mode: "all" | "unattended_only";
      };
      const [sessionForCycle] = await db.select({
        sessionDate: classSessions.sessionDate,
      }).from(classSessions).where(eq(classSessions.id, sessionId)).limit(1);
      if (!sessionForCycle) return res.status(404).json({ message: "Không tìm thấy buổi học" });
      if (!(await assertNoPastScheduleDates(req, res, [sessionForCycle.sessionDate]))) return;
      if (!students || !Array.isArray(students) || students.length === 0) {
        return res.status(400).json({ message: "Thiếu danh sách học viên" });
      }
      const userId = (req as any).user?.id ?? null;

      // Fetch sessionOrder for each studentClassId at this classSessionId
      const studentClassIds = students.map((s) => s.studentClassId);
      const sessionRows = await db
        .select({
          studentClassId: studentSessions.studentClassId,
          sessionOrder: studentSessions.sessionOrder,
        })
        .from(studentSessions)
        .where(
          and(
            eq(studentSessions.classSessionId, sessionId),
            inArray(studentSessions.studentClassId, studentClassIds)
          )
        );
      const orderMap: Record<string, number> = {};
      for (const row of sessionRows) {
        if (row.studentClassId) orderMap[row.studentClassId] = row.sessionOrder ?? 1;
      }

      // Pre-fetch student info and old weekdays for logging
      type BulkLogItem = {
        studentClassId: string;
        studentName: string;
        studentCode: string;
        oldWeekdays: number[] | null;
        newWeekdays: number[] | null;
        fromSessionOrder: number;
        classId: string;
        locationId: string | null;
        deletedSessions: StudentCycleSessionLog[];
        keptClassSessionIds: Set<string>;
        createdSessions: StudentCycleSessionLog[];
      };
      const bulkLogItems: BulkLogItem[] = [];
      let sharedClassId: string | null = null;
      let sharedLocationId: string | null = null;
      if (userId) {
        try {
          const scRows = await db
            .select({ id: studentClasses.id, classId: studentClasses.classId, studentId: studentClasses.studentId, scheduledWeekdays: studentClasses.scheduledWeekdays })
            .from(studentClasses).where(inArray(studentClasses.id, studentClassIds));
          const allStudentIds = scRows.map(r => r.studentId).filter(Boolean) as string[];
          const studentInfoMap = new Map<string, { fullName: string; code: string }>();
          if (allStudentIds.length > 0) {
            const sRows = await db.select({ id: students.id, fullName: students.fullName, code: students.code })
              .from(students).where(inArray(students.id, allStudentIds));
            for (const s of sRows) studentInfoMap.set(s.id, { fullName: s.fullName ?? "", code: s.code ?? "" });
          }
          if (scRows.length > 0) {
            sharedClassId = scRows[0].classId;
            const [clsRow] = await db.select({ locationId: classes.locationId })
              .from(classes).where(eq(classes.id, sharedClassId)).limit(1);
            sharedLocationId = clsRow?.locationId ?? null;
          }
          for (const scRow of scRows) {
            const studentInput = students.find(s => s.studentClassId === scRow.id);
            const sInfo = studentInfoMap.get(scRow.studentId ?? "");
            const oldSessionRows = await fetchStudentCycleSessionRows(scRow.id, orderMap[scRow.id] ?? 0);
            const sessionsToDelete = mode === "all"
              ? oldSessionRows
              : oldSessionRows.filter((session) => !session.attendanceStatus || session.attendanceStatus === "pending");
            const deletedIds = new Set(sessionsToDelete.map((session) => session.id));
            bulkLogItems.push({
              studentClassId: scRow.id,
              studentName: sInfo?.fullName ?? "",
              studentCode: sInfo?.code ?? "",
              oldWeekdays: scRow.scheduledWeekdays as number[] | null,
              newWeekdays: studentInput?.weekdays ?? null,
              fromSessionOrder: orderMap[scRow.id] ?? 0,
              classId: scRow.classId,
              locationId: sharedLocationId,
              deletedSessions: sessionsToDelete.map(({ id: _id, classSessionId: _classSessionId, ...session }) => session),
              keptClassSessionIds: new Set(
                oldSessionRows
                  .filter((session) => !deletedIds.has(session.id))
                  .map((session) => session.classSessionId),
              ),
              createdSessions: [],
            });
          }
        } catch (prefetchErr) {
          console.error("[BulkChangeCycle] Pre-fetch log error:", prefetchErr);
        }
      }

      const results: Array<{ studentClassId: string; deleted: number; created: number; warning?: string; error?: string }> = [];
      for (const s of students) {
        const fromSessionOrder = orderMap[s.studentClassId];
        if (!fromSessionOrder) {
          results.push({ studentClassId: s.studentClassId, deleted: 0, created: 0, warning: "Không tìm thấy buổi học" });
          continue;
        }
        try {
          const result = await storage.changeStudentCycle({
            studentClassId: s.studentClassId,
            fromSessionOrder,
            weekdays: s.weekdays ?? [],
            mode: mode ?? "unattended_only",
          });
          results.push({ studentClassId: s.studentClassId, ...result });
        } catch (err: any) {
          results.push({ studentClassId: s.studentClassId, deleted: 0, created: 0, error: err.message });
        }
      }

      for (const item of bulkLogItems) {
        if (!item.fromSessionOrder) continue;
        const afterSessionRows = await fetchStudentCycleSessionRows(
          item.studentClassId,
          item.fromSessionOrder,
        ).catch(() => []);
        item.createdSessions = afterSessionRows
          .filter((session) => !item.keptClassSessionIds.has(session.classSessionId))
          .map(({ id: _id, classSessionId: _classSessionId, ...session }) => session);
      }

      if (userId && bulkLogItems.length > 0 && sharedClassId) {
        try {
          const formatDays = (days: number[] | null) =>
            !days || days.length === 0 ? "Tất cả" : days.sort((a, b) => a - b).map((w) => SCHEDULE_WEEKDAY_LABELS[w] ?? w).join(", ");
          const succeededIds = new Set(results.filter(r => !r.error).map(r => r.studentClassId));
          const logStudents = bulkLogItems
             .filter(item => succeededIds.has(item.studentClassId))
            .map(item => ({
              name: item.studentName,
              code: item.studentCode,
              fromSessionOrder: item.fromSessionOrder,
              oldWeekdays: formatDays(item.oldWeekdays),
              newWeekdays: formatDays(item.newWeekdays),
              deletedSessions: item.deletedSessions,
              createdSessions: item.createdSessions,
            }));
          await createActivityLog({
            userId,
            locationId: sharedLocationId,
            classId: sharedClassId,
            action: "Đổi chu kỳ",
            oldContent: null,
            newContent: JSON.stringify({
              mode,
              students: logStudents,
              totalDeleted: results.reduce((sum, r) => sum + (r.deleted ?? 0), 0),
              totalCreated: results.reduce((sum, r) => sum + (r.created ?? 0), 0),
            }),
          });
        } catch (logErr) {
          console.error("[BulkChangeCycle] Activity log error:", logErr);
        }
      }

      res.json(results);
    } catch (err: any) {
      res.status(500).json({ message: err.message || "Lỗi khi đổi chu kỳ hàng loạt" });
    }
  });

  // Update student class scheduled weekdays (cycle)
  app.patch("/api/student-classes/:id/weekdays", async (req, res) => {
    try {
      const { id } = req.params;
      const { weekdays } = req.body;
      const { db: baseDb, eq: baseEq, studentClasses: baseSc } = await import("../storage/base");
      await baseDb.update(baseSc)
        .set({ scheduledWeekdays: weekdays ?? null, updatedAt: new Date() })
        .where(baseEq(baseSc.id, id));
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ message: err.message || "Lỗi khi cập nhật chu kỳ" });
    }
  });

  // Attendance updates
  app.patch(api.studentSessions.updateAttendance.path, async (req, res) => {
    try {
      const { status, note, attendance_status, attendance_note } = req.body;
      const studentSessionId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      const rawStatus = status ?? attendance_status;
      const rawNote = note ?? attendance_note;
      const statusWasProvided = rawStatus !== undefined && rawStatus !== null;
      const hasStatus = typeof rawStatus === "string" && rawStatus.trim().length > 0;
      const hasNote = rawNote !== undefined;
      if (
        !studentSessionId ||
        (statusWasProvided && !hasStatus) ||
        (!hasStatus && !hasNote) ||
        (rawNote !== undefined && rawNote !== null && typeof rawNote !== "string")
      ) {
        return res.status(400).json({ message: "Thông tin điểm danh không hợp lệ." });
      }
      const effectiveStatus = hasStatus ? rawStatus : undefined;
      const effectiveNote = typeof rawNote === "string" ? rawNote : undefined;
      const [sessionForUpdate] = await db
        .select({ classSessionId: studentSessions.classSessionId })
        .from(studentSessions)
        .where(eq(studentSessions.id, studentSessionId))
        .limit(1);
      const assignedSessionIds = sessionForUpdate?.classSessionId
        ? await getStaffAssignedClassSessionIds(req, [sessionForUpdate.classSessionId])
        : new Set<string>();
      if (
        !assignedSessionIds.has(sessionForUpdate?.classSessionId ?? "")
        && !(await assertScheduleMutationPermission(req, res, "canEdit", [
          { resource: "/attendance", action: "canCreate" },
        ]))
      ) return;
      const userId = (req as any).user?.id ?? null;
      const userFullName = await resolveStaffFullName(userId);

      // Notes are editable independently; the time limit applies only to attendance status updates.
      if (hasStatus && sessionForUpdate?.classSessionId) {
        await checkAttendanceLimitForSession(sessionForUpdate.classSessionId, req);
      }

      const { statusChanged } = await storage.updateStudentAttendance(studentSessionId, effectiveStatus, effectiveNote, userId, userFullName);
      if (statusChanged && effectiveStatus) {
        sendAttendanceNotificationWithLimit(studentSessionId, effectiveStatus, userId).catch(console.error);
      }
      res.json({ success: true });
    } catch (err: any) {
      res.status(err.status ?? 400).json({ message: err.message });
    }
  });

  app.post(api.studentSessions.attendance.path, async (req, res) => {
    try {
      const { student_session_id, attendance_status, attendance_note } = req.body ?? {};
      const statusWasProvided = attendance_status !== undefined && attendance_status !== null;
      const hasStatus = typeof attendance_status === "string" && attendance_status.trim().length > 0;
      const hasNote = attendance_note !== undefined;
      if (
        typeof student_session_id !== "string" ||
        !student_session_id.trim() ||
        (statusWasProvided && !hasStatus) ||
        (!hasStatus && !hasNote) ||
        (hasNote && attendance_note !== null && typeof attendance_note !== "string")
      ) {
        return res.status(400).json({ message: "Thông tin điểm danh không hợp lệ." });
      }
      const [sessionForUpdate] = await db
        .select({
          classSessionId: studentSessions.classSessionId,
          attendanceStatus: studentSessions.attendanceStatus,
        })
        .from(studentSessions)
        .where(eq(studentSessions.id, student_session_id))
        .limit(1);
      const assignedSessionIds = sessionForUpdate?.classSessionId
        ? await getStaffAssignedClassSessionIds(req, [sessionForUpdate.classSessionId])
        : new Set<string>();
      if (
        !assignedSessionIds.has(sessionForUpdate?.classSessionId ?? "")
        && !(await assertScheduleMutationPermission(req, res, "canEdit", [
          { resource: "/attendance", action: "canCreate" },
        ]))
      ) return;

      const userId = (req as any).user?.id ?? null;
      const userFullName = hasStatus ? await resolveStaffFullName(userId) : null;

      // Pre-fetch for activity log
      let attendanceLogData: any = null;
      if (hasStatus) {
        // Attendance status changes are subject to the attendance time limit.
        if (sessionForUpdate?.classSessionId) {
          await checkAttendanceLimitForSession(sessionForUpdate.classSessionId, req);
        }

        try {
          const [ss] = await db.select({
            classSessionId: studentSessions.classSessionId,
            studentId: studentSessions.studentId,
            classId: studentSessions.classId,
            oldStatus: studentSessions.attendanceStatus,
          }).from(studentSessions).where(eq(studentSessions.id, student_session_id)).limit(1);

          if (ss) {
            const [studentRow] = await db.select({ fullName: students.fullName, code: students.code })
              .from(students).where(eq(students.id, ss.studentId)).limit(1);
            const [csRow] = await db.select({
              sessionIndex: classSessions.sessionIndex,
              weekday: classSessions.weekday,
              sessionDate: classSessions.sessionDate,
              startTime: shiftTemplates.startTime,
            }).from(classSessions)
              .leftJoin(shiftTemplates, eq(classSessions.shiftTemplateId, shiftTemplates.id))
              .where(eq(classSessions.id, ss.classSessionId)).limit(1);

            attendanceLogData = {
              classId: ss.classId,
              session: { index: csRow?.sessionIndex, weekday: csRow?.weekday, sessionDate: csRow?.sessionDate, startTime: csRow?.startTime ?? null },
              students: [{ name: studentRow?.fullName ?? "", code: studentRow?.code ?? "", oldStatus: ss.oldStatus ?? "scheduled", newStatus: attendance_status }],
            };
          }
        } catch (logPrefetchErr) {
          console.error("[Attendance] Pre-fetch log error:", logPrefetchErr);
        }
      }

      const effectiveStatus = hasStatus ? attendance_status : undefined;
      const { statusChanged: attendanceChanged } = await storage.updateStudentAttendance(
        student_session_id,
        effectiveStatus,
        attendance_note,
        userId,
        userFullName,
      );
      if (attendanceChanged && effectiveStatus) {
        sendAttendanceNotificationWithLimit(student_session_id, effectiveStatus, userId).catch(console.error);
      }

      // Create activity log
      if (hasStatus && attendanceLogData && userId) {
        try {
          const [locRow] = await db.select({ locationId: classes.locationId })
            .from(classes).where(eq(classes.id, attendanceLogData.classId)).limit(1);
          const { session, students: studs } = attendanceLogData;
          await createActivityLog({
            userId,
            locationId: locRow?.locationId ?? null,
            classId: attendanceLogData.classId,
            action: "Điểm danh",
            oldContent: null,
            newContent: JSON.stringify({ session, students: studs }),
          });
        } catch (logErr) {
          console.error("[Attendance] Activity log error:", logErr);
        }
      }

      res.json({ success: true });
    } catch (err: any) {
      res.status(err.status ?? 400).json({ message: err.message });
    }
  });

  app.post(api.studentSessions.reserveRange.path, async (req, res) => {
    try {
      const { studentSessionId, studentSessionIds, dateFrom, dateTo, description } = req.body ?? {};
      const requestedSessionIds = Array.isArray(studentSessionIds)
        ? [...new Set(studentSessionIds)]
        : [studentSessionId];
      const isDate = (value: unknown): value is string =>
        typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
      if (
        requestedSessionIds.length === 0
        || requestedSessionIds.length > 500
        || requestedSessionIds.some((id) => typeof id !== "string" || !id.trim())
        || !isDate(dateFrom)
        || !isDate(dateTo)
        || dateTo < dateFrom
        || (description !== undefined && typeof description !== "string")
      ) {
        return res.status(400).json({ message: "Thông tin bảo lưu không hợp lệ." });
      }

      const selectedResult = await db.execute(sql`
        SELECT ss.id, ss.student_id, ss.student_class_id, ss.class_id, ss.class_session_id
        FROM student_sessions ss
        WHERE ss.id IN (${sql.join(requestedSessionIds.map((id: string) => sql`${id}::uuid`), sql`, `)})
      `);
      const selectedRows = selectedResult.rows as any[];
      if (selectedRows.length !== requestedSessionIds.length) {
        return res.status(404).json({ message: "Không tìm thấy một hoặc nhiều buổi học đã chọn." });
      }
      if (selectedRows.some((row) => !row.student_class_id)) {
        return res.status(409).json({ message: "Học viên chưa được gắn với một lượt đăng ký lớp." });
      }
      const selectedRow = selectedRows[0];
      if (selectedRows.some((row) =>
        row.class_id !== selectedRow.class_id || row.class_session_id !== selectedRow.class_session_id
      )) {
        return res.status(400).json({ message: "Chỉ có thể bảo lưu học viên thuộc cùng buổi học và lớp." });
      }

      const scheduleEndResult = await db.execute(sql`
        SELECT MAX(session_date)::text AS last_session_date
        FROM class_sessions
        WHERE class_id = ${selectedRow.class_id}::uuid
          AND COALESCE(status, '') <> 'cancelled'
      `);
      const lastSessionDate = (scheduleEndResult.rows as any[])[0]?.last_session_date;
      if (!lastSessionDate) {
        return res.status(409).json({ message: "Lớp chưa có lịch học để bảo lưu." });
      }
      if (dateTo > String(lastSessionDate).slice(0, 10)) {
        return res.status(400).json({
          message: `Ngày Đến không được sau buổi cuối cùng của lịch lớp (${String(lastSessionDate).slice(0, 10)}).`,
        });
      }

      const studentClassIds = [...new Set(selectedRows.map((row) => String(row.student_class_id)))];
      const targetsResult = await db.execute(sql`
        SELECT
          ss.id,
          ss.student_id,
          ss.class_session_id,
          ss.attendance_status,
          cs.session_index,
          cs.session_date
        FROM student_sessions ss
        JOIN class_sessions cs ON cs.id = ss.class_session_id
        WHERE ss.student_class_id IN (${sql.join(studentClassIds.map((id) => sql`${id}::uuid`), sql`, `)})
          AND ss.class_id = ${selectedRow.class_id}::uuid
          AND cs.session_date BETWEEN ${dateFrom}::date AND ${dateTo}::date
          AND COALESCE(cs.status, '') <> 'cancelled'
        ORDER BY cs.session_date, cs.session_index
      `);
      const targetRows = targetsResult.rows as any[];
      if (targetRows.length === 0) {
        return res.status(400).json({ message: "Không có buổi học nào của học viên trong khoảng ngày đã chọn." });
      }

      const sessionIds = [...new Set(targetRows.map((row) => String(row.class_session_id)))];
      const assignedSessionIds = await getStaffAssignedClassSessionIds(req, sessionIds);
      if (sessionIds.some((id) => !assignedSessionIds.has(id))) {
        if (!(await assertScheduleMutationPermission(req, res, "canEdit", [
          { resource: "/attendance", action: "canCreate" },
        ]))) return;
      }

      // Validate the full range before changing any attendance to avoid a
      // partial update when one of its sessions is restricted.
      for (const sessionId of sessionIds) {
        await checkAttendanceLimitForSession(sessionId, req);
      }

      const userId = (req as any).user?.id ?? null;
      const userFullName = await resolveStaffFullName(userId);
      const note = typeof description === "string" && description.trim()
        ? description.trim()
        : undefined;
      const changedRows: Array<{ id: string; studentId: string; oldStatus: string | null; sessionIndex: number; sessionDate: string }> = [];
      for (const row of targetRows) {
        const result = await storage.updateStudentAttendance(
          String(row.id),
          "paused",
          note,
          userId,
          userFullName,
        );
        if (result.statusChanged) {
          changedRows.push({
            id: String(row.id),
            studentId: String(row.student_id),
            oldStatus: row.attendance_status ?? "pending",
            sessionIndex: Number(row.session_index),
            sessionDate: String(row.session_date).slice(0, 10),
          });
          sendAttendanceNotificationWithLimit(String(row.id), "paused", userId).catch(console.error);
        }
      }

      if (changedRows.length > 0 && userId) {
        try {
          const locationResult = await db.execute(sql`
            SELECT location_id FROM classes WHERE id = ${selectedRow.class_id}::uuid LIMIT 1
          `);
          const locationRow = (locationResult.rows as any[])[0];
          for (const studentId of new Set(changedRows.map((row) => row.studentId))) {
            const studentResult = await db.execute(sql`
              SELECT full_name, code FROM students WHERE id = ${studentId}::uuid LIMIT 1
            `);
            const studentRow = (studentResult.rows as any[])[0];
            await createActivityLog({
              userId,
              locationId: locationRow?.location_id ?? null,
              classId: selectedRow.class_id,
              action: "Bảo lưu học viên",
              oldContent: null,
              newContent: JSON.stringify({
                student: { name: studentRow?.full_name ?? "", code: studentRow?.code ?? "" },
                sessions: changedRows.filter((row) => row.studentId === studentId),
                description: note ?? "",
              }),
            });
          }
        } catch (logErr) {
          console.error("[Attendance] Reserve range activity log error:", logErr);
        }
      }

      res.json({ success: true, updatedCount: targetRows.length, changedCount: changedRows.length });
    } catch (err: any) {
      res.status(err.status ?? 400).json({ message: err.message || "Không thể bảo lưu học viên." });
    }
  });

  app.post(api.studentSessions.bulkAttendance.path, async (req, res) => {
    try {
      const { session_id, students: studentList } = req.body ?? {};
      if (typeof session_id !== "string" || !session_id.trim()) {
        return res.status(400).json({ message: "Thiếu buổi học cần điểm danh." });
      }
      if (!Array.isArray(studentList) || studentList.length === 0 || studentList.length > 500) {
        return res.status(400).json({ message: "Danh sách điểm danh không hợp lệ (tối đa 500 học viên)." });
      }
      if (studentList.some((student: any) =>
        !student
        || typeof student.studentSessionId !== "string"
        || !student.studentSessionId.trim()
        || typeof student.attendanceStatus !== "string"
        || !student.attendanceStatus.trim()
        || (student.attendanceNote !== undefined && typeof student.attendanceNote !== "string")
      )) {
        return res.status(400).json({ message: "Thông tin điểm danh không hợp lệ." });
      }
      const requestedStudentSessionIds = studentList.map((student: any) => student.studentSessionId);
      const targetSessions = await db
        .select({
          id: studentSessions.id,
          classSessionId: studentSessions.classSessionId,
        })
        .from(studentSessions)
        .where(inArray(studentSessions.id, requestedStudentSessionIds));
      const allTargetsBelongToRequestedSession =
        targetSessions.length === studentList.length
        && targetSessions.every((row) => row.classSessionId === session_id);
      const assignedSessionIds = allTargetsBelongToRequestedSession
        ? await getStaffAssignedClassSessionIds(req, [session_id])
        : new Set<string>();
      if (
        !assignedSessionIds.has(session_id)
        && !(await assertScheduleMutationPermission(req, res, "canEdit", [
          { resource: "/attendance", action: "canCreate" },
        ]))
      ) return;

      const userId = (req as any).user?.id ?? null;
      const userFullName = await resolveStaffFullName(userId);

      // Enforce attendance time limit (session_id is the classSessionId directly)
      await checkAttendanceLimitForSession(session_id, req);

      const changedStudents = await storage.bulkUpdateAttendance(session_id, studentList, userId, userFullName);
      for (const student of changedStudents) {
        sendAttendanceNotificationWithLimit(student.studentSessionId, student.newStatus, userId).catch(console.error);
      }

      // Log only the changes confirmed by the locked transaction.
      if (changedStudents.length > 0 && userId) {
        try {
          const allStudentIds = [...new Set(changedStudents.map((student) => student.studentId))];
          const sRows = await db
            .select({ id: students.id, fullName: students.fullName, code: students.code })
            .from(students)
            .where(inArray(students.id, allStudentIds));
          const studentInfoMap = new Map(
            sRows.map((student) => [student.id, { fullName: student.fullName ?? "", code: student.code ?? "" }]),
          );
          const [csRow] = await db
            .select({
              sessionIndex: classSessions.sessionIndex,
              weekday: classSessions.weekday,
              sessionDate: classSessions.sessionDate,
              startTime: shiftTemplates.startTime,
              classId: classSessions.classId,
            })
            .from(classSessions)
            .leftJoin(shiftTemplates, eq(classSessions.shiftTemplateId, shiftTemplates.id))
            .where(eq(classSessions.id, session_id))
            .limit(1);
          const classId = csRow?.classId ?? changedStudents[0]?.classId;
          if (!classId) throw new Error("Không xác định được lớp của buổi học.");

          const studentChanges = changedStudents.map((student) => {
            const info = studentInfoMap.get(student.studentId);
            return {
              name: info?.fullName ?? "",
              code: info?.code ?? "",
              oldStatus: student.oldStatus ?? "scheduled",
              newStatus: student.newStatus,
            };
          });
          const session = {
            index: csRow?.sessionIndex,
            weekday: csRow?.weekday,
            sessionDate: csRow?.sessionDate,
            startTime: csRow?.startTime ?? null,
          };
          const [locRow] = await db.select({ locationId: classes.locationId })
            .from(classes).where(eq(classes.id, classId)).limit(1);
          await createActivityLog({
            userId,
            locationId: locRow?.locationId ?? null,
            classId,
            action: "Điểm danh hàng loạt",
            oldContent: null,
            newContent: JSON.stringify({ session, students: studentChanges }),
          });
        } catch (logErr) {
          console.error("[BulkAttendance] Activity log error:", logErr);
        }
      }

      res.json({ success: true, updatedCount: changedStudents.length });
    } catch (err: any) {
      const status = err.status ?? 500;
      res.status(status).json({
        message: err.status
          ? err.message
          : "Chưa thể lưu điểm danh. Hãy thử lại; các học viên chưa xác nhận sẽ được giữ lại.",
      });
    }
  });

  app.post(api.studentSessions.review.path, async (req, res) => {
    try {
      const { studentSessionIds, reviewData, published } = req.body;
      if (!Array.isArray(studentSessionIds) || studentSessionIds.length === 0) {
        return res.status(400).json({ message: "studentSessionIds required" });
      }
      const existingReviewRows = await db
        .select({
          id: studentSessions.id,
          reviewData: studentSessions.reviewData,
          reviewPublished: studentSessions.reviewPublished,
          classId: classSessions.classId,
          classSessionId: classSessions.id,
          evaluationCriteriaIds: classSessions.evaluationCriteriaIds,
        })
        .from(studentSessions)
        .innerJoin(classSessions, eq(studentSessions.classSessionId, classSessions.id))
        .where(inArray(studentSessions.id, studentSessionIds));
      if (existingReviewRows.length !== studentSessionIds.length) {
        return res.status(404).json({ message: "Không tìm thấy buổi học của học viên." });
      }
      const hasNewReviews = existingReviewRows.some((row) =>
        !row.reviewData || Object.keys(row.reviewData as Record<string, unknown>).length === 0
      );
      const hasExistingReviews = existingReviewRows.some((row) =>
        !!row.reviewData && Object.keys(row.reviewData as Record<string, unknown>).length > 0
      );
      const assignedSessionIds = await getStaffAssignedClassSessionIds(
        req,
        existingReviewRows.map((row) => row.classSessionId),
      );
      const allSessionsAssignedToStaff = existingReviewRows.every((row) =>
        assignedSessionIds.has(row.classSessionId)
      );
      if (!allSessionsAssignedToStaff) {
        const classIds = [...new Set(existingReviewRows.map((row) => row.classId))];
        for (const classId of classIds) {
          if (hasNewReviews && !(await assertScheduleMutationPermission(req, res, "canCreate", [], classId))) return;
          if (hasExistingReviews && !(await assertScheduleMutationPermission(req, res, "canEdit", [], classId))) return;
        }
      }

      const publicationPolicy = await getSessionReviewPublicationPolicy();
      const canTogglePublication = canToggleSessionReviewPublication(req, publicationPolicy);

      const checkedSessionConfigs = new Map(
        existingReviewRows.map((row) => [row.classSessionId, row.evaluationCriteriaIds ?? [] as string[]]),
      );
      for (const criteriaIdsValue of checkedSessionConfigs.values()) {
        const criteriaIds = criteriaIdsValue as string[];
        if (criteriaIds.length === 0) continue;
        const configuredSubCriteria = await db.select()
          .from(evaluationSubCriteria)
          .where(inArray(evaluationSubCriteria.criteriaId, criteriaIds));
        const checkboxViolation = getEvaluationCheckboxGroupStates(reviewData, configuredSubCriteria)
          .find((state) => !state.isValid);
        if (checkboxViolation) {
          return res.status(400).json({ message: formatEvaluationCheckboxGroupViolation(checkboxViolation) });
        }
        const exclusionViolation = getEvaluationExclusionViolation(reviewData, configuredSubCriteria);
        if (exclusionViolation) {
          return res.status(400).json({ message: formatEvaluationExclusionViolation(exclusionViolation) });
        }
      }

      const publishedSessionIds: string[] = [];
      const updatesByPublication = new Map<boolean, string[]>();
      for (const row of existingReviewRows) {
        const hasExistingReview = !!row.reviewData
          && Object.keys(row.reviewData as Record<string, unknown>).length > 0;
        const effectivePublished = canTogglePublication
          ? !!published
          : hasExistingReview
            ? !!row.reviewPublished
            : publicationPolicy.defaultPublished;
        const ids = updatesByPublication.get(effectivePublished) ?? [];
        ids.push(row.id);
        updatesByPublication.set(effectivePublished, ids);
        if (effectivePublished) publishedSessionIds.push(row.id);
      }
      for (const [reviewPublished, ids] of updatesByPublication) {
        await db.update(studentSessions)
          .set({ reviewData, reviewPublished, updatedAt: new Date() })
          .where(inArray(studentSessions.id, ids));
      }
      const userId = (req as any).user?.id ?? null;
      if (publishedSessionIds.length > 0) {
        sendReviewNotification(publishedSessionIds, userId).catch(console.error);
      }
      const allPublished = publishedSessionIds.length === studentSessionIds.length;
      res.json({
        success: true,
        published: allPublished,
      });
      // Activity log (fire-and-forget)
      try {
        const rows = await db.select({
          studentName: students.fullName,
          studentCode: students.code,
          note: freeClassRegistrations.note,
          sessionIndex: classSessions.sessionIndex,
          sessionDate: classSessions.sessionDate,
          weekday: classSessions.weekday,
          classId: classSessions.classId,
        }).from(studentSessions)
          .innerJoin(students, eq(studentSessions.studentId, students.id))
          .innerJoin(classSessions, eq(studentSessions.classSessionId, classSessions.id))
          .where(inArray(studentSessions.id, studentSessionIds));
        if (rows.length > 0) {
          const logClassId = rows[0].classId;
          const [classInfo] = await db.select({ locationId: classes.locationId })
            .from(classes).where(eq(classes.id, logClassId)).limit(1);
          const seen = new Set<string>();
          const uniqueStudents = rows.filter(r => {
            const key = `${r.studentName}||${r.studentCode}`;
            if (seen.has(key)) return false;
            seen.add(key); return true;
          });
          createActivityLog({
            userId,
            locationId: classInfo?.locationId ?? null,
            classId: logClassId,
            action: "Nhận xét học viên",
            oldContent: null,
            newContent: JSON.stringify({
              published: allPublished,
              students: uniqueStudents.map(r => ({
                name: r.studentName ?? "",
                code: r.studentCode ?? "",
                sessionIndex: r.sessionIndex,
                sessionDate: r.sessionDate,
                weekday: r.weekday,
              })),
            }),
          }).catch(console.error);
        }
      } catch (logErr) {
        console.error("[Review] Activity log error:", logErr);
      }
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  app.post(api.studentSessions.tuitionPackage.path, async (req, res) => {
    try {
      const { from_session_order, to_session_order, operation_key } = req.body;
      const changes = Array.isArray(req.body.changes)
        ? req.body.changes.map((change: any) => ({
            studentClassId: String(change.student_class_id ?? ""),
            packageId: String(change.package_id ?? ""),
            promotionIds: Array.isArray(change.promotion_ids) ? change.promotion_ids.map(String) : [],
            surchargeIds: Array.isArray(change.surcharge_ids) ? change.surcharge_ids.map(String) : [],
            createAdjustmentInvoice: change.create_adjustment_invoice === true,
            invoiceDescription: typeof change.invoice_description === "string"
              ? change.invoice_description.trim()
              : "",
          }))
        : [];
      const student_class_ids = changes.map((change: any) => change.studentClassId);
      const package_id = changes[0]?.packageId;
      if (!student_class_ids || !Array.isArray(student_class_ids) || student_class_ids.length === 0) {
        return res.status(400).json({ message: "Vui lòng chọn ít nhất một học viên" });
      }
      if (!package_id || changes.some((change: any) => !change.studentClassId || !change.packageId)) {
        return res.status(400).json({ message: "Vui lòng chọn gói học phí" });
      }
      if (from_session_order === undefined || to_session_order === undefined) {
        return res.status(400).json({ message: "Vui lòng chọn khoảng buổi học" });
      }
      if (isNaN(from_session_order) || isNaN(to_session_order)) {
        return res.status(400).json({ message: "Khoảng buổi học không hợp lệ" });
      }
      if (typeof operation_key !== "string" || !/^[a-zA-Z0-9-]{8,80}$/.test(operation_key)) {
        return res.status(400).json({ message: "Mã thao tác đổi gói không hợp lệ" });
      }
      const permission = await getClassPermissions(req);
      if (!permission.canEdit) {
        return res.status(403).json({ message: "Bạn không có quyền đổi gói học phí." });
      }
      const targetClasses = await db.select({ classId: studentClasses.classId })
        .from(studentClasses)
        .where(inArray(studentClasses.id, student_class_ids));
      const uniqueClassIds = [...new Set(targetClasses.map((row) => row.classId))];
      if (targetClasses.length !== student_class_ids.length || uniqueClassIds.length !== 1) {
        return res.status(400).json({ message: "Danh sách học viên không hợp lệ hoặc không cùng một lớp." });
      }
      if (!(await assertClassReadable(req, res, uniqueClassIds[0]))) return;
      if (!(await assertNoPastClassSessions(
        req,
        res,
        uniqueClassIds[0],
        Number(from_session_order),
        Number(to_session_order),
      ))) return;

      // ── Pre-fetch for activity log (before update) ──────────────────────
      let logPreData: {
        classId: string; className: string; classCode: string; locationId: string | null;
        newPkg: { name: string; type: string; fee: number; sessions: number | null; sessionPrice: number } | null;
         studentsLog: Array<{
           name: string;
           code: string;
           studentClassId: string;
           oldPackageName: string | null;
           oldPackageType: string | null;
           oldSessionPrice: number | null;
           sessionCount: number;
           sessions: Array<Omit<StudentCycleSessionLog, "attendanceStatus">>;
         }>;
      } | null = null;
      try {
        const scRows = await db.select({
          id: studentClasses.id, classId: studentClasses.classId,
          studentId: studentClasses.studentId, studentName: students.fullName, studentCode: students.code,
        }).from(studentClasses).innerJoin(students, eq(studentClasses.studentId, students.id))
          .where(inArray(studentClasses.id, student_class_ids));

        const logClassId = scRows[0]?.classId ?? null;
        let className = "", classCode = "", classLocationId: string | null = null;
        if (logClassId) {
          const [ci] = await db.select({ name: classes.name, classCode: classes.classCode, locationId: classes.locationId })
            .from(classes).where(eq(classes.id, logClassId)).limit(1);
          className = ci?.name ?? ""; classCode = ci?.classCode ?? ""; classLocationId = ci?.locationId ?? null;
        }

         const oldSessions = await db.select({
           studentClassId: studentSessions.studentClassId,
           packageId: studentSessions.packageId,
           packageType: studentSessions.packageType,
           sessionPrice: studentSessions.sessionPrice,
           sessionIndex: classSessions.sessionIndex,
           sessionDate: classSessions.sessionDate,
           weekday: classSessions.weekday,
           startTime: shiftTemplates.startTime,
           endTime: shiftTemplates.endTime,
         }).from(studentSessions)
           .innerJoin(classSessions, eq(studentSessions.classSessionId, classSessions.id))
           .leftJoin(shiftTemplates, eq(shiftTemplates.id, classSessions.shiftTemplateId))
          .where(and(
            inArray(studentSessions.studentClassId, student_class_ids),
            sql`${classSessions.sessionIndex} >= ${from_session_order}`,
            sql`${classSessions.sessionIndex} <= ${to_session_order}`,
          )).orderBy(asc(classSessions.sessionIndex));

        const distinctOldPkgIds = [...new Set(oldSessions.map(s => s.packageId).filter(Boolean))] as string[];
        const oldPkgsRows = distinctOldPkgIds.length > 0
          ? await db.select({ id: courseFeePackages.id, name: courseFeePackages.name, type: courseFeePackages.type })
              .from(courseFeePackages).where(inArray(courseFeePackages.id, distinctOldPkgIds))
          : [];
        const oldPkgMap = Object.fromEntries(oldPkgsRows.map(p => [p.id, p]));

         const perSC: Record<string, {
           packageId: string | null;
           packageType: string | null;
           sessionPrice: string | null;
           sessionCount: number;
           sessions: Array<Omit<StudentCycleSessionLog, "attendanceStatus">>;
         }> = {};
        for (const s of oldSessions) {
          if (!s.studentClassId) continue;
           if (!perSC[s.studentClassId]) {
             perSC[s.studentClassId] = {
               packageId: s.packageId,
               packageType: s.packageType,
               sessionPrice: s.sessionPrice,
               sessionCount: 0,
               sessions: [],
             };
           }
          perSC[s.studentClassId].sessionCount++;
           perSC[s.studentClassId].sessions.push({
             sessionIndex: s.sessionIndex ?? null,
             sessionDate: s.sessionDate,
             weekday: s.weekday === 7 ? 0 : (s.weekday ?? 0),
             startTime: s.startTime ?? null,
             endTime: s.endTime ?? null,
           });
        }

        const [newPkgRow] = await db.select({ name: courseFeePackages.name, type: courseFeePackages.type, fee: courseFeePackages.fee, sessions: courseFeePackages.sessions })
          .from(courseFeePackages).where(eq(courseFeePackages.id, package_id)).limit(1);
        let newSessionPrice = 0;
        if (newPkgRow) {
          newSessionPrice = newPkgRow.type === "buổi"
            ? Number(newPkgRow.fee)
            : Number(newPkgRow.fee) / Math.max(Number(newPkgRow.sessions), 1);
        }

        logPreData = {
          classId: logClassId ?? "", className, classCode, locationId: classLocationId,
          newPkg: newPkgRow ? { name: newPkgRow.name, type: newPkgRow.type, fee: Number(newPkgRow.fee), sessions: newPkgRow.sessions != null ? Number(newPkgRow.sessions) : null, sessionPrice: newSessionPrice } : null,
          studentsLog: scRows.map(sc => {
            const old = perSC[sc.id];
            const oldPkg = old?.packageId ? oldPkgMap[old.packageId] : null;
            return {
              name: sc.studentName, code: sc.studentCode ?? "", studentClassId: sc.id,
              oldPackageName: oldPkg?.name ?? null, oldPackageType: old?.packageType ?? null,
              oldSessionPrice: old?.sessionPrice != null ? Number(old.sessionPrice) : null,
              sessionCount: old?.sessionCount ?? 0,
               sessions: old?.sessions ?? [],
            };
          }),
        };
      } catch (preErr) { console.error("[Activity log pre-fetch] Đổi gói học phí:", preErr); }

      const result = await storage.updateStudentTuitionPackage(
        changes,
        from_session_order,
        to_session_order,
        (req.user as any)?.id ?? null,
        typeof operation_key === "string" ? operation_key : undefined,
      );

      // ── Activity log (after update) ────────────────────────────────────
      if (logPreData && !result.replayed) {
        try {
          const userId = (req.user as any)?.id ?? null;
          const userLocId = await getUserLocationId(req);
          await createActivityLog({
            userId,
            locationId: userLocId ?? logPreData.locationId ?? null,
            classId: logPreData.classId || null,
            action: "Đổi gói học phí",
            oldContent: null,
            newContent: JSON.stringify({
              newPackage: logPreData.newPkg,
              fromSessionIndex: from_session_order,
              toSessionIndex: to_session_order,
              className: logPreData.className,
              classCode: logPreData.classCode,
              students: logPreData.studentsLog,
            }),
          });
        } catch (logErr) { console.error("[Activity log] Đổi gói học phí:", logErr); }
      }

      res.json({ success: true, warning: result.warning });
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  app.get(api.classSessions.students.path, async (req, res) => {
    try {
      const sessions = await storage.getStudentSessionsByClassSession(req.params.id);
      const results = sessions.map(ss => ({
        student_session_id: ss.id,
        student_id: ss.studentId,
        student_name: ss.student?.fullName,
        student_code: ss.student?.code,
        attendance_status: ss.attendanceStatus,
        attendance_note: ss.attendanceNote
      }));
      res.json(results);
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  // Change Teacher
  app.post(api.classes.changeTeacher.path, async (req, res) => {
    try {
      if (!(await assertScheduleMutationPermission(req, res, "canEdit"))) return;
      const {
        newTeacherIds: requestedTeacherIds,
        fromSessionId,
        toSessionId,
        teacherRoleChanges: requestedRoleChanges,
      } = req.body;
      const classId = req.params.id;
      const userId = (req.user as any)?.id ?? null;

      if (!Array.isArray(requestedTeacherIds) || requestedTeacherIds.length === 0 ||
          requestedTeacherIds.some((teacherId: unknown) => typeof teacherId !== "string" || !teacherId.trim())) {
        return res.status(400).json({ message: "Vui lòng chọn ít nhất một giáo viên" });
      }
      const newTeacherIds = [...new Set(requestedTeacherIds.map((teacherId: string) => teacherId.trim()))];
      const teacherRoleChanges: Record<string, string | null> = {};
      if (requestedRoleChanges !== undefined) {
        if (!requestedRoleChanges || typeof requestedRoleChanges !== "object" || Array.isArray(requestedRoleChanges)) {
          return res.status(400).json({ message: "Thông tin vai trò giáo viên không hợp lệ" });
        }
        for (const [teacherId, roleId] of Object.entries(requestedRoleChanges)) {
          if (!newTeacherIds.includes(teacherId) ||
              (roleId !== null && (typeof roleId !== "string" || !roleId.trim()))) {
            return res.status(400).json({ message: "Thông tin vai trò giáo viên không hợp lệ" });
          }
          teacherRoleChanges[teacherId] = typeof roleId === "string" ? roleId.trim() : null;
        }
      }

      // Pre-fetch class info for log
      const [classInfo] = await db.select({
        locationId: classes.locationId,
        teachersConfig: classes.teachersConfig,
      })
        .from(classes).where(eq(classes.id, classId)).limit(1);

      // Get date range from the two session IDs
      const [[fromSess], [toSess]] = await Promise.all([
        db.select({ sessionDate: classSessions.sessionDate }).from(classSessions).where(eq(classSessions.id, fromSessionId)).limit(1),
        db.select({ sessionDate: classSessions.sessionDate }).from(classSessions).where(eq(classSessions.id, toSessionId)).limit(1),
      ]);

      // Fetch sessions in range with start time
      let sessionsInRange: {
        id: string;
        sessionIndex: number | null;
        weekday: number;
        sessionDate: string;
        teacherIds: string[] | null;
        teacherRoleIds: unknown;
        startTime: string | null;
      }[] = [];
      if (fromSess?.sessionDate && toSess?.sessionDate) {
        sessionsInRange = await db.select({
          id: classSessions.id,
          sessionIndex: classSessions.sessionIndex,
          weekday: classSessions.weekday,
          sessionDate: classSessions.sessionDate,
          teacherIds: classSessions.teacherIds,
          teacherRoleIds: classSessions.teacherRoleIds,
          startTime: shiftTemplates.startTime,
        })
          .from(classSessions)
          .leftJoin(shiftTemplates, eq(classSessions.shiftTemplateId, shiftTemplates.id))
          .where(and(
            eq(classSessions.classId, classId),
            sql`${classSessions.sessionDate} BETWEEN ${fromSess.sessionDate} AND ${toSess.sessionDate}`,
          ))
          .orderBy(asc(classSessions.sessionIndex));
      }

      if (!(await assertNoPastScheduleDates(
        req,
        res,
        sessionsInRange.map((session) => session.sessionDate),
      ))) return;

      // Collect all staff IDs (old + new) and look up names
      const allStaffIds = [...new Set([
        ...sessionsInRange.flatMap(s => s.teacherIds ?? []),
        ...newTeacherIds,
      ])];
      const teacherRows = allStaffIds.length > 0
        ? await db.select({ id: staff.id, fullName: staff.fullName, code: staff.code })
            .from(staff).where(inArray(staff.id, allStaffIds))
        : [];
      const teacherMap = new Map(teacherRows.map(t => [t.id, t]));

      const classLocationId = classInfo?.locationId;
      const roleAssignmentRows = allStaffIds.length > 0 && classLocationId
        ? await db.select({
            staffId: staffAssignments.staffId,
            roleId: staffAssignments.roleId,
            roleName: roles.name,
            isSystemRole: roles.isSystem,
            departmentName: departments.name,
            isSystemDepartment: departments.isSystem,
          })
            .from(staffAssignments)
            .innerJoin(roles, eq(staffAssignments.roleId, roles.id))
            .leftJoin(departments, eq(roles.departmentId, departments.id))
            .where(and(
              eq(staffAssignments.locationId, classLocationId),
              inArray(staffAssignments.staffId, allStaffIds),
            ))
        : [];
      const roleCandidatesByStaff = new Map<string, Array<{
        id: string;
        name: string;
        isSystemRole: boolean;
        departmentName: string;
        isSystemDepartment: boolean;
      }>>();
      const roleNameById = new Map<string, string>();
      for (const assignment of roleAssignmentRows) {
        if (!assignment.roleId) continue;
        roleNameById.set(assignment.roleId, assignment.roleName);
        const candidates = roleCandidatesByStaff.get(assignment.staffId) ?? [];
        if (!candidates.some((candidate) => candidate.id === assignment.roleId)) {
          candidates.push({
            id: assignment.roleId,
            name: assignment.roleName,
            isSystemRole: assignment.isSystemRole,
            departmentName: assignment.departmentName ?? "",
            isSystemDepartment: assignment.isSystemDepartment === true,
          });
        }
        roleCandidatesByStaff.set(assignment.staffId, candidates);
      }
      const classTeacherConfigs = Array.isArray(classInfo?.teachersConfig) ? classInfo.teachersConfig : [];
      const getDefaultTeacherRoleId = (teacherId: string): string => {
        const candidates = roleCandidatesByStaff.get(teacherId) ?? [];
        const teacherConfig = classTeacherConfigs.find((config: any) =>
          String(config?.teacher_id ?? config?.teacherId ?? "") === teacherId
        );
        const configuredRoleId = String(teacherConfig?.role_id ?? teacherConfig?.roleId ?? "");
        if (configuredRoleId && candidates.some((candidate) => candidate.id === configuredRoleId)) {
          return configuredRoleId;
        }
        return getPreferredSystemTrainingTeacherRoleId(candidates) ??
          (candidates.length === 1 ? candidates[0].id : "");
      };
      const getEffectiveTeacherRoleId = (roleIds: unknown, teacherId: string): string | null => {
        const overrides = roleIds && typeof roleIds === "object" && !Array.isArray(roleIds)
          ? roleIds as Record<string, unknown>
          : {};
        const overrideRoleId = overrides[teacherId];
        if (typeof overrideRoleId === "string" && overrideRoleId) return overrideRoleId;
        return getDefaultTeacherRoleId(teacherId) || null;
      };

      const toTeacherEntry = (tid: string, roleIds: unknown) => {
        const t = teacherMap.get(tid);
        const roleId = getEffectiveTeacherRoleId(roleIds, tid);
        return {
          id: tid,
          name: t?.fullName ?? tid,
          code: t?.code ?? "",
          roleId,
          roleName: roleId ? roleNameById.get(roleId) ?? "Vai trò không xác định" : "Chưa gán vai trò",
        };
      };

      const oldContent = sessionsInRange.map(s => ({
        sessionIndex: s.sessionIndex,
        weekday: s.weekday,
        sessionDate: s.sessionDate,
        startTime: s.startTime ?? null,
        teachers: (s.teacherIds ?? []).map((teacherId) => toTeacherEntry(teacherId, s.teacherRoleIds)),
      }));

      const newContent = sessionsInRange.map(s => {
        const nextRoleIds = mergeSelectedTeacherRoleIds(
          s.teacherRoleIds,
          newTeacherIds,
          teacherRoleChanges,
        );
        return {
          sessionIndex: s.sessionIndex,
          weekday: s.weekday,
          sessionDate: s.sessionDate,
          startTime: s.startTime ?? null,
          teachers: newTeacherIds.map((teacherId) => toTeacherEntry(teacherId, nextRoleIds)),
        };
      });

      await storage.changeTeacher({
        classId,
        newTeacherIds,
        fromSessionId,
        toSessionId,
        teacherRoleChanges,
      });

      // Check schedule conflicts for new teacher assignments
      let changeTeacherConflicts: any[] = [];
      try {
        const { checkScheduleConflicts } = await import("../services/conflict-check.service");
        if (fromSess?.sessionDate && toSess?.sessionDate) {
          const sessForCheck = await db.select({
            sessionDate: classSessions.sessionDate,
            shiftTemplateId: classSessions.shiftTemplateId,
            roomId: classSessions.roomId,
            teacherIds: classSessions.teacherIds,
          }).from(classSessions).where(and(
            eq(classSessions.classId, classId),
            sql`${classSessions.sessionDate} BETWEEN ${fromSess.sessionDate} AND ${toSess.sessionDate}`,
          ));
          changeTeacherConflicts = await checkScheduleConflicts(sessForCheck, classId);
        }
      } catch (ce) {
        console.error("[ConflictCheck] change-teacher:", ce);
      }

      // Create activity log
      try {
        await createActivityLog({
          userId,
          locationId: classInfo?.locationId ?? null,
          classId,
          action: "Đổi giáo viên",
          oldContent: JSON.stringify(oldContent),
          newContent: JSON.stringify(newContent),
        });
      } catch (logErr) {
        console.error("[ChangeTeacher] Activity log error:", logErr);
      }

      res.json({ success: true, conflicts: changeTeacherConflicts });
      emitCalendarUpdateForClass(classId).catch(() => {});
    } catch (err: any) {
      console.error("Change teacher error:", err);
      res.status(400).json({ message: err.message || "Không thể đổi giáo viên" });
    }
  });

  // Check attendance before delete
  app.post(api.classes.checkAttendanceBeforeDelete.path, async (req, res) => {
    try {
      const { classId, sessionId, deleteType, mode = "force" } = req.body;

      let sessionIds: string[] = [];
      if (deleteType === "single") {
        sessionIds = [sessionId];
      } else {
        const selectedSession = await storage.getClassSession(sessionId);
        if (!selectedSession) return res.status(404).json({ message: "Không tìm thấy buổi học" });

        const allSessions = await storage.getClassSessions(classId);
        if (deleteType === "next") {
          sessionIds = allSessions
            .filter(s => (s.sessionIndex || 0) >= (selectedSession.sessionIndex || 0))
            .map(s => s.id);
        } else if (deleteType === "all") {
          sessionIds = allSessions.map(s => s.id);
        }
      }

      const hasAttended = await storage.checkSessionsAttendance(sessionIds);
      let effectiveSessionIds = sessionIds;
      if (mode === "skip_attended" && sessionIds.length > 0) {
        const attendedRows = await db
          .selectDistinct({ classSessionId: studentSessions.classSessionId })
          .from(studentSessions)
          .where(and(
            inArray(studentSessions.classSessionId, sessionIds),
            sql`${studentSessions.attendanceStatus} != 'pending'`,
          ));
        const attendedIds = new Set(attendedRows.map((row) => row.classSessionId));
        effectiveSessionIds = sessionIds.filter((id) => !attendedIds.has(id));
      }

      const enrolled = await db
        .select({
          studentClassId: studentClasses.id,
          studentId: studentClasses.studentId,
          studentName: students.fullName,
        })
        .from(studentClasses)
        .innerJoin(students, eq(students.id, studentClasses.studentId))
        .where(eq(studentClasses.classId, classId));

      const orphanedStudents = [];
      if (enrolled.length > 0 && effectiveSessionIds.length > 0) {
        const remaining = await db
          .select({
            studentClassId: studentSessions.studentClassId,
            count: sql<number>`COUNT(*)::int`,
          })
          .from(studentSessions)
          .where(and(
            inArray(studentSessions.studentClassId, enrolled.map((s) => s.studentClassId)),
            sql`${studentSessions.classSessionId} NOT IN (${sql.join(effectiveSessionIds.map((id) => sql`${id}::uuid`), sql`, `)})`,
          ))
          .groupBy(studentSessions.studentClassId);
        const remainingMap = new Map(remaining.map((row) => [row.studentClassId, row.count]));
        orphanedStudents.push(
          ...enrolled
            .filter((student) => !remainingMap.has(student.studentClassId))
            .map((student) => ({
              studentClassId: student.studentClassId,
              studentId: student.studentId,
              studentName: student.studentName,
            })),
        );
      }

      res.json({ hasAttended, orphanedStudents });
    } catch (error: any) {
      res.status(500).json({ message: error.message });
    }
  });

  // Delete sessions
  app.post(api.classes.deleteSessions.path, async (req, res) => {
    try {
      if (!(await assertScheduleMutationPermission(req, res, "canDelete"))) return;
      const validatedData = deleteSessionsSchema.parse(req.body);
      const userId = (req.user as any)?.id ?? null;

      // --- Pre-fetch before deletion ---
      const [classInfo] = await db.select({
        name: classes.name,
        classCode: classes.classCode,
        locationId: classes.locationId,
        managerIds: classes.managerIds,
        teacherIds: classes.teacherIds,
      }).from(classes).where(eq(classes.id, validatedData.classId)).limit(1);

      const [fromSession] = await db.select({
        sessionIndex: classSessions.sessionIndex,
        sessionDate: classSessions.sessionDate,
        weekday: classSessions.weekday,
      }).from(classSessions).where(eq(classSessions.id, validatedData.sessionId)).limit(1);
      if (!fromSession) {
        return res.status(404).json({ message: "Không tìm thấy buổi học" });
      }

      const affectedSessions = await db.select({ sessionDate: classSessions.sessionDate })
        .from(classSessions)
        .where(and(
          eq(classSessions.classId, validatedData.classId),
          validatedData.deleteType === "single"
            ? eq(classSessions.id, validatedData.sessionId)
            : validatedData.deleteType === "next" && fromSession?.sessionIndex != null
              ? gte(classSessions.sessionIndex, fromSession.sessionIndex)
              : sql`true`,
        ));
      if (!(await assertNoPastScheduleDates(
        req,
        res,
        affectedSessions.map((session) => session.sessionDate),
      ))) return;

      // For "next" type, also find the last session in the range
      let toSession: typeof fromSession | null = null;
      if (validatedData.deleteType === "next" && fromSession?.sessionIndex != null) {
        const [last] = await db.select({
          sessionIndex: classSessions.sessionIndex,
          sessionDate: classSessions.sessionDate,
          weekday: classSessions.weekday,
        }).from(classSessions)
          .where(and(
            eq(classSessions.classId, validatedData.classId),
            gte(classSessions.sessionIndex, fromSession.sessionIndex),
          ))
          .orderBy(desc(classSessions.sessionIndex))
          .limit(1);
        toSession = last ?? null;
      }

      // Pre-fetch sessions for activity log
      type SessionLogEntry = { sessionIndex: number | null; sessionDate: string; weekday: number; startTime: string | null };
      const sessionLogBaseQuery = db.select({
        id: classSessions.id,
        sessionIndex: classSessions.sessionIndex,
        sessionDate: classSessions.sessionDate,
        weekday: classSessions.weekday,
        startTime: shiftTemplates.startTime,
      })
        .from(classSessions)
        .leftJoin(shiftTemplates, eq(classSessions.shiftTemplateId, shiftTemplates.id));

      // All sessions before deletion (for oldContent)
      const allSessionsBeforeDelete = await sessionLogBaseQuery
        .where(eq(classSessions.classId, validatedData.classId))
        .orderBy(asc(classSessions.sessionIndex));

      // Only the sessions that will be deleted (for newContent)
      let deletedSessionsLog: SessionLogEntry[] = [];
      if (validatedData.deleteType === "single") {
        deletedSessionsLog = allSessionsBeforeDelete.filter(s => s.id === validatedData.sessionId);
      } else if (validatedData.deleteType === "next" && fromSession?.sessionIndex != null) {
        deletedSessionsLog = allSessionsBeforeDelete.filter(s => (s.sessionIndex ?? 0) >= (fromSession.sessionIndex ?? 0));
      } else if (validatedData.deleteType === "all") {
        deletedSessionsLog = allSessionsBeforeDelete;
      }

      // Perform deletion
      await storage.deleteClassSessions(
        validatedData.classId,
        validatedData.sessionId,
        validatedData.deleteType,
        validatedData.mode,
        validatedData.orphanAction
      );

      // --- Create activity log ---
      try {
        const toEntry = (s: typeof allSessionsBeforeDelete[0]): SessionLogEntry => ({
          sessionIndex: s.sessionIndex,
          weekday: s.weekday,
          sessionDate: s.sessionDate,
          startTime: s.startTime ?? null,
        });
        await createActivityLog({
          userId,
          locationId: classInfo?.locationId ?? null,
          classId: validatedData.classId,
          action: "Xoá lịch",
          oldContent: JSON.stringify(allSessionsBeforeDelete.map(toEntry)),
          newContent: JSON.stringify(deletedSessionsLog.map(toEntry)),
        });
      } catch (logErr) {
        console.error("[DeleteSessions] Activity log error:", logErr);
      }

      // --- Send notification after deletion ---
      if (classInfo) {
        try {
          const staffIds = [
            ...(classInfo.managerIds ?? []),
            ...(classInfo.teacherIds ?? []),
          ].filter(Boolean);

          const staffUserIds = await resolveStaffUserIds(staffIds);

          if (staffUserIds.length > 0 && fromSession) {
            const wd1 = SCHEDULE_WEEKDAY_LABELS[fromSession.weekday ?? 0] ?? "";
            const d1 = formatScheduleDate(fromSession.sessionDate);
            const idx1 = fromSession.sessionIndex;

            let content = "";
            if (validatedData.deleteType === "single") {
              content = `Lịch học Lớp ${formatClassLabel(classInfo.name, classInfo.classCode)}, Buổi ${idx1}, ${wd1} ${d1} được xoá`;
            } else if (validatedData.deleteType === "next" && toSession) {
              const wd2 = SCHEDULE_WEEKDAY_LABELS[toSession.weekday ?? 0] ?? "";
              const d2 = formatScheduleDate(toSession.sessionDate);
              const idx2 = toSession.sessionIndex;
              content = `Lịch học Lớp ${formatClassLabel(classInfo.name, classInfo.classCode)}, được xoá từ Buổi ${idx1}, ${wd1} ${d1} - Buổi ${idx2}, ${wd2} ${d2}`;
            } else {
              content = `Toàn bộ Lịch học Lớp ${formatClassLabel(classInfo.name, classInfo.classCode)} vừa được xoá`;
            }

            await sendNotificationToMany(staffUserIds, {
              title: "Thông báo lịch học",
              content,
              category: "schedule",
              referenceId: validatedData.classId,
              referenceType: "class",
              referenceDate: fromSession.sessionDate ?? undefined,
              deeplink: {
                screen: "Calendar",
                params: {
                  classId: validatedData.classId,
                  ...(fromSession.sessionDate ? { date: fromSession.sessionDate } : {}),
                },
              },
            });
          }
        } catch (notiErr) {
          console.error("[DeleteSessions] Notification error:", notiErr);
        }
      }

      res.json({ message: "Thành công" });
      emitCalendarUpdateForClass(validatedData.classId).catch(() => {});
    } catch (error: any) {
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Dữ liệu không hợp lệ", errors: error.errors });
      }
      res.status(500).json({ message: error.message });
    }
  });

  // Update cycle
  app.post(api.classes.updateCycle.path, async (req, res) => {
    try {
      if (!(await assertScheduleMutationPermission(req, res, "canEdit"))) return;

      const { fromSessionId, toSessionId, startDate, weekdays, weekdayConfigs, reason } = req.body;
      const classId = req.params.id;
      const userId = (req.user as any).id;

      // Pre-fetch data before update for notifications
      const [fromSession] = await db.select({
        sessionIndex: classSessions.sessionIndex,
        sessionDate: classSessions.sessionDate,
        weekday: classSessions.weekday,
        shiftTemplateId: classSessions.shiftTemplateId,
      }).from(classSessions).where(and(
        eq(classSessions.id, fromSessionId),
        eq(classSessions.classId, classId),
      )).limit(1);

      const [toSession] = toSessionId
        ? await db.select({
            id: classSessions.id,
            sessionIndex: classSessions.sessionIndex,
            sessionDate: classSessions.sessionDate,
            weekday: classSessions.weekday,
          }).from(classSessions).where(and(
            eq(classSessions.id, toSessionId),
            eq(classSessions.classId, classId),
          )).limit(1)
        : await db.select({
            id: classSessions.id,
            sessionIndex: classSessions.sessionIndex,
            sessionDate: classSessions.sessionDate,
            weekday: classSessions.weekday,
          }).from(classSessions)
            .where(eq(classSessions.classId, classId))
            .orderBy(desc(classSessions.sessionIndex))
            .limit(1);

      if (!(await assertNoPastScheduleDates(req, res, [
        startDate,
        fromSession?.sessionDate,
        toSession?.sessionDate,
      ]))) return;
      if (fromSession && toSession && !(await assertNoPastClassSessions(
        req,
        res,
        classId,
        fromSession.sessionIndex ?? 0,
        toSession.sessionIndex ?? 0,
      ))) return;

      // Collect existing teachers and weekdays in the range before update
      let oldTeacherIdsSet = new Set<string>();
      let oldWeekdaySet = new Set<number>();
      let studentUserIdsInRange: string[] = [];

      if (fromSession && toSession) {
        const fromIndex = fromSession.sessionIndex ?? 0;
        const toIndex = toSession.sessionIndex ?? 0;

        const sessionsInRange = await db.select({
          teacherIds: classSessions.teacherIds,
          weekday: classSessions.weekday,
        }).from(classSessions).where(and(
          eq(classSessions.classId, classId),
          between(classSessions.sessionIndex, fromIndex, toIndex),
        ));

        for (const s of sessionsInRange) {
          (s.teacherIds ?? []).forEach(id => oldTeacherIdsSet.add(id));
          if (s.weekday != null) oldWeekdaySet.add(s.weekday);
        }

        studentUserIdsInRange = await resolveStudentUserIdsInSessionRange(classId, fromIndex, toIndex);
      }

      // Pre-fetch sessions for activity log (before update)
      type CycleTeacherEntry = { name: string; code: string };
      type CycleSessionLogEntry = { sessionIndex: number | null; weekday: number; sessionDate: string; startTime: string | null; teachers: CycleTeacherEntry[] };

      async function resolveCycleTeachers(teacherIdsList: (string[] | null)[]): Promise<Map<string, CycleTeacherEntry>> {
        const allIds = new Set<string>();
        for (const ids of teacherIdsList) { (ids ?? []).forEach(id => allIds.add(id)); }
        if (allIds.size === 0) return new Map();
        const staffRows = await db.select({ id: staff.id, fullName: staff.fullName, code: staff.code })
          .from(staff).where(inArray(staff.id, [...allIds]));
        return new Map(staffRows.map(r => [r.id, { name: r.fullName ?? "", code: r.code ?? "" }]));
      }

      let sessionsBeforeUpdate: CycleSessionLogEntry[] = [];
      if (fromSession && toSession) {
        const fi = fromSession.sessionIndex ?? 0;
        const ti = toSession.sessionIndex ?? 0;
        const rows = await db.select({
          sessionIndex: classSessions.sessionIndex,
          weekday: classSessions.weekday,
          sessionDate: classSessions.sessionDate,
          startTime: shiftTemplates.startTime,
          teacherIds: classSessions.teacherIds,
        }).from(classSessions)
          .leftJoin(shiftTemplates, eq(classSessions.shiftTemplateId, shiftTemplates.id))
          .where(and(eq(classSessions.classId, classId), between(classSessions.sessionIndex, fi, ti)))
          .orderBy(asc(classSessions.sessionIndex));
        const teacherMap = await resolveCycleTeachers(rows.map(r => r.teacherIds));
        sessionsBeforeUpdate = rows.map(s => ({
          sessionIndex: s.sessionIndex,
          weekday: s.weekday,
          sessionDate: s.sessionDate,
          startTime: s.startTime ?? null,
          teachers: (s.teacherIds ?? []).map(id => teacherMap.get(id)).filter(Boolean) as CycleTeacherEntry[],
        }));
      }

      await storage.updateClassCycle(classId, {
        fromSessionId,
        startDate,
        toSessionId: toSession?.id,
        weekdays,
        weekdayConfigs,
        reason,
        userId,
      });

      // Post-fetch new sessions for activity log (after update) and log
      if (fromSession && toSession) {
        const fi = fromSession.sessionIndex ?? 0;
        const ti = toSession.sessionIndex ?? 0;
        try {
          const newRows = await db.select({
            sessionIndex: classSessions.sessionIndex,
            weekday: classSessions.weekday,
            sessionDate: classSessions.sessionDate,
            startTime: shiftTemplates.startTime,
            teacherIds: classSessions.teacherIds,
          }).from(classSessions)
            .leftJoin(shiftTemplates, eq(classSessions.shiftTemplateId, shiftTemplates.id))
            .where(and(eq(classSessions.classId, classId), between(classSessions.sessionIndex, fi, ti)))
            .orderBy(asc(classSessions.sessionIndex));
          const newTeacherMap = await resolveCycleTeachers(newRows.map(r => r.teacherIds));
          const sessionsAfterUpdate: CycleSessionLogEntry[] = newRows.map(s => ({
            sessionIndex: s.sessionIndex,
            weekday: s.weekday,
            sessionDate: s.sessionDate,
            startTime: s.startTime ?? null,
            teachers: (s.teacherIds ?? []).map(id => newTeacherMap.get(id)).filter(Boolean) as CycleTeacherEntry[],
          }));
          const [cycleClassInfo] = await db.select({ locationId: classes.locationId })
            .from(classes).where(eq(classes.id, classId)).limit(1);
          await createActivityLog({
            userId,
            locationId: cycleClassInfo?.locationId ?? null,
            classId,
            action: "Cập nhật chu kỳ",
            oldContent: JSON.stringify(sessionsBeforeUpdate),
            newContent: JSON.stringify(sessionsAfterUpdate),
          });
        } catch (logErr) {
          console.error("[UpdateCycle] Activity log error:", logErr);
        }
      }

      // Send notifications after successful update
      if (fromSession && toSession) {
        try {
          const [classInfo] = await db.select({
            name: classes.name,
            classCode: classes.classCode,
            managerIds: classes.managerIds,
          }).from(classes).where(eq(classes.id, classId)).limit(1);

          if (classInfo) {
            const className = classInfo.name ?? "";
            const classCode = classInfo.classCode ?? "";
            const managerIds: string[] = classInfo.managerIds ?? [];

            const fromIdx = fromSession.sessionIndex ?? 1;
            const toIdx = toSession.sessionIndex ?? 1;
            const fromWd = SCHEDULE_WEEKDAY_LABELS[fromSession.weekday ?? 0] ?? "";
            const toWd = SCHEDULE_WEEKDAY_LABELS[toSession.weekday ?? 0] ?? "";
            const fromDate = formatScheduleDate(fromSession.sessionDate);
            const toDate = formatScheduleDate(toSession.sessionDate);

            // Format weekday lists
            const sortOrder = [0, 1, 2, 3, 4, 5, 6];
            const oldWdLabels = sortOrder.filter(d => oldWeekdaySet.has(d)).map(d => SCHEDULE_WEEKDAY_LABELS[d]);
            const newWdArr: number[] = Array.isArray(weekdays) ? weekdays : [];
            const newWdLabels = sortOrder.filter(d => newWdArr.includes(d)).map(d => SCHEDULE_WEEKDAY_LABELS[d]);

            const rangeLabel = `Từ buổi ${fromIdx}, ${fromWd} ${fromDate} - Buổi ${toIdx}, ${toWd} ${toDate}`;
            const generalContent = `Lớp ${formatClassLabel(className, classCode)} vừa được cập nhật thay đổi chu kỳ học từ ${oldWdLabels.join(",")} sang ${newWdLabels.join(",")} ${rangeLabel}`;

            // Collect all new teacher IDs from weekdayConfigs
            const newAllTeacherIds = new Set<string>();
            if (weekdayConfigs && typeof weekdayConfigs === "object") {
              for (const cfg of Object.values(weekdayConfigs) as any[]) {
                if (Array.isArray(cfg?.teacherIds)) {
                  cfg.teacherIds.forEach((id: string) => newAllTeacherIds.add(id));
                }
              }
            }

            // Tìm ngày đầu tiên của chu kỳ mới sau khi cập nhật lịch tại chỗ.
            let newCycleFirstDate: string | undefined = fromSession.sessionDate ?? undefined;
            if (fromSessionId) {
              const [firstNewRow] = await db
                .select({ sessionDate: classSessions.sessionDate })
                .from(classSessions)
                .where(and(eq(classSessions.id, fromSessionId), eq(classSessions.classId, classId)))
                .limit(1);
              if (firstNewRow?.sessionDate) newCycleFirstDate = firstNewRow.sessionDate;
            }

            // TH1: existing teachers (were in sessions) that are still in new config + managers + students
            const continuedTeacherIds = [...oldTeacherIdsSet].filter(id => newAllTeacherIds.has(id));
            const th1StaffIds = [...new Set([...continuedTeacherIds, ...managerIds])];
            const th1UserIds = await resolveStaffUserIds(th1StaffIds);
            const generalRecipients = [...new Set([...th1UserIds, ...studentUserIdsInRange])];
            if (generalRecipients.length > 0) {
              await sendNotificationToMany(generalRecipients, {
                title: "Thông báo cập nhật chu kỳ học",
                content: generalContent,
                category: "schedule",
                referenceId: classId,
                referenceType: "class",
                referenceDate: newCycleFirstDate,
                deeplink: {
                  screen: "Calendar",
                  params: {
                    classId,
                    ...(newCycleFirstDate ? { date: newCycleFirstDate } : {}),
                  },
                },
              });
            }

            // TH2: newly added teachers in the range
            const newlyAddedTeacherIds = [...newAllTeacherIds].filter(id => !oldTeacherIdsSet.has(id));
            const th2UserIds = await resolveStaffUserIds(newlyAddedTeacherIds);
            if (th2UserIds.length > 0) {
              await sendNotificationToMany(th2UserIds, {
                title: "Thông báo xếp lịch dạy",
                content: `Bạn vừa được xếp lịch dạy cho lớp ${formatClassLabel(className, classCode)} trong khoảng thời gian lịch: ${rangeLabel}`,
                category: "schedule",
                referenceId: classId,
                referenceType: "class",
                referenceDate: newCycleFirstDate,
                deeplink: {
                  screen: "Calendar",
                  params: {
                    classId,
                    ...(newCycleFirstDate ? { date: newCycleFirstDate } : {}),
                  },
                },
              });
            }

            // Notification Engine — dùng fromSession đã pre-fetch trước khi sessions bị tái tạo
            const newWeekdaysArr: number[] = Array.isArray(weekdays) ? weekdays : [];
            sendUpdateCycleNotification({
              classId,
              fromWeekday: fromSession.weekday ?? 0,
              fromDate: fromSession.sessionDate ?? "",
              fromShiftTemplateId: fromSession.shiftTemplateId ?? null,
              newWeekdays: newWeekdaysArr,
              reason: reason ?? "",
            }).catch(err => console.error("[UpdateCycle] NotificationEngine error:", err));
          }
        } catch (notiErr) {
          console.error("[UpdateCycle] Notification error:", notiErr);
        }
      }

      let updateCycleConflicts: any[] = [];
      try {
        const { checkScheduleConflicts } = await import("../services/conflict-check.service");
        if (fromSession && toSession) {
          const fi = fromSession.sessionIndex ?? 0;
          const ti = toSession.sessionIndex ?? 0;
          const sessForCheck = await db.select({
            id: classSessions.id,
            sessionDate: classSessions.sessionDate,
            shiftTemplateId: classSessions.shiftTemplateId,
            roomId: classSessions.roomId,
            teacherIds: classSessions.teacherIds,
          }).from(classSessions).where(and(
            eq(classSessions.classId, classId),
            between(classSessions.sessionIndex, fi, ti),
          ));
          const persistedTimeAssignments = sessForCheck.length > 0
            ? await db.select({
                classSessionId: classSessionTeacherAssignments.classSessionId,
                teacherId: classSessionTeacherAssignments.teacherId,
                startTime: classSessionTeacherAssignments.startTime,
                endTime: classSessionTeacherAssignments.endTime,
              }).from(classSessionTeacherAssignments)
                .where(inArray(classSessionTeacherAssignments.classSessionId, sessForCheck.map((session) => session.id)))
            : [];
          const timeAssignmentsBySession = new Map<string, Array<{ teacherId: string; startTime: string; endTime: string }>>();
          for (const assignment of persistedTimeAssignments) {
            const assignments = timeAssignmentsBySession.get(assignment.classSessionId) ?? [];
            assignments.push({
              teacherId: assignment.teacherId,
              startTime: String(assignment.startTime),
              endTime: String(assignment.endTime),
            });
            timeAssignmentsBySession.set(assignment.classSessionId, assignments);
          }
          updateCycleConflicts = await checkScheduleConflicts(
            sessForCheck.map((session) => ({
              ...session,
              teacherTimeAssignments: timeAssignmentsBySession.get(session.id) ?? [],
            })),
            classId,
          );
        }
      } catch (ce) {
        console.error("[ConflictCheck] update-cycle:", ce);
      }

      res.json({ success: true, conflicts: updateCycleConflicts });
      emitCalendarUpdateForClass(classId).catch(() => {});
    } catch (err: any) {
      console.error("Update cycle error:", err);
      res.status(400).json({ message: err.message || "Không thể cập nhật chu kỳ" });
    }
  });

  // Cancel sessions
  app.post(api.classes.cancelSessions.path, async (req, res) => {
    try {
      if (!(await assertScheduleMutationPermission(req, res, "canEdit"))) return;
      const { fromSessionId, toSessionId, reason } = req.body;
      const classId = req.params.id;
      const userId = (req.user as any).id;
      const [fromRangeSession] = await db.select({ sessionIndex: classSessions.sessionIndex })
        .from(classSessions)
        .where(and(eq(classSessions.id, fromSessionId), eq(classSessions.classId, classId)))
        .limit(1);
      const [toRangeSession] = await db.select({ sessionIndex: classSessions.sessionIndex })
        .from(classSessions)
        .where(and(eq(classSessions.id, toSessionId), eq(classSessions.classId, classId)))
        .limit(1);
      if (fromRangeSession && toRangeSession && !(await assertNoPastClassSessions(
        req,
        res,
        classId,
        fromRangeSession.sessionIndex ?? 0,
        toRangeSession.sessionIndex ?? 0,
      ))) return;

      // Pre-fetch session info trước khi hủy (session bị cancelled nhưng ID vẫn còn)
      const [cancelFromSession] = await db.select({
        weekday: classSessions.weekday,
        sessionDate: classSessions.sessionDate,
        shiftTemplateId: classSessions.shiftTemplateId,
      }).from(classSessions).where(eq(classSessions.id, fromSessionId)).limit(1);

      await storage.cancelClassSessions({
        classId,
        fromSessionId,
        toSessionId,
        reason,
        userId
      });

      // Notification Engine
      if (cancelFromSession) {
        sendCancelSessionNotification({
          classId,
          weekday: cancelFromSession.weekday ?? 0,
          sessionDate: cancelFromSession.sessionDate ?? "",
          shiftTemplateId: cancelFromSession.shiftTemplateId,
          reason: reason ?? "",
        }).catch(err => console.error("[CancelSession] NotificationEngine error:", err));
      }

      res.json({ success: true });
      emitCalendarUpdateForClass(classId).catch(() => {});
    } catch (err: any) {
      res.status(400).json({ message: err.message || "Không thể hủy buổi học" });
    }
  });

  // Restore a canceled session without changing any linked student-session data.
  app.post(api.classes.restoreCancelledSession.path, async (req, res) => {
    try {
      if (!(await assertScheduleMutationPermission(req, res, "canEdit"))) return;
      const classId = String(req.params.id);
      const sessionId = typeof req.body?.sessionId === "string" ? req.body.sessionId : "";
      if (!sessionId) return res.status(400).json({ message: "Thiếu buổi học cần hoàn hủy" });

      const [session] = await db.select({
        id: classSessions.id,
        status: classSessions.status,
        sessionDate: classSessions.sessionDate,
      }).from(classSessions).where(and(
        eq(classSessions.id, sessionId),
        eq(classSessions.classId, classId),
      )).limit(1);

      if (!session) return res.status(404).json({ message: "Không tìm thấy buổi học" });
      if (session.status !== "cancelled") {
        return res.status(400).json({ message: "Buổi học không ở trạng thái đã hủy" });
      }
      if (!(await assertNoPastScheduleDates(
        req,
        res,
        [session.sessionDate],
      ))) return;

      await storage.restoreCancelledClassSession({ classId, sessionId });
      res.json({ success: true });
      emitCalendarUpdateForClass(classId).catch(() => {});
    } catch (err: any) {
      res.status(400).json({ message: err.message || "Không thể hoàn hủy buổi học" });
    }
  });

  // Check attendance for exclusion
  app.post(api.classes.checkAttendanceForExclusion.path, async (req, res) => {
    try {
      const { classId } = req.body;
      if (!classId) return res.status(400).json({ message: "Missing classId" });

      // Support both multi-range and legacy single-range
      const ranges: { fromSessionId: string; toSessionId: string }[] = Array.isArray(req.body.ranges)
        ? req.body.ranges
        : [{ fromSessionId: req.body.fromSessionId, toSessionId: req.body.toSessionId }];

      if (ranges.length === 0 || ranges.some(r => !r.fromSessionId || !r.toSessionId)) {
        return res.status(400).json({ message: "Missing required fields" });
      }

      const allSessionIds: string[] = [];
      for (const range of ranges) {
        const fromSession = await storage.getClassSession(range.fromSessionId);
        const toSession   = await storage.getClassSession(range.toSessionId);
        if (!fromSession || !toSession) return res.status(404).json({ message: "Session not found" });

        const fromIndex = fromSession.sessionIndex || 0;
        const toIndex   = toSession.sessionIndex   || 0;
        const sessions  = await db.select({ id: classSessions.id })
          .from(classSessions)
          .where(and(
            eq(classSessions.classId, classId),
            sql`${classSessions.sessionIndex} BETWEEN ${Math.min(fromIndex, toIndex)} AND ${Math.max(fromIndex, toIndex)}`
          ));
        allSessionIds.push(...sessions.map(s => s.id));
      }

      let hasAttendance = false;
      if (allSessionIds.length > 0) {
        const attendedCount = await db.select({ count: sql<number>`count(*)` })
          .from(studentSessions)
          .where(and(
            inArray(studentSessions.classSessionId, allSessionIds),
            sql`${studentSessions.attendanceStatus} IS NOT NULL AND ${studentSessions.attendanceStatus} != 'pending'`
          ));
        hasAttendance = (attendedCount[0]?.count || 0) > 0;
      }

      res.json({ hasAttendance });
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  // Exclude sessions (supports multi-range via ranges[])
  app.post(api.classes.excludeSessions.path, async (req, res) => {
    try {
      if (!(await assertScheduleMutationPermission(req, res, "canEdit"))) return;
      const { classId, reason } = req.body;
      const userId = (req.user as any).id;

      // Support both multi-range and legacy single-range
      const inputRanges: { fromSessionId: string; toSessionId: string }[] = Array.isArray(req.body.ranges)
        ? req.body.ranges
        : [{ fromSessionId: req.body.fromSessionId, toSessionId: req.body.toSessionId }];

      if (!classId || inputRanges.length === 0 || inputRanges.some(r => !r.fromSessionId || !r.toSessionId)) {
        return res.status(400).json({ message: "Missing required fields" });
      }

      // Resolve sessionIndex for each range so we can sort descending (process last range first)
      const resolvedRanges: { fromSessionId: string; toSessionId: string; fromIndex: number; toIndex: number }[] = [];
      for (const range of inputRanges) {
        const [fromSession] = await db.select({ sessionIndex: classSessions.sessionIndex })
          .from(classSessions)
          .where(and(eq(classSessions.id, range.fromSessionId), eq(classSessions.classId, classId)))
          .limit(1);
        const [toSession] = await db.select({ sessionIndex: classSessions.sessionIndex })
          .from(classSessions)
          .where(and(eq(classSessions.id, range.toSessionId), eq(classSessions.classId, classId)))
          .limit(1);
        if (!fromSession || !toSession) return res.status(404).json({ message: "Session not found" });
        resolvedRanges.push({
          fromSessionId: range.fromSessionId,
          toSessionId: range.toSessionId,
          fromIndex: Math.min(fromSession.sessionIndex ?? 0, toSession.sessionIndex ?? 0),
          toIndex:   Math.max(fromSession.sessionIndex ?? 0, toSession.sessionIndex ?? 0),
        });
      }

      for (const range of resolvedRanges) {
        if (!(await assertNoPastClassSessions(
          req,
          res,
          classId,
          range.fromIndex,
          range.toIndex,
        ))) return;
      }

      // Validate no overlapping ranges
      const sorted = [...resolvedRanges].sort((a, b) => a.fromIndex - b.fromIndex);
      for (let i = 0; i < sorted.length - 1; i++) {
        if (sorted[i].toIndex >= sorted[i + 1].fromIndex) {
          return res.status(400).json({ message: "Các khoảng loại trừ không được chồng chéo nhau" });
        }
      }

      // Collect pre-exclusion data for notifications and activity log
      const oldTeacherIdsSet = new Set<string>();
      const allStudentUserIds: string[] = [];
      let excludeSessionsBefore: CycleSessionInfo[] = [];

      for (const r of resolvedRanges) {
        const sessionsInRange = await db.select({ teacherIds: classSessions.teacherIds })
          .from(classSessions).where(and(
            eq(classSessions.classId, classId),
            between(classSessions.sessionIndex, r.fromIndex, r.toIndex),
          ));
        for (const s of sessionsInRange) {
          (s.teacherIds ?? []).forEach(id => oldTeacherIdsSet.add(id));
        }
        const stuIds = await resolveStudentUserIdsInSessionRange(classId, r.fromIndex, r.toIndex);
        allStudentUserIds.push(...stuIds);
        const beforeSessions = await fetchSessionsWithTeachers(classId, r.fromIndex, r.toIndex);
        excludeSessionsBefore.push(...beforeSessions);
      }

      // Pre-fetch first/last session data TRƯỚC KHI xóa (excludeClassSessions sẽ DELETE sessions)
      const firstSortedRange = sorted[0];
      const lastSortedRange = sorted[sorted.length - 1];
      let excludeFromSession: { weekday: number | null; sessionDate: string; shiftTemplateId: string | null } | null = null;
      let excludeToSession: { weekday: number | null; sessionDate: string; shiftTemplateId: string | null } | null = null;
      if (firstSortedRange) {
        const [r] = await db.select({
          weekday: classSessions.weekday,
          sessionDate: classSessions.sessionDate,
          shiftTemplateId: classSessions.shiftTemplateId,
        }).from(classSessions).where(eq(classSessions.id, firstSortedRange.fromSessionId)).limit(1);
        if (r) excludeFromSession = r;
      }
      if (lastSortedRange) {
        const [r] = await db.select({
          weekday: classSessions.weekday,
          sessionDate: classSessions.sessionDate,
          shiftTemplateId: classSessions.shiftTemplateId,
        }).from(classSessions).where(eq(classSessions.id, lastSortedRange.toSessionId)).limit(1);
        if (r) excludeToSession = r;
      }

      // Process ranges in REVERSE order (highest sessionIndex first).
      // This ensures each earlier range's indices are unaffected when we process it next.
      const descRanges = [...resolvedRanges].sort((a, b) => b.fromIndex - a.fromIndex);
      for (const r of descRanges) {
        await storage.excludeClassSessions({
          classId,
          fromSessionId: r.fromSessionId,
          toSessionId:   r.toSessionId,
          reason,
          userId,
          weekdays: Array.isArray(req.body.weekdays) ? req.body.weekdays : undefined,
        });
      }

      const afterIndexByBeforeIndex = new Map<number, number>();
      for (const beforeSession of excludeSessionsBefore) {
        if (beforeSession.sessionIndex == null) continue;
        const precedingShift = sorted.reduce((total, range) => (
          range.toIndex < beforeSession.sessionIndex!
            ? total + range.toIndex - range.fromIndex + 1
            : total
        ), 0);
        afterIndexByBeforeIndex.set(
          beforeSession.sessionIndex,
          beforeSession.sessionIndex - precedingShift,
        );
      }
      const afterIndexes = [...new Set(afterIndexByBeforeIndex.values())];
      let afterSessionsByIndex = new Map<number, CycleSessionInfo>();
      if (afterIndexes.length > 0) {
        const afterSessions = await fetchSessionsWithTeachers(
          classId,
          Math.min(...afterIndexes),
          Math.max(...afterIndexes),
        );
        afterSessionsByIndex = new Map(
          afterSessions.flatMap((session) =>
            session.sessionIndex == null ? [] : [[session.sessionIndex, session] as const],
          ),
        );
      }
      const excludeSessionsAfter = excludeSessionsBefore.map((beforeSession) => {
        const afterSessionIndex = beforeSession.sessionIndex == null
          ? null
          : afterIndexByBeforeIndex.get(beforeSession.sessionIndex) ?? null;
        return {
          fromSessionIndex: beforeSession.sessionIndex,
          toSessionIndex: afterSessionIndex,
          session: afterSessionIndex == null
            ? null
            : afterSessionsByIndex.get(afterSessionIndex) ?? null,
        };
      });

      // Activity log
      try {
        const [exClassInfo] = await db.select({ locationId: classes.locationId })
          .from(classes).where(eq(classes.id, classId)).limit(1);
        await createActivityLog({
          userId,
          locationId: exClassInfo?.locationId ?? null,
          classId,
          action: "Loại trừ ngày",
          oldContent: JSON.stringify(excludeSessionsBefore),
          newContent: JSON.stringify({
            kind: "class_session_exclusion",
            reason: typeof reason === "string" && reason.trim() ? reason.trim() : null,
            ranges: sorted.map((range) => ({
              fromSessionIndex: range.fromIndex,
              toSessionIndex: range.toIndex,
            })),
            afterSessions: excludeSessionsAfter,
          }),
        });
      } catch (logErr) {
        console.error("[ExcludeSessions] Activity log error:", logErr);
      }

      // Notifications
      try {
        const [classInfo] = await db.select({
          name: classes.name,
          classCode: classes.classCode,
          managerIds: classes.managerIds,
        }).from(classes).where(eq(classes.id, classId)).limit(1);

        if (classInfo) {
          const rangeLabels = sorted.map(r => `Buổi ${r.fromIndex}–${r.toIndex}`).join(", ");
          const content = `Lớp ${formatClassLabel(classInfo.name, classInfo.classCode)} vừa được cập nhật loại trừ lịch học: ${rangeLabels}. Lý do: ${reason ?? ""}`;
          const staffUserIds = await resolveStaffUserIds([...new Set([...oldTeacherIdsSet, ...(classInfo.managerIds ?? [])])]);
          const allRecipients = [...new Set([...staffUserIds, ...allStudentUserIds])];

          // Tìm buổi học đầu tiên SAU khoảng loại trừ → route học viên đến "buổi tiếp theo"
          let nextSessionAfterExclusion: string | undefined = undefined;
          if (excludeToSession?.sessionDate) {
            const [nextRow] = await db
              .select({ sessionDate: classSessions.sessionDate })
              .from(classSessions)
              .where(and(
                eq(classSessions.classId, classId),
                gt(classSessions.sessionDate, excludeToSession.sessionDate),
              ))
              .orderBy(asc(classSessions.sessionDate))
              .limit(1);
            nextSessionAfterExclusion = nextRow?.sessionDate ?? excludeFromSession?.sessionDate ?? undefined;
          }

          if (allRecipients.length > 0) {
            await sendNotificationToMany(allRecipients, {
              title: "Thông báo loại trừ lịch học",
              content,
              category: "schedule",
              referenceId: classId,
              referenceType: "class",
              referenceDate: nextSessionAfterExclusion,
              deeplink: {
                screen: "Calendar",
                params: {
                  classId,
                  ...(nextSessionAfterExclusion ? { date: nextSessionAfterExclusion } : {}),
                },
              },
            });
          }

          // Notification Engine — dùng data đã pre-fetch trước khi sessions bị xóa
          if (excludeFromSession && excludeToSession) {
            sendExcludeDatesNotification({
              classId,
              fromWeekday: excludeFromSession.weekday ?? 0,
              fromDate: excludeFromSession.sessionDate ?? "",
              fromShiftTemplateId: excludeFromSession.shiftTemplateId,
              toWeekday: excludeToSession.weekday ?? 0,
              toDate: excludeToSession.sessionDate ?? "",
              toShiftTemplateId: excludeToSession.shiftTemplateId,
              reason: reason ?? "",
            }).catch(err => console.error("[ExcludeSessions] NotificationEngine error:", err));
          }
        }
      } catch (notiErr) {
        console.error("[ExcludeSessions] Notification error:", notiErr);
      }

      res.json({ success: true });
      emitCalendarUpdateForClass(classId).catch(() => {});
    } catch (err: any) {
      res.status(400).json({ message: err.message || "Không thể loại trừ buổi học" });
    }
  });

  // Get exclusions
  app.get(api.classes.exclusions.path, async (req, res) => {
    if (!(await assertClassReadable(req, res, String(req.params.id)))) return;
    try {
      const exclusions = await storage.getClassExclusions(String(req.params.id));
      res.json(exclusions);
    } catch (err: any) {
      res.status(400).json({ message: err.message || "Không thể lấy danh sách loại trừ" });
    }
  });

  // Detect distinct weekday-cycle patterns for a class
  app.get(api.classes.cycles.path, async (req, res) => {
    if (!(await assertClassReadable(req, res, String(req.params.id)))) return;
    try {
      const cycles = await storage.getClassCycles(String(req.params.id));
      res.json(cycles);
    } catch (err: any) {
      res.status(400).json({ message: err.message || "Không thể lấy thông tin chu kỳ" });
    }
  });

  // Schedule (calendar view)
  app.get("/api/schedule", async (req, res) => {
    try {
      const { from, to, teacherId, locationId } = req.query as Record<string, string>;
      const includeStudentNames = req.query.includeStudents === "true";
      if (!from || !to) return res.status(400).json({ message: "from and to are required" });
      const todayInBangkok = getBangkokDateString();
      const user = req.user as { id?: string; username?: string } | undefined;
      const isSuperAdmin = req.isSuperAdmin === true || user?.username === "admin";
      const isStaffScheduleUser = !req.isStudent && !isSuperAdmin;
      const schedulePermissions = isStaffScheduleUser
        ? await storage.getEffectivePermissions(req.roleIds ?? [], "/schedule")
        : null;
      if (
        isStaffScheduleUser &&
        !schedulePermissions?.canView &&
        !schedulePermissions?.canViewAll &&
        !schedulePermissions?.canCreate &&
        !schedulePermissions?.canEdit &&
        !schedulePermissions?.canDelete
      ) {
        return res.status(403).json({ message: "Bạn không có quyền xem lịch học." });
      }

      const allowedLocationIds = await getAllowedLocationIds(req);

      // If user has no access to any location, return empty
      if (allowedLocationIds !== null && allowedLocationIds.length === 0) {
        return res.json([]);
      }
      const scheduleVisibleClassIds = isStaffScheduleUser && !schedulePermissions?.canViewAll
        ? new Set((await db.select({ id: classes.id })
            .from(classes)
            .where(buildClassVisibilityCondition({
              userId: user?.id ?? "",
              staffId: req.staffId ?? null,
              allowedLocationIds,
              canViewAll: false,
            }))).map((row) => row.id))
        : null;

      // Determine effective location filter
      let effectiveLocationId: string | undefined = locationId;
      if (locationId && allowedLocationIds !== null && !allowedLocationIds.includes(locationId)) {
        return res.json([]);
      }

      const { db: baseDb, eq: baseEq, and: baseAnd, sql: baseSql, classSessions: baseSessions, classes: baseClasses, shiftTemplates: baseShifts, locations, staff, studentSessions: baseSs, inArray: baseInArray, sessionContents: baseContents } = await import("../storage/base");
      const { classrooms, classSessionTeacherAssignments, departments, roles, staffAssignments } = await import("@shared/schema");

      const locationConditions = [];
      if (effectiveLocationId) {
        locationConditions.push(baseEq(baseClasses.locationId, effectiveLocationId));
      } else if (allowedLocationIds !== null && allowedLocationIds.length > 0) {
        locationConditions.push(baseInArray(baseClasses.locationId, allowedLocationIds));
      }

      const sessions = await baseDb.select({
        id: baseSessions.id,
        classId: baseSessions.classId,
        classCode: baseClasses.classCode,
        className: baseClasses.name,
        locationId: baseClasses.locationId,
        locationName: locations.name,
        sessionDate: baseSessions.sessionDate,
        weekday: baseSessions.weekday,
        sessionIndex: baseSessions.sessionIndex,
        status: baseSessions.status,
        teacherIds: baseSessions.teacherIds,
        teacherRoleIds: baseSessions.teacherRoleIds,
        teachersConfig: baseClasses.teachersConfig,
        roomId: baseSessions.roomId,
        roomName: classrooms.name,
        shiftStart: baseShifts.startTime,
        shiftEnd: baseShifts.endTime,
        shiftName: baseShifts.name,
        learningFormat: baseSessions.learningFormat,
        classColor: baseSql<string | null>`CASE
          WHEN ${baseClasses.useFeePackageColor} AND ${courseFeePackages.color} IS NOT NULL
          THEN ${courseFeePackages.color}
          ELSE ${baseClasses.color}
        END`,
      })
      .from(baseSessions)
      .innerJoin(baseClasses, baseEq(baseSessions.classId, baseClasses.id))
      .leftJoin(courseFeePackages, baseEq(baseClasses.feePackageId, courseFeePackages.id))
      .innerJoin(locations, baseEq(baseClasses.locationId, locations.id))
      .innerJoin(baseShifts, baseEq(baseSessions.shiftTemplateId, baseShifts.id))
      .leftJoin(classrooms, baseEq(baseSessions.roomId, classrooms.id))
      .where(baseAnd(
        baseSql`${baseSessions.sessionDate} BETWEEN ${from} AND ${to}`,
        ...locationConditions,
      ))
      .orderBy(baseSessions.sessionDate, baseShifts.startTime);

      const allStaff = await baseDb.select({ id: staff.id, fullName: staff.fullName }).from(staff);
      const staffMap = new Map(allStaff.map(s => [s.id, s.fullName]));

      const totalSessionsMap = new Map<string, number>();
      const classTotals = await baseDb.select({
        classId: baseSessions.classId,
        total: baseSql<number>`COUNT(*)::int`,
      }).from(baseSessions).groupBy(baseSessions.classId);
      classTotals.forEach(c => totalSessionsMap.set(c.classId, c.total));

      const sessionIds = sessions.map(s => s.id);
      const teacherTimeAssignmentRows = sessionIds.length > 0
        ? await baseDb.select({
            classSessionId: classSessionTeacherAssignments.classSessionId,
            teacherId: classSessionTeacherAssignments.teacherId,
            startTime: classSessionTeacherAssignments.startTime,
            endTime: classSessionTeacherAssignments.endTime,
          })
          .from(classSessionTeacherAssignments)
          .where(baseInArray(classSessionTeacherAssignments.classSessionId, sessionIds))
        : [];
      const teacherTimeAssignmentsBySession = new Map<
        string,
        Array<{ teacherId: string; startTime: string; endTime: string }>
      >();
      const currentTeacherIdsBySession = new Map(
        sessions.map((session) => [
          session.id,
          new Set(session.teacherIds ?? []),
        ]),
      );
      for (const assignment of teacherTimeAssignmentRows) {
        // The session roster is authoritative. Ignore orphaned time-assignment
        // rows left behind by older teacher-change operations.
        if (!currentTeacherIdsBySession.get(assignment.classSessionId)?.has(assignment.teacherId)) {
          continue;
        }
        const assignments = teacherTimeAssignmentsBySession.get(assignment.classSessionId) ?? [];
        assignments.push({
          teacherId: assignment.teacherId,
          startTime: String(assignment.startTime),
          endTime: String(assignment.endTime),
        });
        teacherTimeAssignmentsBySession.set(assignment.classSessionId, assignments);
      }

      const visibleScheduleSessions = sessions.filter((s) => isScheduleEntryVisible({
        visibleClassIds: scheduleVisibleClassIds,
        staffId: req.staffId,
        classId: s.classId,
        teacherIds: s.teacherIds,
        sessionTeacherIds: (teacherTimeAssignmentsBySession.get(s.id) ?? [])
          .map((assignment) => assignment.teacherId),
      }));
      const responseSessions = visibleScheduleSessions.filter((s) =>
        !teacherId ||
        (s.teacherIds?.includes(teacherId) ?? false) ||
        (teacherTimeAssignmentsBySession.get(s.id) ?? []).some((assignment) => assignment.teacherId === teacherId),
      );
      const studentNamesBySession = new Map<string, string[]>();
      const studentIdsBySession = new Map<string, Set<string>>();
      if (includeStudentNames && responseSessions.length > 0) {
        const visibleSessionIds = responseSessions.map((session) => session.id);
        const studentRows = await baseDb.select({
          classSessionId: baseSs.classSessionId,
          studentId: baseSs.studentId,
          fullName: students.fullName,
        })
          .from(baseSs)
          .innerJoin(students, baseEq(baseSs.studentId, students.id))
          .where(baseAnd(
            baseInArray(baseSs.classSessionId, visibleSessionIds),
            baseSql`${baseSs.status} != 'transferred'`,
          ))
          .orderBy(students.fullName);
        for (const row of studentRows) {
          const fullName = row.fullName?.trim();
          if (!fullName) continue;
          const seenIds = studentIdsBySession.get(row.classSessionId) ?? new Set<string>();
          if (seenIds.has(row.studentId)) continue;
          seenIds.add(row.studentId);
          studentIdsBySession.set(row.classSessionId, seenIds);
          const names = studentNamesBySession.get(row.classSessionId) ?? [];
          names.push(fullName);
          studentNamesBySession.set(row.classSessionId, names);
        }
      }
      const teacherIdsBySession = new Map<string, string[]>();
      const configuredRoleByClassTeacher = new Map<string, string>();
      for (const session of responseSessions) {
        const teacherIds = [...new Set(session.teacherIds ?? [])];
        teacherIdsBySession.set(session.id, teacherIds);
        const classTeacherConfigs = Array.isArray(session.teachersConfig) ? session.teachersConfig : [];
        for (const config of classTeacherConfigs) {
          const configuredTeacherId = String(config?.teacher_id ?? config?.teacherId ?? "");
          const roleId = String(config?.role_id ?? config?.roleId ?? "");
          if (configuredTeacherId && roleId) {
            configuredRoleByClassTeacher.set(`${session.classId}:${configuredTeacherId}`, roleId);
          }
        }
      }
      const scheduleTeacherIds = Array.from(new Set(
        Array.from(teacherIdsBySession.values()).flat(),
      ));
      const scheduleLocationIds = Array.from(new Set(responseSessions.map((session) => session.locationId)));
      const roleAssignmentRows = scheduleTeacherIds.length > 0 && scheduleLocationIds.length > 0
        ? await baseDb.select({
            staffId: staffAssignments.staffId,
            locationId: staffAssignments.locationId,
            roleId: staffAssignments.roleId,
          })
          .from(staffAssignments)
          .where(baseAnd(
            baseInArray(staffAssignments.staffId, scheduleTeacherIds),
            baseInArray(staffAssignments.locationId, scheduleLocationIds),
          ))
        : [];
      const roleIdsForLookup = Array.from(new Set([
        ...roleAssignmentRows.map((assignment) => assignment.roleId).filter(Boolean),
        ...configuredRoleByClassTeacher.values(),
        ...responseSessions.flatMap((session) => {
          const roleOverrides = (session as any).teacherRoleIds;
          return roleOverrides && typeof roleOverrides === "object" && !Array.isArray(roleOverrides)
            ? Object.values(roleOverrides).filter((roleId): roleId is string => typeof roleId === "string" && !!roleId)
            : [];
        }),
      ] as string[]));
      const scheduleRoleRows = roleIdsForLookup.length > 0
        ? await baseDb.select({
            id: roles.id,
            name: roles.name,
            isSystemRole: roles.isSystem,
            departmentName: departments.name,
            isSystemDepartment: departments.isSystem,
          })
          .from(roles)
          .leftJoin(departments, baseEq(roles.departmentId, departments.id))
          .where(baseInArray(roles.id, roleIdsForLookup))
        : [];
      const scheduleRoleById = new Map(scheduleRoleRows.map((role) => [role.id, role]));
      const roleIdsByStaffAndLocation = new Map<string, Set<string>>();
      for (const assignment of roleAssignmentRows) {
        if (!assignment.roleId) continue;
        const key = `${assignment.locationId}:${assignment.staffId}`;
        const roleIds = roleIdsByStaffAndLocation.get(key) ?? new Set<string>();
        roleIds.add(assignment.roleId);
        roleIdsByStaffAndLocation.set(key, roleIds);
      }

      const enrolledCountMap = new Map<string, number>();
      if (sessionIds.length > 0) {
        const counts = await baseDb.select({
          classSessionId: baseSs.classSessionId,
          count: baseSql<number>`COUNT(*)::int`,
        }).from(baseSs)
          .where(baseSql`${baseSs.classSessionId} = ANY(ARRAY[${baseSql.join(sessionIds.map(id => baseSql`${id}::uuid`), baseSql`, `)}])`)
          .groupBy(baseSs.classSessionId);
        counts.forEach(c => enrolledCountMap.set(c.classSessionId, c.count));
      }

      // Fetch session contents (lessons, homework, tests, curriculum) for all sessions
      type ContentRow = { classSessionId: string; contentType: string; title: string };
      const contentsMap = new Map<string, ContentRow[]>();
      if (sessionIds.length > 0) {
        const contents = await baseDb.select({
          classSessionId: baseContents.classSessionId,
          contentType: baseContents.contentType,
          title: baseContents.title,
        }).from(baseContents)
          .where(baseSql`${baseContents.classSessionId} = ANY(ARRAY[${baseSql.join(sessionIds.map(id => baseSql`${id}::uuid`), baseSql`, `)}])`);
        contents.forEach(c => {
          if (!contentsMap.has(c.classSessionId)) contentsMap.set(c.classSessionId, []);
          contentsMap.get(c.classSessionId)!.push(c);
        });
      }

      const enriched = responseSessions
        .map(s => {
          const contents = contentsMap.get(s.id) || [];
          const teacherTimeAssignments = teacherTimeAssignmentsBySession.get(s.id) ?? [];
          const teacherIds = teacherIdsBySession.get(s.id) ?? [];
          const teacherDisplayNames = teacherIds.map((id) => {
            const teacherName = staffMap.get(id) || "";
            if (!teacherName) return "";
            const sessionRoleIds = (s as any).teacherRoleIds;
            const sessionRoleId = sessionRoleIds && typeof sessionRoleIds === "object" && !Array.isArray(sessionRoleIds)
              ? String(sessionRoleIds[id] ?? "")
              : "";
            const configuredRoleId = sessionRoleId || configuredRoleByClassTeacher.get(`${s.classId}:${id}`);
            const availableRoleIds = roleIdsByStaffAndLocation.get(`${s.locationId}:${id}`);
            const preferredSystemTeacherRoleId = getPreferredSystemTrainingTeacherRoleId(
              Array.from(availableRoleIds ?? [])
                .map((roleId) => scheduleRoleById.get(roleId))
                .filter((role): role is NonNullable<typeof role> => !!role)
                .map((role) => ({
                  id: role.id,
                  name: role.name,
                  isSystemRole: role.isSystemRole,
                  departmentName: role.departmentName ?? "",
                  isSystemDepartment: role.isSystemDepartment === true,
                })),
            );
            const roleId = configuredRoleId ||
              preferredSystemTeacherRoleId ||
              (availableRoleIds?.size === 1 ? Array.from(availableRoleIds)[0] : "");
            const roleName = roleId ? scheduleRoleById.get(roleId)?.name : "";
            return roleName ? `${teacherName} (${roleName})` : teacherName;
          }).filter(Boolean);
          return {
            ...s,
            teacherRoleIds: undefined,
            teachersConfig: undefined,
            teacherIds,
            teachers: teacherIds.map(id => staffMap.get(id) || "").filter(Boolean),
            teacherDisplayNames,
            teacherTimeAssignments,
            ...(includeStudentNames ? { studentNames: studentNamesBySession.get(s.id) ?? [] } : {}),
            totalSessions: totalSessionsMap.get(s.classId) || 0,
            enrolledCount: enrolledCountMap.get(s.id) || 0,
            classColor: s.classColor || null,
            lessons: contents.filter(c => c.contentType === "lesson" || c.contentType === "Bài học").map(c => c.title),
            homeworks: contents.filter(c => c.contentType === "homework" || c.contentType === "Bài tập về nhà").map(c => c.title),
            tests: contents.filter(c => c.contentType === "test" || c.contentType === "Bài kiểm tra").map(c => c.title),
            curriculums: contents.filter(c => c.contentType === "curriculum" || c.contentType === "Giáo trình").map(c => c.title),
          };
        });

      // Flexible classes do not have class_sessions. Project each registered
      // student/date pair into one synthetic calendar session so /schedule
      // can show the same daily class card as fixed-schedule classes.
      const freeLocationConditions = [
        eq(classes.classType, "free"),
        gte(freeClassRegistrations.registrationDate, from),
        lte(freeClassRegistrations.registrationDate, to),
        inArray(studentClasses.status, ["active", "waiting"]),
        or(
          ne(classes.freeClassMode, "self_practice"),
          and(
            isNull(classes.freeClassMode),
            sql`coalesce(array_length(${classes.teacherIds}, 1), 0) > 0`,
          ),
          gte(freeClassRegistrations.registrationDate, todayInBangkok),
          ne(freeClassRegistrations.status, "registered"),
        ),
      ];
      if (effectiveLocationId) {
        freeLocationConditions.push(eq(classes.locationId, effectiveLocationId));
      } else if (allowedLocationIds !== null && allowedLocationIds.length > 0) {
        freeLocationConditions.push(inArray(classes.locationId, allowedLocationIds));
      }
      const freeRows = await db
        .select({
          registrationId: freeClassRegistrations.id,
          classId: classes.id,
          classCode: classes.classCode,
          className: classes.name,
          classColor: sql<string | null>`CASE
            WHEN ${classes.useFeePackageColor} AND ${courseFeePackages.color} IS NOT NULL
            THEN ${courseFeePackages.color}
            ELSE ${classes.color}
          END`,
          classTeacherIds: classes.teacherIds,
          locationId: classes.locationId,
          locationName: locations.name,
          sessionDate: freeClassRegistrations.registrationDate,
          registrationStatus: freeClassRegistrations.status,
          teacherId: freeClassRegistrations.teacherId,
          shiftTemplateId: freeClassRegistrations.shiftTemplateId,
          registrationShiftName: shiftTemplates.name,
          registrationShiftStart: shiftTemplates.startTime,
          registrationShiftEnd: shiftTemplates.endTime,
           classShiftTemplateIds: classes.shiftTemplateIds,
           scheduleConfig: classes.scheduleConfig,
           teachersConfig: classes.teachersConfig,
          studentClassId: freeClassRegistrations.studentClassId,
          studentId: freeClassRegistrations.studentId,
          studentName: students.fullName,
          studentCode: students.code,
          note: freeClassRegistrations.note,
           reviewData: freeClassRegistrations.reviewData,
           reviewPublished: freeClassRegistrations.reviewPublished,
           evaluationCriteriaIds: classes.evaluationCriteriaIds,
        })
        .from(freeClassRegistrations)
        .innerJoin(classes, eq(freeClassRegistrations.classId, classes.id))
        .leftJoin(courseFeePackages, eq(classes.feePackageId, courseFeePackages.id))
        .innerJoin(locations, eq(classes.locationId, locations.id))
        .innerJoin(studentClasses, eq(freeClassRegistrations.studentClassId, studentClasses.id))
        .innerJoin(students, eq(freeClassRegistrations.studentId, students.id))
        .leftJoin(shiftTemplates, eq(freeClassRegistrations.shiftTemplateId, shiftTemplates.id))
        .where(and(...freeLocationConditions));

      // Self-practice classes do not require a registration before the student
      // arrives. Project today's active enrollments as virtual pending rows;
      // the attendance endpoint materializes the row only when a real status
      // is recorded.
      const selfPracticeMode = or(
        eq(classes.freeClassMode, "self_practice"),
        and(
          isNull(classes.freeClassMode),
          sql`coalesce(array_length(${classes.teacherIds}, 1), 0) = 0`,
        ),
      );
      const selfPracticeLocationConditions = effectiveLocationId
        ? [eq(classes.locationId, effectiveLocationId)]
        : allowedLocationIds !== null && allowedLocationIds.length > 0
        ? [inArray(classes.locationId, allowedLocationIds)]
        : [];
      const selfPracticeRows = from <= todayInBangkok && todayInBangkok <= to
        ? await db
          .select({
            registrationId: freeClassRegistrations.id,
            classId: classes.id,
            classCode: classes.classCode,
            className: classes.name,
            classColor: sql<string | null>`CASE
              WHEN ${classes.useFeePackageColor} AND ${courseFeePackages.color} IS NOT NULL
              THEN ${courseFeePackages.color}
              ELSE ${classes.color}
            END`,
            classTeacherIds: classes.teacherIds,
            locationId: classes.locationId,
            locationName: locations.name,
            sessionDate: sql<string>`${todayInBangkok}::date`,
            registrationStatus: sql<string>`coalesce(${freeClassRegistrations.status}, 'registered')`,
            teacherId: freeClassRegistrations.teacherId,
            shiftTemplateId: freeClassRegistrations.shiftTemplateId,
            registrationShiftName: shiftTemplates.name,
            registrationShiftStart: shiftTemplates.startTime,
            registrationShiftEnd: shiftTemplates.endTime,
            classShiftTemplateIds: classes.shiftTemplateIds,
            scheduleConfig: classes.scheduleConfig,
            teachersConfig: classes.teachersConfig,
            studentClassId: studentClasses.id,
            studentId: studentClasses.studentId,
            studentName: students.fullName,
            studentCode: students.code,
            note: freeClassRegistrations.note,
            reviewData: freeClassRegistrations.reviewData,
            reviewPublished: freeClassRegistrations.reviewPublished,
            evaluationCriteriaIds: classes.evaluationCriteriaIds,
          })
          .from(studentClasses)
          .innerJoin(classes, eq(studentClasses.classId, classes.id))
          .leftJoin(courseFeePackages, eq(classes.feePackageId, courseFeePackages.id))
          .innerJoin(locations, eq(classes.locationId, locations.id))
          .innerJoin(students, eq(studentClasses.studentId, students.id))
          .leftJoin(
            freeClassRegistrations,
            and(
              eq(freeClassRegistrations.studentClassId, studentClasses.id),
              eq(freeClassRegistrations.registrationDate, todayInBangkok),
            ),
          )
          .leftJoin(shiftTemplates, eq(freeClassRegistrations.shiftTemplateId, shiftTemplates.id))
          .where(and(
            eq(classes.classType, "free"),
            selfPracticeMode,
            inArray(studentClasses.status, ["active", "waiting"]),
            or(isNull(classes.startDate), lte(classes.startDate, todayInBangkok)),
            or(isNull(classes.endDate), gte(classes.endDate, todayInBangkok)),
            or(isNull(studentClasses.startDate), lte(studentClasses.startDate, todayInBangkok)),
            or(isNull(studentClasses.endDate), gte(studentClasses.endDate, todayInBangkok)),
            ...selfPracticeLocationConditions,
          ))
        : [];

      const freeRowKeys = new Set(
        freeRows.map((row) => `${row.studentClassId}:${String(row.sessionDate).slice(0, 10)}`),
      );
      const allFreeRows = [
        ...freeRows,
        ...selfPracticeRows.filter((row) =>
          !freeRowKeys.has(`${row.studentClassId}:${String(row.sessionDate).slice(0, 10)}`),
        ),
      ] as any[];

      const freeDayAssignmentRows = await db
        .select({
          classId: freeClassDayAssignments.classId,
          assignmentDate: freeClassDayAssignments.assignmentDate,
          teacherId: freeClassDayAssignments.teacherId,
          shiftTemplateId: freeClassDayAssignments.shiftTemplateId,
          shiftStart: shiftTemplates.startTime,
          shiftEnd: shiftTemplates.endTime,
          shiftName: shiftTemplates.name,
        })
        .from(freeClassDayAssignments)
        .innerJoin(classes, eq(freeClassDayAssignments.classId, classes.id))
        .leftJoin(shiftTemplates, eq(freeClassDayAssignments.shiftTemplateId, shiftTemplates.id))
        .where(and(
          eq(classes.classType, "free"),
          gte(freeClassDayAssignments.assignmentDate, from),
          lte(freeClassDayAssignments.assignmentDate, to),
          ...(effectiveLocationId
            ? [eq(classes.locationId, effectiveLocationId)]
            : allowedLocationIds !== null && allowedLocationIds.length > 0
            ? [inArray(classes.locationId, allowedLocationIds)]
            : []),
        ));
      const freeDayAssignmentMap = new Map(
        freeDayAssignmentRows.map((row) => [`${row.classId}:${String(row.assignmentDate).slice(0, 10)}`, row]),
      );

      const configuredShiftIds = new Set<string>();
      for (const row of allFreeRows) {
        for (const shiftId of row.classShiftTemplateIds ?? []) {
          if (shiftId) configuredShiftIds.add(shiftId);
        }
        for (const dayConfig of Array.isArray(row.scheduleConfig) ? row.scheduleConfig : []) {
          for (const shift of Array.isArray(dayConfig?.shifts) ? dayConfig.shifts : []) {
            const shiftId = shift?.shift_template_id || shift?.shiftTemplateId;
            if (shiftId) configuredShiftIds.add(shiftId);
          }
        }
      }
      const configuredShiftMap = new Map<string, { name: string; startTime: string; endTime: string }>();
      if (configuredShiftIds.size > 0) {
        const configuredShifts = await db
          .select({
            id: shiftTemplates.id,
            name: shiftTemplates.name,
            startTime: shiftTemplates.startTime,
            endTime: shiftTemplates.endTime,
          })
          .from(shiftTemplates)
          .where(inArray(shiftTemplates.id, [...configuredShiftIds]));
        configuredShifts.forEach((shift) => configuredShiftMap.set(shift.id, shift));
      }

      const getClassConfiguredShift = (row: any, date: string) => {
        const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
        const scheduleConfig = Array.isArray(row.scheduleConfig) ? row.scheduleConfig : [];
        const dayConfig = scheduleConfig.find((config: any) => {
          const configuredWeekday = Number(config?.weekday);
          return configuredWeekday === weekday || (weekday === 0 && configuredWeekday === 7);
        });
        const dayShifts = Array.isArray(dayConfig?.shifts) ? dayConfig.shifts : [];
        if (dayShifts.length > 0) {
          const configuredTeachers = Array.isArray(row.teachersConfig) ? row.teachersConfig : [];
          const teacherConfig = configuredTeachers.find((config: any) => {
            const teacherId = config?.teacher_id || config?.teacherId;
            return teacherId && (row.classTeacherIds ?? []).includes(teacherId);
          });
          if (teacherConfig?.mode === "specific" && Array.isArray(teacherConfig.shift_keys)) {
            const matchingKey = teacherConfig.shift_keys.find((key: string) =>
              key.startsWith(`${weekday}_shift`) || (weekday === 0 && key.startsWith("7_shift"))
            );
            if (matchingKey) {
              const shiftIndex = Number(matchingKey.split("_shift")[1]);
              const shiftId = dayShifts[shiftIndex]?.shift_template_id || dayShifts[shiftIndex]?.shiftTemplateId;
              if (shiftId && configuredShiftMap.has(shiftId)) return { id: shiftId, ...configuredShiftMap.get(shiftId)! };
            }
          }
          const firstShiftId = dayShifts[0]?.shift_template_id || dayShifts[0]?.shiftTemplateId;
          if (firstShiftId && configuredShiftMap.has(firstShiftId)) {
            return { id: firstShiftId, ...configuredShiftMap.get(firstShiftId)! };
          }
        }
        const fallbackId = (row.classShiftTemplateIds ?? []).find(Boolean);
        return fallbackId && configuredShiftMap.has(fallbackId)
          ? { id: fallbackId, ...configuredShiftMap.get(fallbackId)! }
          : null;
      };

      const freeSessionMap = new Map<string, {
        id: string;
        classId: string;
        classCode: string;
        className: string;
        locationId: string;
        locationName: string;
        sessionDate: string;
        weekday: number;
        sessionIndex: null;
        totalSessions: number;
        enrolledCount: number;
        status: string;
        teachers: string[];
        teacherIds: string[];
        shiftStart: string;
        shiftEnd: string;
        shiftName: string;
        learningFormat: string;
        classColor: string | null;
        roomId: null;
        roomName: null;
        lessons: string[];
        homeworks: string[];
        tests: string[];
        curriculums: string[];
        isFreeSession: true;
         evaluationCriteriaIds: string[];
        freeStudents: {
          registrationId: string;
          studentClassId: string;
          studentId: string;
          fullName: string;
          code: string;
          status: string;
          teacherId: string | null;
           shiftTemplateId: string | null;
           shiftStart: string | null;
           shiftEnd: string | null;
           shiftName: string | null;
           note: string | null;
           reviewData: unknown;
           reviewPublished: boolean;
        }[];
      }>();
      for (const row of allFreeRows) {
        const key = `${row.classId}:${row.sessionDate}`;
        const date = String(row.sessionDate).slice(0, 10);
        const dayAssignment = freeDayAssignmentMap.get(`${row.classId}:${date}`);
        const classConfiguredShift = getClassConfiguredShift(row, date);
        let session = freeSessionMap.get(key);
        if (!session) {
          const classTeacherIds = row.classTeacherIds ?? [];
          session = {
            id: `free-${row.classId}-${date}`,
            classId: row.classId,
            classCode: row.classCode,
            className: row.className,
            locationId: row.locationId,
            locationName: row.locationName,
            sessionDate: date,
            weekday: new Date(`${date}T00:00:00Z`).getUTCDay(),
            sessionIndex: null,
            totalSessions: 0,
            enrolledCount: 0,
            status: "scheduled",
             teachers: [],
             teacherIds: [],
             shiftStart: dayAssignment?.shiftStart || classConfiguredShift?.startTime || "",
             shiftEnd: dayAssignment?.shiftEnd || classConfiguredShift?.endTime || "",
             shiftName: dayAssignment?.shiftName || classConfiguredShift?.name || "Lớp tự do",
            learningFormat: "offline",
            classColor: row.classColor ?? null,
            roomId: null,
            roomName: null,
            lessons: [],
            homeworks: [],
            tests: [],
            curriculums: [],
            isFreeSession: true,
           evaluationCriteriaIds: row.evaluationCriteriaIds ?? [],
            freeStudents: [],
          };
          freeSessionMap.set(key, session);
        }
        const effectiveTeacherId = row.teacherId || dayAssignment?.teacherId || null;
        const effectiveShiftTemplateId = row.shiftTemplateId || dayAssignment?.shiftTemplateId || classConfiguredShift?.id || null;
        const effectiveShiftStart = row.shiftTemplateId
          ? row.registrationShiftStart || null
          : dayAssignment?.shiftTemplateId
          ? dayAssignment.shiftStart || null
          : classConfiguredShift?.startTime || null;
        const effectiveShiftEnd = row.shiftTemplateId
          ? row.registrationShiftEnd || null
          : dayAssignment?.shiftTemplateId
          ? dayAssignment.shiftEnd || null
          : classConfiguredShift?.endTime || null;
        const effectiveShiftName = row.shiftTemplateId
          ? row.registrationShiftName || null
          : dayAssignment?.shiftTemplateId
          ? dayAssignment.shiftName || null
          : classConfiguredShift?.name || null;
        if (effectiveTeacherId) {
          if (!session.teacherIds.includes(effectiveTeacherId)) session.teacherIds.push(effectiveTeacherId);
        } else {
          for (const classTeacherId of row.classTeacherIds ?? []) {
            if (!session.teacherIds.includes(classTeacherId)) session.teacherIds.push(classTeacherId);
          }
        }
        if (effectiveShiftTemplateId && session.shiftName === "Lớp tự do") {
          session.shiftStart = effectiveShiftStart || "";
          session.shiftEnd = effectiveShiftEnd || "";
          session.shiftName = effectiveShiftName || "Lớp tự do";
        } else if (
          effectiveShiftTemplateId
          && !dayAssignment?.shiftTemplateId
          && session.shiftName !== effectiveShiftName
        ) {
          session.shiftStart = "";
          session.shiftEnd = "";
          session.shiftName = "Nhiều ca";
        }
        session.enrolledCount += 1;
        session.freeStudents.push({
          registrationId: row.registrationId,
          studentClassId: row.studentClassId,
          studentId: row.studentId,
          fullName: row.studentName,
          code: row.studentCode,
          status: row.registrationStatus,
           teacherId: effectiveTeacherId,
           shiftTemplateId: effectiveShiftTemplateId,
           shiftStart: effectiveShiftStart,
           shiftEnd: effectiveShiftEnd,
           shiftName: effectiveShiftName,
          note: row.note,
           reviewData: row.reviewData,
           reviewPublished: row.reviewPublished ?? false,
        });
      }

      const freeSessions = Array.from(freeSessionMap.values())
        .filter(s =>
          isScheduleEntryVisible({
            visibleClassIds: scheduleVisibleClassIds,
            staffId: req.staffId,
            classId: s.classId,
            teacherIds: s.teacherIds,
          }) &&
          (!teacherId || s.teacherIds.includes(teacherId))
        )
        .map(s => ({
          ...s,
          teachers: s.teacherIds.map(id => staffMap.get(id) || "").filter(Boolean),
        }));

      // Fetch test sessions in the same date range
      let testSessionQuery = `
        SELECT ts.id, ts.title, ts.location_id, ts.test_date::text AS test_date, ts.time_start, ts.time_end,
               ts.teacher_ids, ts.student_ids, l.name AS location_name
        FROM test_sessions ts
        LEFT JOIN locations l ON l.id = ts.location_id
        WHERE ts.test_date BETWEEN $1::date AND $2::date
      `;
      const testQueryParams: any[] = [from, to];

      if (effectiveLocationId) {
        testQueryParams.push(effectiveLocationId);
        testSessionQuery += ` AND ts.location_id = $${testQueryParams.length}::uuid`;
      } else if (allowedLocationIds !== null && allowedLocationIds.length > 0) {
        testQueryParams.push(allowedLocationIds);
        testSessionQuery += ` AND ts.location_id = ANY($${testQueryParams.length}::uuid[])`;
      }

      if (teacherId) {
        testQueryParams.push([teacherId]);
        testSessionQuery += ` AND ts.teacher_ids @> $${testQueryParams.length}::uuid[]`;
      }

      testSessionQuery += ` ORDER BY ts.test_date, ts.time_start`;

      const testResult = await pool.query(testSessionQuery, testQueryParams);
      const testRows = testResult.rows as any[];

      const testSessions = testRows
        .filter((ts) => isScheduleEntryVisible({
          visibleClassIds: scheduleVisibleClassIds,
          staffId: req.staffId,
          teacherIds: ts.teacher_ids,
        }))
        .map((ts) => {
        const weekday = new Date(ts.test_date + "T00:00:00").getDay();
        return {
          id: ts.id,
          classId: ts.id,
          classCode: "TEST",
          className: ts.title,
          locationId: ts.location_id || "",
          locationName: ts.location_name || "",
          sessionDate: ts.test_date,
          weekday,
          sessionIndex: 1,
          totalSessions: 1,
          enrolledCount: (ts.student_ids || []).length,
          status: "scheduled",
          teachers: (ts.teacher_ids || []).map((id: string) => staffMap.get(id) || "").filter(Boolean),
          teacherIds: ts.teacher_ids || [],
          shiftStart: ts.time_start || "",
          shiftEnd: ts.time_end || "",
          shiftName: "Lớp TEST",
          learningFormat: "offline",
          classColor: "#f59e0b",
          roomName: null,
          lessons: [],
          homeworks: [],
          tests: [ts.title],
          curriculums: [],
          isTestSession: true,
        };
        });

      res.json([...enriched, ...freeSessions, ...testSessions]);
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  // ─── Bulk holiday application ────────────────────────────────────────────
  // Helper: group contiguous sessions (by sessionIndex) into ranges
  function groupIntoContiguousRanges(
    sessions: { id: string; sessionIndex: number }[]
  ): { fromSessionId: string; toSessionId: string; fromIndex: number; toIndex: number }[] {
    if (sessions.length === 0) return [];
    const sorted = [...sessions].sort((a, b) => a.sessionIndex - b.sessionIndex);
    const ranges: { fromSessionId: string; toSessionId: string; fromIndex: number; toIndex: number }[] = [];
    let rangeStart = sorted[0];
    let prev = sorted[0];
    for (let i = 1; i < sorted.length; i++) {
      const curr = sorted[i];
      if (curr.sessionIndex === prev.sessionIndex + 1) {
        prev = curr;
      } else {
        ranges.push({ fromSessionId: rangeStart.id, toSessionId: prev.id, fromIndex: rangeStart.sessionIndex, toIndex: prev.sessionIndex });
        rangeStart = curr;
        prev = curr;
      }
    }
    ranges.push({ fromSessionId: rangeStart.id, toSessionId: prev.id, fromIndex: rangeStart.sessionIndex, toIndex: prev.sessionIndex });
    return ranges;
  }

  // Helper: compute which classes/sessions would be affected by the selected holidays
  async function computeHolidayBulkPlan(opts: {
    locationIds?: string[];
    teacherIds?: string[];
    holidayIds?: string[];
  }) {
    const { locationIds, teacherIds, holidayIds } = opts;

    // 1. Resolve holidays
    const holidayRows = (holidayIds && holidayIds.length > 0)
      ? await db.select({ id: publicHolidays.id, name: publicHolidays.name, startDate: publicHolidays.startDate, endDate: publicHolidays.endDate })
          .from(publicHolidays).where(inArray(publicHolidays.id, holidayIds))
      : await db.select({ id: publicHolidays.id, name: publicHolidays.name, startDate: publicHolidays.startDate, endDate: publicHolidays.endDate })
          .from(publicHolidays);

    if (holidayRows.length === 0) return { holidays: [], classes: [], totalSessions: 0 };

    // 2. Resolve classes in the selected locations. An empty location selection means
    //    all locations, regardless of class status.
    const eligibleClasses = locationIds && locationIds.length > 0
      ? await db.select({ id: classes.id, name: classes.name, classCode: classes.classCode })
          .from(classes)
          .where(inArray(classes.locationId, locationIds))
      : await db.select({ id: classes.id, name: classes.name, classCode: classes.classCode })
          .from(classes);

    if (eligibleClasses.length === 0) return { holidays: holidayRows, classes: [], totalSessions: 0 };
    const eligibleClassIds = eligibleClasses.map(c => c.id);

    // 3. Find every indexed session in any selected holiday date range.
    //    Do not filter by date direction, class status, or session status: selecting
    //    "all" must include every lesson record in the holiday period.
    //    Build a big OR of date ranges so we only hit the DB once.
    const dateConditions = holidayRows.map(h =>
      and(
        gte(classSessions.sessionDate, h.startDate),
        lte(classSessions.sessionDate, h.endDate)
      )
    );
    const allMatchingSessions = await db.select({
      id: classSessions.id,
      classId: classSessions.classId,
      sessionIndex: classSessions.sessionIndex,
      sessionDate: classSessions.sessionDate,
      teacherIds: classSessions.teacherIds,
    }).from(classSessions).where(and(
      inArray(classSessions.classId, eligibleClassIds),
      isNotNull(classSessions.sessionIndex),    // skip sessions missing sessionIndex (would map to 0 and cause wrong exclusion)
      or(...dateConditions)
    ));

    // 4. Filter by teacherIds (if specified) and group by class
    const classSessionMap = new Map<string, { id: string; sessionIndex: number }[]>();
    for (const session of allMatchingSessions) {
      // sessionIndex is guaranteed non-null by the query filter above
      if (session.sessionIndex == null) continue;
      if (teacherIds && teacherIds.length > 0) {
        const sessionTeachers = session.teacherIds ?? [];
        if (!teacherIds.some(tid => sessionTeachers.includes(tid))) continue;
      }
      if (!classSessionMap.has(session.classId)) classSessionMap.set(session.classId, []);
      classSessionMap.get(session.classId)!.push({ id: session.id, sessionIndex: session.sessionIndex });
    }

    // 5. Build ranges per class
    const classResults = [];
    for (const [classId, sessions] of classSessionMap) {
      const classInfo = eligibleClasses.find(c => c.id === classId)!;
      const ranges = groupIntoContiguousRanges(sessions);
      classResults.push({
        classId,
        className: classInfo.name ?? classInfo.classCode ?? classId,
        ranges,
        totalSessions: sessions.length,
      });
    }

    return {
      holidays: holidayRows,
      classes: classResults,
      totalSessions: classResults.reduce((s, c) => s + c.totalSessions, 0),
    };
  }

  // POST /api/schedule/preview-apply-holidays — dry-run, returns what WOULD be affected
  app.post("/api/schedule/preview-apply-holidays", async (req, res) => {
    try {
      if (!(await assertScheduleMutationPermission(req, res, "canEdit"))) return;
      const { locationIds, teacherIds, holidayIds } = req.body;
      if (!holidayIds || holidayIds.length === 0) {
        return res.status(400).json({ message: "Chưa chọn ngày nghỉ lễ" });
      }
      const plan = await computeHolidayBulkPlan({ locationIds, teacherIds, holidayIds });
      res.json(plan);
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  // POST /api/schedule/apply-holidays — actually applies the bulk exclusion
  app.post("/api/schedule/apply-holidays", async (req, res) => {
    try {
      if (!(await assertScheduleMutationPermission(req, res, "canEdit"))) return;
      const { locationIds, teacherIds, holidayIds } = req.body;
      const userId = (req.user as any).id;

      if (!holidayIds || holidayIds.length === 0) {
        return res.status(400).json({ message: "Chưa chọn ngày nghỉ lễ" });
      }

      const plan = await computeHolidayBulkPlan({ locationIds, teacherIds, holidayIds });

      const results: { classId: string; className: string; excluded: number; error?: string }[] = [];

      for (const classItem of plan.classes) {
        try {
          // Process ranges in REVERSE order (descending sessionIndex) so earlier indexes are unaffected.
          // Pass skipRecalculate=true to avoid redundant per-range recalculation;
          // we run a single recalculation per class after all ranges are done.
          const descRanges = [...classItem.ranges].sort((a, b) => b.fromIndex - a.fromIndex);
          for (const range of descRanges) {
            await storage.excludeClassSessions({
              classId: classItem.classId,
              fromSessionId: range.fromSessionId,
              toSessionId: range.toSessionId,
              reason: "Nghỉ lễ",
              userId,
              skipRecalculate: true,
            });
          }

          // Recalculate once per class after ALL ranges have been applied.
          // This guarantees stats reflect the final DB state, not intermediate states.
          const studentsInClass = await db
            .select({ id: studentClasses.id })
            .from(studentClasses)
            .where(eq(studentClasses.classId, classItem.classId));
          if (studentsInClass.length > 0) {
            for (const sc of studentsInClass) {
              await storage.recalculateStudentClass(sc.id);
            }
          } else {
            // No students — just sync class date range from sessions
            await db.execute(sql`
              UPDATE classes
              SET start_date = sub.s, end_date = sub.e, updated_at = NOW()
              FROM (
                SELECT MIN(session_date) AS s, MAX(session_date) AS e
                FROM class_sessions
                WHERE class_id = ${classItem.classId}
              ) sub
              WHERE id = ${classItem.classId}
            `);
          }

          results.push({ classId: classItem.classId, className: classItem.className, excluded: classItem.totalSessions });
        } catch (err: any) {
          results.push({ classId: classItem.classId, className: classItem.className, excluded: 0, error: err.message });
        }
      }

      const successCount = results.filter(r => !r.error).length;
      const failedItems = results.filter(r => r.error);

      // Activity log
      try {
        await createActivityLog({
          userId,
          locationId: null,
          classId: null,
          action: "Cập nhật nghỉ lễ hàng loạt",
          oldContent: JSON.stringify({ holidayIds }),
          newContent: JSON.stringify({ processed: successCount, failed: failedItems.length }),
        });
      } catch (_) { /* non-fatal */ }

      res.json({
        success: successCount,
        failed: failedItems.length,
        results,
      });
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  // Update class session
  app.patch(api.classSessions.update.path, async (req, res) => {
    try {
      if (!(await assertScheduleMutationPermission(req, res, "canEdit"))) return;
      const sessionId = String(req.params.id);

      // Fetch existing session before update for notification comparison + activity log
      const [existingSession] = await db.select({
        classId: classSessions.classId,
        sessionIndex: classSessions.sessionIndex,
        sessionDate: classSessions.sessionDate,
        weekday: classSessions.weekday,
        teacherIds: classSessions.teacherIds,
        teacherRoleIds: classSessions.teacherRoleIds,
        shiftTemplateId: classSessions.shiftTemplateId,
      }).from(classSessions).where(eq(classSessions.id, sessionId)).limit(1);

      if (!(await assertNoPastScheduleDates(req, res, [
        existingSession?.sessionDate,
        req.body?.sessionDate,
      ]))) return;

      const { classSessionTeacherAssignments } = await import("@shared/schema");
      const oldTeacherTimeAssignments = await db.select({
        teacherId: classSessionTeacherAssignments.teacherId,
        startTime: classSessionTeacherAssignments.startTime,
        endTime: classSessionTeacherAssignments.endTime,
      }).from(classSessionTeacherAssignments)
        .where(eq(classSessionTeacherAssignments.classSessionId, sessionId));

      const result = await storage.updateClassSession(sessionId, {
        ...req.body,
        changedBy: (req.user as any).id
      });
      const effectiveSessionId = result?.id ?? sessionId;

      // Send notifications after successful update
      if (existingSession) {
        try {
          const classId = existingSession.classId;
          const [classInfo] = await db.select({
            name: classes.name,
            classCode: classes.classCode,
            managerIds: classes.managerIds,
          }).from(classes).where(eq(classes.id, classId)).limit(1);

          if (classInfo) {
            const oldTeacherIds: string[] = existingSession.teacherIds ?? [];
            const newTeacherIds: string[] = Array.isArray(req.body.teacherIds) ? req.body.teacherIds : [];

            // Compute labels
            const oldSessionIdx = existingSession.sessionIndex ?? 1;
            const newSessionIdx = result.sessionIndex ?? oldSessionIdx;
            const oldDate = existingSession.sessionDate ?? "";
            const oldWd = SCHEDULE_WEEKDAY_LABELS[existingSession.weekday ?? 0] ?? "";
            const oldDateLabel = formatScheduleDate(oldDate);

            const newDate: string = req.body.sessionDate ?? oldDate;
            const newWdIndex = newDate ? new Date(newDate).getDay() : (existingSession.weekday ?? 0);
            const newWd = SCHEDULE_WEEKDAY_LABELS[newWdIndex] ?? "";
            const newDateLabel = formatScheduleDate(newDate);

            const className = classInfo.name ?? "";
            const classCode = classInfo.classCode ?? "";
            const managerIds: string[] = classInfo.managerIds ?? [];

            // TH1: teachers who were already assigned and are still assigned => notify them + managers
            const continuedTeacherIds = oldTeacherIds.filter(id => newTeacherIds.includes(id));
            const th1StaffIds = [...new Set([...continuedTeacherIds, ...managerIds])];
            const th1UserIds = await resolveStaffUserIds(th1StaffIds);
            if (th1UserIds.length > 0) {
              await sendNotificationToMany(th1UserIds, {
                title: "Thông báo cập nhật lịch học",
                content: oldSessionIdx === newSessionIdx
                  ? `Buổi ${newSessionIdx}, ${oldWd} ${oldDateLabel} của lớp ${className} (${classCode}), đã được cập nhật sang ${newWd} ${newDateLabel}`
                  : `Buổi ${oldSessionIdx}, ${oldWd} ${oldDateLabel} của lớp ${className} (${classCode}), đã được chuyển thành Buổi ${newSessionIdx}, ${newWd} ${newDateLabel}`,
                category: "schedule",
                referenceId: classId,
                referenceType: "class",
                referenceDate: (req.body.sessionDate ?? existingSession.sessionDate) || undefined,
                deeplink: {
                  screen: "Calendar",
                  params: {
                    classId,
                    sessionId: effectiveSessionId,
                    ...((req.body.sessionDate ?? existingSession.sessionDate) ? { date: (req.body.sessionDate ?? existingSession.sessionDate) } : {}),
                  },
                },
              });
            }

            // TH2: newly assigned teachers => notify with different message
            const newlyAddedTeacherIds = newTeacherIds.filter(id => !oldTeacherIds.includes(id));
            const th2UserIds = await resolveStaffUserIds(newlyAddedTeacherIds);
            if (th2UserIds.length > 0) {
              await sendNotificationToMany(th2UserIds, {
                title: "Thông báo xếp lịch dạy",
                content: `Bạn vừa được xếp lịch dạy lớp ${formatClassLabel(className, classCode)}, Buổi ${newSessionIdx}: ${newWd} ${newDateLabel}`,
                category: "schedule",
                referenceId: classId,
                referenceType: "class",
                referenceDate: (req.body.sessionDate ?? existingSession.sessionDate) || undefined,
                deeplink: {
                  screen: "Calendar",
                  params: {
                    classId,
                    sessionId: effectiveSessionId,
                    ...((req.body.sessionDate ?? existingSession.sessionDate) ? { date: (req.body.sessionDate ?? existingSession.sessionDate) } : {}),
                  },
                },
              });
            }

            // Chuông trong app + push mobile cho học viên đang học buổi này —
            // nổ với MỌI thay đổi buổi học (giáo viên, phòng, ngày, ca…)
            try {
              const affectedStudentRows = await db
                .select({ userId: students.userId })
                .from(studentSessions)
                .innerJoin(students, eq(studentSessions.studentId, students.id))
                .where(
                  and(
                    eq(studentSessions.classSessionId, effectiveSessionId),
                    ne(studentSessions.status, "cancelled"),
                    ne(studentSessions.status, "transferred"),
                  )
                );
              const affectedStudentUserIds = Array.from(
                new Set(affectedStudentRows.map(r => r.userId).filter((id): id is string => !!id))
              );
              if (affectedStudentUserIds.length > 0) {
                await sendNotificationToMany(affectedStudentUserIds, {
                  title: "Thông báo cập nhật lịch học",
                  content: oldSessionIdx === newSessionIdx
                    ? `Buổi ${newSessionIdx}, ${oldWd} ${oldDateLabel} của lớp ${className} (${classCode}), đã được cập nhật sang ${newWd} ${newDateLabel}`
                    : `Buổi ${oldSessionIdx}, ${oldWd} ${oldDateLabel} của lớp ${className} (${classCode}), đã được chuyển thành Buổi ${newSessionIdx}, ${newWd} ${newDateLabel}`,
                  category: "schedule",
                  referenceId: classId,
                  referenceType: "class",
                  referenceDate: (req.body.sessionDate ?? existingSession.sessionDate) || undefined,
                  deeplink: {
                    screen: "Calendar",
                    params: {
                      classId,
                      sessionId: effectiveSessionId,
                      ...((req.body.sessionDate ?? existingSession.sessionDate) ? { date: (req.body.sessionDate ?? existingSession.sessionDate) } : {}),
                    },
                  },
                });
              }
            } catch (studentNotiErr) {
              console.error("[UpdateSession] Student bell notification error:", studentNotiErr);
            }

            // Notification Engine — schedule_update_session (Zalo OA, chỉ gửi khi ngày/ca thay đổi)
            const _dateChanged =
              req.body.sessionDate && req.body.sessionDate !== existingSession.sessionDate;
            const _shiftChanged =
              req.body.shiftTemplateId &&
              req.body.shiftTemplateId !== existingSession.shiftTemplateId;
            if (_dateChanged || _shiftChanged) {
              sendUpdateSessionNotification({
                classId,
                oldSessionDate: existingSession.sessionDate ?? "",
                oldWeekday: existingSession.weekday ?? 0,
                oldShiftTemplateId: existingSession.shiftTemplateId ?? null,
                newSessionDate: req.body.sessionDate ?? existingSession.sessionDate ?? "",
                newShiftTemplateId: req.body.shiftTemplateId ?? existingSession.shiftTemplateId ?? null,
              }).catch(err => console.error("[UpdateSession] NotificationEngine error:", err));
            }
          }
        } catch (notiErr) {
          console.error("[UpdateSession] Notification error:", notiErr);
        }
      }

      let updateSessionConflicts: any[] = [];
      try {
        const { checkScheduleConflicts } = await import("../services/conflict-check.service");
        const [updatedSess] = await db
          .select({
            sessionDate: classSessions.sessionDate,
            shiftTemplateId: classSessions.shiftTemplateId,
            roomId: classSessions.roomId,
            teacherIds: classSessions.teacherIds,
          })
          .from(classSessions)
          .where(eq(classSessions.id, effectiveSessionId))
          .limit(1);
        if (updatedSess) {
          const updatedTeacherTimeAssignments = await db.select({
            teacherId: classSessionTeacherAssignments.teacherId,
            startTime: classSessionTeacherAssignments.startTime,
            endTime: classSessionTeacherAssignments.endTime,
          }).from(classSessionTeacherAssignments)
            .where(eq(classSessionTeacherAssignments.classSessionId, effectiveSessionId));
          updateSessionConflicts = await checkScheduleConflicts([{
            ...updatedSess,
            teacherTimeAssignments: updatedTeacherTimeAssignments.map((assignment) => ({
              teacherId: assignment.teacherId,
              startTime: String(assignment.startTime),
              endTime: String(assignment.endTime),
            })),
          }], existingSession?.classId);
        }
      } catch (ce) {
        console.error("[ConflictCheck] update-session:", ce);
      }

      res.json({ ...(result ?? {}), conflicts: updateSessionConflicts });
      if (existingSession) emitCalendarUpdateForClass(existingSession.classId).catch(() => {});

      // Activity log for session update (fire-and-forget)
      if (existingSession) {
        (async () => {
          try {
            const userId = (req.user as any)?.id ?? null;
            const userLocId = await getUserLocationId(req);
            const classId = existingSession.classId;

            const oldTeacherIds: string[] = existingSession.teacherIds ?? [];
            const newTeacherIds: string[] = Array.isArray(req.body.teacherIds) ? req.body.teacherIds : oldTeacherIds;
            const oldTeacherRoleIds = existingSession.teacherRoleIds && typeof existingSession.teacherRoleIds === "object"
              ? existingSession.teacherRoleIds as Record<string, string>
              : {};
            const resultTeacherRoleIds = result?.teacherRoleIds && typeof result.teacherRoleIds === "object"
              ? result.teacherRoleIds as Record<string, string>
              : oldTeacherRoleIds;
            const newTeacherTimeAssignments = await db.select({
              teacherId: classSessionTeacherAssignments.teacherId,
              startTime: classSessionTeacherAssignments.startTime,
              endTime: classSessionTeacherAssignments.endTime,
            }).from(classSessionTeacherAssignments)
              .where(eq(classSessionTeacherAssignments.classSessionId, effectiveSessionId));
            const oldShiftId = existingSession.shiftTemplateId;
            const newShiftId = req.body.shiftTemplateId ?? oldShiftId;
            const oldDateRaw = existingSession.sessionDate ?? "";
            const newDateRaw = req.body.sessionDate ?? oldDateRaw;

            // Fetch shift template names
            const shiftIds = [...new Set([oldShiftId, newShiftId].filter(Boolean))];
            const shifts = shiftIds.length > 0
              ? await db.select({ id: shiftTemplates.id, name: shiftTemplates.name, startTime: shiftTemplates.startTime, endTime: shiftTemplates.endTime })
                  .from(shiftTemplates).where(inArray(shiftTemplates.id, shiftIds))
              : [];
            const shiftMap = new Map(shifts.map(s => [s.id, s]));

            // Fetch teacher names
            const allTeacherIds = [...new Set([...oldTeacherIds, ...newTeacherIds])];
            const teachers = allTeacherIds.length > 0
              ? await db.select({ id: staff.id, fullName: staff.fullName, code: staff.code }).from(staff).where(inArray(staff.id, allTeacherIds))
              : [];
            const teacherMap = new Map(teachers.map(t => [t.id, t]));
            const roleIds = [...new Set([
              ...Object.values(oldTeacherRoleIds),
              ...Object.values(resultTeacherRoleIds),
            ].filter((roleId): roleId is string => typeof roleId === "string" && !!roleId))];
            const roleRows = roleIds.length > 0
              ? await db.select({ id: roles.id, name: roles.name }).from(roles).where(inArray(roles.id, roleIds))
              : [];
            const roleMap = new Map(roleRows.map(role => [role.id, role.name]));

            const fmtDate = (raw: string) => {
              if (!raw) return "";
              const d = new Date(raw);
              const day = d.getDay();
              const wd = day === 0 ? "CN" : `T${day + 1}`;
              return `${wd}, ${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`;
            };
            const fmtShift = (id: string) => {
              const s = shiftMap.get(id);
              if (!s) return id;
              return `${s.name} (${(s.startTime ?? "").slice(0, 5)} - ${(s.endTime ?? "").slice(0, 5)})`;
            };
            const fmtTeachers = (ids: string[]) =>
              ids.map(id => {
                const t = teacherMap.get(id);
                return t ? `${t.fullName}${t.code ? ` (${t.code})` : ""}` : id;
              }).join(", ") || "—";
            const fmtTeacherRoles = (ids: string[], roleIdsByTeacher: Record<string, string>) =>
              ids.map(id => {
                const teacher = teacherMap.get(id);
                const teacherName = teacher ? `${teacher.fullName}${teacher.code ? ` (${teacher.code})` : ""}` : id;
                const roleId = roleIdsByTeacher[id];
                return `${teacherName}: ${roleId ? roleMap.get(roleId) || roleId : "Theo mặc định"}`;
              }).join(", ") || "—";
            const fmtTeacherTimes = (
              ids: string[],
              assignments: Array<{ teacherId: string; startTime: string; endTime: string }>,
              shiftId: string,
            ) => {
              const assignmentMap = new Map(assignments.map((assignment) => [assignment.teacherId, assignment]));
              const shift = shiftMap.get(shiftId);
              return ids.map((id) => {
                const teacher = teacherMap.get(id);
                const teacherName = teacher ? `${teacher.fullName}${teacher.code ? ` (${teacher.code})` : ""}` : id;
                const assignment = assignmentMap.get(id);
                const startTime = String(assignment?.startTime ?? shift?.startTime ?? "").slice(0, 5);
                const endTime = String(assignment?.endTime ?? shift?.endTime ?? "").slice(0, 5);
                return `${teacherName}: ${startTime && endTime ? `${startTime}–${endTime}` : "Toàn ca"}`;
              }).join(", ") || "—";
            };

            const oldDateFmt = fmtDate(oldDateRaw);
            const newDateFmt = fmtDate(newDateRaw);
            const oldShiftFmt = fmtShift(oldShiftId);
            const newShiftFmt = fmtShift(newShiftId);
            const oldTeacherFmt = fmtTeachers(oldTeacherIds);
            const newTeacherFmt = fmtTeachers(newTeacherIds);
            const oldTeacherRoleFmt = fmtTeacherRoles(oldTeacherIds, oldTeacherRoleIds);
            const newTeacherRoleFmt = fmtTeacherRoles(newTeacherIds, resultTeacherRoleIds);
            const oldTeacherTimeFmt = fmtTeacherTimes(oldTeacherIds, oldTeacherTimeAssignments, oldShiftId);
            const newTeacherTimeFmt = fmtTeacherTimes(newTeacherIds, newTeacherTimeAssignments, newShiftId);

            type LogField = { label: string; oldValue: string; newValue: string; changed: boolean };
            const fields: LogField[] = [
              { label: "Ngày học", oldValue: oldDateFmt, newValue: newDateFmt, changed: oldDateFmt !== newDateFmt },
              { label: "Ca học", oldValue: oldShiftFmt, newValue: newShiftFmt, changed: oldShiftFmt !== newShiftFmt },
              { label: "Giáo viên", oldValue: oldTeacherFmt, newValue: newTeacherFmt, changed: oldTeacherFmt !== newTeacherFmt },
              { label: "Vai trò giáo viên", oldValue: oldTeacherRoleFmt, newValue: newTeacherRoleFmt, changed: oldTeacherRoleFmt !== newTeacherRoleFmt },
              { label: "Phân công giờ giáo viên", oldValue: oldTeacherTimeFmt, newValue: newTeacherTimeFmt, changed: oldTeacherTimeFmt !== newTeacherTimeFmt },
            ];

            const oldSessionIdx = existingSession.sessionIndex ?? null;
            const newSessionIdx = result.sessionIndex ?? oldSessionIdx;
            const oldPayload = JSON.stringify({ sessionIndex: oldSessionIdx, fields: fields.map(f => ({ label: f.label, value: f.oldValue, changed: false })) });
            const newPayload = JSON.stringify({ sessionIndex: newSessionIdx, fields: fields.map(f => ({ label: f.label, value: f.newValue, changed: f.changed })) });

            createActivityLog({
              userId,
              locationId: userLocId ?? null,
              classId,
              action: "Cập nhật buổi",
              oldContent: oldPayload,
              newContent: newPayload,
            }).catch(() => {});
          } catch (logErr) {
            console.error("[UpdateSession] Activity log error:", logErr);
          }
        })();
      }
    } catch (err: any) {
      res.status(400).json({ message: err.message || "Không thể cập nhật buổi học" });
    }
  });

  app.post("/api/classes/:id/split-from-session", async (req, res) => {
    try {
      const classId = String(req.params.id);
      const classPerms = await getClassPermissions(req);
      const requestUser = req.user as { username?: string } | undefined;
      const isAdmin = req.isSuperAdmin === true || requestUser?.username === "admin";
      if (!isAdmin && !classPerms.canCreate) return res.status(403).json({ message: "Bạn không có quyền tạo lớp mới." });
      if (!(await assertScheduleMutationPermission(req, res, "canEdit", [], classId))) return;
      const classCode = String(req.body?.classCode ?? "").trim();
      const name = String(req.body?.name ?? "").trim();
      const classSessionId = String(req.body?.classSessionId ?? "");
      if (!classSessionId || !classCode || !name) {
        return res.status(400).json({ message: "Vui lòng nhập mã lớp, tên lớp và chọn buổi bắt đầu tách." });
      }
      const result = await splitClassFromSession({
        sourceClassId: classId,
        classSessionId,
        classCode,
        name,
        createdBy: (req.user as any)?.id ?? "",
      });
      const userId = (req.user as any)?.id ?? null;
      const userLocId = await getUserLocationId(req);
      const details = JSON.stringify({
        sourceClassId: result.sourceClassId,
        sourceClassName: result.sourceClassName,
        targetClassId: result.targetClass.id,
        targetClassName: result.targetClass.name,
        targetClassCode: result.targetClass.classCode,
        movedSessions: result.movedSessions,
        fromSessionId: classSessionId,
      });
      await Promise.allSettled([
        createActivityLog({
          userId, locationId: userLocId ?? result.targetClass.locationId, classId,
          action: "Tách lớp", oldContent: null, newContent: details,
        }),
        createActivityLog({
          userId, locationId: userLocId ?? result.targetClass.locationId, classId: result.targetClass.id,
          action: "Tách từ lớp", oldContent: null, newContent: details,
        }),
      ]);
      return res.status(201).json({ class: result.targetClass, movedSessions: result.movedSessions });
    } catch (err: any) {
      console.error("Split class error:", err);
      if (String(err.message).includes("classes_class_code_key")) {
        return res.status(409).json({ message: "Mã lớp này đã tồn tại." });
      }
      return res.status(400).json({ message: err.message || "Không thể tách lớp." });
    }
  });

  // Extend students
  app.post(api.classes.extendStudents.path, async (req, res) => {
    try {
      const classId = req.params.id;
      const { studentIds, mode, numSessions, endDate, cycleMode, specificShiftIds, extensionName, autoInvoice, perStudent, useStudentCycle } = req.body;
      const autoInvoicePolicy = await getAutoInvoicePolicy();
      const effectiveAutoInvoice = resolveAutoInvoiceValue(req, autoInvoicePolicy, autoInvoice);
      const effectivePerStudent = (Array.isArray(perStudent) ? perStudent : []).map((studentConfig: any) => ({
        ...studentConfig,
        autoInvoice: resolveAutoInvoiceValue(req, autoInvoicePolicy, studentConfig?.autoInvoice),
      }));

      // Snapshot max session index BEFORE extension to detect new sessions afterwards
      const [maxIdxRow] = await db
        .select({ maxIdx: sql<number>`MAX(${classSessions.sessionIndex})` })
        .from(classSessions)
        .where(eq(classSessions.classId, classId));
      const oldMaxIdx = maxIdxRow?.maxIdx ?? 0;

      await storage.extendStudentSessions({
        classId,
        studentIds,
        mode,
        numSessions,
        endDate,
        cycleMode,
        specificShiftIds,
        extensionName,
        autoInvoice: effectiveAutoInvoice,
        overrideClassWeekdays: Array.isArray(req.body.overrideClassWeekdays) ? req.body.overrideClassWeekdays : undefined,
        useStudentCycle: !!useStudentCycle,
        perStudent: effectivePerStudent,
        userId: (req.user as any).id
      });

      // Activity log — runs synchronously before responding so it is never silently dropped
      try {
        const userId = (req.user as any)?.id ?? null;
        const userLocId = await getUserLocationId(req);

        const clsInfoResult = await db.execute(sql`SELECT location_id AS "locationId" FROM classes WHERE id = ${classId} LIMIT 1`);
        const clsInfo = (clsInfoResult.rows[0] ?? null) as { locationId: string } | null;

        // Use raw SQL to avoid Drizzle ORM orderSelectedFields bug with 3-table joins
        const newSessionsResult = await db.execute(sql`
          SELECT cs.session_index AS "sessionIndex", cs.weekday, cs.session_date AS "sessionDate", st.start_time AS "startTime"
          FROM class_sessions cs
          LEFT JOIN shift_templates st ON cs.shift_template_id = st.id
          WHERE cs.class_id = ${classId} AND cs.session_index > ${oldMaxIdx}
          ORDER BY cs.session_index ASC
        `);
        const newSessions = newSessionsResult.rows as Array<{ sessionIndex: number; weekday: number; sessionDate: string; startTime: string | null }>;

        const safeStudentIds: string[] = Array.isArray(studentIds) ? studentIds : [];
        const studentMap: Record<string, { name: string; code: string }> = {};
        if (safeStudentIds.length > 0) {
          const studentRows = await db
            .select({ id: students.id, fullName: students.fullName, code: students.code })
            .from(students)
            .where(inArray(students.id, safeStudentIds));
          for (const s of studentRows) {
            studentMap[s.id] = { name: s.fullName ?? "", code: s.code ?? "" };
          }
        }

        const perStudentMap: Record<string, boolean> = {};
        for (const ps of effectivePerStudent) {
          if (ps && ps.studentId) {
            perStudentMap[ps.studentId] = typeof ps.autoInvoice === "boolean" ? ps.autoInvoice : effectiveAutoInvoice;
          }
        }

        const logSessions = newSessions.map((s) => ({
          sessionIndex: s.sessionIndex,
          weekday: s.weekday,
          sessionDate: s.sessionDate,
          startTime: s.startTime ?? null,
        }));

        const logStudents = await Promise.all(safeStudentIds.map(async (sid: string) => {
          const lastBeforeResult = await db.execute(sql`
            SELECT cs.session_index AS "sessionIndex", cs.weekday, cs.session_date AS "sessionDate", st.start_time AS "startTime"
            FROM student_sessions ss
            INNER JOIN class_sessions cs ON ss.class_session_id = cs.id
            LEFT JOIN shift_templates st ON cs.shift_template_id = st.id
            WHERE ss.student_id = ${sid} AND ss.class_id = ${classId} AND cs.session_index <= ${oldMaxIdx}
            ORDER BY cs.session_index DESC
            LIMIT 1
          `);
          const lastBefore = (lastBeforeResult.rows[0] ?? null) as { sessionIndex: number; weekday: number; sessionDate: string; startTime: string | null } | null;

          const afterRowsResult = await db.execute(sql`
            SELECT cs.session_index AS "sessionIndex", cs.weekday, cs.session_date AS "sessionDate", st.start_time AS "startTime"
            FROM student_sessions ss
            INNER JOIN class_sessions cs ON ss.class_session_id = cs.id
            LEFT JOIN shift_templates st ON cs.shift_template_id = st.id
            WHERE ss.student_id = ${sid} AND ss.class_id = ${classId} AND cs.session_index > ${oldMaxIdx}
            ORDER BY cs.session_index ASC
          `);
          const afterRows = afterRowsResult.rows as Array<{ sessionIndex: number; weekday: number; sessionDate: string; startTime: string | null }>;

          return {
            name: studentMap[sid]?.name ?? "",
            code: studentMap[sid]?.code ?? "",
            autoInvoice: sid in perStudentMap ? perStudentMap[sid] : effectiveAutoInvoice,
            fromSession: lastBefore
              ? { sessionIndex: lastBefore.sessionIndex, weekday: lastBefore.weekday, sessionDate: lastBefore.sessionDate, startTime: lastBefore.startTime ?? null }
              : null,
            toSessions: afterRows.map(s => ({
              sessionIndex: s.sessionIndex,
              weekday: s.weekday,
              sessionDate: s.sessionDate,
              startTime: s.startTime ?? null,
            })),
          };
        }));

        const extensionType = (numSessions && numSessions > 0) ? "sessions" : "date";

        const newContent = JSON.stringify({
          mode: mode ?? "class",
          extensionType,
          numSessions: numSessions ?? null,
          endDate: endDate ?? null,
          cycleMode: cycleMode ?? "all",
          specificShiftIds: Array.isArray(specificShiftIds) ? specificShiftIds : [],
          extensionName: extensionName ?? null,
          sessions: logSessions,
          students: logStudents,
        });

        await createActivityLog({
          userId,
          locationId: userLocId ?? clsInfo?.locationId ?? null,
          classId,
          action: "Gia hạn",
          oldContent: null,
          newContent,
        });
      } catch (logErr) {
        console.error("[ExtendStudents] Activity log error:", logErr);
      }

      res.json({ success: true });
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  // ─── Conflict pre-check endpoints (dry-run, no save) ─────────────────────

  app.post("/api/classes/preview-conflicts", async (req, res) => {
    try {
      const { checkScheduleConflicts } = await import("../services/conflict-check.service");
      const scheduleConfig: any[] = req.body.schedule_config || [];
      const teachersConfig: any[] = req.body.teachers_config || [];
      const skipHolidays: boolean = req.body.skipHolidays === true;
      const endType: string = req.body.endType || "date";
      const sessionCount: number = endType === "sessions" ? Number(req.body.sessionCount) : 0;
      const sessions: any[] = [];
      const previewShiftIds = Array.from(new Set(
        scheduleConfig.flatMap((day: any) => (day.shifts || [])
          .map((shift: any) => shift.shift_template_id || shift.shiftTemplateId)
          .filter(Boolean)),
      ));
      const previewShiftRows = previewShiftIds.length > 0
        ? await db.select({
            id: shiftTemplates.id,
            startTime: shiftTemplates.startTime,
            endTime: shiftTemplates.endTime,
          }).from(shiftTemplates).where(inArray(shiftTemplates.id, previewShiftIds))
        : [];
      const previewShiftTimeMap = new Map(previewShiftRows.map((shift) => [shift.id, shift]));

      // Load holidays if needed
      let holidays: { startDate: string; endDate: string }[] = [];
      if (skipHolidays) {
        holidays = await db.select({ startDate: publicHolidays.startDate, endDate: publicHolidays.endDate }).from(publicHolidays);
      }
      const inHoliday = (dateStr: string) => skipHolidays && holidays.some(h => dateStr >= h.startDate && dateStr <= h.endDate);

      const buildSessions = (dayConfig: any, d: Date) => {
        const dateStr = new Date(d).toISOString().split("T")[0];
        if (inHoliday(dateStr)) return;
        const weekday = d.getDay();
        for (let i = 0; i < (dayConfig.shifts || []).length; i++) {
          const shift = dayConfig.shifts[i];
          if (!shift.shift_template_id && !shift.shiftTemplateId) continue;
          const shiftKey = getShiftScheduleKey(weekday, i);
          const teacherIds: string[] = teachersConfig
            .filter((tc: any) => tc.teacher_id && (tc.mode === "all" || (tc.mode === "specific" && (tc.shift_keys?.includes(shiftKey) || tc.shiftKeys?.includes(shiftKey)))))
            .map((tc: any) => tc.teacher_id);
          const shiftTemplateId = shift.shift_template_id || shift.shiftTemplateId;
          const shiftTime = previewShiftTimeMap.get(shiftTemplateId);
          sessions.push({
            sessionDate: dateStr,
            shiftTemplateId,
            locationId: req.body.locationId ?? req.body.location_id ?? null,
            roomId: shift.room_id || shift.roomId || null,
            teacherIds: teacherIds.length > 0 ? teacherIds : null,
            teacherTimeAssignments: buildTeacherTimeAssignments(
              teachersConfig,
              shiftKey,
              String(shiftTime?.startTime || ""),
              String(shiftTime?.endTime || ""),
            ),
          });
        }
      };

      if (endType === "sessions") {
        const start = new Date(req.body.startDate);
        const maxDate = new Date(start);
        maxDate.setFullYear(maxDate.getFullYear() + 5);
        for (let d = new Date(start); d <= maxDate && sessions.length < sessionCount; d.setDate(d.getDate() + 1)) {
          const dayConfig = scheduleConfig.find((c: any) => Number(c.weekday) === d.getDay());
          if (dayConfig) buildSessions(dayConfig, d);
          if (sessions.length > sessionCount) sessions.length = sessionCount;
        }
      } else {
        const start = new Date(req.body.startDate);
        const end = new Date(req.body.endDate);
        if (skipHolidays) {
          // Compute target session count from date range (without holiday skip)
          let targetCount = 0;
          for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
            const dayConfig = scheduleConfig.find((c: any) => Number(c.weekday) === d.getDay());
            if (dayConfig?.shifts) {
              for (const shift of dayConfig.shifts) {
                if (shift.shift_template_id || shift.shiftTemplateId) targetCount++;
              }
            }
          }
          const maxDate = new Date(start);
          maxDate.setFullYear(maxDate.getFullYear() + 5);
          for (let d = new Date(start); d <= maxDate && sessions.length < targetCount; d.setDate(d.getDate() + 1)) {
            const dayConfig = scheduleConfig.find((c: any) => Number(c.weekday) === d.getDay());
            if (dayConfig) buildSessions(dayConfig, d);
            if (sessions.length > targetCount) sessions.length = targetCount;
          }
        } else {
          for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
            const dayConfig = scheduleConfig.find((c: any) => Number(c.weekday) === d.getDay());
            if (dayConfig) buildSessions(dayConfig, d);
          }
        }
      }

      const conflicts = sessions.length > 0 ? await checkScheduleConflicts(sessions, null) : [];
      res.json({ conflicts });
    } catch {
      res.json({ conflicts: [] });
    }
  });

  app.post("/api/class-sessions/:id/preview-conflicts", async (req, res) => {
    try {
      const sessionId = String(req.params.id);
      const { checkScheduleConflicts } = await import("../services/conflict-check.service");
      const { classSessionTeacherAssignments } = await import("@shared/schema");
      const [existing] = await db.select({
        classId: classSessions.classId,
        sessionIndex: classSessions.sessionIndex,
        sessionDate: classSessions.sessionDate,
        shiftTemplateId: classSessions.shiftTemplateId,
        roomId: classSessions.roomId,
        teacherIds: classSessions.teacherIds,
      }).from(classSessions).where(eq(classSessions.id, sessionId)).limit(1);
      if (!existing) return res.json({ conflicts: [] });
      const existingTimeAssignments = await db.select({
        teacherId: classSessionTeacherAssignments.teacherId,
        startTime: classSessionTeacherAssignments.startTime,
        endTime: classSessionTeacherAssignments.endTime,
      }).from(classSessionTeacherAssignments)
        .where(eq(classSessionTeacherAssignments.classSessionId, sessionId));
      const preview = {
        sessionDate: req.body.sessionDate ?? existing.sessionDate,
        shiftTemplateId: req.body.shiftTemplateId ?? existing.shiftTemplateId,
        roomId: req.body.roomId ?? existing.roomId,
        teacherIds: req.body.teacherIds ?? existing.teacherIds,
        teacherTimeAssignments: Array.isArray(req.body.teacherTimeAssignments)
          ? req.body.teacherTimeAssignments
          : existingTimeAssignments.map((assignment) => ({
              teacherId: assignment.teacherId,
              startTime: String(assignment.startTime),
              endTime: String(assignment.endTime),
            })),
      };
      const conflicts = await checkScheduleConflicts([preview], existing.classId);
      const rows = await db
        .select({
          id: classSessions.id,
          sessionIndex: classSessions.sessionIndex,
          sessionDate: classSessions.sessionDate,
          shiftTemplateId: classSessions.shiftTemplateId,
          startTime: shiftTemplates.startTime,
        })
        .from(classSessions)
        .leftJoin(shiftTemplates, eq(classSessions.shiftTemplateId, shiftTemplates.id))
        .where(eq(classSessions.classId, existing.classId));
      const [previewShift] = await db
        .select({ startTime: shiftTemplates.startTime })
        .from(shiftTemplates)
        .where(eq(shiftTemplates.id, preview.shiftTemplateId))
        .limit(1);
      const ordered = rows.map(row => ({
        ...row,
        sessionDate: row.id === sessionId ? preview.sessionDate : row.sessionDate,
        startTime: row.id === sessionId ? previewShift?.startTime : row.startTime,
      })).sort((a, b) =>
        a.sessionDate.localeCompare(b.sessionDate) ||
        (a.startTime ?? "99:99").localeCompare(b.startTime ?? "99:99") ||
        (a.sessionIndex ?? 0) - (b.sessionIndex ?? 0) ||
        a.id.localeCompare(b.id)
      );
      const newSessionIndex = ordered.findIndex(row => row.id === req.params.id) + 1;
      res.json({
        conflicts,
        oldSessionIndex: existing.sessionIndex,
        newSessionIndex,
        indexWillChange: existing.sessionIndex != null && existing.sessionIndex !== newSessionIndex,
      });
    } catch {
      res.json({ conflicts: [] });
    }
  });

  app.post("/api/classes/:id/preview-teacher-conflicts", async (req, res) => {
    try {
      const { checkScheduleConflicts } = await import("../services/conflict-check.service");
      const classId = req.params.id;
      const { newTeacherIds, fromSessionId, toSessionId } = req.body;
      const [[fromSess], [toSess]] = await Promise.all([
        db.select({ sessionDate: classSessions.sessionDate }).from(classSessions).where(eq(classSessions.id, fromSessionId)).limit(1),
        db.select({ sessionDate: classSessions.sessionDate }).from(classSessions).where(eq(classSessions.id, toSessionId)).limit(1),
      ]);
      if (!fromSess?.sessionDate || !toSess?.sessionDate) return res.json({ conflicts: [] });
      const sessForCheck = await db.select({
        sessionDate: classSessions.sessionDate,
        shiftTemplateId: classSessions.shiftTemplateId,
        roomId: classSessions.roomId,
      }).from(classSessions).where(and(
        eq(classSessions.classId, classId),
        sql`${classSessions.sessionDate} BETWEEN ${fromSess.sessionDate} AND ${toSess.sessionDate}`,
      ));
      const previewSessions = sessForCheck.map(s => ({ ...s, teacherIds: newTeacherIds }));
      const conflicts = await checkScheduleConflicts(previewSessions, classId);
      res.json({ conflicts });
    } catch {
      res.json({ conflicts: [] });
    }
  });

  // Preview conflicts for exclude-sessions (compensating sessions at end of schedule)
  app.post("/api/classes/preview-exclude-conflicts", async (req, res) => {
    try {
      const { checkScheduleConflicts } = await import("../services/conflict-check.service");
      const { classId, ranges } = req.body as {
        classId: string;
        ranges: { fromSessionId: string; toSessionId: string }[];
      };
      if (!classId || !ranges?.length) return res.json({ conflicts: [] });

      // Fetch all sessions for this class sorted by sessionIndex
      const allSessions = await db
        .select({
          id: classSessions.id,
          sessionIndex: classSessions.sessionIndex,
          sessionDate: classSessions.sessionDate,
          weekday: classSessions.weekday,
          shiftTemplateId: classSessions.shiftTemplateId,
          roomId: classSessions.roomId,
          teacherIds: classSessions.teacherIds,
        })
        .from(classSessions)
        .where(eq(classSessions.classId, classId))
        .orderBy(asc(classSessions.sessionIndex));

      if (!allSessions.length) return res.json({ conflicts: [] });

      // Resolve each range to sessionIndex bounds
      const resolvedRanges: { fromIndex: number; toIndex: number }[] = [];
      for (const r of ranges) {
        const fromSess = allSessions.find(s => s.id === r.fromSessionId);
        const toSess = allSessions.find(s => s.id === r.toSessionId);
        if (!fromSess || !toSess) continue;
        const fi = Math.min(fromSess.sessionIndex ?? 0, toSess.sessionIndex ?? 0);
        const ti = Math.max(fromSess.sessionIndex ?? 0, toSess.sessionIndex ?? 0);
        resolvedRanges.push({ fromIndex: fi, toIndex: ti });
      }
      if (!resolvedRanges.length) return res.json({ conflicts: [] });

      const excludedIndexes = new Set<number>();
      let totalShiftCount = 0;
      for (const r of resolvedRanges) {
        for (let i = r.fromIndex; i <= r.toIndex; i++) excludedIndexes.add(i);
        totalShiftCount += r.toIndex - r.fromIndex + 1;
      }

      // Find last remaining session (not excluded)
      const remainingSessions = allSessions.filter(s => !excludedIndexes.has(s.sessionIndex ?? -1));
      if (!remainingSessions.length) return res.json({ conflicts: [] });
      const lastRemaining = remainingSessions[remainingSessions.length - 1];

      // Get weekdays for compensating sessions from class cycleHistory or weekdays column
      const [classRow] = await db
        .select({ weekdays: classes.weekdays, cycleHistory: classes.cycleHistory })
        .from(classes)
        .where(eq(classes.id, classId))
        .limit(1);

      let compWeekdays: number[] = [];
      const history = classRow?.cycleHistory as Array<{ fromSessionIndex: number; weekdays: number[] }> | null;
      if (history && Array.isArray(history) && history.length > 0) {
        const last = [...history].sort((a, b) => b.fromSessionIndex - a.fromSessionIndex)[0];
        if (last.weekdays.length > 0) compWeekdays = last.weekdays;
      }
      if (!compWeekdays.length) compWeekdays = classRow?.weekdays ?? [];
      if (!compWeekdays.length) return res.json({ conflicts: [] });

      // Determine starting date for compensating sessions
      // Same logic as excludeClassSessions: max(lastRemainingDate, lastExcludedDate)
      const lastExcluded = allSessions.filter(s => excludedIndexes.has(s.sessionIndex ?? -1)).pop();
      const lastRemainingDate = new Date(lastRemaining.sessionDate + "T00:00:00");
      const lastExcludedDate = lastExcluded ? new Date(lastExcluded.sessionDate + "T00:00:00") : lastRemainingDate;
      let currentDate = lastRemainingDate > lastExcludedDate ? new Date(lastRemainingDate) : new Date(lastExcludedDate);

      // Project compensating session dates (same loop as excludeClassSessions)
      const previewSessions = [];
      for (let i = 0; i < totalShiftCount; i++) {
        do {
          currentDate.setDate(currentDate.getDate() + 1);
        } while (!compWeekdays.includes(currentDate.getDay()));

        previewSessions.push({
          sessionDate: currentDate.toISOString().split("T")[0],
          shiftTemplateId: lastRemaining.shiftTemplateId,
          roomId: lastRemaining.roomId,
          teacherIds: lastRemaining.teacherIds || [],
        });
      }

      const conflicts = await checkScheduleConflicts(previewSessions, classId);
      res.json({ conflicts });
    } catch (err) {
      console.error("[preview-exclude-conflicts]", err);
      res.json({ conflicts: [] });
    }
  });

  app.post("/api/classes/:id/preview-cycle-conflicts", async (req, res) => {
    try {
      const { checkScheduleConflicts } = await import("../services/conflict-check.service");
      const classId = req.params.id;
      const { fromSessionId, toSessionId, startDate, weekdays, weekdayConfigs } = req.body;

      const [[fromSess], [toSess]] = await Promise.all([
        db.select({ sessionIndex: classSessions.sessionIndex, sessionDate: classSessions.sessionDate })
          .from(classSessions).where(and(
            eq(classSessions.id, fromSessionId),
            eq(classSessions.classId, classId),
          )).limit(1),
        toSessionId
          ? db.select({ sessionIndex: classSessions.sessionIndex })
              .from(classSessions).where(and(
                eq(classSessions.id, toSessionId),
                eq(classSessions.classId, classId),
              )).limit(1)
          : db.select({ sessionIndex: classSessions.sessionIndex })
              .from(classSessions)
              .where(eq(classSessions.classId, classId))
              .orderBy(desc(classSessions.sessionIndex))
              .limit(1),
      ]);
      if (!fromSess || !toSess) return res.json({ conflicts: [] });

      const fi = fromSess.sessionIndex ?? 0;
      const ti = toSess.sessionIndex ?? 9999;

      // Use the explicit weekdays list; fall back to keys of weekdayConfigs
      const weekdaysList: number[] = Array.isArray(weekdays) && weekdays.length > 0
        ? weekdays.map(Number)
        : Object.keys(weekdayConfigs ?? {}).map(Number);

      if (!weekdaysList.length) return res.json({ conflicts: [] });

      // Simulate the EXACT same date-projection logic as the actual updateCycle
      // so we check conflicts against the future dates, not the current DB dates
      const previewSessions: {
        sessionDate: string;
        shiftTemplateId: string;
        roomId: string | null;
        teacherIds: string[];
        teacherTimeAssignments?: Array<{ teacherId: string; startTime: string; endTime: string }>;
      }[] = [];
      const previewStartDate =
        typeof startDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(startDate)
          ? startDate
          : fromSess.sessionDate;
      const cur = new Date(previewStartDate + "T00:00:00");
      const formatDateOnly = (date: Date) => {
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, "0");
        const day = String(date.getDate()).padStart(2, "0");
        return `${year}-${month}-${day}`;
      };

      for (let i = fi; i <= ti; i++) {
        while (!weekdaysList.includes(cur.getDay())) {
          cur.setDate(cur.getDate() + 1);
        }
        const wd = cur.getDay();
        const cfg = weekdayConfigs?.[wd];
        if (cfg?.shiftTemplateId) {
          previewSessions.push({
            sessionDate: formatDateOnly(cur),
            shiftTemplateId: cfg.shiftTemplateId,
            roomId: cfg.roomId || null,
            teacherIds: cfg.teacherIds || [],
            teacherTimeAssignments: Array.isArray(cfg.teacherTimeAssignments)
              ? cfg.teacherTimeAssignments
                  .filter((assignment: any) =>
                    assignment &&
                    typeof assignment.teacherId === "string" &&
                    typeof assignment.startTime === "string" &&
                    typeof assignment.endTime === "string"
                  )
                  .map((assignment: any) => ({
                    teacherId: assignment.teacherId,
                    startTime: assignment.startTime,
                    endTime: assignment.endTime,
                  }))
              : undefined,
          });
        }
        cur.setDate(cur.getDate() + 1);
      }

      const conflicts = await checkScheduleConflicts(previewSessions, classId);
      res.json({ conflicts });
    } catch {
      res.json({ conflicts: [] });
    }
  });

  // Classes - CRUD
  app.post(api.classes.create.path, async (req, res) => {
    try {
      const clsPerms = await getClassPermissions(req);
      if (!clsPerms.canCreate) return res.status(403).json({ message: "Bạn không có quyền tạo lớp học." });
      console.log("Creating class with body:", JSON.stringify(req.body, null, 2));
      const cls = await storage.createClass({
        ...req.body,
        requireTeacherCoverage: req.body.classType !== "free" &&
          Array.isArray(req.body.schedule_config) &&
          req.body.schedule_config.some((day: any) => (day.shifts || []).length > 0),
        // Never trust createdBy from the browser.
        createdBy: (req.user as any)?.id ?? null,
      });

      let conflicts: any[] = [];
      try {
        const { checkScheduleConflicts } = await import("../services/conflict-check.service");
        const generated = await db.select({
          id: classSessions.id,
          sessionDate: classSessions.sessionDate,
          shiftTemplateId: classSessions.shiftTemplateId,
          roomId: classSessions.roomId,
          teacherIds: classSessions.teacherIds,
        }).from(classSessions).where(eq(classSessions.classId, cls.id));
        const { classSessionTeacherAssignments } = await import("@shared/schema");
        const generatedAssignments = generated.length > 0
          ? await db.select({
              classSessionId: classSessionTeacherAssignments.classSessionId,
              teacherId: classSessionTeacherAssignments.teacherId,
              startTime: classSessionTeacherAssignments.startTime,
              endTime: classSessionTeacherAssignments.endTime,
            }).from(classSessionTeacherAssignments)
              .where(inArray(classSessionTeacherAssignments.classSessionId, generated.map((session) => session.id)))
          : [];
        const assignmentsBySession = new Map<string, Array<{ teacherId: string; startTime: string; endTime: string }>>();
        for (const assignment of generatedAssignments) {
          const current = assignmentsBySession.get(assignment.classSessionId) || [];
          current.push({
            teacherId: assignment.teacherId,
            startTime: String(assignment.startTime),
            endTime: String(assignment.endTime),
          });
          assignmentsBySession.set(assignment.classSessionId, current);
        }
        const sessionsWithAssignments = generated.map((session) => ({
          ...session,
          teacherTimeAssignments: assignmentsBySession.get(session.id) || [],
        }));
        console.log(`[ConflictCheck] create: ${generated.length} sessions, sample:`, JSON.stringify(generated.slice(0, 2)));
        conflicts = await checkScheduleConflicts(sessionsWithAssignments, cls.id);
        console.log(`[ConflictCheck] create: ${conflicts.length} conflicts found`);
      } catch (ce) {
        console.error("[ConflictCheck] create:", ce);
      }

      res.status(201).json({ ...cls, conflicts });

      const scheduleConfig = req.body.schedule_config || [];
      const teachersConfig = req.body.teachers_config || [];
      if (teachersConfig.length > 0) {
        sendTeacherAssignedNotification(
          { id: cls.id, name: cls.name },
          scheduleConfig,
          teachersConfig
        ).catch(err => console.error("[TeacherAssignNotify] error:", err));
      }

      // Activity log
      getClassForLog(cls.id).then(async (clsData) => {
        if (!clsData) return;
        const userId = (req.user as any)?.id ?? null;
        const userLocId = await getUserLocationId(req);
        const newContent = buildClassSummary(clsData);
        createActivityLog({
          userId,
          locationId: userLocId ?? clsData.locationId,
          classId: cls.id,
          action: "Thêm mới lớp",
          oldContent: null,
          newContent,
        }).catch(() => {});
      }).catch(() => {});
    } catch (err: any) {
      console.error("Create class error details:", err);
      if (err.message && err.message.includes("classes_class_code_key")) {
        return res.status(400).json({ message: "Mã lớp này đã tồn tại. Vui lòng chọn mã lớp khác." });
      }
      res.status(400).json({
        message: err.message || "Không thể tạo lớp học",
        details: err.stack
      });
    }
  });

  app.patch(api.classes.update.path, async (req, res) => {
    try {
      const classId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      const oldCls = await getClassForLog(classId);
      const isOnlineLinkOnlyUpdate =
        Object.keys(req.body ?? {}).length === 1 && "onlineLink" in (req.body ?? {});
      const isCriteriaOnlyUpdate =
        Object.keys(req.body ?? {}).length === 1 && "evaluationCriteriaIds" in (req.body ?? {});
      if (isOnlineLinkOnlyUpdate) {
        const oldLink = oldCls?.onlineLink ?? null;
        const newLink = typeof req.body.onlineLink === "string"
          ? req.body.onlineLink.trim() || null
          : req.body.onlineLink ?? null;
        const action = oldLink && !newLink
          ? "canDelete"
          : oldLink
            ? "canEdit"
            : "canCreate";
        if (!(await assertScheduleMutationPermission(req, res, action, [], classId))) return;
      } else if (isCriteriaOnlyUpdate) {
        const oldCriteriaIds = oldCls?.evaluationCriteriaIds ?? [];
        const newCriteriaIds = Array.isArray(req.body.evaluationCriteriaIds)
          ? req.body.evaluationCriteriaIds
          : [];
        const action = oldCriteriaIds.length > 0 && newCriteriaIds.length === 0
          ? "canDelete"
          : oldCriteriaIds.length > 0
            ? "canEdit"
            : "canCreate";
        if (!(await assertScheduleMutationPermission(req, res, action, [], classId))) return;
      } else {
        const clsPerms = await getClassPermissions(req);
        if (!clsPerms.canEdit) {
          return res.status(403).json({ message: "Bạn không có quyền chỉnh sửa lớp học." });
        }
      }
      const isScheduleRegeneration = req.body?.regenerateSessions === true;
      const hasScheduleDateChange =
        isScheduleRegeneration
        || Object.prototype.hasOwnProperty.call(req.body ?? {}, "startDate")
        || Object.prototype.hasOwnProperty.call(req.body ?? {}, "schedule_config");
      if (hasScheduleDateChange) {
        if (!(await assertNoPastScheduleDates(req, res, [req.body?.startDate]))) return;
        if (isScheduleRegeneration) {
          const existingSessionDates = await db.select({ sessionDate: classSessions.sessionDate })
            .from(classSessions)
            .where(eq(classSessions.classId, classId));
          if (!(await assertNoPastScheduleDates(
            req,
            res,
            existingSessionDates.map((session) => session.sessionDate),
          ))) return;
        }
      }
      const [storedClass] = await db.select({ classType: classes.classType })
        .from(classes).where(eq(classes.id, classId)).limit(1);
      const updateData = {
        ...req.body,
        ...(req.body.regenerateSessions === true && storedClass?.classType !== "free"
          ? { requireTeacherCoverage: true }
          : {}),
      };
      const cls = await storage.updateClass(classId, updateData);
      res.json(cls);

      const userId = (req.user as any)?.id ?? null;

      // Detect online link update → dedicated log entry
      if ("onlineLink" in req.body && Object.keys(req.body).length === 1) {
        const oldLink = oldCls?.onlineLink ?? null;
        const newLink = req.body.onlineLink ?? null;
        getUserLocationId(req).then(async (userLocId) => {
          createActivityLog({
            userId,
            locationId: userLocId ?? oldCls?.locationId ?? null,
            classId,
            action: "Gán link online",
            oldContent: oldLink,
            newContent: JSON.stringify({
              link: newLink,
              className: oldCls?.name ?? "",
              classCode: oldCls?.classCode ?? "",
            }),
          }).catch(() => {});
        }).catch(() => {});
        return;
      }

      // General class edit log (fire-and-forget)
      if (oldCls) {
        getUserLocationId(req).then(async (userLocId) => {
          const diff = await buildClassEditDiff(oldCls, req.body);
          if (!diff) return;
          createActivityLog({
            userId,
            locationId: userLocId ?? oldCls.locationId,
            classId,
            action: "Chỉnh sửa lớp",
            oldContent: diff.oldContent,
            newContent: diff.newContent,
          }).catch(() => {});
        }).catch(() => {});
      }
    } catch (err: any) {
      res.status(400).json({ message: err.message || "Không thể cập nhật lớp học" });
    }
  });

  app.post("/api/classes/check-invoices", async (req, res) => {
    try {
      const { ids } = req.body as { ids: string[] };
      if (!Array.isArray(ids) || ids.length === 0) return res.json({ count: 0 });
      const count = await storage.countClassInvoices(ids);
      res.json({ count });
    } catch (err: any) {
      res.status(400).json({ message: err.message || "Không thể kiểm tra hoá đơn" });
    }
  });

  app.delete(api.classes.bulkDelete.path, async (req, res) => {
    try {
      const clsPerms = await getClassPermissions(req);
      if (!clsPerms.canDelete) return res.status(403).json({ message: "Bạn không có quyền xóa lớp học." });
      const { ids } = req.body as { ids: string[] };
      if (!Array.isArray(ids) || ids.length === 0) return res.status(400).json({ message: "Danh sách id không hợp lệ" });

      // Fetch class info before deleting for logs
      const clsDataList = await Promise.all(ids.map(id => getClassForLog(id)));
      const userId = (req.user as any)?.id ?? null;
      const userLocId = await getUserLocationId(req);

      await storage.deleteClasses(ids);
      res.status(204).send();

      // Activity logs (fire-and-forget)
      for (const clsData of clsDataList) {
        if (!clsData) continue;
        const oldContent = `Lớp ${clsData.name} (${clsData.classCode}) thuộc cơ sở ${clsData.locationName}`;
        const newContent = `Lớp ${clsData.name} (${clsData.classCode}) thuộc cơ sở ${clsData.locationName} vừa được xoá ra khỏi hệ thống`;
        createActivityLog({
          userId,
          locationId: userLocId ?? clsData.locationId,
          classId: null,
          action: "Xoá lớp",
          oldContent,
          newContent,
        }).catch(() => {});
      }
    } catch (err: any) {
      res.status(400).json({ message: err.message || "Không thể xóa lớp học" });
    }
  });

  app.delete(api.classes.delete.path, async (req, res) => {
    try {
      const clsPerms = await getClassPermissions(req);
      if (!clsPerms.canDelete) return res.status(403).json({ message: "Bạn không có quyền xóa lớp học." });
      const classId = req.params.id;
      const clsData = await getClassForLog(classId);
      const userId = (req.user as any)?.id ?? null;
      const userLocId = await getUserLocationId(req);

      await storage.deleteClass(classId);
      res.status(204).send();

      // Activity log (fire-and-forget)
      if (clsData) {
        const oldContent = `Lớp ${clsData.name} (${clsData.classCode}) thuộc cơ sở ${clsData.locationName}`;
        const newContent = `Lớp ${clsData.name} (${clsData.classCode}) thuộc cơ sở ${clsData.locationName} vừa được xoá ra khỏi hệ thống`;
        createActivityLog({
          userId,
          locationId: userLocId ?? clsData.locationId,
          classId: null,
          action: "Xoá lớp",
          oldContent,
          newContent,
        }).catch(() => {});
      }
    } catch (err: any) {
      res.status(400).json({ message: err.message || "Không thể xóa lớp học" });
    }
  });

  // Students ending soon - must be BEFORE /api/student-classes to avoid route conflict
  app.get(api.studentClasses.endingSoon.path, async (req, res) => {
    try {
      const {
        page = "1", pageSize = "20", search = "",
        classes: classesParam, maxRemaining, dateFrom = "", dateTo = "", statusFilter = "",
        studentIds: studentIdsParam,
      } = req.query as Record<string, string | string[]>;

      const pageNum = Math.max(1, parseInt(String(page)));
      const pageSizeNum = Math.min(50, Math.max(20, parseInt(String(pageSize))));
      const offsetNum = (pageNum - 1) * pageSizeNum;
      const selectedClasses = classesParam
        ? (Array.isArray(classesParam) ? classesParam : [classesParam]) as string[]
        : [] as string[];
      const filterStudentIds = studentIdsParam
        ? String(studentIdsParam).split(",").map((s) => s.trim()).filter(Boolean)
        : [] as string[];

      const allowedLocationIds = req.allowedLocationIds;
      const isSuperAdmin = req.isSuperAdmin;

      if (!isSuperAdmin && allowedLocationIds && allowedLocationIds.length === 0) {
        return res.json({ data: [], total: 0, page: pageNum, pageSize: pageSizeNum, availableClasses: [] });
      }

      const today = new Date().toISOString().split("T")[0];

      let locationClause = sql`1=1`;
      if (!isSuperAdmin && allowedLocationIds && allowedLocationIds.length > 0) {
        locationClause = sql`EXISTS (
          SELECT 1 FROM student_locations sl
          WHERE sl.student_id = sc.student_id
            AND sl.location_id = ANY(ARRAY[${sql.raw(allowedLocationIds.map(id => `'${id}'`).join(','))}]::uuid[])
        )`;
      }

      const searchStr = String(search);
      let searchCond = sql``;
      if (searchStr) {
        const like = `%${searchStr}%`;
        searchCond = sql`AND (b.student_code ILIKE ${like} OR b.student_name ILIKE ${like})`;
      }
      let classCond = sql``;
      if (selectedClasses.length > 0) {
        classCond = sql`AND b.class_code = ANY(ARRAY[${sql.join(selectedClasses.map((c) => sql`${c}`), sql`, `)}])`;
      }
      let maxRemainingCond = sql``;
      if (maxRemaining) {
        maxRemainingCond = sql`AND b.remaining_sessions <= ${parseInt(String(maxRemaining))}`;
      }
      let dateFromCond = sql``;
      if (dateFrom) dateFromCond = sql`AND b.end_date >= ${String(dateFrom)}::date`;
      let dateToCond = sql``;
      if (dateTo) dateToCond = sql`AND b.end_date <= ${String(dateTo)}::date`;
      let statusCond = sql``;
      if (statusFilter === "ending-soon") {
        statusCond = sql`AND b.end_date >= ${today}::date AND b.remaining_sessions < 5`;
      } else if (statusFilter === "active") {
        statusCond = sql`AND b.end_date >= ${today}::date AND b.remaining_sessions >= 5`;
      } else if (statusFilter === "ended") {
        statusCond = sql`AND b.end_date < ${today}::date`;
      }

      let studentIdsCond = sql``;
      if (filterStudentIds.length > 0) {
        studentIdsCond = sql`AND b.student_id = ANY(ARRAY[${sql.join(filterStudentIds.map((id) => sql`${id}::uuid`), sql`, `)}])`;
      }
      const result = await db.execute(sql`
        WITH base AS (
          SELECT
            sc.id,
            sc.student_id,
            sc.class_id,
            sc.status,
            sc.start_date,
            (SELECT MAX(cs_act.session_date)
             FROM student_sessions ss_act
             INNER JOIN class_sessions cs_act ON ss_act.class_session_id = cs_act.id
             WHERE (ss_act.student_class_id = sc.id
                OR (ss_act.student_class_id IS NULL AND ss_act.student_id = sc.student_id AND ss_act.class_id = sc.class_id))
               AND cs_act.status != 'cancelled'
            ) AS end_date,
            sc.student_status,
            sc.total_sessions,
            sc.attended_sessions,
            (
              SELECT COUNT(*)::int
              FROM student_sessions ss
              INNER JOIN class_sessions cs ON ss.class_session_id = cs.id
              WHERE (ss.student_class_id = sc.id
                OR (ss.student_class_id IS NULL AND ss.student_id = sc.student_id AND ss.class_id = sc.class_id))
                AND cs.session_date >= ${today}::date
                AND cs.status != 'cancelled'
            ) AS remaining_sessions,
            s.code AS student_code,
            s.full_name AS student_name,
            s.phone AS student_phone,
            s.email AS student_email,
            s.account_status,
            c.class_code,
            c.name AS class_name
          FROM student_classes sc
          INNER JOIN students s ON sc.student_id = s.id
          INNER JOIN classes c ON sc.class_id = c.id
          WHERE sc.status = 'active'
            AND ${locationClause}
            AND EXISTS (
              SELECT 1
              FROM student_sessions ss_scheduled
              INNER JOIN class_sessions cs_scheduled ON ss_scheduled.class_session_id = cs_scheduled.id
              WHERE (ss_scheduled.student_class_id = sc.id
                OR (ss_scheduled.student_class_id IS NULL AND ss_scheduled.student_id = sc.student_id AND ss_scheduled.class_id = sc.class_id))
                AND cs_scheduled.status != 'cancelled'
            )
            AND (
              SELECT COUNT(*)::int
              FROM student_sessions ss
              INNER JOIN class_sessions cs ON ss.class_session_id = cs.id
              WHERE (ss.student_class_id = sc.id
                OR (ss.student_class_id IS NULL AND ss.student_id = sc.student_id AND ss.class_id = sc.class_id))
                AND cs.session_date >= ${today}::date
                AND cs.status != 'cancelled'
            ) <= 10
        )
        SELECT
          b.id,
          b.student_id AS "studentId",
          b.class_id AS "classId",
          b.status,
          b.start_date AS "startDate",
          b.end_date AS "endDate",
          b.student_status AS "studentStatus",
          b.total_sessions AS "totalSessions",
          b.attended_sessions AS "attendedSessions",
          b.remaining_sessions AS "remainingSessions",
          b.student_code AS "studentCode",
          b.student_name AS "studentName",
          b.student_phone AS "studentPhone",
          b.student_email AS "studentEmail",
          b.account_status AS "accountStatus",
          b.class_code AS "classCode",
          b.class_name AS "className",
          CASE WHEN b.end_date < ${today}::date THEN 2 WHEN b.remaining_sessions < 5 THEN 0 ELSE 1 END AS status_priority,
          CASE WHEN b.account_status = 'Không hoạt động' THEN 1 ELSE 0 END AS account_rank,
          COUNT(*) OVER() AS total_count
        FROM base b
        WHERE 1=1
          ${searchCond}
          ${classCond}
          ${maxRemainingCond}
          ${dateFromCond}
          ${dateToCond}
          ${statusCond}
          ${studentIdsCond}
        ORDER BY account_rank ASC, status_priority ASC, b.remaining_sessions ASC, b.end_date ASC
        LIMIT ${pageSizeNum} OFFSET ${offsetNum}
      `);

      const classesResult = await db.execute(sql`
        SELECT DISTINCT c.class_code, c.name AS class_name
        FROM student_classes sc
        INNER JOIN classes c ON sc.class_id = c.id
        WHERE sc.status = 'active'
          AND ${locationClause}
          AND EXISTS (
            SELECT 1
            FROM student_sessions ss_scheduled
            INNER JOIN class_sessions cs_scheduled ON ss_scheduled.class_session_id = cs_scheduled.id
            WHERE (ss_scheduled.student_class_id = sc.id
              OR (ss_scheduled.student_class_id IS NULL AND ss_scheduled.student_id = sc.student_id AND ss_scheduled.class_id = sc.class_id))
              AND cs_scheduled.status != 'cancelled'
          )
          AND (
            SELECT COUNT(*)::int
            FROM student_sessions ss
            INNER JOIN class_sessions cs ON ss.class_session_id = cs.id
            WHERE (ss.student_class_id = sc.id
              OR (ss.student_class_id IS NULL AND ss.student_id = sc.student_id AND ss.class_id = sc.class_id))
              AND cs.session_date >= ${today}::date
              AND cs.status != 'cancelled'
          ) <= 10
        ORDER BY c.class_code
      `);

      const rows = result.rows as any[];
      const total = rows.length > 0 ? parseInt(rows[0].total_count) : 0;
      const data = rows.map(({ status_priority, account_rank, total_count, ...rest }) => rest);
      const availableClasses = (classesResult.rows as any[]).map((r) => ({
        code: r.class_code,
        label: r.class_name || r.class_code,
      }));

      res.json({ data, total, page: pageNum, pageSize: pageSizeNum, availableClasses });
    } catch (err: any) {
      console.error("Students ending soon error:", err);
      res.status(400).json({ message: err.message || "Lỗi khi tải dữ liệu" });
    }
  });

  // Student Classes - learning overview (server-side paginated)
  app.get(api.studentClasses.studentClassList.path, async (req, res) => {
    try {
      const allowedLocationIds = req.allowedLocationIds;
      const isSuperAdmin = req.isSuperAdmin;

      if (!isSuperAdmin && allowedLocationIds && allowedLocationIds.length === 0) {
        return res.json({ data: [], total: 0, page: 1, pageSize: 20, availableClasses: [] });
      }

      const page = Math.max(1, parseInt(String(req.query.page || "1")));
      const pageSize = Math.min(50, Math.max(20, parseInt(String(req.query.pageSize || "20"))));
      const offset = (page - 1) * pageSize;
      const search = String(req.query.search || "").trim();
      const maxRemainingRaw = req.query.maxRemaining ? parseInt(String(req.query.maxRemaining)) : null;
      const startFrom = req.query.startFrom ? String(req.query.startFrom) : null;
      const startTo = req.query.startTo ? String(req.query.startTo) : null;
      const endFrom = req.query.endFrom ? String(req.query.endFrom) : null;
      const endTo = req.query.endTo ? String(req.query.endTo) : null;
      const selectedClasses: string[] = req.query.selectedClasses
        ? (Array.isArray(req.query.selectedClasses) ? req.query.selectedClasses : [req.query.selectedClasses]) as string[]
        : [];
      const selectedStatuses: string[] = req.query.selectedStatuses
        ? (Array.isArray(req.query.selectedStatuses) ? req.query.selectedStatuses : [req.query.selectedStatuses]) as string[]
        : [];

      let locationCond = sql`1=1`;
      if (!isSuperAdmin && allowedLocationIds && allowedLocationIds.length > 0) {
        locationCond = sql`EXISTS (SELECT 1 FROM student_locations sl WHERE sl.student_id = s.id AND sl.location_id = ANY(ARRAY[${sql.raw(allowedLocationIds.map(id => `'${id}'`).join(','))}]::uuid[]))`;
      }

      let searchCond = sql``;
      if (search) {
        const like = `%${search}%`;
        searchCond = sql`AND (s.code ILIKE ${like} OR s.full_name ILIKE ${like})`;
      }

      let classCond = sql``;
      if (selectedClasses.length > 0) {
        classCond = sql`AND COALESCE(c.class_code, c.name) = ANY(ARRAY[${sql.join(selectedClasses.map((cls) => sql`${cls}`), sql`, `)}])`;
      }

      let remainingCond = sql``;
      if (maxRemainingRaw !== null && !isNaN(maxRemainingRaw)) {
        remainingCond = sql`AND sc.remaining_sessions <= ${maxRemainingRaw}`;
      }

      let startFromCond = sql``;
      if (startFrom) startFromCond = sql`AND sc.start_date >= ${startFrom}::date`;
      let startToCond = sql``;
      if (startTo) startToCond = sql`AND sc.start_date <= ${startTo}::date`;
      let endFromCond = sql``;
      if (endFrom) endFromCond = sql`AND sc.end_date >= ${endFrom}::date`;
      let endToCond = sql``;
      if (endTo) endToCond = sql`AND sc.end_date <= ${endTo}::date`;

      let statusCond = sql``;
      if (selectedStatuses.length > 0) {
        const parts: any[] = [];
        if (selectedStatuses.includes("waiting")) parts.push(sql`(sc.start_date IS NULL AND sc.end_date IS NULL)`);
        if (selectedStatuses.includes("upcoming")) parts.push(sql`(sc.start_date IS NOT NULL AND sc.start_date > CURRENT_DATE)`);
        if (selectedStatuses.includes("ended")) parts.push(sql`(sc.end_date IS NOT NULL AND sc.end_date < CURRENT_DATE)`);
        if (selectedStatuses.includes("active")) parts.push(sql`(NOT (sc.start_date IS NULL AND sc.end_date IS NULL) AND NOT (sc.start_date IS NOT NULL AND sc.start_date > CURRENT_DATE) AND NOT (sc.end_date IS NOT NULL AND sc.end_date < CURRENT_DATE))`);
        if (parts.length > 0) statusCond = sql`AND (${sql.join(parts, sql` OR `)})`;
      }

      const upperBound = offset + pageSize;

      const result = await db.execute(sql`
        WITH base AS (
          SELECT
            sc.id,
            sc.student_id,
            sc.class_id,
            sc.status,
            sc.start_date,
            sc.end_date,
            sc.student_status,
            (
              SELECT COUNT(*)::int
              FROM student_sessions ss_total
              WHERE ss_total.student_id = sc.student_id
                AND ss_total.class_id = sc.class_id
            ) AS total_sessions,
            sc.attended_sessions,
            sc.remaining_sessions,
            s.code AS student_code,
            s.full_name AS student_name,
            s.phone AS student_phone,
            s.email AS student_email,
            s.account_status,
            COALESCE(c.class_code, c.name) AS class_code_display,
            c.name AS class_name
          FROM student_classes sc
          INNER JOIN students s ON sc.student_id = s.id
          INNER JOIN classes c ON sc.class_id = c.id
          WHERE ${locationCond}
            ${searchCond}
            ${classCond}
            ${remainingCond}
            ${startFromCond}
            ${startToCond}
            ${endFromCond}
            ${endToCond}
            ${statusCond}
        ),
        distinct_students AS (
          SELECT DISTINCT student_id, student_code, student_name, account_status
          FROM base
        ),
        paginated_students AS (
          SELECT *,
            COUNT(*) OVER() AS total_count,
            ROW_NUMBER() OVER(ORDER BY CASE WHEN account_status = 'Không hoạt động' THEN 1 ELSE 0 END, student_code) AS row_num
          FROM distinct_students
        ),
        selected AS (
          SELECT * FROM paginated_students
          WHERE row_num > ${offset} AND row_num <= ${upperBound}
        )
        SELECT
          sel.student_id, sel.student_code, sel.student_name, sel.account_status,
          sel.total_count, sel.row_num,
          b.id AS sc_id, b.class_id, b.status, b.start_date, b.end_date, b.student_status,
          b.total_sessions, b.attended_sessions, b.remaining_sessions,
          b.student_phone, b.student_email, b.class_code_display, b.class_name
        FROM selected sel
        JOIN base b ON b.student_id = sel.student_id
        ORDER BY sel.row_num, b.class_code_display
      `);

      const rows = result.rows as any[];
      const total = rows.length > 0 ? parseInt(rows[0].total_count) : 0;

      // Match the fee-package tab's package-level schedule numbers to each
      // student/class row. Invoice totals are aggregated separately from
      // invoice items so an invoice with multiple packages is not counted
      // more than once.
      const selectedStudentIds = [...new Set(rows.map((row) => String(row.student_id)))];
      const selectedClassIds = [...new Set(rows.map((row) => String(row.class_id)))];
      const packagesByClass = new Map<string, any[]>();
      const invoiceSummaryByClass = new Map<string, any>();
      const statusPriority: Record<string, number> = { debt: 4, unpaid: 3, partial: 2, paid: 1 };

      if (selectedStudentIds.length > 0 && selectedClassIds.length > 0) {
        const [invoicePackageResult, scheduledPackageResult, classInvoiceResult] = await Promise.all([
          db.execute(sql`
            SELECT
              i.student_id AS "studentId",
              i.class_id AS "classId",
              ii.package_id AS "packageId",
              ii.package_name AS "packageName",
              SUM(ii.quantity)::int AS "registeredSessions",
              SUM(
                CASE
                  WHEN COALESCE(i.grand_total, 0) > 0
                    AND (
                      SELECT COALESCE(SUM(ii2.subtotal), 0)
                      FROM invoice_items ii2
                      WHERE ii2.invoice_id = i.id
                    ) > 0
                    THEN COALESCE(ii.subtotal, 0) * COALESCE(i.grand_total, 0) / (
                      SELECT COALESCE(SUM(ii2.subtotal), 0)
                      FROM invoice_items ii2
                      WHERE ii2.invoice_id = i.id
                    )
                  ELSE COALESCE(ii.subtotal, 0)
                END
              )::numeric AS "invoiceTotal",
              SUM(
                CASE
                  WHEN COALESCE(i.grand_total, 0) > 0
                    AND (
                      SELECT COALESCE(SUM(ii2.subtotal), 0)
                      FROM invoice_items ii2
                      WHERE ii2.invoice_id = i.id
                    ) > 0
                    THEN COALESCE(ii.subtotal, 0) * COALESCE(i.paid_amount, 0) / (
                      SELECT COALESCE(SUM(ii2.subtotal), 0)
                      FROM invoice_items ii2
                      WHERE ii2.invoice_id = i.id
                    )
                  ELSE 0
                END
              )::numeric AS "paidAmount",
              COUNT(DISTINCT i.id)::int AS "invoiceCount",
              ARRAY_AGG(DISTINCT i.code ORDER BY i.code) FILTER (WHERE i.code IS NOT NULL) AS "invoiceCodes"
            FROM invoices i
            INNER JOIN invoice_items ii ON ii.invoice_id = i.id
            WHERE i.status <> 'cancelled'
              AND ii.package_id IS NOT NULL
              AND i.student_id = ANY(ARRAY[
                ${sql.join(selectedStudentIds.map((id) => sql`${id}::uuid`), sql`, `)}
              ])
              AND i.class_id = ANY(ARRAY[
                ${sql.join(selectedClassIds.map((id) => sql`${id}::uuid`), sql`, `)}
              ])
            GROUP BY i.student_id, i.class_id, ii.package_id, ii.package_name
          `),
          db.execute(sql`
            SELECT
              ss.student_id AS "studentId",
              ss.class_id AS "classId",
              ss.package_id AS "packageId",
              MAX(cfp.name) AS "packageName",
              COUNT(*)::int AS "scheduledSessions"
            FROM student_sessions ss
            LEFT JOIN course_fee_packages cfp ON cfp.id = ss.package_id
            WHERE ss.package_id IS NOT NULL
              AND ss.student_id = ANY(ARRAY[
                ${sql.join(selectedStudentIds.map((id) => sql`${id}::uuid`), sql`, `)}
              ])
              AND ss.class_id = ANY(ARRAY[
                ${sql.join(selectedClassIds.map((id) => sql`${id}::uuid`), sql`, `)}
              ])
            GROUP BY ss.student_id, ss.class_id, ss.package_id
          `),
          db.execute(sql`
            SELECT
              i.student_id AS "studentId",
              i.class_id AS "classId",
              COALESCE(SUM(i.grand_total), 0)::numeric AS "grandTotal",
              COALESCE(SUM(i.paid_amount), 0)::numeric AS "paidAmount",
              COALESCE(SUM(i.remaining_amount), 0)::numeric AS "remainingAmount",
              COUNT(*)::int AS "count",
              ARRAY_AGG(DISTINCT i.status) AS "statuses",
              ARRAY_AGG(DISTINCT i.code ORDER BY i.code) FILTER (WHERE i.code IS NOT NULL) AS "invoiceCodes"
            FROM invoices i
            WHERE i.status <> 'cancelled'
              AND i.student_id = ANY(ARRAY[
                ${sql.join(selectedStudentIds.map((id) => sql`${id}::uuid`), sql`, `)}
              ])
              AND i.class_id = ANY(ARRAY[
                ${sql.join(selectedClassIds.map((id) => sql`${id}::uuid`), sql`, `)}
              ])
            GROUP BY i.student_id, i.class_id
          `),
        ]);

        const scheduledByPackage = new Map<string, number>();
        const scheduledPackageNames = new Map<string, string>();
        for (const row of scheduledPackageResult.rows as any[]) {
          const key = `${row.studentId}|${row.classId}|${row.packageId}`;
          scheduledByPackage.set(key, Number(row.scheduledSessions || 0));
          if (row.packageName) scheduledPackageNames.set(key, String(row.packageName));
        }

        for (const row of classInvoiceResult.rows as any[]) {
          const statuses = Array.isArray(row.statuses) ? row.statuses : [];
          const status = [...statuses].sort(
            (a, b) => (statusPriority[b] ?? 0) - (statusPriority[a] ?? 0),
          )[0] ?? "unpaid";
          invoiceSummaryByClass.set(`${row.studentId}|${row.classId}`, {
            grandTotal: Number(row.grandTotal || 0),
            paidAmount: Number(row.paidAmount || 0),
            remainingAmount: Number(row.remainingAmount || 0),
            count: Number(row.count || 0),
            status,
            invoiceCodes: Array.isArray(row.invoiceCodes)
              ? row.invoiceCodes.filter((code: unknown): code is string => typeof code === "string" && code.length > 0)
              : [],
          });
        }

        for (const row of invoicePackageResult.rows as any[]) {
          const registeredSessions = Number(row.registeredSessions || 0);
          const invoiceTotal = Number(row.invoiceTotal || 0);
          const paidAmount = Number(row.paidAmount || 0);
          const scheduledSessions = scheduledByPackage.get(
            `${row.studentId}|${row.classId}|${row.packageId}`,
          ) ?? 0;
          const packageData = {
            packageId: row.packageId,
            name: row.packageName,
            registeredSessions,
            invoiceTotal,
            paidAmount,
            paymentRate: invoiceTotal > 0 ? paidAmount / invoiceTotal : 0,
            invoiceCount: Number(row.invoiceCount || 0),
            invoiceCodes: Array.isArray(row.invoiceCodes)
              ? row.invoiceCodes.filter((code: unknown): code is string => typeof code === "string" && code.length > 0)
              : [],
            scheduledSessions,
            remainingUnscheduled: registeredSessions - scheduledSessions,
            scheduleRate: registeredSessions > 0 ? scheduledSessions / registeredSessions : 0,
          };
          const key = `${row.studentId}|${row.classId}`;
          packagesByClass.set(key, [...(packagesByClass.get(key) ?? []), packageData]);
        }

        // A package can be assigned directly to a student's class sessions
        // before (or without) an invoice item being created. Keep those
        // schedule-only packages visible and merge them with invoice packages
        // when they share the same package ID.
        for (const row of scheduledPackageResult.rows as any[]) {
          const classKey = `${row.studentId}|${row.classId}`;
          const existingPackages = packagesByClass.get(classKey) ?? [];
          if (existingPackages.some((pkg) => pkg.packageId === row.packageId)) continue;

          const scheduleKey = `${classKey}|${row.packageId}`;
          const scheduledSessions = scheduledByPackage.get(scheduleKey) ?? 0;
          packagesByClass.set(classKey, [
            ...existingPackages,
            {
              packageId: row.packageId,
              name: scheduledPackageNames.get(scheduleKey) ?? String(row.packageName || ""),
              registeredSessions: null,
              invoiceTotal: 0,
              paidAmount: 0,
              paymentRate: 0,
              invoiceCount: 0,
              invoiceCodes: [],
              scheduledSessions,
              remainingUnscheduled: null,
              scheduleRate: null,
            },
          ]);
        }
      }

      const studentMap = new Map<string, any>();
      for (const row of rows) {
        if (!studentMap.has(row.student_id)) {
          studentMap.set(row.student_id, {
            studentId: row.student_id,
            studentCode: row.student_code,
            studentName: row.student_name,
            accountStatus: row.account_status,
            rowNum: parseInt(row.row_num),
            classes: [],
          });
        }
        studentMap.get(row.student_id)!.classes.push({
          id: row.sc_id,
          studentId: row.student_id,
          classId: row.class_id,
          status: row.status,
          startDate: row.start_date,
          endDate: row.end_date,
          studentStatus: row.student_status,
          totalSessions: row.total_sessions,
          attendedSessions: row.attended_sessions,
          remainingSessions: row.remaining_sessions,
          studentCode: row.student_code,
          studentName: row.student_name,
          studentPhone: row.student_phone,
          studentEmail: row.student_email,
          accountStatus: row.account_status,
          classCode: row.class_code_display,
          className: row.class_name,
          tuitionPackages: packagesByClass.get(`${row.student_id}|${row.class_id}`) ?? [],
            invoiceSummary: invoiceSummaryByClass.get(`${row.student_id}|${row.class_id}`) ?? null,
        });
      }

      const data = Array.from(studentMap.values())
        .sort((a, b) => a.rowNum - b.rowNum)
        .map(({ rowNum, ...rest }) => rest);

      const availableClassesRes = await db.execute(sql`
        SELECT DISTINCT COALESCE(c.class_code, c.name) AS code, COALESCE(c.name, c.class_code) AS label
        FROM student_classes sc
        INNER JOIN classes c ON sc.class_id = c.id
        ORDER BY COALESCE(c.class_code, c.name)
      `);
      const availableClasses = (availableClassesRes.rows as any[]).map((r: any) => ({ code: r.code, label: r.label }));

      res.json({ data, total, page, pageSize, availableClasses });
    } catch (err: any) {
      console.error("Student classes error:", err);
      res.status(400).json({ message: err.message || "Lỗi khi tải dữ liệu" });
    }
  });

  // Remove students from sessions
  app.post(api.students.removeFromSessions.path, async (req, res) => {
    try {
      const requestedStudentClassIds = [
        req.body?.studentClassId,
        ...Object.values(req.body?.studentClassIds ?? {}),
      ].filter((id): id is string => typeof id === "string" && !!id);
      const targetIds = [...new Set(requestedStudentClassIds)];
      const targetRows = targetIds.length > 0 ? await db.select({
        id: studentClasses.id,
        classId: studentClasses.classId,
      }).from(studentClasses).where(inArray(studentClasses.id, targetIds)) : [];
      const classIds = [...new Set(targetRows.map((row) => row.classId))];
      if (classIds.length === 0 && !(await assertScheduleMutationPermission(req, res, "canDelete"))) return;
      for (const classId of classIds) {
        if (!(await assertScheduleMutationPermission(req, res, "canDelete", [], classId))) return;
      }
      const result = await storage.removeStudentFromSessions(req.body);
      res.json({
        success: true,
        hasAttendedSessions: result.hasAttendedSessions,
        orphanedStudents: result.orphanedStudents,
      });
    } catch (err: any) {
      res.status(400).json({ message: err.message || "Không thể kiểm tra buổi học" });
    }
  });

  app.post(api.students.removeFromSessionsConfirm.path, async (req, res) => {
    try {
      const {
        studentIds,
        studentClassId: requestedStudentClassId,
        studentClassIds,
        fromSessionOrder,
        toSessionOrder,
        deleteOnlyUnattended,
        orphanAction,
      } = req.body;
      const resolvedStudentClassIds: Record<string, string> =
        studentClassIds && typeof studentClassIds === "object" ? studentClassIds : {};
      const studentClassId =
        requestedStudentClassId || resolvedStudentClassIds[studentIds?.[0]];
      const targetStudentClassIds = [...new Set([
        studentClassId,
        ...Object.values(resolvedStudentClassIds),
      ].filter((id): id is string => typeof id === "string" && !!id))];
      const targetRows = targetStudentClassIds.length > 0 ? await db.select({
        id: studentClasses.id,
        classId: studentClasses.classId,
      }).from(studentClasses).where(inArray(studentClasses.id, targetStudentClassIds)) : [];
      const targetClassIds = [...new Set(targetRows.map((row) => row.classId))];
      if (targetClassIds.length === 0 && !(await assertScheduleMutationPermission(req, res, "canDelete"))) return;
      for (const classId of targetClassIds) {
        if (!(await assertScheduleMutationPermission(req, res, "canDelete", [], classId))) return;
      }

      // --- Pre-fetch before removal for notification ---
      let notificationClosure: (() => Promise<void>) | null = null;
      try {
        const [sc] = await db.select({ classId: studentClasses.classId })
          .from(studentClasses).where(eq(studentClasses.id, studentClassId)).limit(1);

        if (sc) {
          const classId = sc.classId;

          const [classInfo] = await db.select({
            name: classes.name,
            classCode: classes.classCode,
            managerIds: classes.managerIds,
            teacherIds: classes.teacherIds,
          }).from(classes).where(eq(classes.id, classId)).limit(1);

          // Look up from/to class sessions directly by sessionIndex
          const [fromCS] = await db.select({
            sessionIndex: classSessions.sessionIndex,
            sessionDate: classSessions.sessionDate,
            weekday: classSessions.weekday,
          }).from(classSessions)
            .where(and(
              eq(classSessions.classId, classId),
              eq(classSessions.sessionIndex, fromSessionOrder),
            )).limit(1);

          const [toCS] = await db.select({
            sessionIndex: classSessions.sessionIndex,
            sessionDate: classSessions.sessionDate,
            weekday: classSessions.weekday,
          }).from(classSessions)
            .where(and(
              eq(classSessions.classId, classId),
              eq(classSessions.sessionIndex, toSessionOrder),
            )).limit(1);

          // Resolve students info
          const studentRows = await db.select({ id: students.id, userId: students.userId, fullName: students.fullName, code: students.code })
            .from(students).where(inArray(students.id, studentIds));

          const staffIds = [
            ...(classInfo?.managerIds ?? []),
            ...(classInfo?.teacherIds ?? []),
          ].filter(Boolean);

          const staffUserIds = await resolveStaffUserIds(staffIds);
          const className = formatClassLabel(classInfo?.name, classInfo?.classCode);

          notificationClosure = async () => {
            for (const student of studentRows) {
              try {
                const recipientUserIds = [...new Set([...staffUserIds])];
                if (!recipientUserIds.length) continue;

                const wd1 = SCHEDULE_WEEKDAY_LABELS[fromCS?.weekday ?? 0] ?? "";
                const d1 = formatScheduleDate(fromCS?.sessionDate);
                const idx1 = fromCS?.sessionIndex ?? fromSessionOrder;
                const wd2 = SCHEDULE_WEEKDAY_LABELS[toCS?.weekday ?? 0] ?? "";
                const d2 = formatScheduleDate(toCS?.sessionDate);
                const idx2 = toCS?.sessionIndex ?? toSessionOrder;

                const rangeLabel = idx1 === idx2
                  ? `Buổi ${idx1}, ${wd1} ${d1}`
                  : `Buổi ${idx1}, ${wd1} ${d1} - Buổi ${idx2}, ${wd2} ${d2}`;

                const content = `Học viên: ${student.fullName} (${student.code}) vừa được xoá ra khỏi Lớp ${className}, từ ${rangeLabel}`;

                await sendNotificationToMany(recipientUserIds, {
                  title: "Thông báo lịch học",
                  content,
                  category: "schedule",
                  referenceId: classId,
                  referenceType: "class",
                  referenceDate: fromCS?.sessionDate ?? undefined,
                  deeplink: {
                    screen: "Calendar",
                    params: {
                      classId,
                      ...(fromCS?.sessionDate ? { date: fromCS.sessionDate } : {}),
                    },
                  },
                });
              } catch (innerErr) {
                console.error("[RemoveStudentNotify] Error for student", student.id, innerErr);
              }
            }
          };
        }
      } catch (preFetchErr) {
        console.error("[RemoveStudentNotify] Pre-fetch error:", preFetchErr);
      }

      // Pre-fetch for activity log (before removal)
      let removeLogData: {
        classId: string;
        locationId: string | null;
        className: string;
        classCode: string;
        students: {
          name: string;
          code: string;
          sessions: {
            sessionIndex: number | null;
            sessionDate: string | null;
            weekday: number | null;
            startTime: string | null;
            endTime: string | null;
            attendanceStatus: string | null;
          }[];
        }[];
        fromSessionIndex: number;
        toSessionIndex: number;
        deleteOnlyUnattended: boolean;
        deleteAllSessions: boolean;
        orphanAction: string;
      } | null = null;
      try {
        const [sc2] = await db.select({ classId: studentClasses.classId })
          .from(studentClasses).where(eq(studentClasses.id, studentClassId)).limit(1);
        if (sc2) {
          const [ci] = await db.select({ name: classes.name, classCode: classes.classCode, locationId: classes.locationId })
            .from(classes).where(eq(classes.id, sc2.classId)).limit(1);
          const stRows = await db.select({ id: students.id, fullName: students.fullName, code: students.code })
            .from(students).where(inArray(students.id, studentIds));
           const studentSessionPairs = studentIds.map((studentId: string) =>
             and(
               eq(studentSessions.studentClassId, resolvedStudentClassIds[studentId] ?? studentClassId),
               eq(studentSessions.studentId, studentId),
             ),
           );
           const studentSessionStudentScope = studentSessionPairs.length === 1
             ? studentSessionPairs[0]
             : or(...studentSessionPairs);
            const sessionScope = and(
              studentSessionStudentScope,
              eq(studentSessions.classId, sc2.classId),
            );
            const sessionJoinCondition = req.body.deleteAllSessions
              ? studentSessionClassJoinCondition()
              : studentSessionClassRangeJoinCondition(fromSessionOrder, toSessionOrder);
          const removedSessionRows = await db.select({
            studentId: studentSessions.studentId,
            sessionIndex: classSessions.sessionIndex,
            sessionDate: classSessions.sessionDate,
            weekday: classSessions.weekday,
            startTime: shiftTemplates.startTime,
            endTime: shiftTemplates.endTime,
            attendanceStatus: studentSessions.attendanceStatus,
          })
            .from(studentSessions)
             .innerJoin(classSessions, sessionJoinCondition)
            .leftJoin(shiftTemplates, eq(shiftTemplates.id, classSessions.shiftTemplateId))
            .where(
              deleteOnlyUnattended
                ? and(
                    sessionScope,
                    or(
                      isNull(studentSessions.attendanceStatus),
                      eq(studentSessions.attendanceStatus, "pending"),
                    ),
                  )
                : sessionScope,
            )
            .orderBy(asc(classSessions.sessionIndex), asc(classSessions.sessionDate));
          const sessionsByStudent = new Map<string, {
            sessionIndex: number | null;
            sessionDate: string | null;
            weekday: number | null;
            startTime: string | null;
            endTime: string | null;
            attendanceStatus: string | null;
          }[]>();
          for (const session of removedSessionRows) {
            const current = sessionsByStudent.get(session.studentId) ?? [];
            current.push({
              sessionIndex: session.sessionIndex ?? null,
              sessionDate: session.sessionDate ?? null,
              weekday: session.weekday ?? null,
              startTime: session.startTime ?? null,
              endTime: session.endTime ?? null,
              attendanceStatus: session.attendanceStatus ?? null,
            });
            sessionsByStudent.set(session.studentId, current);
          }
          removeLogData = {
            classId: sc2.classId,
            locationId: ci?.locationId ?? null,
            className: ci?.name ?? "",
            classCode: ci?.classCode ?? "",
            students: stRows.map(s => ({
              name: s.fullName ?? "",
              code: s.code ?? "",
              sessions: sessionsByStudent.get(s.id) ?? [],
            })),
            fromSessionIndex: fromSessionOrder,
            toSessionIndex: toSessionOrder,
            deleteOnlyUnattended: !!deleteOnlyUnattended,
            deleteAllSessions: !!req.body.deleteAllSessions,
            orphanAction: orphanAction ?? "keep",
          };
        }
      } catch (logPreErr) {
        console.error("[RemoveStudentLog] Pre-fetch error:", logPreErr);
      }

      await storage.removeStudentFromSessionsConfirm({ ...req.body, orphanAction: orphanAction ?? "keep" });

      if (notificationClosure) {
        notificationClosure().catch(err => console.error("[RemoveStudentNotify] Post-confirm error:", err));
      }

      // Activity log (fire-and-forget)
      if (removeLogData) {
        const userId = (req as any).user?.id ?? null;
        createActivityLog({
          userId,
          locationId: removeLogData.locationId,
          classId: removeLogData.classId,
          action: removeLogData.deleteAllSessions
            ? "Xoá toàn bộ lịch học của học viên"
            : "Xoá học viên khỏi buổi",
          oldContent: null,
          newContent: JSON.stringify({
            students: removeLogData.students,
            fromSessionIndex: removeLogData.fromSessionIndex,
            toSessionIndex: removeLogData.toSessionIndex,
            deleteOnlyUnattended: removeLogData.deleteOnlyUnattended,
            deleteAllSessions: removeLogData.deleteAllSessions,
            orphanAction: removeLogData.orphanAction,
            className: removeLogData.className,
            classCode: removeLogData.classCode,
          }),
        }).catch(console.error);
      }

      res.json({ success: true });
    } catch (err: any) {
      res.status(400).json({ message: err.message || "Không thể xoá học viên khỏi buổi học" });
    }
  });

  // Session Contents
  app.get(api.classSessions.contents.path, async (req, res) => {
    try {
      const contents = await storage.getSessionContents(req.params.classSessionId);
      res.json(contents);
    } catch (err: any) {
      res.status(400).json({ message: err.message || "Không thể lấy nội dung buổi học" });
    }
  });

  app.get("/api/class-sessions/:classSessionId/session-info", async (req, res) => {
    try {
      const { classSessionId } = req.params;
      const info = await getSessionInfoForLog(classSessionId);
      if (!info) return res.status(404).json({ message: "Không tìm thấy buổi học" });
      const [row2] = await db
        .select({ sessionDate: classSessions.sessionDate })
        .from(classSessions)
        .where(eq(classSessions.id, classSessionId))
        .limit(1);
      const rawDate = row2?.sessionDate ? new Date(row2.sessionDate) : null;
      const sessionDateISO = rawDate
        ? `${rawDate.getFullYear()}-${String(rawDate.getMonth() + 1).padStart(2, "0")}-${String(rawDate.getDate()).padStart(2, "0")}`
        : null;
      res.json({
        sessionDate: info.date,
        sessionDateISO,
        endTime: info.endTime,
        startTime: info.startTime,
      });
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  app.patch("/api/class-sessions/:classSessionId/session-note", async (req, res) => {
    try {
      if (!(await assertScheduleMutationPermission(req, res, "canEdit"))) return;
      const { classSessionId } = req.params;
      const sessionNote = req.body?.sessionNote;
      if (sessionNote !== null && typeof sessionNote !== "string") {
        return res.status(400).json({ message: "Ghi chú buổi học không hợp lệ" });
      }
      if (typeof sessionNote === "string" && sessionNote.length > 50000) {
        return res.status(400).json({ message: "Ghi chú buổi học vượt quá giới hạn cho phép" });
      }
      const saveThroughSessionId = req.body?.saveThroughSessionId;
      if (saveThroughSessionId !== undefined && typeof saveThroughSessionId !== "string") {
        return res.status(400).json({ message: "Buổi cuối để lưu ghi chú không hợp lệ" });
      }

      const [existing] = await db.select({
        id: classSessions.id,
        classId: classSessions.classId,
        sessionIndex: classSessions.sessionIndex,
        sessionNote: classSessions.sessionNote,
      }).from(classSessions).where(eq(classSessions.id, classSessionId)).limit(1);
      if (!existing) return res.status(404).json({ message: "Không tìm thấy buổi học" });

      const noteText = typeof sessionNote === "string"
        ? sessionNote.replace(/<[^>]*>/g, " ").replace(/&nbsp;|&#160;/gi, " ").trim()
        : "";
      if (!noteText && !existing.sessionNote?.trim()) {
        return res.status(400).json({ message: "Hãy nhập ghi chú trước khi lưu" });
      }

      if (saveThroughSessionId) {
        if (existing.sessionIndex == null) {
          return res.status(400).json({ message: "Buổi học hiện tại chưa có số buổi hợp lệ" });
        }
        const [target] = await db.select({
          id: classSessions.id,
          sessionIndex: classSessions.sessionIndex,
        }).from(classSessions).where(and(
          eq(classSessions.id, saveThroughSessionId),
          eq(classSessions.classId, existing.classId),
          ne(classSessions.status, "cancelled"),
        )).limit(1);
        if (!target || target.sessionIndex == null || target.sessionIndex < existing.sessionIndex) {
          return res.status(400).json({ message: "Buổi cuối phải thuộc cùng lớp và không trước buổi hiện tại" });
        }

        const sessionsInRange = await db.select({
          id: classSessions.id,
          sessionIndex: classSessions.sessionIndex,
        }).from(classSessions).where(and(
          eq(classSessions.classId, existing.classId),
          gte(classSessions.sessionIndex, existing.sessionIndex),
          lte(classSessions.sessionIndex, target.sessionIndex),
          ne(classSessions.status, "cancelled"),
        )).orderBy(asc(classSessions.sessionIndex));
        if (!sessionsInRange.some((item) => item.id === classSessionId)
          || !sessionsInRange.some((item) => item.id === saveThroughSessionId)) {
          return res.status(400).json({ message: "Không tìm thấy đầy đủ các buổi trong phạm vi đã chọn" });
        }

        const updatedSessions = await db.transaction(async (tx) => {
          const updated: Array<{ id: string; sessionNote: string | null; sessionIndex: number | null }> = [];
          for (const item of sessionsInRange) {
            const [saved] = await tx.update(classSessions)
              .set({ sessionNote, updatedAt: new Date() })
              .where(eq(classSessions.id, item.id))
              .returning({
                id: classSessions.id,
                sessionNote: classSessions.sessionNote,
                sessionIndex: classSessions.sessionIndex,
              });
            if (!saved) throw new Error(`Không thể lưu ghi chú Buổi ${item.sessionIndex ?? ""}`);
            updated.push(saved);
          }
          return updated;
        });
        return res.json({
          sessionNote: updatedSessions.find((item) => item.id === classSessionId)?.sessionNote ?? null,
          updatedSessions,
        });
      }

      const [updated] = await db.update(classSessions)
        .set({ sessionNote, updatedAt: new Date() })
        .where(eq(classSessions.id, classSessionId))
        .returning({ id: classSessions.id, sessionNote: classSessions.sessionNote });
      if (!updated) return res.status(404).json({ message: "Không tìm thấy buổi học" });
      res.json(updated);
    } catch (err: any) {
      res.status(400).json({ message: err.message || "Không thể lưu ghi chú buổi học" });
    }
  });

  app.post([
    api.classSessions.createContent.path,
    "/api/my-space/calendar/class-sessions/:classSessionId/contents",
  ], async (req: any, res: any) => {
    try {
      const { insertSessionContentSchema } = await import("@shared/schema");
      const classSessionId = req.params.classSessionId;
      if (isMySpaceCalendarClassSessionRoute(req)) {
        if (!(await assertMySpaceCalendarSessionPermission(req, res, classSessionId, "canView"))) return;
      } else if (!(await assertScheduleMutationPermission(req, res, "canCreate"))) return;
      const skipLog = req.query.skipLog === "true";
      const existingContents = skipLog ? [] : await storage.getSessionContents(classSessionId);
      const input = insertSessionContentSchema.parse({
        ...req.body,
        classSessionId,
        displayOrder: req.body.displayOrder || 0,
        dueDate: req.body.dueDate ? new Date(req.body.dueDate) : undefined,
      });
      const content = await storage.createSessionContent(input);
      res.status(201).json(content);

      if (!skipLog) {
        (async () => {
          try {
            const session = await storage.getClassSession(classSessionId);
            if (!session) return;
            const userId = (req.user as any)?.id ?? null;
            const userLocId = await getUserLocationId(req);
            const sessionInfo = await getSessionInfoForLog(classSessionId);
            const oldList = existingContents.map(c => ({ title: c.title, type: c.contentType }));
            const newItem = [{ title: content.title, type: content.contentType }];
            createActivityLog({
              userId,
              locationId: userLocId ?? null,
              classId: session.classId,
              action: "Thêm Nội dung",
              oldContent: oldList.length > 0 ? buildContentWithSession(oldList, sessionInfo) : null,
              newContent: buildContentWithSession(newItem, sessionInfo),
            }).catch(() => {});
          } catch {}
        })();
      }
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        console.error("Validation errors:", err.errors);
        return res.status(400).json(err.errors);
      }
      console.error("Create content error:", err);
      res.status(400).json({ message: err.message || "Không thể tạo nội dung buổi học" });
    }
  });

  app.delete([
    api.classSessions.deleteContent.path,
    "/api/my-space/calendar/class-sessions/:classSessionId/contents",
  ], async (req: any, res: any) => {
    try {
      const classSessionId = req.params.classSessionId;
      if (isMySpaceCalendarClassSessionRoute(req)) {
        return res.status(403).json({
          message: "Không thể xóa toàn bộ nội dung buổi học từ Lịch cá nhân.",
        });
      } else if (!(await assertScheduleMutationPermission(req, res, "canDelete"))) return;
      const contents = await storage.getSessionContents(classSessionId);
      for (const content of contents) {
        await storage.deleteSessionContent(content.id);
      }
      res.status(204).send();
    } catch (err: any) {
      res.status(400).json({ message: err.message || "Không thể xoá nội dung buổi học" });
    }
  });

  app.patch([
    "/api/class-sessions/:classSessionId/contents/:contentId",
    "/api/my-space/calendar/class-sessions/:classSessionId/contents/:contentId",
  ], async (req: any, res: any) => {
    try {
      if (isMySpaceCalendarClassSessionRoute(req)) {
        if (!(await assertMySpaceCalendarSessionPermission(req, res, req.params.classSessionId, "canEdit"))) return;
      } else if (!(await assertScheduleMutationPermission(req, res, "canEdit"))) return;
      const { contentId } = req.params;
      const { dueDate } = req.body;
      const updated = await storage.updateSessionContent(contentId, {
        dueDate: dueDate ? new Date(dueDate) : null,
      });
      res.json(updated);
    } catch (err: any) {
      res.status(400).json({ message: err.message || "Không thể cập nhật nội dung" });
    }
  });

  app.delete([
    "/api/class-sessions/:classSessionId/contents/:contentId",
    "/api/my-space/calendar/class-sessions/:classSessionId/contents/:contentId",
  ], async (req: any, res: any) => {
    try {
      const { classSessionId, contentId } = req.params;
      if (isMySpaceCalendarClassSessionRoute(req)) {
        if (!(await assertMySpaceCalendarSessionPermission(req, res, classSessionId, "canDelete"))) return;
        const [content] = await db
          .select({ id: sessionContents.id })
          .from(sessionContents)
          .where(and(
            eq(sessionContents.id, contentId),
            eq(sessionContents.classSessionId, classSessionId),
          ))
          .limit(1);
        if (!content) return res.status(404).json({ message: "Không tìm thấy nội dung trong buổi học này." });
      } else if (!(await assertScheduleMutationPermission(req, res, "canDelete"))) return;
      const skipLog = req.query.skipLog === "true";
      const existingContents = skipLog ? [] : await storage.getSessionContents(classSessionId);
      const deletedItem = skipLog ? null : existingContents.find(c => c.id === contentId);
      await storage.deleteSessionContent(contentId);
      res.status(204).send();

      if (!skipLog && deletedItem) {
        (async () => {
          try {
            const session = await storage.getClassSession(classSessionId);
            if (!session) return;
            const userId = (req.user as any)?.id ?? null;
            const userLocId = await getUserLocationId(req);
            const sessionInfo = await getSessionInfoForLog(classSessionId);
            const oldList = existingContents.map(c => ({ title: c.title, type: c.contentType }));
            const removedItem = [{ title: deletedItem.title, type: deletedItem.contentType }];
            createActivityLog({
              userId,
              locationId: userLocId ?? null,
              classId: session.classId,
              action: "Xoá Nội dung",
              oldContent: buildContentWithSession(oldList, sessionInfo),
              newContent: buildContentWithSession(removedItem, sessionInfo),
            }).catch(() => {});
          } catch {}
        })();
      }
    } catch (err: any) {
      res.status(400).json({ message: err.message || "Không thể xoá nội dung" });
    }
  });

  // Batch content change log endpoint — called once after all adds/deletes to create one unified log entry
  app.post([
    "/api/class-sessions/:classSessionId/log-content-changes",
    "/api/my-space/calendar/class-sessions/:classSessionId/log-content-changes",
  ], async (req: any, res: any) => {
    try {
      const { classSessionId } = req.params;
      const { added = [], deleted = [], existingBefore = [] } = req.body as {
        added: { title: string; type: string }[];
        deleted: { title: string; type: string }[];
        existingBefore: { title: string; type: string }[];
      };

      if (isMySpaceCalendarClassSessionRoute(req)) {
        if (added.length > 0 && !(await assertMySpaceCalendarSessionPermission(
          req,
          res,
          classSessionId,
          "canView",
        ))) return;
        if (deleted.length > 0 && !(await assertMySpaceCalendarSessionPermission(
          req,
          res,
          classSessionId,
          "canDelete",
        ))) return;
      } else {
        if (added.length > 0 && !(await assertScheduleMutationPermission(req, res, "canCreate"))) return;
        if (deleted.length > 0 && !(await assertScheduleMutationPermission(req, res, "canDelete"))) return;
      }
      if (added.length === 0 && deleted.length === 0) return res.json({ ok: true });

      const session = await storage.getClassSession(classSessionId);
      if (!session) return res.json({ ok: true });

      const userId = (req.user as any)?.id ?? null;
      const userLocId = await getUserLocationId(req);
      const sessionInfo = await getSessionInfoForLog(classSessionId);

      if (added.length > 0) {
        await createActivityLog({
          userId,
          locationId: userLocId ?? null,
          classId: session.classId,
          action: "Thêm Nội dung",
          oldContent: existingBefore.length > 0 ? buildContentWithSession(existingBefore, sessionInfo) : null,
          newContent: buildContentWithSession(added, sessionInfo),
        });
      }

      if (deleted.length > 0) {
        await createActivityLog({
          userId,
          locationId: userLocId ?? null,
          classId: session.classId,
          action: "Xoá Nội dung",
          oldContent: buildContentWithSession(existingBefore, sessionInfo),
          newContent: buildContentWithSession(deleted, sessionInfo),
        });
      }

      res.json({ ok: true });
    } catch (err: any) {
      res.status(400).json({ message: err.message || "Không thể ghi nhật ký" });
    }
  });

  // GET personal student contents for a session
  app.get("/api/class-sessions/:classSessionId/student-contents", async (req, res) => {
    try {
      const { classSessionId } = req.params;

      // Get all session content records for this session
      const allContents = await db.select().from(sessionContents).where(eq(sessionContents.classSessionId, classSessionId));
      if (allContents.length === 0) return res.json([]);

      const contentIds = allContents.map((c) => c.id);

      // Get all student links
      const links = await db.select().from(studentSessionContents).where(inArray(studentSessionContents.sessionContentId, contentIds));

      const result = links.map((link) => {
        const content = allContents.find((c) => c.id === link.sessionContentId);
        return {
          studentSessionContentId: link.id,
          sessionContentId: link.sessionContentId,
          studentId: link.studentId,
          contentType: content?.contentType ?? "",
          title: content?.title ?? "",
          description: content?.description ?? null,
          resourceUrl: content?.resourceUrl ?? null,
        };
      });

      res.json(result);
    } catch (err: any) {
      console.error("GET student-contents error:", err);
      res.status(400).json({ message: err.message || "Không thể lấy nội dung học viên" });
    }
  });

  // Personal student content: create session content then link to student
  app.post([
    "/api/class-sessions/:classSessionId/student-contents",
    "/api/my-space/calendar/class-sessions/:classSessionId/student-contents",
  ], async (req: any, res: any) => {
    try {
      const { classSessionId } = req.params;
      if (isMySpaceCalendarClassSessionRoute(req)) {
        if (!(await assertMySpaceCalendarSessionPermission(req, res, classSessionId, "canView"))) return;
      } else if (!(await assertScheduleMutationPermission(req, res, "canCreate"))) return;
      const { studentId, contentType, title, description, resourceUrl } = req.body;
      if (!studentId || !contentType || !title) {
        return res.status(400).json({ message: "Thiếu thông tin bắt buộc" });
      }
      const { db, eq, and, studentSessionContents } = await import("../storage/base");
      if (isMySpaceCalendarClassSessionRoute(req)) {
        const [enrollment] = await db
          .select({ id: studentSessions.id })
          .from(studentSessions)
          .where(and(
            eq(studentSessions.classSessionId, classSessionId),
            eq(studentSessions.studentId, studentId),
          ))
          .limit(1);
        if (!enrollment) {
          return res.status(403).json({ message: "Học viên không thuộc buổi học này." });
        }
      }
      const { dueDate } = req.body;
      // Create a session content record first
      const sessionContent = await storage.createSessionContent({
        classSessionId,
        contentType,
        title,
        description: description || null,
        resourceUrl: resourceUrl || null,
        displayOrder: 0,
        dueDate: dueDate ? new Date(dueDate) : null,
      });
      // Link it to the student
      const [record] = await db
        .insert(studentSessionContents)
        .values({ sessionContentId: sessionContent.id, studentId })
        .returning();
      res.status(201).json({ ...record, sessionContent });
    } catch (err: any) {
      console.error("Create student content error:", err);
      res.status(400).json({ message: err.message || "Không thể tạo nội dung học viên" });
    }
  });

  // Notify students about content assignment
  app.post([
    "/api/class-sessions/:classSessionId/notify-content",
    "/api/my-space/calendar/class-sessions/:classSessionId/notify-content",
  ], async (req: any, res: any) => {
    try {
      const { classSessionId } = req.params;
      if (isMySpaceCalendarClassSessionRoute(req)) {
        if (!(await assertMySpaceCalendarSessionPermission(req, res, classSessionId, "canView"))) return;
      } else if (!(await assertScheduleMutationPermission(req, res, "canCreate"))) return;
      const { contents } = req.body as { contents: { contentType: string; title: string }[] };
      if (!Array.isArray(contents) || contents.length === 0) {
        return res.status(400).json({ message: "Không có nội dung để thông báo" });
      }
      const actorUserId = (req as any).user?.id;
      sendContentNotification(classSessionId, contents, actorUserId).catch(() => {});
      res.status(200).json({ ok: true });
    } catch (err: any) {
      res.status(400).json({ message: err.message || "Không thể gửi thông báo" });
    }
  });

  // Apply Program / Criteria to session range
  app.post("/api/classes/:classId/apply-program", async (req, res) => {
    try {
      const { classId } = req.params;
      if (!(await assertScheduleMutationPermission(req, res, "canCreate"))) return;
      const {
        programId,
        fromSessionIndex,
        toSessionIndex,
        programStartSessionNumber: requestedProgramStartSessionNumber,
      } = req.body;
      const programStartSessionNumber = Number(requestedProgramStartSessionNumber ?? 1);
      if (!programId || fromSessionIndex == null || toSessionIndex == null) {
        return res.status(400).json({ message: "Thiếu thông tin bắt buộc" });
      }
      if (
        !Number.isInteger(Number(fromSessionIndex))
        || !Number.isInteger(Number(toSessionIndex))
        || Number(fromSessionIndex) < 1
        || Number(toSessionIndex) < Number(fromSessionIndex)
        || !Number.isInteger(programStartSessionNumber)
        || programStartSessionNumber < 1
      ) {
        return res.status(400).json({ message: "Phạm vi buổi học hoặc buổi nội dung bắt đầu không hợp lệ" });
      }
      const {
        db: baseDb,
        eq: baseEq,
        and: baseAnd,
        inArray: baseInArray,
        sql: baseSql,
        classSessions: baseSessions,
        classes: baseClasses,
        coursePrograms: basePrograms,
        courseProgramContents: baseProgramContents,
        sessionContents: baseSessionContents,
      } = await import("../storage/base");
      const [classRow] = await baseDb.select({
        classCode: baseClasses.classCode,
        locationId: baseClasses.locationId,
      })
        .from(baseClasses)
        .where(baseEq(baseClasses.id, classId))
        .limit(1);
      if (!classRow) return res.status(404).json({ message: "Không tìm thấy lớp học." });
      const [program] = await baseDb.select({
        id: basePrograms.id,
        name: basePrograms.name,
        code: basePrograms.code,
        sessions: basePrograms.sessions,
      })
        .from(basePrograms)
        .where(baseEq(basePrograms.id, programId))
        .limit(1);
      if (!program) return res.status(404).json({ message: "Không tìm thấy chương trình học." });
      const sessions = await baseDb
        .select({
          id: baseSessions.id,
          sessionIndex: baseSessions.sessionIndex,
          programId: baseSessions.programId,
          scoreSheetId: baseSessions.scoreSheetId,
          scoreSheetAssessmentId: baseSessions.scoreSheetAssessmentId,
        })
        .from(baseSessions)
        .where(
          baseAnd(
            baseEq(baseSessions.classId, classId),
            baseSql`${baseSessions.sessionIndex} BETWEEN ${fromSessionIndex} AND ${toSessionIndex}`
          )
        )
        .orderBy(baseSessions.sessionIndex);
      if (sessions.length === 0) {
        return res.status(400).json({ message: "Không có buổi học trong khoảng đã chọn" });
      }
      const programSessionCount = Math.floor(Number(program.sessions));
      if (programStartSessionNumber + sessions.length - 1 > programSessionCount) {
        return res.status(400).json({
          message: `Chương trình chỉ có ${programSessionCount} buổi; phạm vi đã chọn cần nội dung đến buổi ${programStartSessionNumber + sessions.length - 1}.`,
        });
      }

      const targetSessionIds = sessions.map((session) => session.id);
      const [oldContentRows, programContentRows] = await Promise.all([
        baseDb.select({
          id: baseSessionContents.id,
          classSessionId: baseSessionContents.classSessionId,
          contentType: baseSessionContents.contentType,
          title: baseSessionContents.title,
          resourceUrl: baseSessionContents.resourceUrl,
        })
          .from(baseSessionContents)
          .where(baseInArray(baseSessionContents.classSessionId, targetSessionIds)),
        baseDb.select({
          id: baseProgramContents.id,
          sessionNumber: baseProgramContents.sessionNumber,
          title: baseProgramContents.title,
          type: baseProgramContents.type,
          examId: baseProgramContents.examId,
          scoreSheetId: baseProgramContents.scoreSheetId,
          scoreSheetAssessmentId: baseProgramContents.scoreSheetAssessmentId,
          scoreSheetTemplateId: baseProgramContents.scoreSheetTemplateId,
        })
          .from(baseProgramContents)
          .where(baseEq(baseProgramContents.programId, programId)),
      ]);
      const oldProgramIds = Array.from(new Set(sessions
        .map((session) => session.programId)
        .filter((id): id is string => Boolean(id))));
      const oldProgramRows = oldProgramIds.length > 0
        ? await baseDb.select({ id: basePrograms.id, name: basePrograms.name, code: basePrograms.code })
            .from(basePrograms)
            .where(baseInArray(basePrograms.id, oldProgramIds))
        : [];
      const oldState = {
        fromSessionIndex: Number(fromSessionIndex),
        toSessionIndex: Number(toSessionIndex),
        sessions: sessions.map((session) => ({
          classSessionId: session.id,
          classSessionIndex: session.sessionIndex,
          programId: session.programId,
          programName: oldProgramRows.find((programRow) => programRow.id === session.programId)?.name ?? null,
          programCode: oldProgramRows.find((programRow) => programRow.id === session.programId)?.code ?? null,
          scoreSheetId: session.scoreSheetId,
          scoreSheetAssessmentId: session.scoreSheetAssessmentId,
          contents: oldContentRows
            .filter((content) => content.classSessionId === session.id)
            .map(({ id, contentType, title, resourceUrl }) => ({ id, contentType, title, resourceUrl })),
        })),
      };
      const sourceMappings = sessions.map((session, index) => {
        const programSessionNumber = programStartSessionNumber + index;
        const sourceContents = programContentRows
          .filter((content) => Math.round(Number(content.sessionNumber)) === programSessionNumber)
          .map(({ id, title, type, examId, scoreSheetId, scoreSheetAssessmentId, scoreSheetTemplateId }) => ({
            id,
            title,
            type,
            examId,
            scoreSheetId,
            scoreSheetAssessmentId,
            scoreSheetTemplateId,
          }));
        return {
          classSessionId: session.id,
          classSessionIndex: session.sessionIndex,
          programSessionNumber,
          sourceContents,
        };
      });
      for (const session of sessions) {
        await baseDb.update(baseSessions)
          .set({ programId, updatedAt: new Date() })
          .where(baseEq(baseSessions.id, session.id));
      }
      await applyCourseProgramContentsToSessions({
        programId,
        sessions,
        classCode: classRow.classCode,
        startProgramSessionNumber: programStartSessionNumber,
        replaceSessionContents: true,
        applyScoreSheets: true,
      });
      const [appliedContentRows, updatedSessionRows] = await Promise.all([
        baseDb.select({
          id: baseSessionContents.id,
          classSessionId: baseSessionContents.classSessionId,
          contentType: baseSessionContents.contentType,
          title: baseSessionContents.title,
          resourceUrl: baseSessionContents.resourceUrl,
        })
          .from(baseSessionContents)
          .where(baseInArray(baseSessionContents.classSessionId, targetSessionIds)),
        baseDb.select({
          id: baseSessions.id,
          sessionIndex: baseSessions.sessionIndex,
          scoreSheetId: baseSessions.scoreSheetId,
          scoreSheetAssessmentId: baseSessions.scoreSheetAssessmentId,
        })
          .from(baseSessions)
          .where(baseInArray(baseSessions.id, targetSessionIds)),
      ]);
      const newState = {
        programId,
        programCode: program.code,
        programName: program.name,
        programStartSessionNumber,
        fromSessionIndex: Number(fromSessionIndex),
        toSessionIndex: Number(toSessionIndex),
        sessionCount: sessions.length,
        mappings: sourceMappings.map((mapping) => {
          const updatedSession = updatedSessionRows.find((session) => session.id === mapping.classSessionId);
          return {
            ...mapping,
            appliedContents: appliedContentRows
              .filter((content) => content.classSessionId === mapping.classSessionId)
              .map(({ id, contentType, title, resourceUrl }) => ({ id, contentType, title, resourceUrl })),
            scoreSheetId: updatedSession?.scoreSheetId ?? null,
            scoreSheetAssessmentId: updatedSession?.scoreSheetAssessmentId ?? null,
          };
        }),
      };
      let activityLogSaved = true;
      try {
        await createActivityLog({
          userId: (req as any).user?.id ?? null,
          locationId: classRow.locationId ?? null,
          classId,
          action: "Gán chương trình",
          oldContent: JSON.stringify(oldState),
          newContent: JSON.stringify(newState),
        });
      } catch (logError) {
        activityLogSaved = false;
        console.error("[ApplyProgram] Activity log error:", logError);
      }
      res.json({
        message: "Áp dụng chương trình thành công",
        sessionsUpdated: sessions.length,
        activityLogSaved,
      });
    } catch (err: any) {
      console.error("Apply program error:", err);
      res.status(500).json({ message: err.message || "Không thể áp dụng chương trình" });
    }
  });

  app.post("/api/classes/:classId/apply-criteria", async (req, res) => {
    try {
      const { classId } = req.params;
      if (!(await assertScheduleMutationPermission(req, res, "canCreate"))) return;
      const { criteriaId, fromSessionIndex, toSessionIndex } = req.body;
      if (!criteriaId || fromSessionIndex == null || toSessionIndex == null) {
        return res.status(400).json({ message: "Thiếu thông tin bắt buộc" });
      }
      const { db: baseDb, eq: baseEq, and: baseAnd, sql: baseSql, classSessions: baseSessions } = await import("../storage/base");
      const sessions = await baseDb
        .select({ id: baseSessions.id, evaluationCriteriaIds: baseSessions.evaluationCriteriaIds })
        .from(baseSessions)
        .where(
          baseAnd(
            baseEq(baseSessions.classId, classId),
            baseSql`${baseSessions.sessionIndex} BETWEEN ${fromSessionIndex} AND ${toSessionIndex}`
          )
        );
      for (const session of sessions) {
        await baseDb.update(baseSessions).set({ evaluationCriteriaIds: [criteriaId] }).where(baseEq(baseSessions.id, session.id));
      }
      res.json({ message: "Áp dụng tiêu chí thành công" });
      // Activity log (fire-and-forget)
      try {
        const userId = (req as any).user?.id ?? null;
        const [criteriaRow] = await db.select({ name: evaluationCriteria.name })
          .from(evaluationCriteria).where(eq(evaluationCriteria.id, criteriaId)).limit(1);
        const [classInfo] = await db.select({ locationId: classes.locationId })
          .from(classes).where(eq(classes.id, classId)).limit(1);
        createActivityLog({
          userId,
          locationId: classInfo?.locationId ?? null,
          classId,
          action: "Gán tiêu chí",
          oldContent: null,
          newContent: JSON.stringify({
            criteriaId,
            criteriaName: criteriaRow?.name ?? criteriaId,
            fromSessionIndex,
            toSessionIndex,
            sessionCount: sessions.length,
          }),
        }).catch(console.error);
      } catch (logErr) {
        console.error("[ApplyCriteria] Activity log error:", logErr);
      }
    } catch (err: any) {
      console.error("Apply criteria error:", err);
      res.status(500).json({ message: err.message || "Không thể áp dụng tiêu chí" });
    }
  });

  app.get("/api/classes/:classId/score-sheet-templates", async (req, res) => {
    try {
      const classId = String(req.params.classId);
      if (!(await assertClassReadable(req, res, classId))) return;

      const { systemSettings } = await import("@shared/schema");
      const [templatesRow] = await db.select({ value: systemSettings.value })
        .from(systemSettings)
        .where(eq(systemSettings.key, SCORE_SHEET_TEMPLATE_SETTINGS_KEY))
        .limit(1);
      const templates = templatesRow
        ? z.array(scoreSheetTemplateSchema).parse(JSON.parse(templatesRow.value))
        : [];
      res.json(templates);
    } catch (err: any) {
      console.error("Class score sheet templates error:", err);
      res.status(500).json({ message: err.message || "Không thể tải danh sách bảng điểm mẫu." });
    }
  });

  app.post("/api/classes/:classId/apply-score-sheet", async (req, res) => {
    try {
      const { classId } = req.params;
      if (!(await assertScheduleMutationPermission(req, res, "canCreate"))) return;
      const {
        scoreSheetId,
        scoreSheetAssessmentId,
        scoreSheetTemplateId,
        fromSessionIndex,
        toSessionIndex,
      } = req.body;
      const selectionCount = [
        scoreSheetId,
        scoreSheetAssessmentId,
        scoreSheetTemplateId,
      ].filter(Boolean).length;
      if (
        selectionCount !== 1
        || !Number.isInteger(fromSessionIndex)
        || !Number.isInteger(toSessionIndex)
        || fromSessionIndex < 1
        || toSessionIndex < fromSessionIndex
      ) {
        return res.status(400).json({ message: "Thiếu thông tin bắt buộc" });
      }
      if (
        (scoreSheetId && !z.string().uuid().safeParse(scoreSheetId).success)
        || (scoreSheetAssessmentId && !z.string().uuid().safeParse(scoreSheetAssessmentId).success)
        || (scoreSheetTemplateId && !z.string().uuid().safeParse(scoreSheetTemplateId).success)
      ) {
        return res.status(400).json({ message: "Mã bảng điểm không hợp lệ." });
      }

      let assessmentName: string | null = null;
      let effectiveScoreSheetAssessmentId: string | null = scoreSheetAssessmentId ?? null;
      if (scoreSheetAssessmentId) {
        const { systemSettings } = await import("@shared/schema");
        const [settingsRow] = await db.select({ value: systemSettings.value })
          .from(systemSettings)
          .where(eq(systemSettings.key, SCORE_SHEET_ASSESSMENTS_SETTINGS_KEY))
          .limit(1);
        const assessments = settingsRow
          ? z.array(scoreSheetAssessmentSchema).parse(JSON.parse(settingsRow.value))
          : [];
        const assessment = assessments.find((item) => item.id === scoreSheetAssessmentId);
        if (!assessment) {
          return res.status(404).json({ message: "Không tìm thấy cấu hình bảng điểm đã chọn." });
        }
        if (assessment.creationMode === "manual") {
          return res.status(400).json({ message: "Bảng điểm thủ công không thể gán vào buổi học." });
        }
        assessmentName = `${assessment.code} — ${assessment.name}`;
      }

      const {
        db: baseDb,
        eq: baseEq,
        and: baseAnd,
        sql: baseSql,
        classSessions: baseSessions,
      } = await import("../storage/base");
      const sessions = await baseDb
        .select({
          id: baseSessions.id,
          sessionIndex: baseSessions.sessionIndex,
          sessionDate: baseSessions.sessionDate,
          scoreSheetAssessmentId: baseSessions.scoreSheetAssessmentId,
        })
        .from(baseSessions)
        .where(
          baseAnd(
            baseEq(baseSessions.classId, classId),
            baseSql`${baseSessions.sessionIndex} BETWEEN ${fromSessionIndex} AND ${toSessionIndex}`
          )
        );
      if (sessions.length === 0) {
        return res.status(400).json({ message: "Không có buổi học trong khoảng đã chọn." });
      }

      if (scoreSheetTemplateId) {
        const selectedAssessmentId = sessions[0].scoreSheetAssessmentId ?? null;
        const reuseAssessmentId = selectedAssessmentId
          && sessions.every((session) => session.scoreSheetAssessmentId === selectedAssessmentId)
          ? selectedAssessmentId
          : null;
        const [classRow] = await db.select({ classCode: classes.classCode })
          .from(classes)
          .where(eq(classes.id, classId))
          .limit(1);
        const assessment = await createScoreSheetAssessmentForTemplate({
          templateId: scoreSheetTemplateId,
          reuseAssessmentId,
          classCode: classRow?.classCode ?? classId.slice(0, 8),
          fromSessionIndex,
          toSessionIndex,
        });
        effectiveScoreSheetAssessmentId = assessment.id;
        assessmentName = `${assessment.code} — ${assessment.name}`;
      }

      for (const session of sessions) {
        await baseDb.update(baseSessions).set(
          effectiveScoreSheetAssessmentId
            ? { scoreSheetId: null, scoreSheetAssessmentId: effectiveScoreSheetAssessmentId }
            : { scoreSheetId, scoreSheetAssessmentId: null },
        ).where(baseEq(baseSessions.id, session.id));
      }
      res.json({
        message: "Áp dụng bảng điểm thành công",
        sessionsUpdated: sessions.length,
        assignedSessions: sessions.map((session) => ({
          sessionId: session.id,
          sessionIndex: session.sessionIndex,
          examDate: session.sessionDate,
        })),
      });
      // Activity log (fire-and-forget)
      try {
        const userId = (req as any).user?.id ?? null;
        const [sheetRow] = scoreSheetId
          ? await db.select({ name: scoreSheets.name })
            .from(scoreSheets).where(eq(scoreSheets.id, scoreSheetId)).limit(1)
          : [];
        const [classInfo] = await db.select({ locationId: classes.locationId })
          .from(classes).where(eq(classes.id, classId)).limit(1);
        createActivityLog({
          userId,
          locationId: classInfo?.locationId ?? null,
          classId,
          action: "Gán bảng điểm",
          oldContent: null,
          newContent: JSON.stringify({
            scoreSheetId: scoreSheetId ?? null,
            scoreSheetAssessmentId: effectiveScoreSheetAssessmentId,
            scoreSheetTemplateId: scoreSheetTemplateId ?? null,
            scoreSheetName: sheetRow?.name ?? assessmentName ?? scoreSheetId ?? effectiveScoreSheetAssessmentId,
            fromSessionIndex,
            toSessionIndex,
            sessionCount: sessions.length,
            examDates: sessions.map((session) => session.sessionDate),
          }),
        }).catch(console.error);
      } catch (logErr) {
        console.error("[ApplyScoreSheet] Activity log error:", logErr);
      }
    } catch (err: any) {
      console.error("Apply score sheet error:", err);
      res.status(err?.status ?? 500).json({ message: err.message || "Không thể áp dụng bảng điểm" });
    }
  });

  // ============================================================
  // GRADE BOOKS (Sổ điểm lớp)
  // ============================================================

  app.get("/api/classes/:classId/grade-books", async (req, res) => {
    if (!(await assertClassReadable(req, res, String(req.params.classId)))) return;
    try {
      const { classId } = req.params;
      const result = await db.execute(sql`
        SELECT 
          gb.id,
          gb.class_id,
          gb.title,
          gb.score_sheet_id,
          gb.score_sheet_category_order_snapshot,
          gb.session_id,
          gb.published,
          gb.excluded_student_ids,
          gb.created_by,
          gb.updated_by,
          gb.created_at,
          gb.updated_at,
          ss.name AS score_sheet_name,
          COALESCE(cs.full_name, cu.username) AS created_by_name,
          COALESCE(us.full_name, uu.username) AS updated_by_name
        FROM class_grade_books gb
        LEFT JOIN score_sheets ss ON ss.id = gb.score_sheet_id
        LEFT JOIN users cu ON cu.id = gb.created_by
        LEFT JOIN staff cs ON cs.user_id = gb.created_by
        LEFT JOIN users uu ON uu.id = gb.updated_by
        LEFT JOIN staff us ON us.user_id = gb.updated_by
        WHERE gb.class_id = ${classId}
        ORDER BY gb.created_at DESC
      `);
      res.json(result.rows);
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  app.post([
    "/api/classes/:classId/grade-books",
    "/api/my-space/score-sheet/classes/:classId/grade-books",
  ], async (req, res) => {
    try {
      const { classId } = req.params;
      if (isMySpaceScoreSheetGradeBookRoute(req)) {
        if (!(await assertMySpaceScoreSheetPermission(req, res, "canCreate", String(classId)))) return;
      } else if (!(await assertScheduleMutationPermission(req, res, "canCreate"))) return;
      const userId = (req.user as any)?.id;
      const body = z.object({
        title: z.string().min(1),
        scoreSheetId: z.string().uuid(),
        sessionId: z.string().uuid().nullable().optional(),
        published: z.boolean().optional().default(false),
        excludedStudentIds: z.array(z.string().uuid()).optional().default([]),
        studentComments: z.record(z.string()).optional().default({}),
        scores: z.array(z.object({
          studentId: z.string().uuid(),
          categoryId: z.string().uuid(),
          score: z.string().nullable().optional(),
        })).optional().default([]),
      }).parse(req.body);

      const initialStudentRows = await db
        .select({ studentId: studentClasses.studentId })
        .from(studentClasses)
        .where(and(
          eq(studentClasses.classId, classId),
          eq(studentClasses.status, "active"),
        ));
      const initialStudentIds = [...new Set(initialStudentRows.map((row) => row.studentId))];

      const [book] = await db.insert(classGradeBooks).values({
        classId,
        title: body.title,
        scoreSheetId: body.scoreSheetId,
        sessionId: body.sessionId || null,
        published: body.published ?? false,
        excludedStudentIds: body.excludedStudentIds,
        studentIds: initialStudentIds,
        createdBy: userId || null,
        updatedBy: userId || null,
      }).returning();

      if (body.scores.length > 0) {
        await db.insert(classGradeBookScores).values(
          body.scores.map(s => ({
            gradeBookId: book.id,
            studentId: s.studentId,
            categoryId: s.categoryId,
            score: s.score || null,
          }))
        );
      }

      const commentEntries = Object.entries(body.studentComments || {}).filter(([, c]) => c?.trim());
      if (commentEntries.length > 0) {
        await db.insert(classGradeBookStudentComments).values(
          commentEntries.map(([studentId, comment]) => ({
            gradeBookId: book.id,
            studentId,
            comment: comment.trim(),
          }))
        );
      }

      res.status(201).json(book);

      if (body.published) {
        const publishedStudentIds = [
          ...new Set([
            ...body.scores.map(s => s.studentId),
            ...Object.entries(body.studentComments)
              .filter(([, comment]) => comment?.trim())
              .map(([studentId]) => studentId),
          ]),
        ].filter((studentId) => !body.excludedStudentIds.includes(studentId));

        sendGradeBookPublishedNotification(classId, book.id, body.title, userId, publishedStudentIds)
          .catch(err => console.error("[GradeBookNotify] POST error:", err));
      }
    } catch (err: any) {
      if (err instanceof z.ZodError) return res.status(400).json(err.errors);
      res.status(500).json({ message: err.message });
    }
  });

  app.get([
    "/api/classes/:classId/grade-books/:id",
    "/api/my-space/score-sheet/classes/:classId/grade-books/:id",
  ], async (req, res) => {
    const classId = String(req.params.classId);
    if (isMySpaceScoreSheetGradeBookRoute(req)) {
      if (!(await assertMySpaceScoreSheetPermission(req, res, "canView", classId))) return;
    } else if (!(await assertClassReadable(req, res, classId))) return;
    try {
      const { id } = req.params;
      const [book] = await db
        .select({
          excludedStudentIds: classGradeBooks.excludedStudentIds,
          studentIds: classGradeBooks.studentIds,
          scoreSheetCategoryOrderSnapshot: classGradeBooks.scoreSheetCategoryOrderSnapshot,
          createdAt: classGradeBooks.createdAt,
        })
        .from(classGradeBooks)
        .where(eq(classGradeBooks.id, id))
        .limit(1);
      const scores = await db
        .select()
        .from(classGradeBookScores)
        .where(eq(classGradeBookScores.gradeBookId, id));
      const commentRows = await db
        .select()
        .from(classGradeBookStudentComments)
        .where(eq(classGradeBookStudentComments.gradeBookId, id));
      const studentComments: Record<string, string> = {};
      commentRows.forEach(row => { studentComments[row.studentId] = row.comment; });

      let studentIds = book?.studentIds ?? null;
      if (studentIds == null && book) {
        const legacyEnrollmentRows = await db
          .select({ studentId: studentClasses.studentId })
          .from(studentClasses)
          .where(and(
            eq(studentClasses.classId, req.params.classId),
            lte(studentClasses.createdAt, book.createdAt),
          ));
        studentIds = [
          ...new Set([
            ...legacyEnrollmentRows.map((row) => row.studentId),
            ...scores.map((row) => row.studentId),
            ...Object.keys(studentComments),
            ...(book.excludedStudentIds || []),
          ]),
        ];
      }

      res.json({
        scores,
        studentComments,
        excludedStudentIds: book?.excludedStudentIds || [],
        studentIds,
        scoreSheetCategoryOrderSnapshot: book?.scoreSheetCategoryOrderSnapshot ?? null,
      });
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  app.put([
    "/api/classes/:classId/grade-books/:id",
    "/api/my-space/score-sheet/classes/:classId/grade-books/:id",
  ], async (req, res) => {
    try {
      const { classId, id } = req.params;
      if (isMySpaceScoreSheetGradeBookRoute(req)) {
        if (!(await assertMySpaceScoreSheetPermission(req, res, "canEdit", String(classId)))) return;
      } else if (!(await assertScheduleMutationPermission(req, res, "canEdit"))) return;
      const userId = (req.user as any)?.id;
      const body = z.object({
        title: z.string().min(1).optional(),
        scoreSheetId: z.string().uuid().optional(),
        sessionId: z.string().uuid().nullable().optional(),
        published: z.boolean().optional(),
        excludedStudentIds: z.array(z.string().uuid()).optional(),
        studentIds: z.array(z.string().uuid()).optional(),
        studentComments: z.record(z.string()).optional(),
        scores: z.array(z.object({
          studentId: z.string().uuid(),
          categoryId: z.string().uuid(),
          score: z.string().nullable().optional(),
        })).optional(),
      }).parse(req.body);

      // Fetch current state before update to detect publish transition
      const [existing] = await db.select({
        published: classGradeBooks.published,
        title: classGradeBooks.title,
        classId: classGradeBooks.classId,
        scoreSheetId: classGradeBooks.scoreSheetId,
      })
        .from(classGradeBooks).where(eq(classGradeBooks.id, id)).limit(1);
      const wasPublished = existing?.published ?? false;

      // Keep a snapshot of the current per-student data so that a later
      // update of an already-published book only notifies students whose
      // score/comment data is new or changed.
      const existingScoreRows = await db
        .select({
          studentId: classGradeBookScores.studentId,
          categoryId: classGradeBookScores.categoryId,
          score: classGradeBookScores.score,
        })
        .from(classGradeBookScores)
        .where(eq(classGradeBookScores.gradeBookId, id));
      const existingCommentRows = await db
        .select({
          studentId: classGradeBookStudentComments.studentId,
          comment: classGradeBookStudentComments.comment,
        })
        .from(classGradeBookStudentComments)
        .where(eq(classGradeBookStudentComments.gradeBookId, id));

      type GradeBookStudentData = {
        scores: Record<string, string>;
        comment: string;
      };
      const existingStudentData = new Map<string, GradeBookStudentData>();
      for (const row of existingScoreRows) {
        const studentData = existingStudentData.get(row.studentId) || { scores: {}, comment: "" };
        const score = row.score == null ? "" : String(row.score).trim();
        if (score) studentData.scores[row.categoryId] = score;
        existingStudentData.set(row.studentId, studentData);
      }
      for (const row of existingCommentRows) {
        const studentData = existingStudentData.get(row.studentId) || { scores: {}, comment: "" };
        studentData.comment = row.comment?.trim() || "";
        existingStudentData.set(row.studentId, studentData);
      }

      const nextStudentData = new Map<string, GradeBookStudentData>(
        Array.from(existingStudentData.entries()).map(([studentId, data]) => [
          studentId,
          { scores: { ...data.scores }, comment: data.comment },
        ]),
      );

      if (body.scores !== undefined) {
        for (const studentData of nextStudentData.values()) {
          studentData.scores = {};
        }
        for (const scoreRow of body.scores) {
          const score = scoreRow.score == null ? "" : String(scoreRow.score).trim();
          if (!score) continue;
          const studentData = nextStudentData.get(scoreRow.studentId) || { scores: {}, comment: "" };
          studentData.scores[scoreRow.categoryId] = score;
          nextStudentData.set(scoreRow.studentId, studentData);
        }
      }

      if (body.studentComments !== undefined) {
        for (const studentData of nextStudentData.values()) {
          studentData.comment = "";
        }
        for (const [studentId, comment] of Object.entries(body.studentComments)) {
          const normalizedComment = comment?.trim() || "";
          if (!normalizedComment) continue;
          const studentData = nextStudentData.get(studentId) || { scores: {}, comment: "" };
          studentData.comment = normalizedComment;
          nextStudentData.set(studentId, studentData);
        }
      }

      const hasStudentData = (data: GradeBookStudentData | undefined) =>
        !!data && (Object.keys(data.scores).length > 0 || !!data.comment);
      const serializeStudentData = (data: GradeBookStudentData | undefined) =>
        JSON.stringify([
          Object.entries(data?.scores || {}).sort(([a], [b]) => a.localeCompare(b)),
          data?.comment || "",
        ]);

      // Validate: cannot publish if no scores and no comments
      if (body.published === true) {
        const hasScoresInPayload = body.scores && body.scores.length > 0;
        const hasCommentsInPayload = body.studentComments && Object.values(body.studentComments).some(c => c?.trim());
        if (!hasScoresInPayload && !hasCommentsInPayload) {
          return res.status(400).json({ message: "Cần nhập ít nhất một điểm hoặc nhận xét trước khi công bố bảng điểm" });
        }
      }

      const updateData: any = { updatedBy: userId, updatedAt: new Date() };
      if (body.title) updateData.title = body.title;
      if (body.scoreSheetId) {
        updateData.scoreSheetId = body.scoreSheetId;
        if (body.scoreSheetId !== existing?.scoreSheetId) {
          updateData.scoreSheetCategoryOrderSnapshot = null;
        }
      }
      if ('sessionId' in body) updateData.sessionId = body.sessionId;
      if ('published' in body) updateData.published = body.published;
      if ('excludedStudentIds' in body) updateData.excludedStudentIds = body.excludedStudentIds;
      if ('studentIds' in body) updateData.studentIds = body.studentIds;

      const [updated] = await db.update(classGradeBooks)
        .set(updateData)
        .where(eq(classGradeBooks.id, id))
        .returning();

      if (body.scores) {
        await db.delete(classGradeBookScores).where(eq(classGradeBookScores.gradeBookId, id));
        if (body.scores.length > 0) {
          await db.insert(classGradeBookScores).values(
            body.scores.map(s => ({
              gradeBookId: id,
              studentId: s.studentId,
              categoryId: s.categoryId,
              score: s.score || null,
            }))
          );
        }
      }

      if (body.studentComments !== undefined) {
        await db.delete(classGradeBookStudentComments).where(eq(classGradeBookStudentComments.gradeBookId, id));
        const commentEntries = Object.entries(body.studentComments).filter(([, c]) => c?.trim());
        if (commentEntries.length > 0) {
          await db.insert(classGradeBookStudentComments).values(
            commentEntries.map(([studentId, comment]) => ({
              gradeBookId: id,
              studentId,
              comment: comment.trim(),
            }))
          );
        }
      }

      res.json(updated);

      // Notify students when publishing for the first time, or when a
      // published book receives new/changed score or comment data.
      const nowPublished = 'published' in body ? body.published : wasPublished;
      if (nowPublished) {
        const resolvedTitle = body.title ?? existing?.title ?? "";
        const resolvedClassId = existing?.classId ?? classId;
        const excludedStudentIds = new Set(body.excludedStudentIds || []);
        const studentIds = Array.from(nextStudentData.keys()).filter((studentId) => {
          if (excludedStudentIds.has(studentId) || !hasStudentData(nextStudentData.get(studentId))) {
            return false;
          }

          // First publication sends to every student with data. For an
          // already-published book, only new/changed student data is sent.
          return !wasPublished || serializeStudentData(existingStudentData.get(studentId)) !== serializeStudentData(nextStudentData.get(studentId));
        });

        if (studentIds.length > 0) {
          sendGradeBookPublishedNotification(resolvedClassId, id, resolvedTitle, userId, studentIds)
            .catch(err => console.error("[GradeBookNotify] PUT error:", err));
        }
      }
    } catch (err: any) {
      if (err instanceof z.ZodError) return res.status(400).json(err.errors);
      res.status(500).json({ message: err.message });
    }
  });

  app.delete([
    "/api/classes/:classId/grade-books/:id",
    "/api/my-space/score-sheet/classes/:classId/grade-books/:id",
  ], async (req, res) => {
    try {
      const { classId, id } = req.params;
      if (isMySpaceScoreSheetGradeBookRoute(req)) {
        if (!(await assertMySpaceScoreSheetPermission(req, res, "canDelete", String(classId)))) return;
      } else if (!(await assertScheduleMutationPermission(req, res, "canDelete"))) return;
      await db.delete(classGradeBooks).where(eq(classGradeBooks.id, id));
      res.json({ success: true });
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  // Student Session Contents (Personalized content for individual students)
  app.post(api.classSessions.createStudentContent.path, async (req, res) => {
    try {
      if (!(await assertScheduleMutationPermission(req, res, "canCreate"))) return;
      const { insertStudentSessionContentSchema } = await import("@shared/schema");
      const input = insertStudentSessionContentSchema.parse(req.body);
      const content = await storage.createStudentSessionContent(input);
      res.status(201).json(content);
    } catch (err: any) {
      if (err instanceof z.ZodError) return res.status(400).json(err.errors);
      res.status(400).json({ message: err.message || "Không thể tạo nội dung cá nhân" });
    }
  });

  // GET /api/learning-overview/grade-books
  app.get("/api/learning-overview/grade-books", async (req, res) => {
    try {
      const page = Math.max(1, parseInt(String(req.query.page || "1")));
      const pageSize = Math.min(100, Math.max(1, parseInt(String(req.query.pageSize || "20"))));
      const offset = (page - 1) * pageSize;
      const search = String(req.query.search || "").trim();
      const classId = String(req.query.classId || "").trim();
      const createdById = String(req.query.createdById || "").trim();
      const updatedById = String(req.query.updatedById || "").trim();
      const locationId = String(req.query.locationId || "").trim();
      const publishedFilter = req.query.published;

      let whereClauses = sql`1=1`;
      if (search) whereClauses = sql`${whereClauses} AND (gb.title ILIKE ${'%' + search + '%'} OR c.name ILIKE ${'%' + search + '%'})`;
      if (classId) whereClauses = sql`${whereClauses} AND gb.class_id = ${classId}::uuid`;
      if (createdById) whereClauses = sql`${whereClauses} AND gb.created_by = ${createdById}::uuid`;
      if (updatedById) whereClauses = sql`${whereClauses} AND gb.updated_by = ${updatedById}::uuid`;
      if (locationId) whereClauses = sql`${whereClauses} AND c.location_id = ${locationId}::uuid`;
      if (publishedFilter === "true") whereClauses = sql`${whereClauses} AND gb.published = TRUE`;
      else if (publishedFilter === "false") whereClauses = sql`${whereClauses} AND gb.published = FALSE`;

      const [countRow] = (await db.execute(sql`
        SELECT COUNT(*)::int AS total
        FROM class_grade_books gb
        JOIN classes c ON c.id = gb.class_id
        WHERE ${whereClauses}
      `)).rows as any[];

      const rows = (await db.execute(sql`
        SELECT
          gb.id,
          gb.class_id,
          gb.title,
          gb.published,
          gb.created_at,
          gb.updated_at,
          gb.score_sheet_id,
          gb.session_id,
          c.name AS class_name,
          l.name AS location_name,
          ss.name AS score_sheet_name,
          COALESCE(cs.full_name, cu.username) AS created_by_name,
          COALESCE(us.full_name, uu.username) AS updated_by_name
        FROM class_grade_books gb
        JOIN classes c ON c.id = gb.class_id
        LEFT JOIN locations l ON l.id = c.location_id
        LEFT JOIN score_sheets ss ON ss.id = gb.score_sheet_id
        LEFT JOIN users cu ON cu.id = gb.created_by
        LEFT JOIN staff cs ON cs.user_id = gb.created_by
        LEFT JOIN users uu ON uu.id = gb.updated_by
        LEFT JOIN staff us ON us.user_id = gb.updated_by
        WHERE ${whereClauses}
        ORDER BY gb.created_at DESC
        LIMIT ${pageSize} OFFSET ${offset}
      `)).rows as any[];

      const locationRows = (await db.execute(sql`
        SELECT DISTINCT l.id, l.name FROM locations l
        JOIN classes c ON c.location_id = l.id
        JOIN class_grade_books gb ON gb.class_id = c.id
        ORDER BY l.name
      `)).rows as any[];

      const classRows = (await db.execute(sql`
        SELECT DISTINCT c.id, c.name
        FROM class_grade_books gb
        JOIN classes c ON c.id = gb.class_id
        ORDER BY c.name
      `)).rows as any[];

      const actorRows = (await db.execute(sql`
        SELECT
          actors.user_id AS id,
          COALESCE(MAX(s.full_name), u.username, actors.user_id::text) AS name
        FROM (
          SELECT created_by AS user_id
          FROM class_grade_books
          WHERE created_by IS NOT NULL
          UNION
          SELECT updated_by AS user_id
          FROM class_grade_books
          WHERE updated_by IS NOT NULL
        ) actors
        LEFT JOIN users u ON u.id = actors.user_id
        LEFT JOIN staff s ON s.user_id = actors.user_id
        GROUP BY actors.user_id, u.username
        ORDER BY name
      `)).rows as any[];

      res.json({
        data: rows.map((r) => ({
          id: r.id,
          classId: r.class_id,
          title: r.title,
          published: r.published,
          createdAt: r.created_at,
          updatedAt: r.updated_at,
          scoreSheetId: r.score_sheet_id || null,
          sessionId: r.session_id || null,
          className: r.class_name,
          locationName: r.location_name || "—",
          scoreSheetName: r.score_sheet_name || "—",
          createdByName: r.created_by_name || "—",
          updatedByName: r.updated_by_name || "—",
        })),
        total: countRow?.total ?? 0,
        page,
        pageSize,
        locations: locationRows.map((l) => ({ id: l.id, name: l.name })),
        classes: classRows.map((c) => ({ id: c.id, name: c.name })),
        actors: actorRows.map((actor) => ({ id: actor.id, name: actor.name })),
      });
    } catch (err: any) {
      console.error("Grade books overview error:", err);
      res.status(500).json({ message: err.message || "Lỗi khi tải bảng điểm" });
    }
  });

  // GET /api/learning-overview/cho-bu-bao-luu (server-side paginated by class)
  app.get("/api/learning-overview/cho-bu-bao-luu", async (req, res) => {
    try {
      const page = Math.max(1, parseInt(String(req.query.page || "1")));
      const pageSize = Math.min(50, Math.max(20, parseInt(String(req.query.pageSize || "20"))));
      const offset = (page - 1) * pageSize;
      const upperBound = offset + pageSize;
      const readQueryArray = (value: unknown): string[] => {
        const values = Array.isArray(value) ? value : [value];
        return values
          .flatMap((item) => typeof item === "string" ? item.split(",") : [])
          .map((item) => item.trim())
          .filter(Boolean);
      };
      const search = String(req.query.search || "").trim();
      const dateFrom = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.dateFrom || ""))
        ? String(req.query.dateFrom)
        : "";
      const dateTo = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.dateTo || ""))
        ? String(req.query.dateTo)
        : "";
      const classIds = readQueryArray(req.query.classes);
      const teacherIds = readQueryArray(req.query.teachers);
      const studentIds = readQueryArray(req.query.students);

      const filterConditions = [
        sql`ss.attendance_status IN ('makeup_wait', 'paused')`,
      ];
      if (search) {
        const searchPattern = `%${search}%`;
        filterConditions.push(sql`(s.full_name ILIKE ${searchPattern} OR s.code ILIKE ${searchPattern})`);
      }
      if (dateFrom) filterConditions.push(sql`cs.session_date >= ${dateFrom}::date`);
      if (dateTo) filterConditions.push(sql`cs.session_date <= ${dateTo}::date`);
      if (classIds.length > 0) {
        filterConditions.push(sql`ss.class_id IN (${sql.join(classIds.map((id) => sql`${id}::uuid`), sql`, `)})`);
      }
      if (teacherIds.length > 0) {
        filterConditions.push(sql`cs.teacher_ids && ARRAY[${sql.join(teacherIds.map((id) => sql`${id}::uuid`), sql`, `)}]::uuid[]`);
      }
      if (studentIds.length > 0) {
        filterConditions.push(sql`ss.student_id IN (${sql.join(studentIds.map((id) => sql`${id}::uuid`), sql`, `)})`);
      }
      const whereSql = sql.join(filterConditions, sql` AND `);

      const result = await db.execute(sql`
        WITH class_list AS (
          SELECT DISTINCT c.id AS class_id, c.name AS class_name
          FROM student_sessions ss
          JOIN students s ON s.id = ss.student_id
          JOIN classes c ON c.id = ss.class_id
          JOIN class_sessions cs ON cs.id = ss.class_session_id
          WHERE ${whereSql}
        ),
        paginated_classes AS (
          SELECT *,
            COUNT(*) OVER() AS total_count,
            ROW_NUMBER() OVER(ORDER BY class_name) AS row_num
          FROM class_list
        ),
        selected_classes AS (
          SELECT * FROM paginated_classes
          WHERE row_num > ${offset} AND row_num <= ${upperBound}
        )
        SELECT
          ss.id,
          s.id AS student_id,
          s.full_name AS student_name,
          s.code AS student_code,
          s.account_status,
          sc.class_id,
          sc.class_name,
           ss.class_session_id,
          sc.total_count,
          sc.row_num,
          cs.session_index,
          cs.session_date,
          st.name AS shift_name,
          st.start_time,
          st.end_time,
          ss.attendance_status,
          (
            SELECT string_agg(sf.full_name, ', ')
            FROM staff sf
            WHERE sf.id = ANY(cs.teacher_ids)
          ) AS teacher_names
        FROM student_sessions ss
        JOIN students s ON s.id = ss.student_id
        JOIN selected_classes sc ON sc.class_id = ss.class_id
        JOIN class_sessions cs ON cs.id = ss.class_session_id
        LEFT JOIN shift_templates st ON st.id = cs.shift_template_id
        WHERE ${whereSql}
        ORDER BY sc.row_num, CASE WHEN s.account_status = 'Không hoạt động' THEN 1 ELSE 0 END, cs.session_date DESC, s.full_name
      `);

      const rows = result.rows as any[];
      const total = rows.length > 0 ? parseInt(rows[0].total_count) : 0;

      const [classOptions, teacherOptions, studentOptions] = await Promise.all([
        db.execute(sql`
          SELECT DISTINCT c.id, c.name AS label
          FROM student_sessions ss
          JOIN classes c ON c.id = ss.class_id
          WHERE ss.attendance_status IN ('makeup_wait', 'paused')
          ORDER BY c.name
        `),
        db.execute(sql`
          SELECT DISTINCT sf.id, sf.full_name AS label
          FROM student_sessions ss
          JOIN class_sessions cs ON cs.id = ss.class_session_id
          JOIN staff sf ON sf.id = ANY(cs.teacher_ids)
          WHERE ss.attendance_status IN ('makeup_wait', 'paused')
          ORDER BY sf.full_name
        `),
        db.execute(sql`
          SELECT DISTINCT s.id,
            CASE
              WHEN s.code IS NOT NULL AND s.code <> '' THEN s.full_name || ' (' || s.code || ')'
              ELSE s.full_name
            END AS label
          FROM student_sessions ss
          JOIN students s ON s.id = ss.student_id
          WHERE ss.attendance_status IN ('makeup_wait', 'paused')
          ORDER BY label
        `),
      ]);

      const classMap = new Map<string, { classId: string; className: string; rowNum: number; rows: any[] }>();
      for (const row of rows) {
        if (!classMap.has(row.class_id)) {
          classMap.set(row.class_id, { classId: row.class_id, className: row.class_name, rowNum: parseInt(row.row_num), rows: [] });
        }
        classMap.get(row.class_id)!.rows.push({
          id: row.id,
          studentId: row.student_id,
           classId: row.class_id,
           classSessionId: row.class_session_id,
          studentName: row.student_name,
          studentCode: row.student_code,
          sessionIndex: row.session_index,
          sessionDate: row.session_date,
          shiftName: row.shift_name || "—",
          startTime: row.start_time || null,
          endTime: row.end_time || null,
          attendanceStatus: row.attendance_status,
          teacherNames: row.teacher_names || "—",
        });
      }

      const data = Array.from(classMap.values())
        .sort((a, b) => a.rowNum - b.rowNum)
        .map(({ rowNum, ...cls }) => ({ ...cls, totalSessions: cls.rows.length }));

      res.json({
        data,
        total,
        page,
        pageSize,
        availableClasses: classOptions.rows,
        availableTeachers: teacherOptions.rows,
        availableStudents: studentOptions.rows,
      });
    } catch (err: any) {
      console.error("Cho bu bao luu error:", err);
      res.status(500).json({ message: err.message || "Lỗi khi tải dữ liệu" });
    }
  });

  // ─── Teacher Attendance (Chấm công giáo viên) ────────────────────────────
  app.get("/api/learning-overview/teacher-attendance", async (req, res) => {
    try {
      const user = req.user as { username?: string } | undefined;
      const isSuperAdmin = req.isSuperAdmin === true || user?.username === "admin";
      const permission = isSuperAdmin
        ? { canView: true, canViewAll: true }
        : await storage.getEffectivePermissions(
            req.roleIds ?? [],
            "/learning-overview#cham-cong-giao-vien",
          );
      const access = resolveTeacherAttendanceScope({
        isSuperAdmin,
        permission,
        staffId: req.staffId,
      });
      if (!access.allowed) {
        return res.status(403).json({ message: "Bạn không có quyền xem chấm công giáo viên." });
      }
      const staffScopeSql = access.staffId
        ? sql`AND sf.id = ${access.staffId}::uuid`
        : sql``;

      const today = new Date().toISOString().split("T")[0];
      const dateFrom = String(req.query.dateFrom || today);
      const dateTo = String(req.query.dateTo || today);
      const search = String(req.query.search || "").trim();
      const page = Math.max(1, parseInt(String(req.query.page || "1")));
      const pageSize = Math.min(200, Math.max(1, parseInt(String(req.query.pageSize || "50"))));
      const offset = (page - 1) * pageSize;

      const searchSql = search
        ? sql`AND (sf.full_name ILIKE ${'%' + search + '%'} OR c.name ILIKE ${'%' + search + '%'})`
        : sql``;

      const [countRow] = (await db.execute(sql`
        SELECT COUNT(*)::int AS total
        FROM class_sessions cs
        JOIN classes c ON c.id = cs.class_id
        JOIN shift_templates st ON st.id = cs.shift_template_id
        JOIN staff sf ON sf.id = ANY(cs.teacher_ids)
        WHERE cs.session_date BETWEEN ${dateFrom}::date AND ${dateTo}::date
          AND cs.status != 'cancelled'
          ${staffScopeSql}
          ${searchSql}
      `)).rows as any[];

      const rows = (await db.execute(sql`
        SELECT
          cs.id AS session_id,
          cs.session_date,
          cs.weekday,
          c.id AS class_id,
          c.name AS class_name,
          st.start_time,
          st.end_time,
          sf.id AS staff_id,
          sf.full_name AS teacher_name,
          ta.check_in_at,
          ta.check_out_at,
          ta.note
        FROM class_sessions cs
        JOIN classes c ON c.id = cs.class_id
        JOIN shift_templates st ON st.id = cs.shift_template_id
        JOIN staff sf ON sf.id = ANY(cs.teacher_ids)
        LEFT JOIN teacher_attendance ta ON ta.class_session_id = cs.id AND ta.staff_id = sf.id
        WHERE cs.session_date BETWEEN ${dateFrom}::date AND ${dateTo}::date
          AND cs.status != 'cancelled'
          ${staffScopeSql}
          ${searchSql}
        ORDER BY cs.session_date ASC, st.start_time ASC, sf.full_name ASC
        LIMIT ${pageSize} OFFSET ${offset}
      `)).rows as any[];

      res.json({
        rows: rows.map((r: any) => ({
          sessionId: r.session_id,
          sessionDate: r.session_date,
          weekday: r.weekday,
          classId: r.class_id,
          className: r.class_name,
          startTime: r.start_time,
          endTime: r.end_time,
          staffId: r.staff_id,
          teacherName: r.teacher_name,
          checkInAt: r.check_in_at ? new Date(r.check_in_at).toISOString() : null,
          checkOutAt: r.check_out_at ? new Date(r.check_out_at).toISOString() : null,
          note: r.note || "",
        })),
        total: countRow?.total ?? 0,
        page,
        pageSize,
      });
    } catch (err: any) {
      console.error("Teacher attendance overview error:", err);
      res.status(500).json({ message: err.message || "Lỗi khi tải dữ liệu chấm công" });
    }
  });

  app.put("/api/learning-overview/teacher-attendance/:sessionId/:staffId", async (req, res) => {
    try {
      const { sessionId, staffId } = req.params;
      const body = z.object({
        checkInAt: z.string().nullable().optional(),
        checkOutAt: z.string().nullable().optional(),
        note: z.string().optional(),
      }).parse(req.body);

      const checkIn = body.checkInAt ? new Date(body.checkInAt) : null;
      const checkOut = body.checkOutAt ? new Date(body.checkOutAt) : null;

      await db.execute(sql`
        INSERT INTO teacher_attendance (class_session_id, staff_id, check_in_at, check_out_at, note, updated_at)
        VALUES (
          ${sessionId}::uuid,
          ${staffId}::uuid,
          ${checkIn},
          ${checkOut},
          ${body.note ?? null},
          NOW()
        )
        ON CONFLICT (class_session_id, staff_id) DO UPDATE SET
          check_in_at = EXCLUDED.check_in_at,
          check_out_at = EXCLUDED.check_out_at,
          note = EXCLUDED.note,
          updated_at = NOW()
      `);

      res.json({ success: true });
    } catch (err: any) {
      if (err instanceof z.ZodError) return res.status(400).json(err.errors);
      res.status(500).json({ message: err.message || "Lỗi khi lưu chấm công" });
    }
  });

  // GET /api/learning-overview/assignments
  // Admin view: all homework + exam assignments across all classes (no teacher filter)
  app.get("/api/learning-overview/assignments", async (req, res) => {
    try {
      const { month, dateFrom: qDateFrom, dateTo: qDateTo } = req.query as {
        month?: string; dateFrom?: string; dateTo?: string;
      };

      let dateFrom: string;
      let dateTo: string;
      let monthStr: string;

      if (qDateFrom && qDateTo) {
        dateFrom = qDateFrom;
        dateTo = qDateTo;
        monthStr = qDateFrom.substring(0, 7);
      } else {
        const now = new Date();
        const target = month ? new Date(`${month}-01`) : new Date(now.getFullYear(), now.getMonth(), 1);
        const y = target.getFullYear();
        const m = target.getMonth();
        const lastDay = new Date(y, m + 1, 0).getDate();
        dateFrom = `${y}-${String(m + 1).padStart(2, "0")}-01`;
        dateTo = `${y}-${String(m + 1).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
        monthStr = `${y}-${String(m + 1).padStart(2, "0")}`;
      }

      const allowedLocationIds = await getAllowedLocationIds(req);

      // Homework rows
      const hwConditions: any[] = [
        inArray(sessionContents.contentType, ["homework", "Bài tập về nhà"]),
        gte(classSessions.sessionDate, dateFrom),
        lte(classSessions.sessionDate, dateTo),
      ];
      if (allowedLocationIds !== null && allowedLocationIds.length > 0) {
        hwConditions.push(inArray(classes.locationId, allowedLocationIds));
      }

      const hwRows = await db
        .select({
          classSessionId: classSessions.id,
          teacherIds: classSessions.teacherIds,
          sessionDate: classSessions.sessionDate,
          weekday: classSessions.weekday,
          sessionIndex: classSessions.sessionIndex,
          startTime: shiftTemplates.startTime,
          endTime: shiftTemplates.endTime,
          className: classes.name,
          classCode: classes.classCode,
          homeworkId: sessionContents.id,
          generalTitle: sessionContents.title,
          generalDescription: sessionContents.description,
          studentId: studentSessions.studentId,
          personalTitle: studentSessionContents.customTitle,
          personalDescription: studentSessionContents.customDescription,
          submissionStatus: studentSessionContents.status,
          submissionContent: studentSessionContents.submissionContent,
          submissionAttachments: studentSessionContents.submissionAttachments,
          studentSessionContentId: studentSessionContents.id,
          score: studentSessionContents.score,
          gradingComment: studentSessionContents.gradingComment,
          gradedByUserId: studentSessionContents.gradedByUserId,
          programAttachments: courseProgramContents.attachments,
        })
        .from(classSessions)
        .innerJoin(classes, eq(classSessions.classId, classes.id))
        .innerJoin(shiftTemplates, eq(classSessions.shiftTemplateId, shiftTemplates.id))
        .innerJoin(sessionContents, and(
          eq(sessionContents.classSessionId, classSessions.id),
          inArray(sessionContents.contentType, ["homework", "Bài tập về nhà"])
        ))
        .innerJoin(studentSessions, eq(studentSessions.classSessionId, classSessions.id))
        .leftJoin(studentSessionContents, and(
          eq(studentSessionContents.sessionContentId, sessionContents.id),
          eq(studentSessionContents.studentId, studentSessions.studentId)
        ))
        .leftJoin(courseProgramContents, sql`${sessionContents.resourceUrl} = ${courseProgramContents.id}::text`)
        .where(and(...hwConditions))
        .orderBy(classSessions.sessionDate, shiftTemplates.startTime);

      // Exam rows
      const examConditions: any[] = [
        inArray(sessionContents.contentType, ["Bài kiểm tra", "exam"]),
        gte(classSessions.sessionDate, dateFrom),
        lte(classSessions.sessionDate, dateTo),
      ];
      if (allowedLocationIds !== null && allowedLocationIds.length > 0) {
        examConditions.push(inArray(classes.locationId, allowedLocationIds));
      }

      const examRawRows = await db
        .select({
          classSessionId: classSessions.id,
          teacherIds: classSessions.teacherIds,
          classId: classes.id,
          sessionDate: classSessions.sessionDate,
          weekday: classSessions.weekday,
          sessionIndex: classSessions.sessionIndex,
          startTime: shiftTemplates.startTime,
          endTime: shiftTemplates.endTime,
          className: classes.name,
          classCode: classes.classCode,
          examContentId: sessionContents.id,
          examTitle: sessionContents.title,
          examResourceUrl: sessionContents.resourceUrl,
          studentId: studentSessions.studentId,
          submissionId: examSubmissions.id,
          submissionScore: examSubmissions.adjustedScore,
          submissionComment: examSubmissions.comment,
          gradedByUserId: examSubmissions.gradedByUserId,
        })
        .from(classSessions)
        .innerJoin(classes, eq(classSessions.classId, classes.id))
        .innerJoin(shiftTemplates, eq(classSessions.shiftTemplateId, shiftTemplates.id))
        .innerJoin(sessionContents, and(
          eq(sessionContents.classSessionId, classSessions.id),
          inArray(sessionContents.contentType, ["Bài kiểm tra", "exam"])
        ))
        .innerJoin(studentSessions, eq(studentSessions.classSessionId, classSessions.id))
        .leftJoin(examSubmissions, and(
          sql`${examSubmissions.examId}::text = ${sessionContents.resourceUrl}`,
          eq(examSubmissions.studentId, studentSessions.studentId),
          sql`(${examSubmissions.classId} = ${classes.id} OR ${examSubmissions.classId} IS NULL)`
        ))
        .where(and(...examConditions))
        .orderBy(classSessions.sessionDate, shiftTemplates.startTime);

      // Batch-fetch student names
      const allStudentIds = [
        ...new Set([...hwRows.map(r => r.studentId), ...examRawRows.map(r => r.studentId)])
      ].filter(Boolean) as string[];
      const studentRows = allStudentIds.length
        ? await db.select({ id: students.id, fullName: students.fullName, code: students.code })
            .from(students).where(inArray(students.id, allStudentIds))
        : [];
      const studentNameMap = new Map<string, string>(
        studentRows.map(s => [s.id, s.fullName || s.code || s.id])
      );
      const teacherIds = [...new Set([
        ...hwRows.flatMap((row) => row.teacherIds ?? []),
        ...examRawRows.flatMap((row) => row.teacherIds ?? []),
      ])];
      const graderUserIds = [...new Set([
        ...hwRows.map((row) => row.gradedByUserId),
        ...examRawRows.map((row) => row.gradedByUserId),
      ].filter((id): id is string => Boolean(id)))];
      const [teacherRows, graderRows] = await Promise.all([
        teacherIds.length
          ? db.select({ id: staff.id, fullName: staff.fullName, code: staff.code })
              .from(staff).where(inArray(staff.id, teacherIds))
          : Promise.resolve([]),
        graderUserIds.length
          ? db.select({
              userId: users.id,
              username: users.username,
              fullName: staff.fullName,
              staffCode: staff.code,
            })
              .from(users)
              .leftJoin(staff, eq(staff.userId, users.id))
              .where(inArray(users.id, graderUserIds))
          : Promise.resolve([]),
      ]);
      const teacherNameMap = new Map(teacherRows.map((row) => [row.id, row.fullName || row.code]));
      const graderNameMap = new Map(graderRows.map((row) => [
        row.userId,
        row.fullName || row.staffCode || row.username,
      ]));

      function parseHomeworkAttachments(raw: Array<string | { name: string; url: string }> | null): { name: string; url: string }[] {
        if (!raw || raw.length === 0) return [];
        return raw.map((entry) => {
          if (typeof entry !== "string") return { name: (entry as any).name ?? "", url: (entry as any).url ?? "" };
          const sep = entry.indexOf("||");
          if (sep === -1) return { name: entry, url: entry };
          return { name: entry.substring(0, sep), url: entry.substring(sep + 2) };
        });
      }

      const homeworkResult: any[] = hwRows.map(r => ({
        classSessionId: r.classSessionId,
        teacherNames: (r.teacherIds ?? []).map((id) => teacherNameMap.get(id)).filter(Boolean),
        className: r.className,
        classCode: r.classCode,
        sessionDate: r.sessionDate,
        weekday: r.weekday,
        startTime: r.startTime,
        endTime: r.endTime,
        sessionIndex: r.sessionIndex,
        studentId: r.studentId,
        studentName: studentNameMap.get(r.studentId) ?? r.studentId,
        itemType: "BTVN" as const,
        homeworkId: r.homeworkId,
        homeworkTitle: r.personalTitle || r.generalTitle,
        homeworkDescription: r.personalDescription || r.generalDescription,
        isPersonalized: !!(r.personalTitle || r.personalDescription),
        submissionStatus: (r.submissionStatus === "submitted" ? "submitted" : "pending") as "submitted" | "pending",
        submissionContent: r.submissionContent ?? null,
        submissionAttachments: parseHomeworkAttachments(r.submissionAttachments as string[] | null),
        homeworkAttachments: parseHomeworkAttachments(r.programAttachments as string[] | null),
        studentSessionContentId: r.studentSessionContentId ?? null,
        score: r.score ?? null,
        comment: r.gradingComment ?? null,
        graderName: r.gradedByUserId ? graderNameMap.get(r.gradedByUserId) ?? null : null,
        examId: null,
      }));

      // Deduplicate exam rows
      const examDeduped = new Map<string, typeof examRawRows[0]>();
      for (const r of examRawRows) {
        const key = `${r.classSessionId}:${r.examContentId}:${r.studentId}`;
        const existing = examDeduped.get(key);
        if (!existing) {
          examDeduped.set(key, r);
        } else if (r.submissionId && !existing.submissionId) {
          examDeduped.set(key, r);
        }
      }

      const examResult: any[] = [...examDeduped.values()].map(r => ({
        classSessionId: r.classSessionId,
        teacherNames: (r.teacherIds ?? []).map((id) => teacherNameMap.get(id)).filter(Boolean),
        classId: r.classId,
        className: r.className,
        classCode: r.classCode,
        sessionDate: r.sessionDate,
        weekday: r.weekday,
        startTime: r.startTime,
        endTime: r.endTime,
        sessionIndex: r.sessionIndex,
        studentId: r.studentId,
        studentName: studentNameMap.get(r.studentId) ?? r.studentId,
        itemType: "Bài kiểm tra" as const,
        homeworkId: r.examContentId,
        homeworkTitle: r.examTitle,
        homeworkDescription: null,
        homeworkAttachments: [],
        isPersonalized: false,
        submissionStatus: r.submissionId ? "submitted" as const : "pending" as const,
        submissionContent: null,
        submissionAttachments: [],
        studentSessionContentId: null,
        score: r.submissionScore ?? null,
        comment: r.submissionComment ?? null,
        graderName: r.gradedByUserId ? graderNameMap.get(r.gradedByUserId) ?? null : null,
        examId: r.examResourceUrl || r.examContentId,
        submissionId: r.submissionId ?? null,
      }));

      const result = [...homeworkResult, ...examResult].sort((a, b) => {
        const dateCmp = String(a.sessionDate).localeCompare(String(b.sessionDate));
        if (dateCmp !== 0) return dateCmp;
        return String(a.startTime).localeCompare(String(b.startTime));
      });

      res.json({ rows: result, month: monthStr });
    } catch (err: any) {
      console.error("Learning overview assignments error:", err);
      res.status(500).json({ message: err.message || "Lỗi khi tải bài tập" });
    }
  });

  // ─── Activity Logs ────────────────────────────────────────────────────────
  app.get("/api/activity-logs", async (req, res) => {
    try {
      const classId = req.query.classId as string | undefined;
      const scope = req.query.scope === "education-config" ? "education-config" as const
        : req.query.scope === "settings" ? "settings" as const : undefined;
      const limit = req.query.limit ? parseInt(req.query.limit as string) : 200;
      const offset = req.query.offset ? parseInt(req.query.offset as string) : 0;
      const logs = await getActivityLogs({
        classId,
        onlyClassLogs: !classId && !scope,
        scope,
        limit,
        offset,
      });
      res.json(logs);
    } catch (err: any) {
      res.status(500).json({ message: err.message || "Lỗi khi tải nhật ký" });
    }
  });

  app.post("/api/activity-logs", async (req, res) => {
    try {
      const userId = (req.user as any)?.id ?? null;
      const body = z.object({
        locationId: z.string().uuid().optional().nullable(),
        classId: z.string().uuid().optional().nullable(),
        action: z.string().min(1),
        oldContent: z.string().optional().nullable(),
        newContent: z.string().optional().nullable(),
      }).parse(req.body);
      const log = await createActivityLog({ userId, ...body });
      res.status(201).json(log);
    } catch (err: any) {
      res.status(400).json({ message: err.message || "Lỗi khi tạo nhật ký" });
    }
  });

  // ---------------------------------------------------------------------------
  // POST /api/classes/:id/close
  // Xóa tất cả buổi học từ closeDate trở đi, đổi trạng thái lớp → "closed"
  // ---------------------------------------------------------------------------
  app.post(api.classes.close.path, async (req, res) => {
    try {
      const classId = req.params.id;
      const userId = (req.user as any)?.id ?? null;
      const { closeDate } = req.body as { closeDate?: string };
      if (!closeDate) return res.status(400).json({ message: "Thiếu closeDate" });

      // Lấy thông tin lớp
      const [cls] = await db.select({
        name: classes.name,
        classCode: classes.classCode,
        locationId: classes.locationId,
        managerIds: classes.managerIds,
        teacherIds: classes.teacherIds,
      }).from(classes).where(eq(classes.id, classId)).limit(1);
      if (!cls) return res.status(404).json({ message: "Không tìm thấy lớp" });

      // Đếm số buổi sẽ bị xóa (để trả về cho client)
      const toDelete = await db.select({ id: classSessions.id })
        .from(classSessions)
        .where(and(
          eq(classSessions.classId, classId),
          gte(classSessions.sessionDate, closeDate),
        ));

      // Xóa hẳn các buổi học từ closeDate trở đi (phải xóa student_sessions trước do FK)
      if (toDelete.length > 0) {
        const deleteIds = toDelete.map(s => s.id);
        // 1. Xóa student_sessions liên quan
        await db.delete(studentSessions).where(inArray(studentSessions.classSessionId, deleteIds));
        // 2. Xóa class_sessions
        await db.delete(classSessions).where(inArray(classSessions.id, deleteIds));
      }

      // Đổi trạng thái lớp → "closed"
      await db.update(classes)
        .set({ status: "closed", updatedAt: new Date() })
        .where(eq(classes.id, classId));

      // Activity log
      await createActivityLog({
        userId,
        locationId: cls.locationId ?? null,
        classId,
        action: "close_class",
        oldContent: null,
        newContent: `Đóng lớp từ ngày ${closeDate}. Đã xóa ${toDelete.length} buổi học từ ngày này trở đi.`,
      });

      emitCalendarUpdateForClass(classId).catch(() => {});
      res.json({ success: true, deletedCount: toDelete.length });
    } catch (err: any) {
      console.error("[CloseClass]", err);
      res.status(500).json({ message: err.message || "Không thể đóng lớp" });
    }
  });
}

export { createActivityLog };
