import type { Express } from "express";
import { storage } from "../storage";
import { distributeInvoiceFeeToSessions } from "../storage/invoice-session-allocation.storage";
import {
  createWalletEntry,
  getNetWalletAmountByInvoiceAndCategory,
  getStudentWalletBalance,
} from "../storage/wallet.storage";
import { saveInvoiceCommissions, getInvoiceFilterOptions, getThuChiReportEntries, getNextLocationCode, getAvailableFinanceVouchers, bulkUpdateInvoiceVat } from "../storage/finance.storage";
import { createInvoiceAuditLog } from "../storage/invoice-audit-log.storage";
import { createIssueReceiptsForInvoice, cancelIssueReceiptForInvoice } from "./store-issue-receipt.routes";
import { allocateInvoiceWalletAmountsToSchedules } from "../utils/invoice-schedule-wallet";
import { computeTuitionWalletAmount, sumTuitionInvoiceItemSubtotals } from "../utils/tuition-wallet";
import { getFundTransactionPrefix } from "../utils/fund-transaction-code";
import { buildFundTransactionCopy, deriveFundTransactionAmount } from "../utils/fund-transaction-source";
import { getProjectedFundBalanceCents } from "@shared/fund-transaction-balance";

import { z } from "zod";
import {
  insertInvoiceSchema,
  insertInvoiceItemSchema,
  insertInvoicePaymentScheduleSchema,
  insertFinanceVoucherSchema,
} from "@shared/schema";
import { db, pool } from "../db";
import {
  staff,
  classes,
  invoices,
  invoicePaymentSchedule,
  students,
  studentLocations,
  classSessions,
  courseFeePackages,
  financeFunds,
  financeFundGroups,
  financeFundTransactions,
  financeFundTransactionAuditLogs,
  locations,
  users,
} from "@shared/schema";
import { eq, ne, asc, desc, sql, and, isNotNull, isNull, gte, lte, inArray, ilike, or, notExists } from "drizzle-orm";
import { getEffectivePermissions } from "../storage/permissions.storage";
import { ensureVirtualAccount } from "../services/bidv/bidv-virtual-account.service";
import { resolveInvoiceRecipientUserIds, sendInvoiceCreatedNotification, sendInvoicePaidNotification } from "../lib/invoice-notification";
import {
  INVOICE_PAID_DATE_EDIT_PERMISSION,
  INVOICE_VISIBILITY_PERMISSIONS,
  getInvoiceStatusActionPermission,
  invoiceStatusMatchesVisibilityPermission,
  type InvoiceVisibilityPermission,
} from "@shared/invoice-visibility-permissions";
import { isInvoiceVatRate } from "@shared/invoice-vat";

async function generateNextSettleCode(locationId?: string | null): Promise<string> {
  return getNextLocationCode(locationId, "KT");
}

async function resolveCreatorName(userId: string | undefined | null): Promise<string | null> {
  if (!userId) return null;
  const [row] = await db.select({ fullName: staff.fullName }).from(staff).where(eq(staff.userId, userId)).limit(1);
  return row?.fullName ?? null;
}

async function resolveClassName(classId: string | undefined | null): Promise<string | null> {
  if (!classId) return null;
  const [row] = await db.select({ name: classes.name }).from(classes).where(eq(classes.id, classId)).limit(1);
  return row?.name ?? null;
}

// resolveInvoiceRecipientUserIds và sendInvoicePaidNotification đã được chuyển sang
// server/lib/invoice-notification.ts và import ở trên.

const STATUS_LABEL: Record<string, string> = {
  paid: "Đã thanh toán",
  confirmed: "Đã xác nhận",
  unpaid: "Chưa thanh toán",
  partial: "Thanh toán một phần",
  debt: "Công nợ",
  cancelled: "Đã huỷ",
};

const isPaidInvoiceStatus = (status: string | null | undefined): boolean =>
  status === "paid" || status === "confirmed";

async function getFundVoucherStatusChangeBlockMessage(
  invoiceId: string,
  invoiceScheduleId?: string,
): Promise<string | null> {
  const linkedVouchers = await db.select({
    id: financeFundTransactions.id,
    voucherCode: financeFundTransactions.voucherCode,
  }).from(financeFundTransactions).where(
    invoiceScheduleId
      ? eq(financeFundTransactions.invoiceScheduleId, invoiceScheduleId)
      : eq(financeFundTransactions.invoiceId, invoiceId),
  );
  if (linkedVouchers.length === 0) return null;

  const codes = [...new Set(linkedVouchers.map(row =>
    row.voucherCode?.trim() || row.id.slice(0, 8).toUpperCase(),
  ))];
  if (codes.length === 1) {
    return `Hóa đơn đang liên kết với Phiếu Nhập xuất quỹ: ${codes[0]}. Vui lòng xóa/sửa phiếu ${codes[0]} bỏ liên kết để thực hiện được thao tác chuyển này.`;
  }
  return `Hóa đơn đang liên kết với các Phiếu Nhập xuất quỹ: ${codes.join(", ")}. Vui lòng xóa/sửa các phiếu ${codes.join(", ")} bỏ liên kết để thực hiện được thao tác chuyển này.`;
}

function getFundTransactionAuditSnapshot(transaction: typeof financeFundTransactions.$inferSelect) {
  return {
    voucherCode: transaction.voucherCode,
    invoiceCode: transaction.invoiceCode,
    invoiceId: transaction.invoiceId,
    invoiceScheduleId: transaction.invoiceScheduleId,
    locationId: transaction.locationId,
    fundId: transaction.fundId,
    destinationFundId: transaction.destinationFundId,
    kind: transaction.kind,
    title: transaction.title,
    amount: transaction.amount,
    status: transaction.status,
    recipientName: transaction.recipientName,
    description: transaction.description,
    createdAt: transaction.createdAt,
  };
}

async function ensureFundBalanceAfterStatusChange(
  tx: any,
  input: {
    transactionId: string | null;
    fundId: string;
    destinationFundId?: string | null;
    kind: string;
    amount: string | number;
    targetStatus: "pending" | "confirmed";
  },
) {
  const fundIds = [...new Set([input.fundId, input.destinationFundId].filter((id): id is string => Boolean(id)))];
  const funds = await tx.select({ id: financeFunds.id }).from(financeFunds)
    .where(inArray(financeFunds.id, fundIds))
    .orderBy(asc(financeFunds.id))
    .for("update");
  if (funds.length !== fundIds.length) {
    const error = new Error("Không tìm thấy quỹ để kiểm tra số dư.") as Error & { status?: number };
    error.status = 409;
    throw error;
  }

  const amountCents = Math.round(Number(input.amount) * 100);
  const getBalanceWithoutTransaction = async (fundId: string) => {
    const [balanceRow] = await tx.select({
      balance: sql<string>`COALESCE(SUM(
        CASE
          WHEN ${financeFundTransactions.kind} = 'Nhập quỹ' THEN ${financeFundTransactions.amount}
          WHEN ${financeFundTransactions.kind} = 'Chuyển quỹ'
            AND ${financeFundTransactions.destinationFundId} = ${fundId} THEN ${financeFundTransactions.amount}
          ELSE -${financeFundTransactions.amount}
        END
      ), 0)::text`,
    }).from(financeFundTransactions).where(and(
      or(
        eq(financeFundTransactions.fundId, fundId),
        and(
          eq(financeFundTransactions.kind, "Chuyển quỹ"),
          eq(financeFundTransactions.destinationFundId, fundId),
        ),
      ),
      eq(financeFundTransactions.status, "confirmed"),
      ...(input.transactionId ? [ne(financeFundTransactions.id, input.transactionId)] : []),
    ));
    return Math.round(Number(balanceRow?.balance ?? 0) * 100);
  };

  const sourceBalanceCents = await getBalanceWithoutTransaction(input.fundId);
  const projectedSourceCents = getProjectedFundBalanceCents(
    sourceBalanceCents,
    input.kind,
    amountCents,
    input.targetStatus,
    "source",
  );
  if (projectedSourceCents < 0) {
    const error = new Error("Không thể chuyển trạng thái vì số dư quỹ sau thao tác sẽ âm; quỹ gốc không đủ.") as Error & { status?: number };
    error.status = 409;
    throw error;
  }

  if (input.kind === "Chuyển quỹ" && input.destinationFundId) {
    const destinationBalanceCents = await getBalanceWithoutTransaction(input.destinationFundId);
    const projectedDestinationCents = getProjectedFundBalanceCents(
      destinationBalanceCents,
      input.kind,
      amountCents,
      input.targetStatus,
      "destination",
    );
    if (projectedDestinationCents < 0) {
      const error = new Error("Không thể chuyển trạng thái vì số dư quỹ sau thao tác sẽ âm; quỹ nhận không hợp lệ.") as Error & { status?: number };
      error.status = 409;
      throw error;
    }
  }
}

const TUITION_REFUND_CATEGORY = "Hoàn học phí";

function isTuitionRefundInvoice(invoice: any): boolean {
  return Boolean(
    invoice?.studentId &&
    invoice?.type === "Chi" &&
    String(invoice?.category ?? "").trim() === TUITION_REFUND_CATEGORY,
  );
}

function getPaidScheduleAmount(schedules: any[], grandTotal: number): number {
  const paidAmount = (schedules ?? [])
    .filter((schedule: any) => isPaidInvoiceStatus(schedule.status))
    .reduce((sum: number, schedule: any) => sum + (parseFloat(schedule.amount ?? "0") || 0), 0);
  return Math.min(Math.max(0, grandTotal), Math.max(0, paidAmount));
}

async function assertTuitionRefundWalletSufficient(
  invoice: any,
  targetPaidAmount: number,
): Promise<void> {
  if (!isTuitionRefundInvoice(invoice)) return;

  const grandTotal = parseFloat(invoice.grandTotal ?? "0") || 0;
  const targetDebit = Math.max(0, Math.min(grandTotal, Number(targetPaidAmount) || 0));
  const existingNet = invoice.id
    ? await getNetWalletAmountByInvoiceAndCategory(invoice.id, "Học phí")
    : 0;
  // existingNet is negative for an already-applied debit. Only the new
  // increment must be covered by the currently available wallet balance.
  const additionalDebit = Math.max(0, targetDebit + existingNet);
  if (additionalDebit <= 0) return;

  const balance = await getStudentWalletBalance(invoice.studentId, "Học phí");
  if (additionalDebit > balance + 0.000001) {
    const requestedLabel = additionalDebit.toLocaleString("vi-VN") + " đ";
    const balanceLabel = Math.max(0, balance).toLocaleString("vi-VN") + " đ";
    throw new Error(
      `Ví học phí không đủ để hoàn ${requestedLabel}. Số dư hiện tại: ${balanceLabel}.`,
    );
  }
}

/**
 * Keep a paid "Hoàn học phí" expense invoice reflected in the student's
 * tuition wallet. Wallet entries are immutable, so reconciliation writes the
 * delta needed to reach the desired net balance for this invoice. This makes
 * retries and amount/status edits idempotent instead of duplicating debits.
 */
async function syncTuitionRefundWallet(
  invoice: any,
  paidAmount: number,
  userId?: string | null,
): Promise<void> {
  if (!isTuitionRefundInvoice(invoice)) return;

  const targetDebit = Math.max(0, Math.min(
    parseFloat(invoice.grandTotal ?? "0") || 0,
    Number(paidAmount) || 0,
  ));
  const existingNet = await getNetWalletAmountByInvoiceAndCategory(invoice.id, "Học phí");
  const desiredNet = -targetDebit;
  const delta = desiredNet - existingNet;
  if (Math.abs(delta) < 0.000001) return;

  const type = delta < 0 ? "debit" : "credit";
  const amount = Math.abs(delta);
  const [creatorName, className] = await Promise.all([
    resolveCreatorName(userId),
    resolveClassName(invoice.classId),
  ]);
  const amountLabel = amount.toLocaleString("vi-VN") + " đ";
  const action = type === "debit"
    ? `Trừ tiền ví học phí do thanh toán Phiếu chi Hoàn học phí ${invoice.code ?? ""}: ${amountLabel}`
    : `Hoàn lại tiền vào ví học phí do huỷ/điều chỉnh Phiếu chi Hoàn học phí ${invoice.code ?? ""}: ${amountLabel}`;

  await createWalletEntry({
    studentId: invoice.studentId,
    invoiceId: invoice.id,
    type,
    amount,
    category: "Học phí",
    action,
    classId: invoice.classId,
    className,
    invoiceCode: invoice.code,
    invoiceDescription: invoice.note || invoice.description,
    createdBy: userId,
    createdByName: creatorName,
  });
}

function walletActionFor(
  category: string | null | undefined,
  type: "credit" | "debit",
  invoiceCode?: string | null,
  newStatus?: string | null,
): string {
  const cat = (category ?? "").trim();
  let base: string;
  if (type === "credit") {
    if (cat === "Học phí") base = "Cộng tiền vào tài khoản học phí";
    else if (cat === "Đặt cọc") base = "Cộng tiền vào tài khoản đặt cọc";
    else base = "Cộng tiền";
  } else {
    if (cat === "Học phí") base = "Trừ tiền từ tài khoản học phí";
    else if (cat === "Đặt cọc") base = "Trừ tiền từ tài khoản đặt cọc";
    else base = "Trừ tiền";
  }
  if (invoiceCode && newStatus) {
    const statusLabel = STATUS_LABEL[newStatus] ?? newStatus;
    return `${base} do hoá đơn ${invoiceCode} chuyển trạng thái: ${statusLabel}`;
  }
  return base;
}

function computeHocPhiWalletAmount(grandTotal: number, items: any[]): number {
  return computeTuitionWalletAmount(grandTotal, items ?? []);
}

function computeDepositWalletAmount(items: any[]): number {
  return (items ?? []).reduce((sum: number, item: any) => {
    if ((item.category ?? "").trim() === "Đặt cọc") return sum + (parseFloat(item.subtotal) || 0);
    return sum;
  }, 0);
}

async function syncSchedulePaymentSideEffects(
  invoice: any,
  previousSchedules: any[],
  nextSchedules: any[],
  userId?: string | null,
): Promise<void> {
  const previousById = new Map(previousSchedules.map(schedule => [schedule.id, schedule]));
  const allocations = allocateInvoiceWalletAmountsToSchedules(
    parseFloat(invoice.grandTotal ?? "0") || 0,
    invoice.items ?? [],
    nextSchedules,
  );
  const [creatorName, className] = await Promise.all([
    resolveCreatorName(userId),
    resolveClassName(invoice.classId),
  ]);

  for (const schedule of nextSchedules) {
    const previous = previousById.get(schedule.id);
    const wasPaid = isPaidInvoiceStatus(previous?.status);
    const isPaid = isPaidInvoiceStatus(schedule.status);
    if (wasPaid === isPaid) continue;

    const label = schedule.label ?? schedule.code ?? schedule.id;
    const amounts = allocations.get(schedule.id) ?? { tuition: 0, deposit: 0 };
    if (invoice.studentId && invoice.type === "Thu") {
      for (const [category, amount] of [["Học phí", amounts.tuition], ["Đặt cọc", amounts.deposit]] as const) {
        if (amount <= 0) continue;
        await createWalletEntry({
          studentId: invoice.studentId,
          invoiceId: invoice.id,
          type: isPaid ? "credit" : "debit",
          amount,
          category,
          action: `${isPaid ? "Cộng" : "Trừ"} ví ${category} do ${isPaid ? "thu" : "hủy thu"} ${label} (đợt ${schedule.id})`,
          classId: invoice.classId,
          className,
          invoiceCode: invoice.code,
          invoiceDescription: invoice.note || invoice.description,
          createdBy: userId,
          createdByName: creatorName,
        });
      }
    }

    if (!wasPaid && isPaid && !schedule.settleCode) {
      const settleCode = await generateNextSettleCode(invoice.locationId);
      await db.update(invoicePaymentSchedule)
        .set({ settleCode })
        .where(eq(invoicePaymentSchedule.id, schedule.id));
      schedule.settleCode = settleCode;
    } else if (wasPaid && !isPaid && previous?.settleCode) {
      await db.update(invoicePaymentSchedule)
        .set({ settleCode: null })
        .where(eq(invoicePaymentSchedule.id, schedule.id));
      schedule.settleCode = null;
    }
  }
}

const invoiceItemBodySchema = insertInvoiceItemSchema.omit({ invoiceId: true }).extend({
  packageName: z.string().trim().min(1, "Tên gói/dịch vụ là bắt buộc."),
  vatRate: z.coerce.number().int().refine(isInvoiceVatRate, "Tỷ lệ VAT không hợp lệ.").optional(),
  vatAmount: z.coerce.string().optional(),
  storeProductId: z.string().uuid().optional().nullable(),
  storeProductCode: z.string().optional().nullable(),
  warehouseId: z.string().uuid().optional().nullable(),
  warehouseName: z.string().optional().nullable(),
  unitId: z.string().uuid().optional().nullable(),
  unitName: z.string().optional().nullable(),
});
const invoiceScheduleBodySchema = insertInvoicePaymentScheduleSchema
  .omit({ invoiceId: true })
  .extend({
    // Date inputs in the web UI submit YYYY-MM-DD strings; normalize them
    // before validating/inserting the schedule row.
    createdAt: z.coerce.date().optional(),
    paidAt: z.coerce.date().nullable().optional(),
  });

const createInvoiceBodySchema = insertInvoiceSchema.extend({
  createdAt: z.coerce.date().optional(),
  paidAt: z.coerce.date().nullable().optional(),
  items: z.array(invoiceItemBodySchema).optional().default([]),
  paymentSchedule: z.array(invoiceScheduleBodySchema).optional().default([]),
}).omit({ createdBy: true, updatedBy: true });

const updateInvoiceBodySchema = insertInvoiceSchema.partial().extend({
  items: z.array(invoiceItemBodySchema).optional(),
  paymentSchedule: z.array(invoiceScheduleBodySchema).optional(),
  createdAt: z.coerce.date().optional(),
  paidAt: z.coerce.date().nullable().optional(),
}).omit({ createdBy: true, updatedBy: true });
const invoiceStatusBankAccountSchema = z.object({
  bankName: z.string().optional(),
  bankAccount: z.string().trim().min(1),
  accountHolder: z.string().optional(),
}).nullable();

const updateScheduleBodySchema = z.object({
  amount: z.union([z.number(), z.string().transform(v => Number(v))]).optional(),
  baseAmount: z.union([z.number(), z.string().transform(v => Number(v))]).optional(),
  promotionKeys: z.array(z.string()).optional(),
  surchargeKeys: z.array(z.string()).optional(),
  dueDate: z.string().nullable().optional(),
  createdAt: z.coerce.date().optional(),
  paidAt: z.coerce.date().nullable().optional(),
});

function invoiceBusinessDateOnly(value: unknown, rawValue?: unknown): string | null {
  if (typeof rawValue === "string" && /^\d{4}-\d{2}-\d{2}$/.test(rawValue)) return rawValue;
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

const splitScheduleBodySchema = z.object({
  splitAmount: z.union([z.number().positive(), z.string().transform(v => {
    const n = Number(v);
    if (isNaN(n) || n <= 0) throw new Error("splitAmount phải là số dương");
    return n;
  })]),
});

const INVOICE_RESOURCE = "/invoices";

async function getInvoicePermissions(req: any) {
  if (req.isSuperAdmin) {
    return { canView: true, canViewAll: true, canCreate: true, canEdit: true, canDelete: true };
  }
  return storage.getEffectivePermissions(req.roleIds || [], INVOICE_RESOURCE);
}

async function canEditPaidInvoiceDates(req: any): Promise<boolean> {
  if (req.isSuperAdmin) return true;
  const permission = await storage.getEffectivePermissions(
    req.roleIds || [],
    INVOICE_PAID_DATE_EDIT_PERMISSION.resource,
  );
  return permission.canView;
}

async function getInvoiceVisibilityScopes(req: any): Promise<InvoiceVisibilityPermission[]> {
  if (req.isSuperAdmin) return [...INVOICE_VISIBILITY_PERMISSIONS];
  const permissions = await Promise.all(INVOICE_VISIBILITY_PERMISSIONS.map(({ resource }) =>
    storage.getEffectivePermissions(req.roleIds || [], resource)
  ));
  return INVOICE_VISIBILITY_PERMISSIONS.filter((_scope, index) =>
    permissions[index].canView
  );
}

async function canSetInvoiceStatus(req: any, targetStatus: string): Promise<boolean> {
  if (req.isSuperAdmin) return true;
  const actionPermission = getInvoiceStatusActionPermission(targetStatus);
  if (!actionPermission) {
    const invoicePermissions = await getInvoicePermissions(req);
    return invoicePermissions.canEdit;
  }
  const permission = await storage.getEffectivePermissions(req.roleIds || [], actionPermission.resource);
  return permission.canView;
}

function isInvoiceStatusVisible(
  type: string,
  status: string | null | undefined,
  scopes: readonly InvoiceVisibilityPermission[],
): boolean {
  return scopes.some(scope =>
    scope.type === type && invoiceStatusMatchesVisibilityPermission(status, scope.status)
  );
}

function filterInvoiceDetailsByVisibility(
  invoice: any,
  scopes: readonly InvoiceVisibilityPermission[],
): any | null {
  const isVisibleStatus = (type: string, status: string | null | undefined) =>
    scopes.some(scope =>
      scope.type === type && invoiceStatusMatchesVisibilityPermission(status, scope.status)
    );
  const schedules = Array.isArray(invoice.paymentSchedule) ? invoice.paymentSchedule : [];
  if (schedules.length === 0) {
    return isVisibleStatus(invoice.type, invoice.status) ? invoice : null;
  }

  const visibleSchedules = schedules.filter((schedule: any) =>
    isVisibleStatus(invoice.type, schedule.status)
  );
  if (visibleSchedules.length === 0) return null;

  const visibleTotal = visibleSchedules.reduce(
    (sum: number, schedule: any) => sum + (Number(schedule.amount) || 0),
    0,
  );
  const visiblePaid = visibleSchedules.reduce(
    (sum: number, schedule: any) =>
      sum + (isPaidInvoiceStatus(schedule.status) ? Number(schedule.amount) || 0 : 0),
    0,
  );
  invoice.paymentSchedule = visibleSchedules;
  invoice.grandTotal = visibleTotal.toFixed(2);
  invoice.totalAmount = visibleTotal.toFixed(2);
  invoice.paidAmount = visiblePaid.toFixed(2);
  invoice.remainingAmount = Math.max(0, visibleTotal - visiblePaid).toFixed(2);
  const allPaidLike = visibleSchedules.every((schedule: any) => isPaidInvoiceStatus(schedule.status));
  const anyPaidLike = visibleSchedules.some((schedule: any) => isPaidInvoiceStatus(schedule.status));
  invoice.status = visibleSchedules.every((schedule: any) => schedule.status === "confirmed")
    ? "confirmed"
    : allPaidLike
      ? "paid"
      : anyPaidLike ? "partial" : "unpaid";
  return invoice;
}

function buildInvoiceHistoryBaseUnion(locSnippet: string, isSuperAdmin: boolean): string {
  return `
    SELECT
      'created'::text AS ev_type,
      i.created_at AS ev_time,
      i.id::text AS invoice_id,
      i.code AS invoice_code,
      i.type AS invoice_type,
      COALESCE(s.full_name, i.subject_name) AS subject_name,
      i.grand_total::text,
      i.grand_total::text AS amount,
      i.payment_method,
      l.name AS location_name,
      COALESCE(st.full_name, u.username) AS created_by_name,
      NULL::text AS schedule_label,
      NULL::text AS schedule_code,
      i.settle_code,
      NULL::text AS old_content_json,
      NULL::text AS new_content_json
    FROM invoices i
    LEFT JOIN locations l ON i.location_id = l.id
    LEFT JOIN users u ON i.created_by = u.id
    LEFT JOIN staff st ON st.user_id = i.created_by
    LEFT JOIN students s ON i.student_id = s.id
    WHERE 1=1 ${locSnippet}

    UNION ALL

    SELECT
      'paid'::text AS ev_type,
      i.paid_at AS ev_time,
      i.id::text, i.code, i.type,
      COALESCE(s.full_name, i.subject_name),
      i.grand_total::text,
      i.paid_amount::text AS amount,
      i.payment_method,
      l.name,
      COALESCE(st.full_name, u.username),
      NULL::text, NULL::text, i.settle_code,
      NULL::text, NULL::text
    FROM invoices i
    LEFT JOIN locations l ON i.location_id = l.id
    LEFT JOIN users u ON i.created_by = u.id
    LEFT JOIN staff st ON st.user_id = i.created_by
    LEFT JOIN students s ON i.student_id = s.id
    WHERE i.paid_at IS NOT NULL AND i.paid_at <> i.created_at ${locSnippet}

    UNION ALL

    SELECT
      'schedule_paid'::text AS ev_type,
      ps.paid_at AS ev_time,
      i.id::text, i.code, i.type,
      COALESCE(s.full_name, i.subject_name),
      i.grand_total::text,
      ps.amount::text AS amount,
      ps.payment_method,
      l.name,
      COALESCE(st.full_name, u.username),
      ps.label, ps.code, ps.settle_code,
      NULL::text, NULL::text
    FROM invoice_payment_schedule ps
    JOIN invoices i ON ps.invoice_id = i.id
    LEFT JOIN locations l ON i.location_id = l.id
    LEFT JOIN users u ON i.created_by = u.id
    LEFT JOIN staff st ON st.user_id = i.created_by
    LEFT JOIN students s ON i.student_id = s.id
    WHERE ps.paid_at IS NOT NULL ${locSnippet}

    UNION ALL

    SELECT
      al.action AS ev_type,
      al.created_at AS ev_time,
      al.invoice_id::text AS invoice_id,
      al.invoice_code AS invoice_code,
      al.invoice_type AS invoice_type,
      al.subject_name AS subject_name,
      al.grand_total::text AS grand_total,
      al.grand_total::text AS amount,
      NULL::text AS payment_method,
      l.name AS location_name,
      COALESCE(st.full_name, u.username) AS created_by_name,
      NULL::text AS schedule_label,
      NULL::text AS schedule_code,
      NULL::text AS settle_code,
      al.old_content::text AS old_content_json,
      al.new_content::text AS new_content_json
    FROM invoice_audit_logs al
    LEFT JOIN locations l ON al.location_id = l.id
    LEFT JOIN users u ON al.user_id = u.id
    LEFT JOIN staff st ON st.user_id = al.user_id
    WHERE 1=1
      ${locSnippet.replace(/\bl\.id\b/g, "al.location_id")}
      ${isSuperAdmin ? "" : "AND u.username IS DISTINCT FROM 'admin'"}
  `;
}

export function registerFinanceRoutes(app: Express): void {
  const financeFundResource = "/finance-config#funds";
  const fundInputSchema = z.object({
    locationId: z.string().uuid(),
    groupId: z.string().uuid().nullable().default(null),
    code: z.string().trim().min(1).max(80),
    name: z.string().trim().min(1).max(255),
    isActive: z.boolean().default(true),
  }).strict();
  const fundTransactionUpdateSchema = z.object({
    locationId: z.string().uuid(),
    fundId: z.string().uuid(),
    invoiceId: z.string().uuid(),
    invoiceScheduleId: z.string().uuid().nullable(),
    title: z.string().trim().min(1).max(1000),
    recipientName: z.string().trim().max(255).nullable(),
    description: z.string().trim().max(5000).nullable(),
    createdAt: z.coerce.date(),
    status: z.enum(["pending", "confirmed"]),
  }).strict();
  const fundTransactionCreateSchema = fundTransactionUpdateSchema.extend({
    kind: z.enum(["Nhập quỹ", "Xuất quỹ"]),
  }).strict();
  const fundTransferCreateSchema = z.object({
    locationId: z.string().uuid(),
    fundId: z.string().uuid(),
    destinationFundId: z.string().uuid(),
    title: z.string().trim().min(1).max(1000),
    amount: z.string().trim().regex(/^\d+(?:\.\d{1,2})?$/),
  }).strict();
  const fundTransferUpdateSchema = fundTransferCreateSchema;

  const canAccessFundLocation = (req: any, locationId: string) =>
    Boolean(req.isSuperAdmin || (req.allowedLocationIds ?? []).includes(locationId));

  const getFundPermissions = (req: any) =>
    getEffectivePermissions(req.roleIds ?? [], financeFundResource);

  const fundGroupInputSchema = z.object({
    name: z.string().trim().min(1).max(255),
  }).strict();

  app.get("/api/finance/fund-groups", async (req, res) => {
    try {
      const permissions = await getFundPermissions(req);
      const canConfirmInvoices = await canSetInvoiceStatus(req, "confirmed");
      if (!req.isSuperAdmin && !permissions.canView && !permissions.canViewAll && !canConfirmInvoices) {
        return res.status(403).json({ message: "Bạn không có quyền xem nhóm quỹ." });
      }
      const groups = await db.select().from(financeFundGroups)
        .orderBy(asc(financeFundGroups.sortOrder), asc(financeFundGroups.name));
      res.json(groups);
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  app.post("/api/finance/fund-groups", async (req, res) => {
    try {
      const permissions = await getFundPermissions(req);
      if (!req.isSuperAdmin && !permissions.canCreate) {
        return res.status(403).json({ message: "Bạn không có quyền thêm nhóm quỹ." });
      }
      const parsed = fundGroupInputSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "Vui lòng nhập tên nhóm quỹ." });
      const [maxSortOrder] = await db.select({
        value: sql<number>`COALESCE(MAX(${financeFundGroups.sortOrder}), 0)`,
      }).from(financeFundGroups);
      const [created] = await db.insert(financeFundGroups).values({
        name: parsed.data.name,
        sortOrder: Number(maxSortOrder?.value ?? 0) + 1,
        createdBy: (req.user as any)?.id ?? null,
      }).returning();
      res.status(201).json(created);
    } catch (err: any) {
      if (err?.code === "23505") return res.status(409).json({ message: "Tên nhóm quỹ đã tồn tại." });
      res.status(400).json({ message: err.message });
    }
  });

  app.put("/api/finance/fund-groups/:id", async (req, res) => {
    try {
      const permissions = await getFundPermissions(req);
      if (!req.isSuperAdmin && !permissions.canEdit) {
        return res.status(403).json({ message: "Bạn không có quyền sửa nhóm quỹ." });
      }
      const parsed = fundGroupInputSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "Vui lòng nhập tên nhóm quỹ." });
      const [existing] = await db.select().from(financeFundGroups)
        .where(eq(financeFundGroups.id, req.params.id)).limit(1);
      if (!existing) return res.status(404).json({ message: "Không tìm thấy nhóm quỹ." });
      if (existing.isSystem) return res.status(400).json({ message: "Không thể đổi tên nhóm quỹ mặc định." });
      const [updated] = await db.update(financeFundGroups).set({
        name: parsed.data.name,
        updatedAt: new Date(),
      }).where(eq(financeFundGroups.id, existing.id)).returning();
      res.json(updated);
    } catch (err: any) {
      if (err?.code === "23505") return res.status(409).json({ message: "Tên nhóm quỹ đã tồn tại." });
      res.status(400).json({ message: err.message });
    }
  });

  app.delete("/api/finance/fund-groups/:id", async (req, res) => {
    try {
      const permissions = await getFundPermissions(req);
      if (!req.isSuperAdmin && !permissions.canDelete) {
        return res.status(403).json({ message: "Bạn không có quyền xóa nhóm quỹ." });
      }
      const [existing] = await db.select().from(financeFundGroups)
        .where(eq(financeFundGroups.id, req.params.id)).limit(1);
      if (!existing) return res.status(404).json({ message: "Không tìm thấy nhóm quỹ." });
      if (existing.isSystem) return res.status(400).json({ message: "Không thể xóa nhóm quỹ mặc định." });
      const [linkedFund] = await db.select({ id: financeFunds.id }).from(financeFunds)
        .where(eq(financeFunds.groupId, existing.id)).limit(1);
      if (linkedFund) return res.status(409).json({ message: "Nhóm đang có quỹ con; hãy chuyển các quỹ con trước khi xóa." });
      await db.delete(financeFundGroups).where(eq(financeFundGroups.id, existing.id));
      res.status(204).send();
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  // Funds remain independent financial ledgers; groups only organize the UI/report.
  app.get("/api/finance/funds", async (req, res) => {
    try {
      const permissions = await getFundPermissions(req);
      const canConfirmInvoices = await canSetInvoiceStatus(req, "confirmed");
      if (!req.isSuperAdmin && !permissions.canView && !permissions.canViewAll && !canConfirmInvoices) {
        return res.status(403).json({ message: "Bạn không có quyền xem danh sách quỹ." });
      }
      const allowedLocationIds: string[] = req.allowedLocationIds ?? [];
      if (!req.isSuperAdmin && allowedLocationIds.length === 0) return res.json([]);

      const fundsQuery = db
        .select({
          id: financeFunds.id,
          locationId: financeFunds.locationId,
          groupId: financeFunds.groupId,
          locationName: locations.name,
          code: financeFunds.code,
          name: financeFunds.name,
          isActive: financeFunds.isActive,
          balance: sql<string>`COALESCE((
            SELECT SUM(
              CASE
                WHEN fund_tx.kind = 'Nhập quỹ' THEN fund_tx.amount
                WHEN fund_tx.kind = 'Chuyển quỹ'
                  AND fund_tx.destination_fund_id = ${financeFunds.id} THEN fund_tx.amount
                ELSE -fund_tx.amount
              END
            )
            FROM finance_fund_transactions fund_tx
            WHERE fund_tx.status = 'confirmed'
              AND (
                fund_tx.fund_id = ${financeFunds.id}
                OR (
                  fund_tx.kind = 'Chuyển quỹ'
                  AND fund_tx.destination_fund_id = ${financeFunds.id}
                )
              )
          ), 0)::text`,
          createdByName: sql<string | null>`COALESCE(${staff.fullName}, ${users.username})`,
          createdAt: financeFunds.createdAt,
          updatedAt: financeFunds.updatedAt,
        })
        .from(financeFunds)
        .innerJoin(locations, eq(locations.id, financeFunds.locationId))
        .leftJoin(staff, eq(staff.userId, financeFunds.createdBy))
        .leftJoin(users, eq(users.id, financeFunds.createdBy));
      const orderBy = [asc(locations.name), asc(financeFunds.code)];
      const rows = req.isSuperAdmin
        ? await fundsQuery.orderBy(...orderBy)
        : await fundsQuery.where(inArray(financeFunds.locationId, allowedLocationIds)).orderBy(...orderBy);
      res.json(rows);
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  app.get("/api/finance/fund-transactions", async (req, res) => {
    try {
      const permissions = await getFundPermissions(req);
      const canConfirmInvoices = await canSetInvoiceStatus(req, "confirmed");
      if (!req.isSuperAdmin && !permissions.canView && !permissions.canViewAll && !canConfirmInvoices) {
        return res.status(403).json({ message: "Bạn không có quyền xem giao dịch quỹ." });
      }
      const conditions: any[] = [];
      const allowedLocationIds: string[] = req.allowedLocationIds ?? [];
      if (!req.isSuperAdmin) {
        if (allowedLocationIds.length === 0) return res.json([]);
        conditions.push(inArray(financeFundTransactions.locationId, allowedLocationIds));
      }
      const rows = await db
        .select({
          id: financeFundTransactions.id,
          invoiceId: financeFundTransactions.invoiceId,
          invoiceScheduleId: financeFundTransactions.invoiceScheduleId,
          voucherCode: financeFundTransactions.voucherCode,
          invoiceCode: financeFundTransactions.invoiceCode,
          recipientName: financeFundTransactions.recipientName,
          locationId: financeFundTransactions.locationId,
          kind: financeFundTransactions.kind,
          destinationFundId: financeFundTransactions.destinationFundId,
          title: financeFundTransactions.title,
          description: financeFundTransactions.description,
          amount: financeFundTransactions.amount,
          status: financeFundTransactions.status,
          createdAt: financeFundTransactions.createdAt,
          fundId: financeFundTransactions.fundId,
          fundName: financeFunds.name,
          fundCode: financeFunds.code,
          locationName: locations.name,
          scheduleLabel: invoicePaymentSchedule.label,
          creatorName: sql<string | null>`COALESCE(${staff.fullName}, ${users.username})`,
        })
        .from(financeFundTransactions)
        .innerJoin(financeFunds, eq(financeFundTransactions.fundId, financeFunds.id))
        .innerJoin(locations, eq(financeFundTransactions.locationId, locations.id))
        .leftJoin(invoicePaymentSchedule, eq(financeFundTransactions.invoiceScheduleId, invoicePaymentSchedule.id))
        .leftJoin(staff, eq(staff.userId, financeFundTransactions.createdBy))
        .leftJoin(users, eq(users.id, financeFundTransactions.createdBy))
        .where(conditions.length ? and(...conditions) : undefined)
        .orderBy(desc(financeFundTransactions.createdAt))
        .limit(5000);
      const destinationFundIds = [...new Set(rows
        .map(row => row.destinationFundId)
        .filter((id): id is string => Boolean(id)))];
      const destinationFunds = destinationFundIds.length
        ? await db.select({
            id: financeFunds.id,
            name: financeFunds.name,
            code: financeFunds.code,
          }).from(financeFunds).where(inArray(financeFunds.id, destinationFundIds))
        : [];
      const destinationFundById = new Map(destinationFunds.map(fund => [fund.id, fund]));

      res.json(rows.flatMap(row => {
        const destinationRecord = row.destinationFundId
          ? destinationFundById.get(row.destinationFundId)
          : undefined;
        const destinationFundName = destinationRecord?.name ?? "Quỹ không còn tồn tại";
        const base = {
          ...row,
          branch: row.locationName,
          voucherCode: row.voucherCode?.trim() || "—",
          invoiceCode: row.invoiceCode?.trim() || row.invoiceId?.slice(0, 8).toUpperCase() || "—",
          invoiceLabel: row.scheduleLabel ? `${row.invoiceCode?.trim() || row.invoiceId?.slice(0, 8).toUpperCase() || "—"} · ${row.scheduleLabel}` : row.invoiceCode?.trim() || null,
          fund: row.fundName,
          destinationFund: row.destinationFundId
            ? [destinationRecord?.code, destinationRecord?.name].filter(Boolean).join(" · ") || "Quỹ không còn tồn tại"
            : null,
          status: row.status === "confirmed" ? "Đã xác nhận" : "Chờ xác nhận",
          date: row.createdAt,
          creator: row.creatorName ?? "—",
          canEdit: Boolean((req.isSuperAdmin || permissions.canEdit) && row.status === "pending"),
          canDelete: Boolean((req.isSuperAdmin || permissions.canDelete) && row.status === "pending"),
          canChangeStatus: Boolean(req.isSuperAdmin || permissions.canEdit || canConfirmInvoices),
        };
        const sourceEntry = {
          ...base,
          entrySide: row.kind === "Chuyển quỹ" ? "source" : null,
          entryFundId: row.fundId,
          entryFund: row.fundName,
          entryFundCode: row.fundCode,
        };
        if (row.kind !== "Chuyển quỹ" || !row.destinationFundId) return [sourceEntry];
        return [
          sourceEntry,
          {
            ...base,
            entrySide: "destination",
            entryFundId: row.destinationFundId,
            entryFund: destinationFundName,
            entryFundCode: destinationRecord?.code ?? "—",
            canChangeStatus: false,
          },
        ];
      }));
    } catch (err: any) {
      res.status(500).json({ message: err.message ?? "Không tải được giao dịch quỹ." });
    }
  });

  app.get("/api/finance/fund-transactions/audit-logs", async (req, res) => {
    try {
      const permissions = await getFundPermissions(req);
      const canConfirmInvoices = await canSetInvoiceStatus(req, "confirmed");
      if (!req.isSuperAdmin && !permissions.canView && !permissions.canViewAll && !canConfirmInvoices) {
        return res.status(403).json({ message: "Bạn không có quyền xem nhật ký giao dịch quỹ." });
      }

      const parsed = z.object({
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(100).default(20),
        search: z.string().trim().max(200).optional(),
        action: z.enum(["created", "updated", "deleted", "status_changed"]).optional(),
      }).safeParse(req.query);
      if (!parsed.success) {
        return res.status(400).json({ message: "Bộ lọc nhật ký không hợp lệ." });
      }

      const allowedLocationIds: string[] = req.allowedLocationIds ?? [];
      if (!req.isSuperAdmin && allowedLocationIds.length === 0) {
        return res.json({ events: [], total: 0, page: parsed.data.page, pageSize: parsed.data.pageSize });
      }

      const conditions: any[] = [];
      if (!req.isSuperAdmin) {
        conditions.push(inArray(financeFundTransactionAuditLogs.locationId, allowedLocationIds));
      }
      if (parsed.data.action) {
        const legacyStatusChanged = sql`(
          ${financeFundTransactionAuditLogs.oldContent}->>'status' IS NOT NULL
          AND ${financeFundTransactionAuditLogs.newContent}->>'status' IS NOT NULL
          AND ${financeFundTransactionAuditLogs.oldContent}->>'status'
            <> ${financeFundTransactionAuditLogs.newContent}->>'status'
        )`;
        if (parsed.data.action === "status_changed") {
          conditions.push(or(
            eq(financeFundTransactionAuditLogs.action, "status_changed"),
            and(
              eq(financeFundTransactionAuditLogs.action, "updated"),
              legacyStatusChanged,
            ),
          ));
        } else if (parsed.data.action === "updated") {
          conditions.push(and(
            eq(financeFundTransactionAuditLogs.action, "updated"),
            sql`NOT ${legacyStatusChanged}`,
          ));
        } else {
          conditions.push(eq(financeFundTransactionAuditLogs.action, parsed.data.action));
        }
      }
      if (parsed.data.search) {
        const pattern = `%${parsed.data.search}%`;
        conditions.push(or(
          ilike(financeFundTransactionAuditLogs.voucherCode, pattern),
          ilike(financeFundTransactionAuditLogs.action, pattern),
          ilike(staff.fullName, pattern),
          ilike(users.username, pattern),
          sql`${financeFundTransactionAuditLogs.oldContent}::text ILIKE ${pattern}`,
          sql`${financeFundTransactionAuditLogs.newContent}::text ILIKE ${pattern}`,
        ));
      }
      const where = conditions.length ? and(...conditions) : undefined;
      const offset = (parsed.data.page - 1) * parsed.data.pageSize;
      const [rows, countRows] = await Promise.all([
        db.select({
          id: financeFundTransactionAuditLogs.id,
          transactionId: financeFundTransactionAuditLogs.transactionId,
          voucherCode: financeFundTransactionAuditLogs.voucherCode,
          action: financeFundTransactionAuditLogs.action,
          userName: sql<string | null>`COALESCE(${staff.fullName}, ${users.username})`,
          locationName: locations.name,
          oldContent: financeFundTransactionAuditLogs.oldContent,
          newContent: financeFundTransactionAuditLogs.newContent,
          createdAt: financeFundTransactionAuditLogs.createdAt,
        }).from(financeFundTransactionAuditLogs)
          .leftJoin(staff, eq(staff.userId, financeFundTransactionAuditLogs.userId))
          .leftJoin(users, eq(users.id, financeFundTransactionAuditLogs.userId))
          .leftJoin(locations, eq(locations.id, financeFundTransactionAuditLogs.locationId))
          .where(where)
          .orderBy(desc(financeFundTransactionAuditLogs.createdAt))
          .limit(parsed.data.pageSize)
          .offset(offset),
        db.select({
          total: sql<number>`count(*)::int`,
        }).from(financeFundTransactionAuditLogs)
          .leftJoin(staff, eq(staff.userId, financeFundTransactionAuditLogs.userId))
          .leftJoin(users, eq(users.id, financeFundTransactionAuditLogs.userId))
          .where(where),
      ]);

      const snapshots = rows.flatMap(row => [row.oldContent, row.newContent])
        .filter((value): value is Record<string, unknown> =>
          Boolean(value && typeof value === "object" && !Array.isArray(value)),
        );
      const idsFor = (key: string) => [...new Set(snapshots
        .map(snapshot => snapshot[key])
        .filter((value): value is string => typeof value === "string" && Boolean(value)))];
      const fundIds = idsFor("fundId");
      const destinationFundIds = idsFor("destinationFundId");
      const locationIds = idsFor("locationId");
      const invoiceIds = idsFor("invoiceId");
      const scheduleIds = idsFor("invoiceScheduleId");

      const allFundIds = [...new Set([...fundIds, ...destinationFundIds])];
      const fundRows = allFundIds.length
        ? await db.select({
            id: financeFunds.id,
            code: financeFunds.code,
            name: financeFunds.name,
          }).from(financeFunds).where(inArray(financeFunds.id, allFundIds))
        : [];
      const scheduleRows = scheduleIds.length
        ? await db.select({
            id: invoicePaymentSchedule.id,
            invoiceId: invoicePaymentSchedule.invoiceId,
            label: invoicePaymentSchedule.label,
            code: invoicePaymentSchedule.code,
          }).from(invoicePaymentSchedule).where(inArray(invoicePaymentSchedule.id, scheduleIds))
        : [];
      const relatedInvoiceIds = [...new Set([...invoiceIds, ...scheduleRows.map(row => row.invoiceId)])];
      const invoiceRows = relatedInvoiceIds.length
        ? await db.select({
            id: invoices.id,
            code: invoices.code,
            subjectName: invoices.subjectName,
          }).from(invoices).where(inArray(invoices.id, relatedInvoiceIds))
        : [];
      const locationRows = locationIds.length
        ? await db.select({
            id: locations.id,
            name: locations.name,
          }).from(locations).where(inArray(locations.id, locationIds))
        : [];

      const fundById = new Map(fundRows.map(row => [row.id, [row.code, row.name].filter(Boolean).join(" · ")]));
      const scheduleById = new Map(scheduleRows.map(row => [row.id, row]));
      const invoiceById = new Map(invoiceRows.map(row => [row.id, row]));
      const locationById = new Map(locationRows.map(row => [row.id, row.name]));
      const resolveSnapshot = (value: unknown) => {
        if (!value || typeof value !== "object" || Array.isArray(value)) return value;
        const snapshot = { ...(value as Record<string, unknown>) };
        const fundId = typeof snapshot.fundId === "string" ? snapshot.fundId : null;
        const destinationFundId = typeof snapshot.destinationFundId === "string" ? snapshot.destinationFundId : null;
        const locationId = typeof snapshot.locationId === "string" ? snapshot.locationId : null;
        const invoiceId = typeof snapshot.invoiceId === "string" ? snapshot.invoiceId : null;
        const scheduleId = typeof snapshot.invoiceScheduleId === "string" ? snapshot.invoiceScheduleId : null;
        const schedule = scheduleId ? scheduleById.get(scheduleId) : undefined;
        const invoice = invoiceById.get(schedule?.invoiceId ?? invoiceId ?? "");
        const invoiceCode = invoice?.code?.trim() || String(snapshot.invoiceCode ?? "").trim();
        const invoiceLabel = [
          invoiceCode,
          invoice?.subjectName,
          schedule?.label?.trim() || schedule?.code?.trim(),
        ].filter(Boolean).join(" · ");

        delete snapshot.fundId;
        delete snapshot.destinationFundId;
        delete snapshot.locationId;
        delete snapshot.invoiceId;
        delete snapshot.invoiceScheduleId;
        snapshot.fund = fundId ? (fundById.get(fundId) || "Quỹ không còn tồn tại") : "—";
        if (destinationFundId) {
          snapshot.destinationFund = fundById.get(destinationFundId) || "Quỹ không còn tồn tại";
        }
        snapshot.location = locationId ? (locationById.get(locationId) || "Cơ sở không còn tồn tại") : "—";
        snapshot.invoice = invoiceId || scheduleId
          ? (invoiceLabel || "Hóa đơn không còn tồn tại")
          : "—";
        return snapshot;
      };

      return res.json({
        events: rows.map(row => {
          const oldStatus = (row.oldContent as Record<string, unknown> | null)?.status;
          const newStatus = (row.newContent as Record<string, unknown> | null)?.status;
          const legacyStatusChange = row.action === "updated"
            && oldStatus !== undefined
            && newStatus !== undefined
            && oldStatus !== newStatus;
          return {
            ...row,
            action: legacyStatusChange ? "status_changed" : row.action,
            oldContent: resolveSnapshot(row.oldContent),
            newContent: resolveSnapshot(row.newContent),
          };
        }),
        total: Number(countRows[0]?.total ?? 0),
        page: parsed.data.page,
        pageSize: parsed.data.pageSize,
      });
    } catch (err: any) {
      return res.status(500).json({ message: err.message ?? "Không tải được nhật ký giao dịch quỹ." });
    }
  });

  app.post("/api/finance/fund-transactions/bulk-action", async (req, res) => {
    try {
      const parsed = z.object({
        action: z.enum(["pending", "confirmed", "delete"]),
        transactionIds: z.array(z.string().uuid()).min(1).max(200),
      }).safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Danh sách phiếu hoặc thao tác không hợp lệ." });
      }

      const permissions = await getFundPermissions(req);
      const canConfirmInvoices = await canSetInvoiceStatus(req, "confirmed");
      if (parsed.data.action === "delete") {
        if (!req.isSuperAdmin && !permissions.canDelete) {
          return res.status(403).json({ message: "Bạn không có quyền xóa phiếu quỹ." });
        }
      } else if (!req.isSuperAdmin && !permissions.canEdit && !canConfirmInvoices) {
        return res.status(403).json({ message: "Bạn không có quyền chuyển trạng thái giao dịch quỹ." });
      }

      const transactionIds = [...new Set(parsed.data.transactionIds)];
      const userId = (req as any).user?.id ?? null;
      const fail = (status: number, message: string): never => {
        const error = new Error(message) as Error & { status?: number };
        error.status = status;
        throw error;
      };

      const result = await db.transaction(async tx => {
        const rows = await tx.select().from(financeFundTransactions)
          .where(inArray(financeFundTransactions.id, transactionIds))
          .orderBy(asc(financeFundTransactions.id))
          .for("update");
        const foundIds = new Set(rows.map(row => row.id));
        const skipped: Array<{ voucherCode: string; reason: string }> = transactionIds
          .filter(id => !foundIds.has(id))
          .map(() => ({ voucherCode: "—", reason: "Phiếu không còn tồn tại." }));
        for (const row of rows) {
          if (!canAccessFundLocation(req, row.locationId)) {
            fail(403, "Bạn không có quyền thao tác một hoặc nhiều phiếu tại cơ sở đã chọn.");
          }
        }

        let processedCount = 0;
        const skipRow = (row: typeof rows[number], reason: string) => {
          skipped.push({ voucherCode: row.voucherCode || "—", reason });
        };

        if (parsed.data.action === "delete") {
          for (const row of rows) {
            if (row.status !== "pending") {
              skipRow(row, "Chỉ xóa phiếu đang chờ xác nhận.");
              continue;
            }

            if (row.invoiceId && !row.invoiceScheduleId) {
              const [invoice] = await tx.select({
                id: invoices.id,
                fundId: invoices.fundId,
              }).from(invoices)
                .where(eq(invoices.id, row.invoiceId))
                .for("update")
                .limit(1);
              if (invoice?.fundId && invoice.fundId !== row.fundId) {
                skipRow(row, "Quỹ trên hóa đơn đã thay đổi; cần kiểm tra lại trước khi xóa.");
                continue;
              }
              if (invoice?.fundId === row.fundId) {
                await tx.update(invoices).set({
                  fundId: null,
                  updatedAt: new Date(),
                  updatedBy: userId,
                }).where(and(
                  eq(invoices.id, invoice.id),
                  eq(invoices.fundId, row.fundId),
                ));
              }
            }

            const [deleted] = await tx.delete(financeFundTransactions).where(and(
              eq(financeFundTransactions.id, row.id),
              eq(financeFundTransactions.status, "pending"),
            )).returning({ id: financeFundTransactions.id });
            if (!deleted) fail(409, `Phiếu ${row.voucherCode} đã thay đổi; tải lại danh sách.`);
            await tx.insert(financeFundTransactionAuditLogs).values({
              transactionId: row.id,
              voucherCode: row.voucherCode,
              action: "deleted",
              userId,
              locationId: row.locationId,
              oldContent: getFundTransactionAuditSnapshot(row),
              newContent: null,
            });
            processedCount += 1;
          }
        } else {
          const targetStatus = parsed.data.action;
          const candidates = rows.filter(row => {
            if (row.status === targetStatus) {
              skipRow(row, `Phiếu đã ở trạng thái ${targetStatus === "confirmed" ? "Đã xác nhận" : "Chờ xác nhận"}.`);
              return false;
            }
            return true;
          }).sort((left, right) => {
            if (left.fundId !== right.fundId) return left.fundId.localeCompare(right.fundId);
            const delta = (row: typeof left) => {
              const amountCents = Math.round(Number(row.amount) * 100);
              const signedAmountCents = row.kind === "Nhập quỹ" ? amountCents : -amountCents;
              return targetStatus === "confirmed" ? signedAmountCents : -signedAmountCents;
            };
            return delta(right) - delta(left) || left.id.localeCompare(right.id);
          });

          for (const row of candidates) {
            try {
              await ensureFundBalanceAfterStatusChange(tx, {
                transactionId: row.id,
                fundId: row.fundId,
                destinationFundId: row.destinationFundId,
                kind: row.kind,
                amount: row.amount,
                targetStatus,
              });
            } catch (error: any) {
              if (error?.status === 409 && error.message?.includes("số dư quỹ sau thao tác sẽ âm")) {
                skipRow(row, error.message);
                continue;
              }
              throw error;
            }

            const now = new Date();
            const [saved] = await tx.update(financeFundTransactions).set({
              status: targetStatus,
              confirmedBy: targetStatus === "confirmed" ? userId : null,
              confirmedAt: targetStatus === "confirmed" ? now : null,
              updatedBy: userId,
              updatedAt: now,
            }).where(and(
              eq(financeFundTransactions.id, row.id),
              eq(financeFundTransactions.status, row.status),
            )).returning();
            if (!saved) fail(409, `Phiếu ${row.voucherCode} đã thay đổi; tải lại danh sách.`);
            await tx.insert(financeFundTransactionAuditLogs).values({
              transactionId: saved.id,
              voucherCode: saved.voucherCode,
              action: "status_changed",
              userId,
              locationId: saved.locationId,
              oldContent: getFundTransactionAuditSnapshot(row),
              newContent: getFundTransactionAuditSnapshot(saved),
            });
            processedCount += 1;
          }
        }

        return { processedCount, skippedCount: skipped.length, skipped };
      });
      return res.json(result);
    } catch (err: any) {
      return res.status(err.status ?? 500).json({ message: err.message ?? "Không thể xử lý hàng loạt phiếu quỹ." });
    }
  });

  app.post("/api/finance/fund-transactions", async (req, res) => {
    try {
      const permissions = await getFundPermissions(req);
      if (!req.isSuperAdmin && !permissions.canEdit) {
        return res.status(403).json({ message: "Bạn không có quyền tạo phiếu quỹ." });
      }
      const parsed = fundTransactionCreateSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Thông tin phiếu quỹ không hợp lệ.", errors: parsed.error.errors });
      }
      const data = parsed.data;
      if (!canAccessFundLocation(req, data.locationId)) {
        return res.status(403).json({ message: "Bạn không có quyền quản lý phiếu tại cơ sở này." });
      }
      const userId = (req as any).user?.id ?? null;
      const now = new Date();
      const fail = (status: number, message: string): never => {
        const error = new Error(message) as Error & { status?: number };
        error.status = status;
        throw error;
      };

      const created = await db.transaction(async tx => {
        const [fund] = await tx.select({
          id: financeFunds.id,
          locationId: financeFunds.locationId,
          isActive: financeFunds.isActive,
        }).from(financeFunds)
          .where(eq(financeFunds.id, data.fundId))
          .for("update")
          .limit(1);
        if (!fund || !fund.isActive || fund.locationId !== data.locationId) {
          fail(400, "Quỹ không hoạt động hoặc không thuộc cơ sở đã chọn.");
        }
        const [location] = await tx.select({ id: locations.id })
          .from(locations)
          .where(eq(locations.id, data.locationId))
          .limit(1);
        if (!location) fail(400, "Cơ sở không tồn tại.");

        const [invoice] = await tx.select({
          id: invoices.id,
          locationId: invoices.locationId,
          code: invoices.code,
          type: invoices.type,
          status: invoices.status,
          grandTotal: invoices.grandTotal,
          fundId: invoices.fundId,
        }).from(invoices)
          .where(eq(invoices.id, data.invoiceId))
          .for("update")
          .limit(1);
        if (!invoice) fail(404, "Không tìm thấy hóa đơn liên quan.");
        if (invoice.locationId !== data.locationId) {
          fail(400, "Hóa đơn liên quan phải cùng cơ sở với phiếu quỹ.");
        }

        const schedule = data.invoiceScheduleId
          ? (await tx.select({
              id: invoicePaymentSchedule.id,
              invoiceId: invoicePaymentSchedule.invoiceId,
              status: invoicePaymentSchedule.status,
              amount: invoicePaymentSchedule.amount,
              label: invoicePaymentSchedule.label,
            }).from(invoicePaymentSchedule)
              .where(and(
                eq(invoicePaymentSchedule.id, data.invoiceScheduleId),
                eq(invoicePaymentSchedule.invoiceId, invoice.id),
              ))
              .for("update")
              .limit(1))[0]
          : null;
        if (data.invoiceScheduleId && !schedule) {
          fail(400, "Đợt thanh toán không thuộc hóa đơn đã chọn.");
        }

        const duplicate = data.invoiceScheduleId
          ? (await tx.select({ id: financeFundTransactions.id })
              .from(financeFundTransactions)
              .where(eq(financeFundTransactions.invoiceScheduleId, data.invoiceScheduleId))
              .limit(1))[0]
          : (await tx.select({ id: financeFundTransactions.id })
              .from(financeFundTransactions)
              .where(and(
                eq(financeFundTransactions.invoiceId, invoice.id),
                isNull(financeFundTransactions.invoiceScheduleId),
              ))
              .limit(1))[0];
        if (duplicate) fail(409, "Hóa đơn hoặc đợt này đã được gắn vào phiếu quỹ.");
        if (!data.invoiceScheduleId && invoice.fundId) {
          fail(409, "Hóa đơn này đã có quỹ được gán; vui lòng kiểm tra trước khi tạo phiếu.");
        }

        let hasSchedules = Boolean(data.invoiceScheduleId);
        if (!data.invoiceScheduleId) {
          const [scheduleExists] = await tx.select({ id: invoicePaymentSchedule.id })
            .from(invoicePaymentSchedule)
            .where(eq(invoicePaymentSchedule.invoiceId, invoice.id))
            .limit(1);
          hasSchedules = Boolean(scheduleExists);
        }
        let amount = "0";
        try {
          amount = deriveFundTransactionAmount({
            invoice: {
              id: invoice.id,
              type: invoice.type,
              status: invoice.status,
              grandTotal: invoice.grandTotal,
              hasSchedules,
            },
            requestedInvoiceId: data.invoiceId,
            expectedInvoiceType: data.kind === "Nhập quỹ" ? "Thu" : "Chi",
            requestedScheduleId: data.invoiceScheduleId,
            schedule,
          });
        } catch (error: any) {
          fail(400, error.message);
        }

        if (data.status === "confirmed") {
          await ensureFundBalanceAfterStatusChange(tx, {
            transactionId: null,
            fundId: fund.id,
            kind: data.kind,
            amount,
            targetStatus: data.status,
          });
        }

        const [creator] = userId
          ? await tx.select({
              fullName: staff.fullName,
              username: users.username,
            }).from(users)
              .leftJoin(staff, eq(staff.userId, users.id))
              .where(eq(users.id, userId))
              .limit(1)
          : [];
        const recipientName = data.recipientName?.trim()
          || creator?.fullName?.trim()
          || creator?.username
          || null;
        const invoiceCode = invoice.code?.trim() || invoice.id.slice(0, 8).toUpperCase();
        const { title: defaultTitle, description: defaultDescription } = buildFundTransactionCopy(
          data.kind,
          data.kind === "Nhập quỹ" ? "Thu" : "Chi",
          invoiceCode,
          schedule?.label,
        );
        const [saved] = await tx.insert(financeFundTransactions).values({
          fundId: fund.id,
          locationId: data.locationId,
          invoiceId: invoice.id,
          invoiceScheduleId: data.invoiceScheduleId,
          voucherCode: await getNextLocationCode(
            data.locationId,
            getFundTransactionPrefix(data.kind),
            tx,
            2,
          ),
          invoiceCode,
          recipientName,
          kind: data.kind,
          title: data.title.trim() || defaultTitle,
          description: data.description?.trim() || defaultDescription,
          amount,
          status: data.status,
          createdBy: userId,
          createdAt: data.createdAt,
          updatedBy: userId,
          updatedAt: now,
          confirmedBy: data.status === "confirmed" ? userId : null,
          confirmedAt: data.status === "confirmed" ? now : null,
        }).returning();
        if (!saved) fail(500, "Không thể tạo phiếu quỹ.");

        if (!data.invoiceScheduleId) {
          await tx.update(invoices).set({
            fundId: fund.id,
            updatedBy: userId,
            updatedAt: now,
          }).where(eq(invoices.id, invoice.id));
        }
        await tx.insert(financeFundTransactionAuditLogs).values({
          transactionId: saved.id,
          voucherCode: saved.voucherCode,
          action: "created",
          userId,
          locationId: saved.locationId,
          oldContent: null,
          newContent: getFundTransactionAuditSnapshot(saved),
        });
        return saved;
      });
      return res.status(201).json(created);
    } catch (err: any) {
      return res.status(err.status ?? (err.code === "23505" ? 409 : 500)).json({
        message: err.status ? err.message : err.code === "23505"
          ? "Hóa đơn hoặc đợt thanh toán đã được gắn vào phiếu quỹ."
          : err.message ?? "Không thể tạo phiếu quỹ.",
      });
    }
  });

  app.post("/api/finance/fund-transactions/transfer", async (req, res) => {
    try {
      const permissions = await getFundPermissions(req);
      if (!req.isSuperAdmin && !permissions.canEdit) {
        return res.status(403).json({ message: "Bạn không có quyền tạo phiếu chuyển quỹ." });
      }
      const parsed = fundTransferCreateSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Thông tin phiếu chuyển quỹ không hợp lệ.", errors: parsed.error.errors });
      }
      const data = parsed.data;
      if (!canAccessFundLocation(req, data.locationId)) {
        return res.status(403).json({ message: "Bạn không có quyền quản lý phiếu tại cơ sở này." });
      }
      if (data.fundId === data.destinationFundId) {
        return res.status(400).json({ message: "Quỹ gốc và quỹ nhận phải khác nhau." });
      }
      const amountCents = Math.round(Number(data.amount) * 100);
      if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || amountCents > 999_999_999_999_999) {
        return res.status(400).json({ message: "Số tiền chuyển phải lớn hơn 0 và không vượt giới hạn." });
      }
      const amount = `${Math.floor(amountCents / 100)}.${String(amountCents % 100).padStart(2, "0")}`;
      const userId = (req as any).user?.id ?? null;
      const now = new Date();
      const fail = (status: number, message: string): never => {
        const error = new Error(message) as Error & { status?: number };
        error.status = status;
        throw error;
      };

      const created = await db.transaction(async tx => {
        const ids = [data.fundId, data.destinationFundId].sort();
        const lockedFunds = await tx.select({
          id: financeFunds.id,
          locationId: financeFunds.locationId,
          code: financeFunds.code,
          name: financeFunds.name,
          isActive: financeFunds.isActive,
        }).from(financeFunds)
          .where(inArray(financeFunds.id, ids))
          .orderBy(asc(financeFunds.id))
          .for("update");
        const sourceFund = lockedFunds.find(fund => fund.id === data.fundId)
          ?? fail(404, "Không tìm thấy quỹ gốc.");
        const destinationFund = lockedFunds.find(fund => fund.id === data.destinationFundId)
          ?? fail(404, "Không tìm thấy quỹ nhận.");
        if (
          !sourceFund.isActive ||
          !destinationFund.isActive ||
          sourceFund.locationId !== data.locationId ||
          destinationFund.locationId !== data.locationId
        ) {
          fail(400, "Hai quỹ phải đang hoạt động và thuộc cùng cơ sở đã chọn.");
        }

        // Validate against the current confirmed balance before creating a pending voucher.
        await ensureFundBalanceAfterStatusChange(tx, {
          transactionId: null,
          fundId: sourceFund.id,
          destinationFundId: destinationFund.id,
          kind: "Chuyển quỹ",
          amount,
          targetStatus: "confirmed",
        });

        const [saved] = await tx.insert(financeFundTransactions).values({
          fundId: sourceFund.id,
          destinationFundId: destinationFund.id,
          locationId: data.locationId,
          voucherCode: await getNextLocationCode(data.locationId, getFundTransactionPrefix("Chuyển quỹ"), tx, 2),
          kind: "Chuyển quỹ",
          title: data.title,
          description: `${sourceFund.code} · ${sourceFund.name} → ${destinationFund.code} · ${destinationFund.name}`,
          amount,
          status: "pending",
          createdBy: userId,
          createdAt: now,
          updatedBy: userId,
          updatedAt: now,
        }).returning();
        if (!saved) fail(500, "Không thể tạo phiếu chuyển quỹ.");

        await tx.insert(financeFundTransactionAuditLogs).values({
          transactionId: saved.id,
          voucherCode: saved.voucherCode,
          action: "created",
          userId,
          locationId: saved.locationId,
          oldContent: null,
          newContent: getFundTransactionAuditSnapshot(saved),
        });
        return saved;
      });
      return res.status(201).json(created);
    } catch (err: any) {
      return res.status(err.status ?? (err.code === "23505" ? 409 : 500)).json({
        message: err.status ? err.message : err.code === "23505"
          ? "Không thể tạo phiếu chuyển quỹ trùng số."
          : err.message ?? "Không thể tạo phiếu chuyển quỹ.",
      });
    }
  });

  app.put("/api/finance/fund-transactions/:id/transfer", async (req, res) => {
    try {
      const permissions = await getFundPermissions(req);
      if (!req.isSuperAdmin && !permissions.canEdit) {
        return res.status(403).json({ message: "Bạn không có quyền sửa phiếu chuyển quỹ." });
      }
      const parsed = fundTransferUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Thông tin phiếu chuyển quỹ không hợp lệ.", errors: parsed.error.errors });
      }
      const data = parsed.data;
      if (!canAccessFundLocation(req, data.locationId)) {
        return res.status(403).json({ message: "Bạn không có quyền quản lý phiếu tại cơ sở này." });
      }
      if (data.fundId === data.destinationFundId) {
        return res.status(400).json({ message: "Quỹ gốc và quỹ nhận phải khác nhau." });
      }
      const amountCents = Math.round(Number(data.amount) * 100);
      if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || amountCents > 999_999_999_999_999) {
        return res.status(400).json({ message: "Số tiền chuyển phải lớn hơn 0 và không vượt giới hạn." });
      }
      const amount = `${Math.floor(amountCents / 100)}.${String(amountCents % 100).padStart(2, "0")}`;
      const userId = (req as any).user?.id ?? null;
      const now = new Date();
      const fail = (status: number, message: string): never => {
        const error = new Error(message) as Error & { status?: number };
        error.status = status;
        throw error;
      };

      const updated = await db.transaction(async tx => {
        const [existing] = await tx.select().from(financeFundTransactions)
          .where(eq(financeFundTransactions.id, req.params.id))
          .for("update")
          .limit(1);
        if (!existing) fail(404, "Không tìm thấy phiếu chuyển quỹ.");
        if (existing.kind !== "Chuyển quỹ" || !existing.destinationFundId) {
          fail(400, "Giao dịch này không phải phiếu chuyển quỹ.");
        }
        if (existing.status !== "pending") {
          fail(409, "Phiếu đã xác nhận không được sửa.");
        }
        if (!canAccessFundLocation(req, existing.locationId)) {
          fail(403, "Bạn không có quyền quản lý phiếu tại cơ sở này.");
        }

        const fundIds = [...new Set([
          existing.fundId,
          existing.destinationFundId,
          data.fundId,
          data.destinationFundId,
        ].filter((id): id is string => Boolean(id)))].sort();
        const lockedFunds = await tx.select({
          id: financeFunds.id,
          locationId: financeFunds.locationId,
          code: financeFunds.code,
          name: financeFunds.name,
          isActive: financeFunds.isActive,
        }).from(financeFunds)
          .where(inArray(financeFunds.id, fundIds))
          .orderBy(asc(financeFunds.id))
          .for("update");
        const sourceFund = lockedFunds.find(fund => fund.id === data.fundId)
          ?? fail(404, "Không tìm thấy quỹ gốc.");
        const destinationFund = lockedFunds.find(fund => fund.id === data.destinationFundId)
          ?? fail(404, "Không tìm thấy quỹ nhận.");
        if (
          !sourceFund.isActive ||
          !destinationFund.isActive ||
          sourceFund.locationId !== data.locationId ||
          destinationFund.locationId !== data.locationId
        ) {
          fail(400, "Hai quỹ phải đang hoạt động và thuộc cùng cơ sở đã chọn.");
        }
        const [location] = await tx.select({ id: locations.id })
          .from(locations).where(eq(locations.id, data.locationId)).limit(1);
        if (!location) fail(400, "Cơ sở không tồn tại.");

        // A pending transfer does not affect balances yet. Validate that its
        // new source can cover the transfer when it is eventually confirmed.
        await ensureFundBalanceAfterStatusChange(tx, {
          transactionId: existing.id,
          fundId: sourceFund.id,
          destinationFundId: destinationFund.id,
          kind: "Chuyển quỹ",
          amount,
          targetStatus: "confirmed",
        });

        const voucherCode = data.locationId === existing.locationId
          ? existing.voucherCode
          : await getNextLocationCode(data.locationId, getFundTransactionPrefix("Chuyển quỹ"), tx, 2);
        const [saved] = await tx.update(financeFundTransactions).set({
          locationId: data.locationId,
          voucherCode,
          fundId: sourceFund.id,
          destinationFundId: destinationFund.id,
          title: data.title,
          description: `${sourceFund.code} · ${sourceFund.name} → ${destinationFund.code} · ${destinationFund.name}`,
          amount,
          updatedBy: userId,
          updatedAt: now,
        }).where(and(
          eq(financeFundTransactions.id, existing.id),
          eq(financeFundTransactions.status, "pending"),
        )).returning();
        if (!saved) fail(409, "Phiếu chuyển quỹ đã thay đổi; vui lòng tải lại trang.");
        await tx.insert(financeFundTransactionAuditLogs).values({
          transactionId: saved.id,
          voucherCode: saved.voucherCode,
          action: "updated",
          userId,
          locationId: saved.locationId,
          oldContent: getFundTransactionAuditSnapshot(existing),
          newContent: getFundTransactionAuditSnapshot(saved),
        });
        return saved;
      });
      return res.json(updated);
    } catch (err: any) {
      return res.status(err.status ?? 400).json({ message: err.message ?? "Không thể cập nhật phiếu chuyển quỹ." });
    }
  });

  app.get("/api/finance/fund-transactions/eligible-invoices", async (req, res) => {
    try {
      const permissions = await getFundPermissions(req);
      if (!req.isSuperAdmin && !permissions.canEdit) {
        return res.status(403).json({ message: "Bạn không có quyền sửa phiếu quỹ." });
      }
      const parsed = z.object({
        locationId: z.string().uuid(),
        kind: z.enum(["Nhập quỹ", "Xuất quỹ"]),
        transactionId: z.string().uuid().optional(),
        search: z.string().trim().max(100).optional(),
      }).safeParse(req.query);
      if (!parsed.success) return res.status(400).json({ message: "Điều kiện tìm hóa đơn không hợp lệ." });
      const { locationId, kind, transactionId, search } = parsed.data;
      if (!canAccessFundLocation(req, locationId)) {
        return res.status(403).json({ message: "Bạn không có quyền xem hóa đơn tại cơ sở này." });
      }

      const [currentTransaction] = transactionId
        ? await db.select({
            id: financeFundTransactions.id,
            locationId: financeFundTransactions.locationId,
            invoiceId: financeFundTransactions.invoiceId,
            invoiceScheduleId: financeFundTransactions.invoiceScheduleId,
            kind: financeFundTransactions.kind,
            status: financeFundTransactions.status,
          }).from(financeFundTransactions)
            .where(eq(financeFundTransactions.id, transactionId))
            .limit(1)
        : [null];
      if (
        transactionId &&
        (!currentTransaction ||
          currentTransaction.status !== "pending" ||
          currentTransaction.locationId !== locationId ||
          currentTransaction.kind !== kind)
      ) {
        return res.status(404).json({ message: "Không tìm thấy phiếu đang chờ sửa." });
      }

      const invoiceType = kind === "Nhập quỹ" ? "Thu" : "Chi";
      const searchPattern = search ? `%${search}%` : undefined;
      const searchForInvoice = searchPattern
        ? or(ilike(invoices.code, searchPattern), ilike(invoices.subjectName, searchPattern))
        : undefined;
      const searchForSchedule = searchPattern
        ? or(
            ilike(invoices.code, searchPattern),
            ilike(invoices.subjectName, searchPattern),
            ilike(invoicePaymentSchedule.code, searchPattern),
            ilike(invoicePaymentSchedule.label, searchPattern),
          )
        : undefined;

      const [standaloneInvoices, scheduleRows, linkedRows] = await Promise.all([
        db.select({
          id: invoices.id,
          locationId: invoices.locationId,
          code: invoices.code,
          subjectName: invoices.subjectName,
          type: invoices.type,
          status: invoices.status,
          amount: invoices.grandTotal,
          fundId: invoices.fundId,
        }).from(invoices).where(and(
          eq(invoices.locationId, locationId),
          eq(invoices.type, invoiceType),
          inArray(invoices.status, ["paid", "confirmed"]),
          notExists(db.select({ id: invoicePaymentSchedule.id })
            .from(invoicePaymentSchedule)
            .where(eq(invoicePaymentSchedule.invoiceId, invoices.id))),
          ...(searchForInvoice ? [searchForInvoice] : []),
        )).orderBy(desc(invoices.createdAt)).limit(200),
        db.select({
          id: invoicePaymentSchedule.id,
          invoiceId: invoices.id,
          locationId: invoices.locationId,
          invoiceCode: invoices.code,
          subjectName: invoices.subjectName,
          type: invoices.type,
          status: invoicePaymentSchedule.status,
          amount: invoicePaymentSchedule.amount,
          label: invoicePaymentSchedule.label,
          code: invoicePaymentSchedule.code,
        }).from(invoicePaymentSchedule)
          .innerJoin(invoices, eq(invoicePaymentSchedule.invoiceId, invoices.id))
          .where(and(
            eq(invoices.locationId, locationId),
            eq(invoices.type, invoiceType),
            inArray(invoicePaymentSchedule.status, ["paid", "confirmed"]),
            ...(searchForSchedule ? [searchForSchedule] : []),
          ))
          .orderBy(desc(invoicePaymentSchedule.createdAt))
          .limit(200),
        db.select({
          id: financeFundTransactions.id,
          invoiceId: financeFundTransactions.invoiceId,
          invoiceScheduleId: financeFundTransactions.invoiceScheduleId,
        }).from(financeFundTransactions)
          .where(eq(financeFundTransactions.locationId, locationId)),
      ]);

      const occupiedInvoiceIds = new Set(
        linkedRows
          .filter(row => row.id !== currentTransaction?.id && !row.invoiceScheduleId && row.invoiceId)
          .map(row => row.invoiceId!),
      );
      const occupiedScheduleIds = new Set(
        linkedRows
          .filter(row => row.id !== currentTransaction?.id && row.invoiceScheduleId)
          .map(row => row.invoiceScheduleId!),
      );
      const createCopy = (invoiceCode: string, scheduleLabel?: string | null) =>
        buildFundTransactionCopy(kind, invoiceType as "Thu" | "Chi", invoiceCode, scheduleLabel);

      const options = [
        ...standaloneInvoices
          .filter(invoice => !occupiedInvoiceIds.has(invoice.id)
            && (!invoice.fundId || invoice.id === currentTransaction?.invoiceId))
          .map(invoice => {
            const invoiceCode = invoice.code?.trim() || invoice.id.slice(0, 8).toUpperCase();
            const { title, description } = createCopy(invoiceCode);
            return {
              value: `invoice:${invoice.id}`,
              invoiceId: invoice.id,
              invoiceScheduleId: null,
              invoiceCode,
              invoiceLabel: invoice.subjectName || invoiceCode,
              amount: invoice.amount ?? "0",
              title,
              description,
              status: invoice.status,
              label: `${invoiceCode} · ${invoice.subjectName || "Hóa đơn"} · ${invoice.amount ?? "0"}`,
            };
          }),
        ...scheduleRows
          .filter(schedule => !occupiedScheduleIds.has(schedule.id))
          .map(schedule => {
            const invoiceCode = schedule.invoiceCode?.trim() || schedule.invoiceId.slice(0, 8).toUpperCase();
            const scheduleLabel = schedule.label?.trim() || schedule.code?.trim() || "Đợt thanh toán";
            const { title, description } = createCopy(invoiceCode, scheduleLabel);
            return {
              value: `schedule:${schedule.id}`,
              invoiceId: schedule.invoiceId,
              invoiceScheduleId: schedule.id,
              invoiceCode,
              invoiceLabel: scheduleLabel,
              amount: schedule.amount ?? "0",
              title,
              description,
              status: schedule.status,
              label: `${invoiceCode} · ${scheduleLabel} · ${schedule.amount ?? "0"}`,
            };
          }),
      ];

      const currentRef = currentTransaction?.invoiceScheduleId
        ? `schedule:${currentTransaction.invoiceScheduleId}`
        : currentTransaction?.invoiceId
          ? `invoice:${currentTransaction.invoiceId}`
          : null;
      if (currentTransaction && currentRef && !options.some(option => option.value === currentRef)) {
        if (currentTransaction.invoiceScheduleId) {
          const [schedule] = await db.select({
            id: invoicePaymentSchedule.id,
            invoiceId: invoices.id,
            invoiceCode: invoices.code,
            subjectName: invoices.subjectName,
            type: invoices.type,
            status: invoicePaymentSchedule.status,
            amount: invoicePaymentSchedule.amount,
            label: invoicePaymentSchedule.label,
            code: invoicePaymentSchedule.code,
          }).from(invoicePaymentSchedule)
            .innerJoin(invoices, eq(invoicePaymentSchedule.invoiceId, invoices.id))
            .where(and(
              eq(invoicePaymentSchedule.id, currentTransaction.invoiceScheduleId),
              eq(invoices.locationId, locationId),
              eq(invoices.type, invoiceType),
            )).limit(1);
          if (schedule) {
            const invoiceCode = schedule.invoiceCode?.trim() || schedule.invoiceId.slice(0, 8).toUpperCase();
            const scheduleLabel = schedule.label?.trim() || schedule.code?.trim() || "Đợt thanh toán";
            const { title, description } = createCopy(invoiceCode, scheduleLabel);
            options.unshift({
              value: currentRef,
              invoiceId: schedule.invoiceId,
              invoiceScheduleId: schedule.id,
              invoiceCode,
              invoiceLabel: scheduleLabel,
              amount: schedule.amount ?? "0",
              title,
              description,
              status: schedule.status,
              label: `${invoiceCode} · ${scheduleLabel} · ${schedule.amount ?? "0"}`,
            });
          }
        } else if (currentTransaction.invoiceId) {
          const [invoice] = await db.select({
            id: invoices.id,
            code: invoices.code,
            subjectName: invoices.subjectName,
            status: invoices.status,
            amount: invoices.grandTotal,
          }).from(invoices)
            .where(and(
              eq(invoices.id, currentTransaction.invoiceId),
              eq(invoices.locationId, locationId),
              eq(invoices.type, invoiceType),
            )).limit(1);
          if (invoice) {
            const invoiceCode = invoice.code?.trim() || invoice.id.slice(0, 8).toUpperCase();
            const { title, description } = createCopy(invoiceCode);
            options.unshift({
              value: currentRef,
              invoiceId: invoice.id,
              invoiceScheduleId: null,
              invoiceCode,
              invoiceLabel: invoice.subjectName || invoiceCode,
              amount: invoice.amount ?? "0",
              title,
              description,
              status: invoice.status,
              label: `${invoiceCode} · ${invoice.subjectName || "Hóa đơn"} · ${invoice.amount ?? "0"}`,
            });
          }
        }
      }

      res.json(options);
    } catch (err: any) {
      res.status(500).json({ message: err.message ?? "Không tải được danh sách hóa đơn có thể gắn quỹ." });
    }
  });

  app.put("/api/finance/fund-transactions/:id", async (req, res) => {
    try {
      const permissions = await getFundPermissions(req);
      if (!req.isSuperAdmin && !permissions.canEdit) {
        return res.status(403).json({ message: "Bạn không có quyền sửa phiếu quỹ." });
      }
      const parsed = fundTransactionUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Thông tin phiếu quỹ không hợp lệ.", errors: parsed.error.errors });
      }
      const data = parsed.data;
      if (!canAccessFundLocation(req, data.locationId)) {
        return res.status(403).json({ message: "Bạn không có quyền quản lý phiếu tại cơ sở này." });
      }
      const userId = (req as any).user?.id ?? null;
      const now = new Date();
      const fail = (status: number, message: string): never => {
        const error = new Error(message) as Error & { status?: number };
        error.status = status;
        throw error;
      };

      const updated = await db.transaction(async (tx) => {
        const [existing] = await tx.select().from(financeFundTransactions)
          .where(eq(financeFundTransactions.id, req.params.id))
          .for("update")
          .limit(1);
        if (!existing) fail(404, "Không tìm thấy phiếu quỹ.");
        if (existing.status !== "pending") fail(409, "Chỉ được sửa phiếu đang chờ xác nhận.");
        if (!canAccessFundLocation(req, existing.locationId)) {
          fail(403, "Bạn không có quyền quản lý phiếu tại cơ sở này.");
        }
        if (existing.kind === "Chuyển quỹ") {
          fail(400, "Phiếu chuyển quỹ không hỗ trợ chỉnh sửa; hãy xóa phiếu đang chờ và tạo lại.");
        }

        const [fund] = await tx.select({
          id: financeFunds.id,
          locationId: financeFunds.locationId,
          isActive: financeFunds.isActive,
        }).from(financeFunds).where(eq(financeFunds.id, data.fundId)).limit(1);
        if (!fund || (fund.id !== existing.fundId && !fund.isActive) || fund.locationId !== data.locationId) {
          fail(400, "Quỹ không hoạt động hoặc không thuộc cơ sở đã chọn.");
        }
        const [location] = await tx.select({ id: locations.id })
          .from(locations).where(eq(locations.id, data.locationId)).limit(1);
        if (!location) fail(400, "Cơ sở không tồn tại.");

        const scheduleIds = [...new Set([existing.invoiceScheduleId, data.invoiceScheduleId].filter((id): id is string => Boolean(id)))].sort();
        const lockedSchedules = scheduleIds.length
          ? await tx.select({
              id: invoicePaymentSchedule.id,
              invoiceId: invoicePaymentSchedule.invoiceId,
              status: invoicePaymentSchedule.status,
              amount: invoicePaymentSchedule.amount,
            }).from(invoicePaymentSchedule)
              .where(inArray(invoicePaymentSchedule.id, scheduleIds))
              .orderBy(asc(invoicePaymentSchedule.id))
              .for("update")
          : [];
        const invoiceIds = [...new Set([existing.invoiceId, data.invoiceId].filter((id): id is string => Boolean(id)))].sort();
        const lockedInvoices = invoiceIds.length
          ? await tx.select({
              id: invoices.id,
              locationId: invoices.locationId,
              code: invoices.code,
              type: invoices.type,
              status: invoices.status,
              grandTotal: invoices.grandTotal,
              fundId: invoices.fundId,
            }).from(invoices)
              .where(inArray(invoices.id, invoiceIds))
              .orderBy(asc(invoices.id))
              .for("update")
          : [];
        const foundTargetInvoice = lockedInvoices.find(invoice => invoice.id === data.invoiceId);
        if (!foundTargetInvoice) fail(404, "Không tìm thấy hóa đơn liên quan.");
        const targetInvoice = foundTargetInvoice!;
        if (targetInvoice.locationId !== data.locationId) {
          fail(400, "Hóa đơn liên quan phải cùng cơ sở với phiếu quỹ.");
        }
        const expectedInvoiceType = existing.kind === "Nhập quỹ" ? "Thu" : "Chi";
        const targetSchedule = data.invoiceScheduleId
          ? lockedSchedules.find(schedule => schedule.id === data.invoiceScheduleId)
          : null;
        let hasSchedules = false;
        if (!data.invoiceScheduleId) {
          const [scheduleExists] = await tx.select({ id: invoicePaymentSchedule.id })
            .from(invoicePaymentSchedule)
            .where(eq(invoicePaymentSchedule.invoiceId, targetInvoice.id))
            .limit(1);
          hasSchedules = Boolean(scheduleExists);
        }
        const derivedAmount = (() => {
          try {
            return Number(deriveFundTransactionAmount({
            invoice: {
              id: targetInvoice.id,
              type: targetInvoice.type,
              status: targetInvoice.status,
              grandTotal: targetInvoice.grandTotal,
              hasSchedules,
            },
            requestedInvoiceId: data.invoiceId,
            expectedInvoiceType,
            requestedScheduleId: data.invoiceScheduleId,
            schedule: targetSchedule
              ? {
                  id: targetSchedule.id,
                  invoiceId: targetSchedule.invoiceId,
                  status: targetSchedule.status,
                  amount: targetSchedule.amount,
                }
              : null,
            }));
          } catch (error: any) {
            return fail(400, error.message);
          }
        })();

        const existingLink = data.invoiceScheduleId
          ? await tx.select({ id: financeFundTransactions.id })
              .from(financeFundTransactions)
              .where(eq(financeFundTransactions.invoiceScheduleId, data.invoiceScheduleId))
              .limit(1)
          : await tx.select({ id: financeFundTransactions.id })
              .from(financeFundTransactions)
              .where(and(
                eq(financeFundTransactions.invoiceId, data.invoiceId),
                isNull(financeFundTransactions.invoiceScheduleId),
              ))
              .limit(1);
        if (existingLink[0] && existingLink[0].id !== existing.id) {
          fail(409, "Hóa đơn hoặc đợt này đã có phiếu quỹ khác.");
        }

        const oldInvoice = existing.invoiceId
          ? lockedInvoices.find(invoice => invoice.id === existing.invoiceId)
          : undefined;
        if (
          existing.invoiceId &&
          !existing.invoiceScheduleId &&
          oldInvoice?.fundId &&
          oldInvoice.fundId !== existing.fundId
        ) {
          fail(409, "Quỹ của hóa đơn cũ đã thay đổi; tải lại phiếu trước khi sửa.");
        }
        if (data.status !== existing.status) {
          await ensureFundBalanceAfterStatusChange(tx, {
            transactionId: existing.id,
            fundId: data.fundId,
            kind: existing.kind,
            amount: derivedAmount,
            targetStatus: data.status,
          });
        }
        if (oldInvoice && !existing.invoiceScheduleId && oldInvoice.fundId === existing.fundId) {
          await tx.update(invoices).set({
            fundId: null,
            updatedBy: userId,
            updatedAt: now,
          }).where(and(
            eq(invoices.id, oldInvoice.id),
            eq(invoices.fundId, existing.fundId),
          ));
        }
        if (!data.invoiceScheduleId) {
          await tx.update(invoices).set({
            fundId: data.fundId,
            updatedBy: userId,
            updatedAt: now,
          }).where(eq(invoices.id, targetInvoice.id));
        }

        const voucherCode = data.locationId === existing.locationId
          ? existing.voucherCode
          : await getNextLocationCode(
              data.locationId,
              getFundTransactionPrefix(existing.kind),
              tx,
              2,
            );
        const [saved] = await tx.update(financeFundTransactions).set({
          locationId: data.locationId,
          voucherCode,
          fundId: data.fundId,
          invoiceId: data.invoiceId,
          invoiceScheduleId: data.invoiceScheduleId,
          invoiceCode: targetInvoice.code?.trim() || targetInvoice.id.slice(0, 8).toUpperCase(),
          recipientName: data.recipientName || null,
          title: data.title,
          description: data.description || null,
          amount: derivedAmount.toFixed(2),
          createdAt: data.createdAt,
          status: data.status,
          confirmedBy: data.status === "confirmed" ? userId : null,
          confirmedAt: data.status === "confirmed" ? now : null,
          updatedBy: userId,
          updatedAt: now,
        }).where(and(
          eq(financeFundTransactions.id, existing.id),
          eq(financeFundTransactions.status, "pending"),
        )).returning();
        if (!saved) fail(409, "Phiếu quỹ đã thay đổi; vui lòng tải lại trang.");
        await tx.insert(financeFundTransactionAuditLogs).values({
          transactionId: saved.id,
          voucherCode: saved.voucherCode,
          action: saved.status !== existing.status ? "status_changed" : "updated",
          userId,
          locationId: saved.locationId,
          oldContent: getFundTransactionAuditSnapshot(existing),
          newContent: getFundTransactionAuditSnapshot(saved),
        });
        return saved;
      });
      res.json(updated);
    } catch (err: any) {
      if (err?.code === "23505") {
        return res.status(409).json({ message: "Hóa đơn này đã có phiếu quỹ liên kết." });
      }
      res.status(err.status ?? 400).json({ message: err.message ?? "Không thể cập nhật phiếu quỹ." });
    }
  });

  app.delete("/api/finance/fund-transactions/:id", async (req, res) => {
    try {
      const permissions = await getFundPermissions(req);
      if (!req.isSuperAdmin && !permissions.canDelete) {
        return res.status(403).json({ message: "Bạn không có quyền xóa phiếu quỹ." });
      }
      const fail = (status: number, message: string): never => {
        const error = new Error(message) as Error & { status?: number };
        error.status = status;
        throw error;
      };
      await db.transaction(async (tx) => {
        const [existing] = await tx.select().from(financeFundTransactions)
          .where(eq(financeFundTransactions.id, req.params.id))
          .for("update")
          .limit(1);
        if (!existing) fail(404, "Không tìm thấy phiếu quỹ.");
        if (!canAccessFundLocation(req, existing.locationId)) {
          fail(403, "Bạn không có quyền quản lý phiếu tại cơ sở này.");
        }
        if (existing.status !== "pending") {
          fail(409, "Chỉ được xóa phiếu đang chờ xác nhận.");
        }

        if (existing.invoiceId && !existing.invoiceScheduleId) {
          const [invoice] = await tx.select({
            id: invoices.id,
            fundId: invoices.fundId,
          }).from(invoices)
            .where(eq(invoices.id, existing.invoiceId))
            .for("update")
            .limit(1);
          if (invoice?.fundId && invoice.fundId !== existing.fundId) {
            fail(409, "Quỹ của hóa đơn đã thay đổi; tải lại phiếu trước khi xóa.");
          }
          if (invoice?.fundId === existing.fundId) {
            await tx.update(invoices).set({
              fundId: null,
              updatedAt: new Date(),
              updatedBy: (req as any).user?.id ?? null,
            }).where(and(
              eq(invoices.id, invoice.id),
              eq(invoices.fundId, existing.fundId),
            ));
          }
        }

        const [deleted] = await tx.delete(financeFundTransactions).where(and(
          eq(financeFundTransactions.id, existing.id),
          eq(financeFundTransactions.status, "pending"),
        )).returning({ id: financeFundTransactions.id });
        if (!deleted) fail(409, "Phiếu quỹ đã thay đổi; vui lòng tải lại trang.");
        await tx.insert(financeFundTransactionAuditLogs).values({
          transactionId: existing.id,
          voucherCode: existing.voucherCode,
          action: "deleted",
          userId: (req as any).user?.id ?? null,
          locationId: existing.locationId,
          oldContent: getFundTransactionAuditSnapshot(existing),
          newContent: null,
        });
      });
      res.status(204).send();
    } catch (err: any) {
      res.status(err.status ?? 400).json({ message: err.message ?? "Không thể xóa phiếu quỹ." });
    }
  });

  app.patch("/api/finance/fund-transactions/:id/status", async (req, res) => {
    try {
      const parsed = z.object({ status: z.enum(["pending", "confirmed"]) }).safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Trạng thái giao dịch quỹ không hợp lệ." });
      }
      const permissions = await getFundPermissions(req);
      const canConfirmInvoices = await canSetInvoiceStatus(req, "confirmed");
      if (!req.isSuperAdmin && !permissions.canEdit && !canConfirmInvoices) {
        return res.status(403).json({ message: "Bạn không có quyền chuyển trạng thái giao dịch quỹ." });
      }
      const userId = (req as any).user?.id ?? null;
      const fail = (status: number, message: string): never => {
        const error = new Error(message) as Error & { status?: number };
        error.status = status;
        throw error;
      };
      const updated = await db.transaction(async tx => {
        const [transaction] = await tx.select().from(financeFundTransactions)
          .where(eq(financeFundTransactions.id, req.params.id))
          .for("update")
          .limit(1);
        if (!transaction) fail(404, "Không tìm thấy giao dịch quỹ.");
        if (!canAccessFundLocation(req, transaction.locationId)) {
          fail(403, "Bạn không có quyền chuyển trạng thái giao dịch tại cơ sở này.");
        }
        const nextStatus = parsed.data.status;
        if (transaction.status === nextStatus) return transaction;

        await ensureFundBalanceAfterStatusChange(tx, {
          transactionId: transaction.id,
          fundId: transaction.fundId,
          destinationFundId: transaction.destinationFundId,
          kind: transaction.kind,
          amount: transaction.amount,
          targetStatus: nextStatus,
        });

        const now = new Date();
        const [saved] = await tx.update(financeFundTransactions).set({
          status: nextStatus,
          confirmedBy: nextStatus === "confirmed" ? userId : null,
          confirmedAt: nextStatus === "confirmed" ? now : null,
          updatedBy: userId,
          updatedAt: now,
        }).where(and(
          eq(financeFundTransactions.id, transaction.id),
          eq(financeFundTransactions.status, transaction.status),
        )).returning();
        if (!saved) fail(409, "Phiếu quỹ đã thay đổi; vui lòng tải lại trang.");
        await tx.insert(financeFundTransactionAuditLogs).values({
          transactionId: saved.id,
          voucherCode: saved.voucherCode,
          action: "status_changed",
          userId,
          locationId: saved.locationId,
          oldContent: getFundTransactionAuditSnapshot(transaction),
          newContent: getFundTransactionAuditSnapshot(saved),
        });
        return saved;
      });
      res.json(updated);
    } catch (err: any) {
      res.status(err.status ?? 500).json({ message: err.message ?? "Không thể chuyển trạng thái giao dịch quỹ." });
    }
  });

  app.post("/api/finance/funds", async (req, res) => {
    try {
      const permissions = await getFundPermissions(req);
      if (!req.isSuperAdmin && !permissions.canCreate) {
        return res.status(403).json({ message: "Bạn không có quyền thêm quỹ." });
      }
      const parsed = fundInputSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "Vui lòng nhập đầy đủ và đúng thông tin quỹ." });
      const { locationId, groupId, code, name, isActive } = parsed.data;
      if (!canAccessFundLocation(req, locationId)) {
        return res.status(403).json({ message: "Bạn không có quyền quản lý quỹ tại cơ sở này." });
      }
      const [location] = await db.select({ id: locations.id }).from(locations)
        .where(eq(locations.id, locationId)).limit(1);
      if (!location) return res.status(400).json({ message: "Cơ sở không tồn tại." });
      if (groupId) {
        const [group] = await db.select({ id: financeFundGroups.id }).from(financeFundGroups)
          .where(eq(financeFundGroups.id, groupId)).limit(1);
        if (!group) return res.status(400).json({ message: "Nhóm quỹ không tồn tại." });
      }

      const [created] = await db.insert(financeFunds).values({
        locationId,
        groupId,
        code,
        name,
        isActive,
        createdBy: (req.user as any)?.id ?? null,
      }).returning();
      res.status(201).json(created);
    } catch (err: any) {
      if (err?.code === "23505") return res.status(409).json({ message: "Mã quỹ đã tồn tại tại cơ sở này." });
      res.status(400).json({ message: err.message });
    }
  });

  app.put("/api/finance/funds/:id", async (req, res) => {
    try {
      const permissions = await getFundPermissions(req);
      if (!req.isSuperAdmin && !permissions.canEdit) {
        return res.status(403).json({ message: "Bạn không có quyền sửa quỹ." });
      }
      const parsed = fundInputSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: "Vui lòng nhập đầy đủ và đúng thông tin quỹ." });
      const [existing] = await db.select().from(financeFunds)
        .where(eq(financeFunds.id, req.params.id)).limit(1);
      if (!existing) return res.status(404).json({ message: "Không tìm thấy quỹ." });
      if (!canAccessFundLocation(req, existing.locationId) || !canAccessFundLocation(req, parsed.data.locationId)) {
        return res.status(403).json({ message: "Bạn không có quyền quản lý quỹ tại cơ sở này." });
      }
      if (parsed.data.groupId) {
        const [group] = await db.select({ id: financeFundGroups.id }).from(financeFundGroups)
          .where(eq(financeFundGroups.id, parsed.data.groupId)).limit(1);
        if (!group) return res.status(400).json({ message: "Nhóm quỹ không tồn tại." });
      }
      const [location] = await db.select({ id: locations.id }).from(locations)
        .where(eq(locations.id, parsed.data.locationId)).limit(1);
      if (!location) return res.status(400).json({ message: "Cơ sở không tồn tại." });
      const [updated] = await db.update(financeFunds).set({
        ...parsed.data,
        updatedAt: new Date(),
      }).where(eq(financeFunds.id, existing.id)).returning();
      res.json(updated);
    } catch (err: any) {
      if (err?.code === "23505") return res.status(409).json({ message: "Mã quỹ đã tồn tại tại cơ sở này." });
      res.status(400).json({ message: err.message });
    }
  });

  app.delete("/api/finance/funds/:id", async (req, res) => {
    try {
      const permissions = await getFundPermissions(req);
      if (!req.isSuperAdmin && !permissions.canDelete) {
        return res.status(403).json({ message: "Bạn không có quyền xoá quỹ." });
      }
      const [existing] = await db.select().from(financeFunds)
        .where(eq(financeFunds.id, req.params.id)).limit(1);
      if (!existing) return res.status(404).json({ message: "Không tìm thấy quỹ." });
      if (!canAccessFundLocation(req, existing.locationId)) {
        return res.status(403).json({ message: "Bạn không có quyền quản lý quỹ tại cơ sở này." });
      }
      const [linkedInvoice] = await db.select({ id: invoices.id })
        .from(invoices)
        .where(eq(invoices.fundId, existing.id))
        .limit(1);
      if (linkedInvoice) {
        return res.status(409).json({ message: "Quỹ đã được gắn với hóa đơn; hãy chuyển sang không hoạt động thay vì xóa." });
      }
      await db.delete(financeFunds).where(eq(financeFunds.id, existing.id));
      res.status(204).send();
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  // Transaction Categories
  app.get("/api/finance/transaction-categories", async (req, res) => {
    try {
      const type = req.query.type as string | undefined;
      const data = await storage.getFinanceTransactionCategories(type);
      res.json(data);
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  app.post("/api/finance/transaction-categories", async (req, res) => {
    try {
      const parsed = z.object({
        name: z.string().trim().min(1).max(255),
        type: z.enum(["income", "expense"]),
        vatRate: z.number().int().refine(isInvoiceVatRate, "Invalid VAT rate").default(-1),
      }).strict().safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Tên, loại danh mục hoặc mức VAT không hợp lệ." });
      }
      const data = await storage.createFinanceTransactionCategory(parsed.data);
      res.status(201).json(data);
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  app.put("/api/finance/transaction-categories/:id", async (req, res) => {
    try {
      const parsed = z.object({
        vatRate: z.number().int().refine(isInvoiceVatRate, "Invalid VAT rate"),
      }).strict().safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Mức VAT phải là No VAT, 0%, 5%, 8% hoặc 10%." });
      }
      const data = await storage.updateFinanceTransactionCategory(req.params.id, parsed.data);
      res.json(data);
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  app.delete("/api/finance/transaction-categories/:id", async (req, res) => {
    try {
      await storage.deleteFinanceTransactionCategory(req.params.id);
      res.status(204).send();
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  // Promotions & Surcharges
  app.get("/api/finance/promotions", async (req, res) => {
    try {
      const type = req.query.type as string | undefined;
      const data = await storage.getFinancePromotions(type);
      res.json(data);
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  app.post("/api/finance/promotions", async (req, res) => {
    try {
      const data = await storage.createFinancePromotion(req.body);
      res.status(201).json(data);
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  app.put("/api/finance/promotions/:id", async (req, res) => {
    try {
      const data = await storage.updateFinancePromotion(req.params.id, req.body);
      res.json(data);
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  app.delete("/api/finance/promotions/:id", async (req, res) => {
    try {
      await storage.deleteFinancePromotion(req.params.id);
      res.status(204).send();
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  // Vouchers
  app.get("/api/finance/vouchers", async (req, res) => {
    try {
      const searchTerm = typeof req.query.search === "string" ? req.query.search : undefined;
      const data = await storage.getFinanceVouchers(searchTerm);
      res.json(data);
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  app.get("/api/finance/vouchers/available", async (req, res) => {
    try {
      const studentId = typeof req.query.studentId === "string" ? req.query.studentId : "";
      const asOfDate = typeof req.query.asOfDate === "string" ? req.query.asOfDate : undefined;
      if (!studentId) return res.json([]);
      const data = await getAvailableFinanceVouchers(studentId, asOfDate);
      res.json(data);
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  app.post("/api/finance/vouchers", async (req, res) => {
    try {
      const userId = (req.user as any)?.id ?? null;
      const parsed = insertFinanceVoucherSchema.safeParse({
        ...req.body,
        createdBy: userId,
      });
      if (!parsed.success) {
        return res.status(400).json({
          message: parsed.error.issues.map(issue => issue.message).join(", "),
        });
      }
      const data = await storage.createFinanceVoucher(parsed.data);
      res.status(201).json(data);
    } catch (err: any) {
      const message = err?.code === "23505"
        ? "Mã voucher đã tồn tại."
        : err.message;
      res.status(400).json({ message });
    }
  });

  app.patch("/api/finance/vouchers/:id", async (req, res) => {
    try {
      const data = await storage.updateFinanceVoucher(req.params.id, req.body);
      res.json(data);
    } catch (err: any) {
      const message = err?.code === "23505" ? "Mã voucher đã tồn tại." : err.message;
      res.status(400).json({ message });
    }
  });

  app.delete("/api/finance/vouchers/:id", async (req, res) => {
    try {
      await storage.deleteFinanceVoucher(req.params.id);
      res.status(204).send();
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  app.get("/api/finance/vouchers/:id/usages", async (req, res) => {
    try {
      const page = parseInt(req.query.page as string) || 1;
      const limit = parseInt(req.query.limit as string) || 20;
      const search = typeof req.query.search === "string" ? req.query.search : undefined;
      const status = typeof req.query.status === "string" ? req.query.status : "all";
      const result = await storage.getFinanceVoucherUsages(req.params.id, { page, limit, search, status });
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  app.get("/api/finance/vouchers/:id/audience-students", async (req, res) => {
    try {
      const data = await storage.getFinanceVoucherAudienceStudents(req.params.id);
      res.json(data);
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  // Invoices
  app.get("/api/invoice/search-students", async (req, res) => {
    try {
      const locationId = req.query.locationId as string | undefined;
      const searchTerm = req.query.searchTerm as string | undefined;
      const limit = parseInt(req.query.limit as string) || 20;
      const allowedLocationIds = req.allowedLocationIds;
      const isSuperAdmin = req.isSuperAdmin;
      const results = await storage.searchInvoiceSubjects({ locationId, searchTerm, limit, allowedLocationIds: isSuperAdmin ? null : allowedLocationIds });
      res.json(results);
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  app.get("/api/finance/invoices", async (req, res) => {
    try {
      const q = req.query as Record<string, any>;
      const getArr = (v: any): string[] | undefined => {
        if (!v) return undefined;
        const a = Array.isArray(v) ? v : [v];
        return a.length > 0 ? a : undefined;
      };
      const invoiceVisibilityScopes = await getInvoiceVisibilityScopes(req);
      const data = await storage.getInvoices({
        tabFilter:              q.tabFilter as string | undefined,
        type:                   q.type as string | undefined,
        types:                  getArr(q.types),
        locationId:             q.locationId as string | undefined,
        locationNames:          getArr(q.locationNames),
        search:                 q.search as string | undefined,
        dateFrom:               q.dateFrom as string | undefined,
        dateTo:                 q.dateTo as string | undefined,
        dueDateFrom:            q.dueDateFrom as string | undefined,
        dueDateTo:              q.dueDateTo as string | undefined,
        paidAtFrom:             q.paidAtFrom as string | undefined,
        paidAtTo:               q.paidAtTo as string | undefined,
        salaryTableId:          q.salaryTableId as string | undefined,
        categories:             getArr(q.categories),
        classNames:             getArr(q.classNames),
        creatorNames:           getArr(q.creatorNames),
        payerNames:             getArr(q.payerNames),
        commissionStaffNames:   getArr(q.commissionStaffNames),
        paymentMethods:         getArr(q.paymentMethods),
        sortKey:                q.sortKey as string | undefined,
        sortDir:                q.sortDir as "asc" | "desc" | undefined,
        page:                   q.page   ? parseInt(q.page as string)  : undefined,
        limit:                  q.limit  ? parseInt(q.limit as string) : undefined,
        includeTabCounts:       q.includeTabCounts === "true",
        allowedLocationIds:     req.allowedLocationIds,
        isSuperAdmin:           req.isSuperAdmin,
        invoiceVisibilityScopes,
      });
      res.json(data);
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  app.get("/api/finance/invoices/filter-options", async (req, res) => {
    try {
       const { dateFrom, dateTo, dueDateFrom, dueDateTo, tabFilter } = req.query as Record<string, string>;
       const invoiceVisibilityScopes = await getInvoiceVisibilityScopes(req);
       const data = await getInvoiceFilterOptions({ dateFrom, dateTo, dueDateFrom, dueDateTo, tabFilter, allowedLocationIds: req.allowedLocationIds, isSuperAdmin: req.isSuperAdmin, invoiceVisibilityScopes });
      res.json(data);
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  app.get("/api/finance/reports/thu-chi", async (req, res) => {
    try {
      const q = req.query as Record<string, any>;
      const getArr = (v: any): string[] | undefined => {
        if (!v) return undefined;
        const a = Array.isArray(v) ? v : [v];
        return a.length > 0 ? a : undefined;
      };
      const data = await getThuChiReportEntries({
        paidAtFrom: q.paidAtFrom as string | undefined,
        paidAtTo: q.paidAtTo as string | undefined,
        search: q.search as string | undefined,
        types: getArr(q.types),
        locationNames: getArr(q.locationNames),
        creatorNames: getArr(q.creatorNames),
        paymentMethods: getArr(q.paymentMethods),
        page: q.page ? parseInt(q.page as string) : undefined,
        limit: q.limit ? parseInt(q.limit as string) : undefined,
        allowedLocationIds: req.allowedLocationIds,
        isSuperAdmin: req.isSuperAdmin,
      });
      res.json(data);
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  const getFundReportScope = async (req: any) => {
    const permission = await getEffectivePermissions(req.roleIds ?? [], "/#bao-cao/bao-cao-quy");
    if (!req.isSuperAdmin && !permission.canView && !permission.canViewAll) {
      return { error: "Bạn không có quyền xem Báo cáo quỹ.", allowedLocationIds: [] as string[], locationId: undefined };
    }
    const allowedLocationIds: string[] = req.allowedLocationIds ?? [];
    const requestedLocationId = typeof req.query.locationId === "string" && req.query.locationId !== "all"
      ? req.query.locationId
      : undefined;
    if (!req.isSuperAdmin && requestedLocationId && !allowedLocationIds.includes(requestedLocationId)) {
      return { error: "Bạn không có quyền xem dữ liệu cơ sở này.", allowedLocationIds, locationId: undefined };
    }
    return { error: null, allowedLocationIds, locationId: requestedLocationId };
  };
  const isFundReportDate = (value: unknown): value is string => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  };
  const getFundReportDates = (query: any) => ({
    dateFrom: query.dateFrom,
    dateTo: query.dateTo,
  });

  app.get("/api/finance/reports/funds", async (req, res) => {
    try {
      const scope = await getFundReportScope(req);
      if (scope.error) return res.status(403).json({ message: scope.error });
      const { dateFrom, dateTo } = getFundReportDates(req.query);
      if (!isFundReportDate(dateFrom) || !isFundReportDate(dateTo) || dateFrom > dateTo) {
        return res.status(400).json({ message: "Khoảng ngày báo cáo không hợp lệ." });
      }
      if (!req.isSuperAdmin && scope.allowedLocationIds.length === 0) return res.json({ items: [] });

      const fundScope = [
        ...(scope.locationId ? [eq(financeFunds.locationId, scope.locationId)] : []),
        ...(!req.isSuperAdmin ? [inArray(financeFunds.locationId, scope.allowedLocationIds)] : []),
      ];
      const signedAmount = sql`
        CASE
          WHEN ${financeFundTransactions.kind} = 'Nhập quỹ' THEN ${financeFundTransactions.amount}
          WHEN ${financeFundTransactions.kind} = 'Chuyển quỹ'
            AND ${financeFundTransactions.destinationFundId} = ${financeFunds.id}
            THEN ${financeFundTransactions.amount}
          ELSE -${financeFundTransactions.amount}
        END
      `;
      const rows = await db.select({
        fundId: financeFunds.id,
        fundName: financeFunds.name,
        fundCode: financeFunds.code,
        isActive: financeFunds.isActive,
        groupId: financeFundGroups.id,
        groupName: financeFundGroups.name,
        groupSortOrder: financeFundGroups.sortOrder,
        locationId: locations.id,
        locationName: locations.name,
        openingBalance: sql<string>`COALESCE(SUM(
          CASE WHEN ${financeFundTransactions.createdAt}::date < ${dateFrom}::date
            THEN ${signedAmount} ELSE 0 END
        ), 0)::text`,
        income: sql<string>`COALESCE(SUM(
          CASE
            WHEN ${financeFundTransactions.createdAt}::date >= ${dateFrom}::date
              AND ${financeFundTransactions.createdAt}::date <= ${dateTo}::date
              AND (
                ${financeFundTransactions.kind} = 'Nhập quỹ'
                OR (
                  ${financeFundTransactions.kind} = 'Chuyển quỹ'
                  AND ${financeFundTransactions.destinationFundId} = ${financeFunds.id}
                )
              )
            THEN ${financeFundTransactions.amount} ELSE 0
          END
        ), 0)::text`,
        expense: sql<string>`COALESCE(SUM(
          CASE
            WHEN ${financeFundTransactions.createdAt}::date >= ${dateFrom}::date
              AND ${financeFundTransactions.createdAt}::date <= ${dateTo}::date
              AND (
                ${financeFundTransactions.kind} = 'Xuất quỹ'
                OR (
                  ${financeFundTransactions.kind} = 'Chuyển quỹ'
                  AND ${financeFundTransactions.fundId} = ${financeFunds.id}
                )
              )
            THEN ${financeFundTransactions.amount} ELSE 0
          END
        ), 0)::text`,
      })
        .from(financeFunds)
        .leftJoin(financeFundGroups, eq(financeFundGroups.id, financeFunds.groupId))
        .innerJoin(locations, eq(locations.id, financeFunds.locationId))
        .leftJoin(financeFundTransactions, and(
          or(
            eq(financeFundTransactions.fundId, financeFunds.id),
            and(
              eq(financeFundTransactions.kind, "Chuyển quỹ"),
              eq(financeFundTransactions.destinationFundId, financeFunds.id),
            ),
          ),
          eq(financeFundTransactions.status, "confirmed"),
        ))
        .where(fundScope.length ? and(...fundScope) : undefined)
        .groupBy(
          financeFunds.id,
          financeFunds.name,
          financeFunds.code,
          financeFunds.isActive,
          financeFundGroups.id,
          financeFundGroups.name,
          financeFundGroups.sortOrder,
          locations.id,
          locations.name,
        )
        .orderBy(
          asc(financeFundGroups.sortOrder),
          asc(financeFundGroups.name),
          asc(locations.name),
          asc(financeFunds.code),
          asc(financeFunds.name),
        );

      res.json({
        items: rows.map(row => {
          const openingBalance = Number(row.openingBalance) || 0;
          const income = Number(row.income) || 0;
          const expense = Number(row.expense) || 0;
          return {
            ...row,
            openingBalance,
            income,
            expense,
            closingBalance: openingBalance + income - expense,
          };
        }),
      });
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  app.get("/api/finance/reports/funds/transactions", async (req, res) => {
    try {
      const scope = await getFundReportScope(req);
      if (scope.error) return res.status(403).json({ message: scope.error });
      const { dateFrom, dateTo } = getFundReportDates(req.query);
      if (!isFundReportDate(dateFrom) || !isFundReportDate(dateTo) || dateFrom > dateTo) {
        return res.status(400).json({ message: "Khoảng ngày báo cáo không hợp lệ." });
      }
      if (!req.isSuperAdmin && scope.allowedLocationIds.length === 0) return res.json({ items: [] });

      const conditions = [
        eq(financeFundTransactions.status, "confirmed"),
        sql`${financeFundTransactions.createdAt}::date >= ${dateFrom}::date`,
        sql`${financeFundTransactions.createdAt}::date <= ${dateTo}::date`,
        ...(scope.locationId ? [eq(financeFundTransactions.locationId, scope.locationId)] : []),
        ...(!req.isSuperAdmin ? [inArray(financeFundTransactions.locationId, scope.allowedLocationIds)] : []),
      ];
      const rows = await db.select({
        id: financeFundTransactions.id,
        voucherCode: financeFundTransactions.voucherCode,
        kind: financeFundTransactions.kind,
        title: financeFundTransactions.title,
        amount: financeFundTransactions.amount,
        createdAt: financeFundTransactions.createdAt,
        fundId: financeFundTransactions.fundId,
        fundName: financeFunds.name,
        fundCode: financeFunds.code,
        destinationFundId: financeFundTransactions.destinationFundId,
        locationName: locations.name,
      })
        .from(financeFundTransactions)
        .innerJoin(financeFunds, eq(financeFundTransactions.fundId, financeFunds.id))
        .innerJoin(locations, eq(financeFundTransactions.locationId, locations.id))
        .where(and(...conditions))
        .orderBy(desc(financeFundTransactions.createdAt), asc(financeFundTransactions.voucherCode));
      const destinationIds = [...new Set(rows
        .map(row => row.destinationFundId)
        .filter((id): id is string => Boolean(id)))];
      const destinations = destinationIds.length
        ? await db.select({
            id: financeFunds.id,
            name: financeFunds.name,
            code: financeFunds.code,
          }).from(financeFunds).where(inArray(financeFunds.id, destinationIds))
        : [];
      const destinationById = new Map(destinations.map(fund => [fund.id, fund]));

      const items = rows.flatMap((row): Array<{
        id: string;
        voucherCode: string;
        kind: string;
        title: string;
        amount: number;
        createdAt: Date;
        locationName: string;
        fund: string;
        movement: "Nhập" | "Xuất";
        relatedFund: string | null;
      }> => {
          const amount = Number(row.amount) || 0;
          const destination = row.destinationFundId ? destinationById.get(row.destinationFundId) : undefined;
          const fundLabel = [row.fundCode, row.fundName].filter(Boolean).join(" · ");
          if (row.kind !== "Chuyển quỹ" || !row.destinationFundId) {
            return [{
              id: row.id,
              voucherCode: row.voucherCode,
              kind: row.kind,
              title: row.title,
              amount,
              createdAt: row.createdAt,
              locationName: row.locationName,
              fund: fundLabel,
              movement: row.kind === "Nhập quỹ" ? "Nhập" as const : "Xuất" as const,
              relatedFund: null,
            }];
          }
          const destinationLabel = destination
            ? [destination.code, destination.name].filter(Boolean).join(" · ")
            : "Quỹ không còn tồn tại";
          return [
            {
              id: `${row.id}-source`,
              voucherCode: row.voucherCode,
              kind: row.kind,
              title: row.title,
              amount,
              createdAt: row.createdAt,
              locationName: row.locationName,
              fund: fundLabel,
              movement: "Xuất",
              relatedFund: destinationLabel,
            },
            {
              id: `${row.id}-destination`,
              voucherCode: row.voucherCode,
              kind: row.kind,
              title: row.title,
              amount,
              createdAt: row.createdAt,
              locationName: row.locationName,
              fund: destinationLabel,
              movement: "Nhập",
              relatedFund: fundLabel,
            },
          ];
        });
      res.json({ items });
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  app.get("/api/finance/invoices/summary", async (req, res) => {
    try {
      const q = req.query as Record<string, any>;
      const getArr = (v: any): string[] | undefined => {
        if (!v) return undefined;
        const a = Array.isArray(v) ? v : [v];
        return a.length > 0 ? a : undefined;
      };
      const invoiceVisibilityScopes = await getInvoiceVisibilityScopes(req);
      const data = await storage.getInvoicesSummary({
        locationId: q.locationId as string | undefined,
        locationNames: getArr(q.locationNames),
        search: q.search as string | undefined,
        dateFrom: q.dateFrom as string | undefined,
        dateTo: q.dateTo as string | undefined,
        dueDateFrom: q.dueDateFrom as string | undefined,
        dueDateTo: q.dueDateTo as string | undefined,
        paidAtFrom: q.paidAtFrom as string | undefined,
        paidAtTo: q.paidAtTo as string | undefined,
        categories: getArr(q.categories),
        classNames: getArr(q.classNames),
        creatorNames: getArr(q.creatorNames),
        payerNames: getArr(q.payerNames),
        commissionStaffNames: getArr(q.commissionStaffNames),
        paymentMethods: getArr(q.paymentMethods),
        allowedLocationIds: req.allowedLocationIds,
        isSuperAdmin: req.isSuperAdmin,
        invoiceVisibilityScopes,
      });
      res.json(data);
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  app.get("/api/finance/invoices/by-category", async (req, res) => {
    try {
      const { locationId, dateFrom, dateTo } = req.query as Record<string, string>;
      const data = await storage.getInvoicesByCategory({ locationId, dateFrom, dateTo, allowedLocationIds: req.allowedLocationIds, isSuperAdmin: req.isSuperAdmin });
      res.json(data);
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  app.get("/api/finance/revenue/by-location", async (req, res) => {
    try {
      const { locationId, dateFrom, dateTo } = req.query as Record<string, string>;
      const data = await storage.getRevenueByLocation({ locationId, dateFrom, dateTo, allowedLocationIds: req.allowedLocationIds, isSuperAdmin: req.isSuperAdmin });
      res.json(data);
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  app.get("/api/finance/customers/debt-summary", async (req, res) => {
    try {
      const { locationId, dateFrom, dateTo } = req.query as Record<string, string>;
      const data = await storage.getCustomerDebtSummary({ locationId, dateFrom, dateTo, allowedLocationIds: req.allowedLocationIds, isSuperAdmin: req.isSuperAdmin });
      res.json(data);
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  // ── GET /api/finance/invoices/overdue-by-students ──────────────────────────
  // Trả về công nợ nhóm theo studentId theo các trạng thái của Tab Công nợ.
  // Dùng cùng logic với getCustomerDebtSummary (scheduleNextDueDate || dueDate).
  // Query param: studentIds — danh sách UUID cách nhau bằng dấu phẩy
  // Response: Record<studentId, { id, code, dueDate, daysOverdue, remainingAmount, debtStatus }[]>
  //   debtStatus: "overdue" | "dueSoon" | "inTerm" | "noDue"
  app.get("/api/finance/invoices/overdue-by-students", async (req, res) => {
    try {
      const user = (req as any).user;
      if (!user) return res.status(401).json({ message: "Unauthorized" });

      const rawIds = typeof req.query.studentIds === "string" ? req.query.studentIds : "";
      const studentIds = rawIds.split(",").map(s => s.trim()).filter(Boolean);
      if (studentIds.length === 0) return res.json({});

      // Query duy nhất: join invoices + schedules, tính nextDueDate và remaining theo logic của getCustomerDebtSummary
      const uuidList = sql.join(studentIds.map(id => sql`${id}::uuid`), sql`, `);
      const rows = await db.execute(sql`
        SELECT
          i.id,
          i.code,
          i.student_id,
          i.due_date,
          i.remaining_amount::numeric                                                                      AS remaining_raw,
          i.grand_total::numeric                                                                           AS grand_total,
          COUNT(ps.id)::int                                                                                AS sched_total,
          SUM(CASE WHEN ps.status IN ('paid', 'confirmed') THEN 1 ELSE 0 END)::int                       AS sched_paid_count,
          COALESCE(SUM(CASE WHEN ps.status IN ('paid', 'confirmed') THEN ps.amount::numeric ELSE 0 END), 0) AS sched_paid_sum,
          MIN(CASE WHEN ps.status NOT IN ('paid', 'confirmed') THEN ps.due_date END)                     AS sched_next_due
        FROM invoices i
        LEFT JOIN invoice_payment_schedule ps ON ps.invoice_id = i.id
        WHERE i.type = 'Thu'
          AND i.status NOT IN ('paid', 'cancelled')
          AND i.student_id IN (${uuidList})
        GROUP BY i.id, i.code, i.student_id, i.due_date, i.remaining_amount, i.grand_total
        ORDER BY i.due_date ASC NULLS LAST
      `);

      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const in7days = new Date(today);
      in7days.setDate(in7days.getDate() + 7);

      const map: Record<string, { id: string; code: string; dueDate: string | null; daysOverdue: number; remainingAmount: number; debtStatus: string }[]> = {};

      for (const row of rows.rows as any[]) {
        const sid = row.student_id as string;
        if (!sid) continue;

        const schedTotal = Number(row.sched_total ?? 0);
        const schedPaidCount = Number(row.sched_paid_count ?? 0);
        const schedPaidSum = parseFloat(row.sched_paid_sum ?? "0");
        const grand = parseFloat(row.grand_total ?? "0");

        // Nếu có lịch và đã trả hết lịch → bỏ qua
        if (schedTotal > 0 && schedPaidCount >= schedTotal) continue;

        // Tính remaining: ưu tiên grand - schedPaidSum nếu có lịch, không thì dùng remaining_raw
        const remaining = schedTotal > 0
          ? Math.max(0, grand - schedPaidSum)
          : parseFloat(row.remaining_raw ?? "0");
        if (remaining <= 0) continue;

        // dueDate: ưu tiên sched_next_due, sau đó due_date của invoice
        const dueRaw: string | null = row.sched_next_due
          ? row.sched_next_due.toString().slice(0, 10)
          : row.due_date ? row.due_date.toString().slice(0, 10) : null;

        let debtStatus: string;
        let daysOverdue = 0;
        if (!dueRaw) {
          debtStatus = "noDue";
        } else {
          const due = new Date(dueRaw);
          due.setHours(0, 0, 0, 0);
          if (due < today) {
            debtStatus = "overdue";
            daysOverdue = Math.floor((today.getTime() - due.getTime()) / 86_400_000);
          } else if (due <= in7days) {
            debtStatus = "dueSoon";
          } else {
            debtStatus = "inTerm";
          }
        }

        if (!map[sid]) map[sid] = [];
        map[sid].push({
          id: row.id as string,
          code: (row.code as string) ?? (row.id as string).slice(0, 8),
          dueDate: dueRaw,
          daysOverdue,
          remainingAmount: remaining,
          debtStatus,
        });
      }
      return res.json(map);
    } catch (err: any) {
      console.error("[overdue-by-students] error:", err);
      return res.status(500).json({ message: err.message });
    }
  });

  // ── Searchable options for invoice history filters ───────────────────────
  app.get("/api/finance/invoices/history/filter-options", async (req, res) => {
    try {
      const q = req.query as Record<string, string>;
      const field = q.field;
      const columnByField: Record<string, string> = {
        student: "base.subject_name",
        performer: "base.created_by_name",
        action: "base.ev_type",
      };
      const column = columnByField[field];
      if (!column) return res.status(400).json({ message: "Invalid filter field" });
      const searchExpression = field === "action"
        ? `CASE base.ev_type
            WHEN 'created' THEN 'created Tạo mới Created'
            WHEN 'paid' THEN 'paid Đã thanh toán Paid'
            WHEN 'schedule_paid' THEN 'schedule_paid Thu đợt Installment paid'
            WHEN 'Sửa hoá đơn' THEN 'Sửa hoá đơn Invoice edited'
            WHEN 'Đổi trạng thái hoá đơn' THEN 'Đổi trạng thái hoá đơn Invoice status changed'
            WHEN 'Xoá hoá đơn' THEN 'Xoá hoá đơn Invoice deleted'
            WHEN 'Huỷ thanh toán hoá đơn' THEN 'Huỷ thanh toán hoá đơn Invoice payment cancelled'
            WHEN 'Sửa đợt thanh toán' THEN 'Sửa đợt thanh toán Installment edited'
            ELSE base.ev_type
          END`
        : column;

      const allowedIds = req.allowedLocationIds;
      const isSuperAdmin = req.isSuperAdmin;
      if (!isSuperAdmin && allowedIds && allowedIds.length === 0) return res.json([]);

      const locationId = q.locationId || null;
      const locSnippet = (() => {
        const parts: string[] = [];
        if (locationId) parts.push(`l.id = '${locationId.replace(/'/g, "''")}'`);
        if (!isSuperAdmin && allowedIds && allowedIds.length > 0) {
          const ids = allowedIds.map(id => `'${id}'`).join(",");
          parts.push(`(l.id IS NULL OR l.id = ANY(ARRAY[${ids}]::uuid[]))`);
        }
        return parts.length ? "AND " + parts.join(" AND ") : "";
      })();
      const baseUnion = buildInvoiceHistoryBaseUnion(locSnippet, isSuperAdmin);

      const whereParts = [`${column} IS NOT NULL`, `${column} <> ''`];
      const values: string[] = [];
      const search = typeof q.search === "string" ? q.search.trim().slice(0, 100) : "";
      if (search) {
        values.push(`%${search}%`);
        whereParts.push(`${searchExpression} ILIKE $${values.length}`);
      }
      const dateFrom = q.dateFrom && /^\d{4}-\d{2}-\d{2}$/.test(q.dateFrom) ? q.dateFrom : null;
      const dateTo = q.dateTo && /^\d{4}-\d{2}-\d{2}$/.test(q.dateTo) ? q.dateTo : null;
      if (dateFrom) {
        values.push(dateFrom);
        whereParts.push(`(base.ev_time AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Ho_Chi_Minh') >= $${values.length}::date`);
      }
      if (dateTo) {
        values.push(dateTo);
        whereParts.push(`(base.ev_time AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Ho_Chi_Minh') < ($${values.length}::date + INTERVAL '1 day')`);
      }

      const result = await pool.query(
        `SELECT DISTINCT ${column} AS value
         FROM (${baseUnion}) base
         WHERE ${whereParts.join(" AND ")}
         ORDER BY value
         LIMIT 50`,
        values,
      );
      res.json(result.rows.map(row => row.value as string));
    } catch (err: any) {
      console.error("[invoice-history-filter-options]", err);
      res.status(500).json({ message: err.message });
    }
  });

  // ── Invoice history / activity timeline ──────────────────────────────────
  app.get("/api/finance/invoices/history", async (req, res) => {
    try {
      const q = req.query as Record<string, string>;
      const dateFrom   = q.dateFrom   || null;
      const dateTo     = q.dateTo     || null;
      const locationId = q.locationId || null;
      const readSearch = (key: string) =>
        typeof q[key] === "string" ? q[key].trim().slice(0, 100) : "";
      const studentFilter = readSearch("student");
      const performerFilter = readSearch("performedBy");
      const actionFilter = readSearch("action");
      const limit      = Math.min(parseInt(q.limit  || "200"), 500);
      const offset     = parseInt(q.offset || "0");
      const allowedIds  = req.allowedLocationIds;
      const isSuperAdmin = req.isSuperAdmin;

      if (!isSuperAdmin && allowedIds && allowedIds.length === 0)
        return res.json({ events: [], total: 0 });

      // Shared location filter snippet (injected into each UNION branch)
      const locSnippet = (() => {
        const parts: string[] = [];
        if (locationId) parts.push(`l.id = '${locationId.replace(/'/g,"''")}'`);
        if (!isSuperAdmin && allowedIds && allowedIds.length > 0) {
          const ids = allowedIds.map(id => `'${id}'`).join(",");
          parts.push(`(l.id IS NULL OR l.id = ANY(ARRAY[${ids}]::uuid[]))`);
        }
        return parts.length ? "AND " + parts.join(" AND ") : "";
      })();

      // Timestamps in the finance tables are TIMESTAMP WITHOUT TIME ZONE values
      // stored as UTC (see server/db.ts). Convert them to Vietnam time before
      // applying calendar-date filters, otherwise "Hôm nay" changes with the
      // database/server timezone and events around midnight land on the wrong day.
      const whereParts: string[] = [];
      const filterValues: string[] = [];
      const addExactFilter = (expression: string, value: string) => {
        if (!value) return;
        filterValues.push(value);
        whereParts.push(`${expression} = $${filterValues.length}`);
      };
      addExactFilter("base.subject_name", studentFilter);
      addExactFilter("base.created_by_name", performerFilter);
      addExactFilter("base.ev_type", actionFilter);

      const isDateOnly = (value: string | null): value is string =>
        Boolean(value && /^\d{4}-\d{2}-\d{2}$/.test(value));
      if (dateFrom && isDateOnly(dateFrom)) {
        whereParts.push(`(base.ev_time AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Ho_Chi_Minh') >= '${dateFrom}'::date`);
      }
      if (dateTo && isDateOnly(dateTo)) {
        whereParts.push(`(base.ev_time AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Ho_Chi_Minh') < ('${dateTo}'::date + INTERVAL '1 day')`);
      }
      const historyFilter = whereParts.length ? `WHERE ${whereParts.join(" AND ")}` : "";

      const baseUnion = buildInvoiceHistoryBaseUnion(locSnippet, isSuperAdmin);

      const limitParam = filterValues.length + 1;
      const offsetParam = filterValues.length + 2;
      const [countResult, dataResult] = await Promise.all([
        pool.query(`SELECT COUNT(*) AS cnt FROM (${baseUnion}) base ${historyFilter}`, filterValues),
        pool.query(
          `SELECT * FROM (${baseUnion}) base ${historyFilter} ORDER BY ev_time DESC LIMIT $${limitParam} OFFSET $${offsetParam}`,
          [...filterValues, limit, offset]
        ),
      ]);

      res.json({
        events: dataResult.rows,
        total: parseInt(countResult.rows[0]?.cnt ?? "0"),
      });
    } catch (err: any) {
      console.error("[invoice-history]", err);
      res.status(500).json({ message: err.message });
    }
  });

  app.get("/api/finance/invoices/:id", async (req, res) => {
    try {
      const scopes = await getInvoiceVisibilityScopes(req);
      const invoice = await storage.getInvoice(req.params.id);
      if (!invoice) return res.status(404).json({ message: "Không tìm thấy phiếu" });
      const data = filterInvoiceDetailsByVisibility(invoice, scopes);
      if (!data) return res.status(404).json({ message: "Không tìm thấy phiếu" });
      const packageIds = Array.from(new Set<string>(
        (data.items ?? [])
          .map((item: any) => item.packageId)
          .filter((id: unknown): id is string => typeof id === "string"),
      ));
      const currentFeePackages = packageIds.length > 0
        ? await db
            .select({ id: courseFeePackages.id, name: courseFeePackages.name })
            .from(courseFeePackages)
            .where(inArray(courseFeePackages.id, packageIds))
        : [];
      const currentPackageNameById = new Map(currentFeePackages.map(pkg => [pkg.id, pkg.name]));
      res.json({
        ...data,
        items: (data.items ?? []).map((item: any) => ({
          ...item,
          currentPackageName: item.packageId
            ? currentPackageNameById.get(item.packageId) ?? null
            : null,
        })),
      });
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  // Shared core: create one invoice + all side effects (wallet, fee distribution, settle code).
  // Used by both single POST and bulk POST endpoints.
  async function createOneInvoiceWithSideEffects(
    payload: z.infer<typeof createInvoiceBodySchema>,
    userId: string | undefined,
  ): Promise<{ data: any; staffRecipientUserId: string | null }> {
    let validatedStudentId = payload.studentId ?? null;
    let resolvedSubjectName = payload.subjectName ?? null;
    let staffRecipientUserId: string | null = null;
    if (validatedStudentId) {
      const [studentCheck] = await db.select({ id: students.id }).from(students).where(eq(students.id, validatedStudentId)).limit(1);
      if (!studentCheck) {
        const [staffCheck] = await db.select({ fullName: staff.fullName, code: staff.code, userId: staff.userId }).from(staff).where(eq(staff.id, validatedStudentId)).limit(1);
        if (staffCheck) {
          if (!resolvedSubjectName) resolvedSubjectName = `[${staffCheck.code ?? ""}] ${staffCheck.fullName}`.trim();
          staffRecipientUserId = staffCheck.userId ?? null;
        }
        validatedStudentId = null;
      }
    }
    // Client currently sends studentId: null + a pre-formatted "[CODE] Full Name" subjectName
    // when the "Tên" field is a staff member (not a student). Fall back to resolving the
    // staff recipient from that code so the invoice still notifies the correct person.
    if (!staffRecipientUserId && !validatedStudentId && resolvedSubjectName) {
      const match = resolvedSubjectName.match(/^\[([^\]]+)\]/);
      if (match) {
        const [staffCheck] = await db.select({ userId: staff.userId }).from(staff).where(eq(staff.code, match[1])).limit(1);
        if (staffCheck?.userId) staffRecipientUserId = staffCheck.userId;
      }
    }

    const prospectiveInvoice = {
      ...payload,
      studentId: validatedStudentId,
      subjectName: resolvedSubjectName,
    };
    if (isTuitionRefundInvoice(prospectiveInvoice)) {
      const grandTotal = parseFloat(payload.grandTotal ?? "0") || 0;
      const paidAmount = (payload.paymentSchedule?.length ?? 0) > 0
        ? getPaidScheduleAmount(payload.paymentSchedule ?? [], grandTotal)
        : isPaidInvoiceStatus(payload.status)
        ? grandTotal
        : 0;
      await assertTuitionRefundWalletSufficient(prospectiveInvoice, paidAmount);
    }

    const paidOnCreate = isPaidInvoiceStatus(payload.status) && !(payload.paymentSchedule?.length ?? 0);
    const data = await storage.createInvoice({
      ...payload,
      studentId: validatedStudentId,
      subjectName: resolvedSubjectName,
      createdBy: userId,
      updatedBy: userId,
      ...(paidOnCreate ? {
        paidBy: userId ?? null,
        paidAt: payload.paidAt ?? new Date(),
      } : {}),
    });
    if (data.studentId && data.classId && data.category === "Học phí") {
      await distributeInvoiceFeeToSessions(data.id, data.studentId, data.classId);
    }
    // Auto-provision BIDV Virtual Account for student (fire-and-forget)
    if (data.studentId && data.locationId && data.type === "Thu") {
      ensureVirtualAccount(data.studentId, data.locationId).catch((err) =>
        console.warn("[BIDV] ensureVirtualAccount failed (non-critical):", err?.message),
      );
    }
    if (isTuitionRefundInvoice(data)) {
      const grandTotal = parseFloat(data.grandTotal ?? "0") || 0;
      const paidAmount = (data.paymentSchedule ?? []).length > 0
        ? getPaidScheduleAmount(data.paymentSchedule, grandTotal)
        : isPaidInvoiceStatus(data.status)
        ? grandTotal
        : 0;
      await syncTuitionRefundWallet(data, paidAmount, userId);
    }
    const createdSchedules = data.paymentSchedule ?? [];
    if (createdSchedules.length > 0) {
      await syncSchedulePaymentSideEffects(data, [], createdSchedules, userId);
    } else if (data.studentId && isPaidInvoiceStatus(data.status) && data.type === "Thu") {
      const grandTotal = parseFloat(data.grandTotal ?? "0");
      const creationItems = payload.items ?? [];
      const hocPhiAmount = computeHocPhiWalletAmount(grandTotal, creationItems);
      const depositAmount = computeDepositWalletAmount(creationItems);
      const [creatorName, className] = await Promise.all([
        resolveCreatorName(userId),
        resolveClassName(data.classId),
      ]);
      if (hocPhiAmount > 0) {
        await createWalletEntry({
          studentId: data.studentId, invoiceId: data.id, type: "credit", amount: hocPhiAmount, category: "Học phí",
           action: walletActionFor("Học phí", "credit", data.code, data.status),
          classId: data.classId, className, invoiceCode: data.code,
          invoiceDescription: data.note || data.description, createdBy: userId, createdByName: creatorName,
        });
      }
      if (depositAmount > 0) {
        await createWalletEntry({
          studentId: data.studentId, invoiceId: data.id, type: "credit", amount: depositAmount, category: "Đặt cọc",
           action: walletActionFor("Đặt cọc", "credit", data.code, data.status),
          classId: data.classId, className, invoiceCode: data.code,
          invoiceDescription: data.note || data.description, createdBy: userId, createdByName: creatorName,
        });
      }
    }
    const deductionAmt = parseFloat(data.deduction ?? "0") || 0;
    if (data.studentId && deductionAmt > 0) {
      const creatorName = await resolveCreatorName(userId);
      const fmtAmt = deductionAmt.toLocaleString("vi-VN") + " đ";
      await createWalletEntry({
        studentId: data.studentId, invoiceId: data.id, type: "debit", amount: deductionAmt, category: "Đặt cọc",
        action: `Trừ tiền đặt cọc do thanh toán hoá đơn ${data.code ?? ""}: ${fmtAmt}`,
        classId: data.classId, invoiceCode: data.code,
        invoiceDescription: data.note || data.description, createdBy: userId, createdByName: creatorName,
      });
      const hocPhiSubtotal = sumTuitionInvoiceItemSubtotals(payload.items ?? []);
      const hocPhiDeduction = Math.min(deductionAmt, hocPhiSubtotal);
      if (hocPhiDeduction > 0) {
        const fmtHocPhi = hocPhiDeduction.toLocaleString("vi-VN") + " đ";
        await createWalletEntry({
          studentId: data.studentId, invoiceId: data.id, type: "credit", amount: hocPhiDeduction, category: "Học phí",
          action: `Chuyển tiền từ ví đặt cọc sang Ví học phí do thanh toán hoá đơn ${data.code ?? ""}, Tiền học phí: ${fmtHocPhi}`,
          classId: data.classId, invoiceCode: data.code,
          invoiceDescription: data.note || data.description, createdBy: userId, createdByName: creatorName,
        });
      }
    }
    if (isPaidInvoiceStatus(data.status) && !(payload.paymentSchedule?.length ?? 0)) {
      const kode = await generateNextSettleCode(data.locationId);
      await db.update(invoices).set({ settleCode: kode }).where(eq(invoices.id, data.id));
      (data as any).settleCode = kode;
    }

    // Auto-create phiếu xuất kho for Kho items
    const khoItems = (payload.items ?? []).filter((item: any) => item.storeProductId && item.warehouseId);
    if (khoItems.length > 0) {
      try {
        const creatorName = await resolveCreatorName(userId);
        let recipientName: string | null = (data as any).subjectName ?? null;
        if (!recipientName && (data as any).studentId) {
          const [studentRow] = await db.select({ code: students.code, fullName: students.fullName })
            .from(students).where(eq(students.id, (data as any).studentId)).limit(1);
          if (studentRow) recipientName = `[${studentRow.code}] ${studentRow.fullName}`;
        }
        await createIssueReceiptsForInvoice({
          invoiceId: data.id,
          invoiceCode: data.code ?? "",
          locationId: data.locationId,
          userId: userId ?? null,
          userName: creatorName,
          recipientName,
          items: khoItems.map((item: any) => ({
            storeProductId: item.storeProductId!,
            storeProductCode: item.storeProductCode ?? item.packageName ?? "",
            productName: item.packageName ?? "",
            warehouseId: item.warehouseId!,
            quantity: typeof item.quantity === "number" ? item.quantity : parseInt(String(item.quantity)) || 1,
            salePrice: typeof item.unitPrice === "number" ? item.unitPrice : parseFloat(String(item.unitPrice)) || 0,
            unitId: item.unitId ?? null,
            unitName: item.unitName ?? null,
          })),
        });
      } catch (err: any) {
        console.error("[Invoice] Auto-create phiếu xuất kho failed:", err?.message);
        throw new Error(`Tạo phiếu thu thành công nhưng không tạo được phiếu xuất kho: ${err?.message}`);
      }
    }

    return { data, staffRecipientUserId };
  }

  app.post("/api/finance/invoices", async (req, res) => {
    try {
      const invPerms = await getInvoicePermissions(req);
      if (!invPerms.canCreate) return res.status(403).json({ message: "Bạn không có quyền tạo hoá đơn." });
      const rawCommissions: { staffId: string; percentage: number }[] = Array.isArray(req.body?.commissions) ? req.body.commissions : [];
      const parsed = createInvoiceBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Dữ liệu không hợp lệ", errors: parsed.error.errors });
      }
      const userId = (req as any).user?.id;
      const { data, staffRecipientUserId } = await createOneInvoiceWithSideEffects(parsed.data, userId);
      if (rawCommissions.length > 0) {
        await saveInvoiceCommissions(data.id, rawCommissions);
      }
      (data as any).commissions = rawCommissions;
      res.status(201).json(data);

      sendInvoiceCreatedNotification(data.code, data.grandTotal, data.studentId, userId, data.id, staffRecipientUserId, data.note ?? data.description ?? null, data.status)
        .catch(err => console.error("[InvoiceNotify] POST error:", err));
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  // Resolve only the references present in an uploaded invoice file. This keeps
  // the external-import UI from needing broad student/staff directory access.
  app.post("/api/finance/invoices/import-lookups", async (req, res) => {
    try {
      const invPerms = await getInvoicePermissions(req);
      if (!invPerms.canCreate) return res.status(403).json({ message: "Bạn không có quyền tạo hoá đơn." });
      const parsed = z.object({
        personCodes: z.array(z.string().trim().min(1).max(80)).max(1000).default([]),
        invoiceCodes: z.array(z.string().trim().min(1).max(80)).max(1000).default([]),
      }).safeParse(req.body ?? {});
      if (!parsed.success) return res.status(400).json({ message: "Danh sách mã trong file không hợp lệ." });

      const personCodes = [...new Set(parsed.data.personCodes)];
      const invoiceCodes = [...new Set(parsed.data.invoiceCodes)];
      const allowedLocationIds: string[] = req.allowedLocationIds ?? [];
      const [studentRows, staffRows, existingInvoices] = await Promise.all([
        personCodes.length && (req.isSuperAdmin || allowedLocationIds.length > 0)
          ? db.selectDistinct({ id: students.id, code: students.code, name: students.fullName })
              .from(students)
              .innerJoin(studentLocations, eq(studentLocations.studentId, students.id))
              .where(and(
                inArray(students.code, personCodes),
                ...(req.isSuperAdmin ? [] : [inArray(studentLocations.locationId, allowedLocationIds)]),
              ))
          : Promise.resolve([]),
        personCodes.length
          ? db.select({ id: staff.id, code: staff.code, name: staff.fullName })
              .from(staff).where(inArray(staff.code, personCodes))
          : Promise.resolve([]),
        invoiceCodes.length
          ? db.select({ code: invoices.code, type: invoices.type, locationId: invoices.locationId })
              .from(invoices).where(inArray(invoices.code, invoiceCodes))
          : Promise.resolve([]),
      ]);

      res.json({
        people: [
          ...studentRows.map((row) => ({ ...row, kind: "student" as const })),
          ...staffRows.map((row) => ({ ...row, kind: "staff" as const })),
        ],
        existingInvoices,
      });
    } catch (err: any) {
      res.status(500).json({ message: err.message ?? "Không thể đối chiếu dữ liệu file." });
    }
  });

  // Bulk creation: accepts { invoices: [...] }, processes per-row with try/catch (partial mode).
  // Keep the API cap aligned with the direct-entry dialog's hard cap.
  app.post("/api/finance/invoices/bulk", async (req, res) => {
    try {
      const invPerms = await getInvoicePermissions(req);
      if (!invPerms.canCreate) return res.status(403).json({ message: "Bạn không có quyền tạo hoá đơn." });
      const body = req.body ?? {};
      const list = Array.isArray(body.invoices) ? body.invoices : null;
      if (!list) return res.status(400).json({ message: "Body phải có field 'invoices' là mảng" });
      if (list.length === 0) return res.status(400).json({ message: "Mảng rỗng" });
       if (list.length > 300) return res.status(400).json({ message: `Tối đa 300 hoá đơn/lần (đang có ${list.length})` });

      const userId = (req as any).user?.id;
      const results: Array<{ index: number; ok: boolean; id?: string; code?: string; error?: string }> = [];
      const notifyJobs: Array<() => Promise<void>> = [];

      for (let i = 0; i < list.length; i++) {
        const row = list[i];
        const parsed = createInvoiceBodySchema.safeParse(row);
        if (!parsed.success) {
          const firstErr = parsed.error.errors[0];
          results.push({
            index: i,
            ok: false,
            error: firstErr ? `${firstErr.path.join(".") || "?"}: ${firstErr.message}` : "Dữ liệu không hợp lệ",
          });
          continue;
        }
        try {
          const { data, staffRecipientUserId } = await createOneInvoiceWithSideEffects(parsed.data, userId);
          results.push({ index: i, ok: true, id: data.id, code: data.code });
          notifyJobs.push(() =>
            sendInvoiceCreatedNotification(data.code, data.grandTotal, data.studentId, userId, data.id, staffRecipientUserId, data.note ?? data.description ?? null, data.status)
              .catch(err => console.error("[InvoiceNotify] BULK error:", err))
          );
        } catch (err: any) {
          results.push({ index: i, ok: false, error: err?.message ?? "Lỗi không xác định" });
        }
      }

      const summary = {
        total: results.length,
        ok: results.filter(r => r.ok).length,
        failed: results.filter(r => !r.ok).length,
      };
      res.status(200).json({ results, summary });

      // Fire notifications after responding so client doesn't wait.
      Promise.allSettled(notifyJobs.map(j => j())).catch(() => {});
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  app.patch("/api/finance/invoices/:id", async (req, res) => {
    try {
      const invPerms = await getInvoicePermissions(req);
      if (!invPerms.canEdit) {
        return res.status(403).json({ message: "Bạn không có quyền sửa hoá đơn." });
      }
      const rawCommissions: { staffId: string; percentage: number }[] | null = Array.isArray(req.body?.commissions) ? req.body.commissions : null;
      const parsed = updateInvoiceBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Dữ liệu không hợp lệ", errors: parsed.error.errors });
      }
      const userId = (req as any).user?.id;
      const before = await storage.getInvoice(req.params.id);
      const paidInvoicePatchKeys = Object.keys(parsed.data);
      const isPaidInvoice = Boolean(before && isPaidInvoiceStatus(before.status));
      const isPaidDateOnlyUpdate = isPaidInvoice
        && paidInvoicePatchKeys.length > 0
        && paidInvoicePatchKeys.every(key => key === "createdAt" || key === "paidAt");
      if (isPaidDateOnlyUpdate && !(await canEditPaidInvoiceDates(req))) {
        return res.status(403).json({ message: "Bạn không có quyền sửa ngày của hóa đơn đã thanh toán/đã xác nhận." });
      }
      const isPaidNoteOnlyUpdate = isPaidInvoice
        && paidInvoicePatchKeys.length === 1
        && paidInvoicePatchKeys[0] === "note";
      const isPaidStatusOnlyUpdate = isPaidInvoice
        && paidInvoicePatchKeys.length === 1
        && paidInvoicePatchKeys[0] === "status";
      if (isPaidInvoice && !isPaidNoteOnlyUpdate && !isPaidStatusOnlyUpdate && !isPaidDateOnlyUpdate) {
        return res.status(409).json({
          message: "Hóa đơn đã thanh toán/đã xác nhận chỉ được sửa ghi chú hoặc trạng thái. Hãy chuyển trạng thái về Chưa thanh toán trước khi sửa nội dung khác.",
        });
      }
      if (isPaidNoteOnlyUpdate && before) {
        const data = await storage.updateInvoice(req.params.id, {
          note: parsed.data.note,
          updatedBy: userId,
        });
        if (String(before.note ?? before.description ?? "") !== String(data.note ?? data.description ?? "")) {
          createInvoiceAuditLog({
            invoiceId: data.id,
            invoiceCode: data.code ?? null,
            invoiceType: data.type ?? null,
            subjectName: (data as any).subjectName ?? (before as any).subjectName ?? null,
            grandTotal: data.grandTotal ?? null,
            action: "Sửa ghi chú hoá đơn",
            userId: userId ?? null,
            locationId: (data as any).locationId ?? (before as any).locationId ?? null,
            oldContent: { note: before.note ?? before.description ?? null },
            newContent: { note: data.note ?? data.description ?? null },
          }).catch(() => {});
        }
        return res.json(data);
      }
      if (parsed.data.status !== undefined) {
        if (!await canSetInvoiceStatus(req, parsed.data.status)) {
          return res.status(403).json({ message: "Bạn không có quyền chuyển hóa đơn sang trạng thái này." });
        }
        const scopes = await getInvoiceVisibilityScopes(req);
        if (!before || !isInvoiceStatusVisible(before.type, before.status, scopes)) {
          return res.status(404).json({ message: "Không tìm thấy hóa đơn" });
        }
        if (
          (parsed.data.status === "paid" || parsed.data.status === "unpaid")
          && before.status !== parsed.data.status
        ) {
          const blockMessage = await getFundVoucherStatusChangeBlockMessage(before.id);
          if (blockMessage) return res.status(409).json({ message: blockMessage });
        }
      }
      const effectiveCreatedAt = invoiceBusinessDateOnly(
        parsed.data.createdAt ?? before?.createdAt,
        parsed.data.createdAt !== undefined ? req.body?.createdAt : undefined,
      );
      const effectivePaidAt = invoiceBusinessDateOnly(
        parsed.data.paidAt !== undefined ? parsed.data.paidAt : before?.paidAt,
        parsed.data.paidAt !== undefined ? req.body?.paidAt : undefined,
      );
      if (effectiveCreatedAt && effectivePaidAt && effectivePaidAt < effectiveCreatedAt) {
        return res.status(400).json({ message: "Ngày thanh toán không được trước ngày tạo." });
      }

      // Validate studentId: must exist in students table, otherwise null it out
      let validatedStudentId = parsed.data.studentId !== undefined ? (parsed.data.studentId ?? null) : undefined;
      let resolvedSubjectName = parsed.data.subjectName !== undefined ? (parsed.data.subjectName ?? null) : undefined;
      if (validatedStudentId) {
        const [studentCheck] = await db.select({ id: students.id }).from(students).where(eq(students.id, validatedStudentId)).limit(1);
        if (!studentCheck) {
          if (!resolvedSubjectName) {
            const [staffCheck] = await db.select({ fullName: staff.fullName, code: staff.code }).from(staff).where(eq(staff.id, validatedStudentId)).limit(1);
            if (staffCheck) resolvedSubjectName = `[${staffCheck.code ?? ""}] ${staffCheck.fullName}`.trim();
          }
          validatedStudentId = null;
        }
      }

      const patchData: any = { ...parsed.data, updatedBy: userId };
      if (validatedStudentId !== undefined) patchData.studentId = validatedStudentId;
      if (resolvedSubjectName !== undefined) patchData.subjectName = resolvedSubjectName;

      if (isPaidInvoiceStatus(patchData.status) && !isPaidInvoiceStatus(before?.status)) {
        if (userId) patchData.paidBy = userId;
        patchData.paidAt = new Date();
      } else if (patchData.status && !isPaidInvoiceStatus(patchData.status) && isPaidInvoiceStatus(before?.status)) {
        patchData.paidBy = null;
        patchData.paidAt = null;
      }

      const prospectiveInvoice = before
        ? { ...before, ...patchData, paymentSchedule: patchData.paymentSchedule ?? before.paymentSchedule }
        : null;
      if (!isPaidDateOnlyUpdate && prospectiveInvoice && isTuitionRefundInvoice(prospectiveInvoice)) {
        const grandTotal = parseFloat(prospectiveInvoice.grandTotal ?? "0") || 0;
        const paidAmount = (prospectiveInvoice.paymentSchedule ?? []).length > 0
          ? getPaidScheduleAmount(prospectiveInvoice.paymentSchedule, grandTotal)
          : isPaidInvoiceStatus(prospectiveInvoice.status)
          ? grandTotal
          : 0;
        await assertTuitionRefundWalletSufficient(prospectiveInvoice, paidAmount);
      }

      const data = await storage.updateInvoice(req.params.id, patchData);
      if (!isPaidDateOnlyUpdate && data.studentId && data.classId && data.category === "Học phí") {
        await distributeInvoiceFeeToSessions(data.id, data.studentId, data.classId);
      }
      const beforeSchedules = before?.paymentSchedule ?? [];
      const afterSchedules = data.paymentSchedule ?? [];
      if (afterSchedules.length > 0 && !isPaidDateOnlyUpdate) {
        await syncSchedulePaymentSideEffects(data, beforeSchedules, afterSchedules, userId);
      }
      if (!isPaidDateOnlyUpdate && isTuitionRefundInvoice(data)) {
        const grandTotal = parseFloat(data.grandTotal ?? "0") || 0;
        const paidAmount = (data.paymentSchedule ?? []).length > 0
          ? getPaidScheduleAmount(data.paymentSchedule, grandTotal)
          : isPaidInvoiceStatus(data.status)
          ? grandTotal
          : 0;
        await syncTuitionRefundWallet(data, paidAmount, userId);
      } else if (!isPaidDateOnlyUpdate && isTuitionRefundInvoice(before)) {
        // If an already-paid refund invoice is changed to another category/type,
        // remove the old invoice-scoped tuition debit through the immutable ledger.
        await syncTuitionRefundWallet(before, 0, userId);
      }
      // Handle wallet credit/debit when invoice status transitions to/from "paid"
      if (data.studentId && data.type === "Thu") {
        const prevPaid = isPaidInvoiceStatus(before?.status);
        const nowPaid = isPaidInvoiceStatus(data.status);
        const hasSchedules = (data.paymentSchedule ?? []).length > 0;

        if (prevPaid !== nowPaid && !hasSchedules) {
          const grandTotal = parseFloat(data.grandTotal ?? "0");
          const items = data.items ?? [];
          const totalHocPhi = computeHocPhiWalletAmount(grandTotal, items);
          const totalDeposit = computeDepositWalletAmount(items);
          const [creatorName, className] = await Promise.all([
            resolveCreatorName(userId),
            resolveClassName(data.classId),
          ]);

          for (const [cat, totalAmt] of [["Học phí", totalHocPhi], ["Đặt cọc", totalDeposit]] as [string, number][]) {
            if (totalAmt <= 0) continue;
            const existingNet = await getNetWalletAmountByInvoiceAndCategory(data.id, cat);
            if (nowPaid) {
              const toCredit = Math.max(0, totalAmt - existingNet);
              if (toCredit > 0) {
                await createWalletEntry({
                  studentId: data.studentId,
                  invoiceId: data.id,
                  type: "credit",
                  amount: toCredit,
                  category: cat,
                  action: walletActionFor(cat, "credit", data.code, data.status),
                  classId: data.classId,
                  className,
                  invoiceCode: data.code,
                  invoiceDescription: data.note || data.description,
                  createdBy: userId,
                  createdByName: creatorName,
                });
              }
            } else {
              if (existingNet > 0) {
                await createWalletEntry({
                  studentId: data.studentId,
                  invoiceId: data.id,
                  type: "debit",
                  amount: existingNet,
                  category: cat,
                  action: walletActionFor(cat, "debit", data.code, data.status),
                  classId: data.classId,
                  className,
                  invoiceCode: data.code,
                  invoiceDescription: data.note || data.description,
                  createdBy: userId,
                  createdByName: creatorName,
                });
              }
            }
          }
        }
      }

      // Handle deduction change for any invoice category
      if (data.studentId) {
        const oldDed = parseFloat(before?.deduction ?? "0") || 0;
        const newDed = parseFloat(data.deduction ?? "0") || 0;
        if (oldDed !== newDed) {
          const creatorName = await resolveCreatorName(userId);
          // Get the net Học phí amount credited for this invoice (to reverse accurately across multiple edits)
          const existingHocPhiCreditTotal = await getNetWalletAmountByInvoiceAndCategory(data.id, "Học phí");

          const newHocPhiSubtotal = sumTuitionInvoiceItemSubtotals(parsed.data.items ?? []);
          const newHocPhiDed = Math.min(newDed, newHocPhiSubtotal);

          // Reverse old deduction if any
          if (oldDed > 0) {
            const fmtOld = oldDed.toLocaleString("vi-VN") + " đ";
            await createWalletEntry({
              studentId: data.studentId,
              invoiceId: data.id,
              type: "credit",
              amount: oldDed,
              category: "Đặt cọc",
              action: `Hoàn tiền vào tài khoản Đặt cọc do điều chỉnh hoá đơn ${data.code ?? ""}: ${fmtOld}`,
              classId: data.classId,
              invoiceCode: data.code,
              invoiceDescription: data.note || data.description,
              createdBy: userId,
              createdByName: creatorName,
            });
            // Reverse all prior Học phí credits for this invoice
            if (existingHocPhiCreditTotal > 0) {
              const fmtOldHP = existingHocPhiCreditTotal.toLocaleString("vi-VN") + " đ";
              await createWalletEntry({
                studentId: data.studentId,
                invoiceId: data.id,
                type: "debit",
                amount: existingHocPhiCreditTotal,
                category: "Học phí",
                action: `Hoàn tiền từ Ví học phí về ví đặt cọc do điều chỉnh hoá đơn ${data.code ?? ""}: ${fmtOldHP}`,
                classId: data.classId,
                invoiceCode: data.code,
                invoiceDescription: data.note || data.description,
                createdBy: userId,
                createdByName: creatorName,
              });
            }
          }
          // Apply new deduction if any
          if (newDed > 0) {
            const fmtNew = newDed.toLocaleString("vi-VN") + " đ";
            await createWalletEntry({
              studentId: data.studentId,
              invoiceId: data.id,
              type: "debit",
              amount: newDed,
              category: "Đặt cọc",
              action: `Trừ tiền đặt cọc do thanh toán hoá đơn ${data.code ?? ""}: ${fmtNew}`,
              classId: data.classId,
              invoiceCode: data.code,
              invoiceDescription: data.note || data.description,
              createdBy: userId,
              createdByName: creatorName,
            });
            if (newHocPhiDed > 0) {
              const fmtNewHP = newHocPhiDed.toLocaleString("vi-VN") + " đ";
              await createWalletEntry({
                studentId: data.studentId,
                invoiceId: data.id,
                type: "credit",
                amount: newHocPhiDed,
                category: "Học phí",
                action: `Chuyển tiền từ ví đặt cọc sang Ví học phí do thanh toán hoá đơn ${data.code ?? ""}, Tiền học phí: ${fmtNewHP}`,
                classId: data.classId,
                invoiceCode: data.code,
                invoiceDescription: data.note || data.description,
                createdBy: userId,
                createdByName: creatorName,
              });
            }
          }
        }
      }
      // Assign/clear settle code based on paid status transition (no schedules)
      {
        const prevPaid = isPaidInvoiceStatus(before?.status);
        const nowPaid = isPaidInvoiceStatus(data.status);
        const hasSchedules = (data.paymentSchedule ?? []).length > 0;
        if (!hasSchedules && !prevPaid && nowPaid) {
          const kode = await generateNextSettleCode(data.locationId);
          await db.update(invoices).set({ settleCode: kode }).where(eq(invoices.id, data.id));
          (data as any).settleCode = kode;
          // Send paid notification when invoice fully paid via direct PATCH
          const recipientIds = await resolveInvoiceRecipientUserIds(data);
          sendInvoicePaidNotification(data.code, data.grandTotal, recipientIds, data.id, null, data.studentId, data.note ?? data.description ?? null).catch(() => {});
        } else if (!hasSchedules && prevPaid && !nowPaid && before?.settleCode) {
          await db.update(invoices).set({ settleCode: null }).where(eq(invoices.id, data.id));
          (data as any).settleCode = null;
        }
      }

      // Send notification whenever paidAmount increases (partial or full via schedules)
      // Skip only when already handled above: full-paid transition without schedules
      {
        const prevAmountPaid = parseFloat(String(before?.paidAmount ?? "0")) || 0;
        const newAmountPaid = parseFloat(String(data.paidAmount ?? "0")) || 0;
        const hasSchedulesNow = (data.paymentSchedule ?? []).length > 0;
        const isNoScheduleFullPaid = !hasSchedulesNow && isPaidInvoiceStatus(data.status) && !isPaidInvoiceStatus(before?.status);
        if (!isNoScheduleFullPaid && newAmountPaid > prevAmountPaid && newAmountPaid > 0) {
          const paymentDelta = newAmountPaid - prevAmountPaid;
          const recipientIds = await resolveInvoiceRecipientUserIds(data);
          sendInvoicePaidNotification(data.code, paymentDelta, recipientIds, data.id, null, data.studentId, data.note ?? data.description ?? null).catch(() => {});
        }
      }

      if (rawCommissions !== null) {
        await saveInvoiceCommissions(req.params.id, rawCommissions);
        (data as any).commissions = rawCommissions;
      }

      // ── Audit log ───────────────────────────────────────────────────────────
      // Skip logging when this PATCH is purely the "mark paid" transition — that
      // event is already captured in the history timeline via invoices.paid_at.
      const isStatusToPaid = isPaidInvoiceStatus(parsed.data.status) && !isPaidInvoiceStatus(before?.status);
      if (!isStatusToPaid) {
        const isUnpayTransition = parsed.data.status && !isPaidInvoiceStatus(parsed.data.status) && isPaidInvoiceStatus(before?.status);
        const auditAction = isUnpayTransition ? "Huỷ thanh toán hoá đơn" : "Sửa hoá đơn";
        // Build field-level diff — only store fields that actually changed
        const AUDIT_COMPARE_FIELDS = [
          "type", "subjectName", "category", "status",
          "grandTotal", "paidAmount", "remainingAmount",
          "paymentMethod", "dueDate", "note", "description",
          "locationId", "classId", "createdAt", "paidAt",
        ];
        const oldSnap: Record<string, any> = {};
        const newSnap: Record<string, any> = {};
        for (const field of AUDIT_COMPARE_FIELDS) {
          const bv = before?.[field] != null ? String(before[field]) : "";
          const dv = (data as any)[field] != null ? String((data as any)[field]) : "";
          if (bv !== dv) {
            if (field === "locationId") {
              oldSnap.locationId = before?.[field] ?? null;
              oldSnap.locationName = (before as any)?.locationName ?? null;
              newSnap.locationId = (data as any)[field] ?? null;
              // locationName for new value may not be available — leave for display to resolve
            } else if (field === "classId") {
              oldSnap.classId = before?.[field] ?? null;
              oldSnap.className = (before as any)?.className ?? null;
              newSnap.classId = (data as any)[field] ?? null;
            } else {
              oldSnap[field] = before?.[field] ?? null;
              newSnap[field] = (data as any)[field] ?? null;
            }
          }
        }
        createInvoiceAuditLog({
          invoiceId:   data.id,
          invoiceCode: data.code ?? null,
          invoiceType: data.type ?? null,
          subjectName: (data as any).subjectName ?? (before as any)?.subjectName ?? null,
          grandTotal:  data.grandTotal ?? null,
          action:      auditAction,
          userId:      userId ?? null,
          locationId:  (data as any).locationId ?? (before as any)?.locationId ?? null,
          oldContent:  Object.keys(oldSnap).length ? oldSnap : before ? { status: before.status, grandTotal: before.grandTotal } : null,
          newContent:  Object.keys(newSnap).length ? newSnap : { status: data.status, grandTotal: data.grandTotal },
        }).catch(() => {});
      }

      if (
        parsed.data.status !== undefined &&
        !isInvoiceStatusVisible(data.type, data.status, await getInvoiceVisibilityScopes(req))
      ) {
        return res.json({ success: true });
      }
      res.json(data);
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  // Returns linked phiếu xuất kho for an invoice (used by delete dialog warning)
  app.get("/api/finance/invoices/:id/linked-store-receipts", async (req, res) => {
    try {
      const rows = await db.execute(sql`
        SELECT id, code, status FROM store_issue_receipts
        WHERE invoice_id = ${req.params.id}
        ORDER BY created_at ASC
      `);
      res.json(rows.rows);
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  app.delete("/api/finance/invoices/:id", async (req, res) => {
    try {
      const invPerms = await getInvoicePermissions(req);
      if (!invPerms.canDelete) return res.status(403).json({ message: "Bạn không có quyền xóa hoá đơn." });
      const inv = await storage.getInvoice(req.params.id);
      if (!inv) return res.status(404).json({ message: "Không tìm thấy hoá đơn" });

      const schedules = await db
        .select({ status: invoicePaymentSchedule.status })
        .from(invoicePaymentSchedule)
        .where(eq(invoicePaymentSchedule.invoiceId, req.params.id));
       const deletingFinalUnpaidSchedule = schedules.length === 1 && schedules[0].status === "unpaid";
       if (inv.status !== "unpaid" && !deletingFinalUnpaidSchedule) {
         const statusLabel = isPaidInvoiceStatus(inv.status) ? (STATUS_LABEL[inv.status] ?? "Đã thanh toán") : inv.status === "partial" ? "Thanh toán một phần" : inv.status;
         return res.status(409).json({
           message: `Hoá đơn ${inv.code} đang ở trạng thái ${statusLabel}. Chỉ hoá đơn Chưa thanh toán mới được xoá.`,
           invoiceStatus: inv.status,
         });
       }

      if (schedules.length > 1) {
        return res.status(409).json({ message: "Hãy xoá từng đợt chưa thanh toán trước khi xoá hoá đơn." });
      }
      if (schedules.some(schedule => schedule.status !== "unpaid")) {
        return res.status(409).json({ message: "Chỉ được xoá hoá đơn khi đợt thanh toán chưa thanh toán." });
      }

      // Cancel linked phiếu xuất kho (restores inventory)
      const linkedRows = await db.execute(sql`
        SELECT id, code FROM store_issue_receipts
        WHERE invoice_id = ${req.params.id} AND status != 'cancelled'
      `);
      const userId = (req as any).user?.id ?? null;
      const userName = (req as any).user?.fullName ?? (req as any).user?.username ?? null;
      for (const row of linkedRows.rows as any[]) {
        await cancelIssueReceiptForInvoice(row.id, userId, userName);
      }

      await storage.deleteInvoice(req.params.id);

      // ── Audit log ───────────────────────────────────────────────────────────
      createInvoiceAuditLog({
        invoiceId:   inv.id,
        invoiceCode: inv.code ?? null,
        invoiceType: inv.type ?? null,
        subjectName: (inv as any).subjectName ?? null,
        grandTotal:  inv.grandTotal ?? null,
        action:      "Xoá hoá đơn",
        userId:      userId ?? null,
        locationId:  inv.locationId ?? null,
        oldContent:  { status: inv.status, grandTotal: inv.grandTotal },
        newContent:  null,
      }).catch(() => {});

      res.status(204).send();
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  app.post("/api/finance/invoices/:id/allocate-sessions", async (req, res) => {
    try {
      const inv = await storage.getInvoice(req.params.id);
      if (!inv) return res.status(404).json({ message: "Không tìm thấy hoá đơn" });
      if (!inv.studentId || !inv.classId) {
        return res.status(400).json({ message: "Hoá đơn không có học viên hoặc lớp học" });
      }
      const allocations = await distributeInvoiceFeeToSessions(inv.id, inv.studentId, inv.classId);
      res.json({ allocated: allocations.length, allocations });
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  app.get("/api/finance/invoices/:id/payment-schedules", async (req, res) => {
    try {
      const scopes = await getInvoiceVisibilityScopes(req);
      const invoice = await storage.getInvoice(req.params.id);
      if (!invoice) return res.status(404).json({ message: "Không tìm thấy phiếu" });
      const data = filterInvoiceDetailsByVisibility(invoice, scopes);
      if (!data) return res.status(404).json({ message: "Không tìm thấy phiếu" });
      res.json(data.paymentSchedule ?? []);
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  app.post("/api/finance/invoice-schedules/:id/split", async (req, res) => {
    try {
      const parsed = splitScheduleBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "splitAmount không hợp lệ", errors: parsed.error.errors });
      }
      const result = await storage.splitInvoiceSchedule(req.params.id, Number(parsed.data.splitAmount), (req as any).user?.id ?? null);
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  app.patch("/api/finance/invoice-schedules/:id", async (req, res) => {
    try {
      const invPerms = await getInvoicePermissions(req);
      if (!invPerms.canEdit) {
        return res.status(403).json({ message: "Bạn không có quyền sửa hoá đơn." });
      }
      const parsed = updateScheduleBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Dữ liệu không hợp lệ", errors: parsed.error.errors });
      }
      const [before] = await db
        .select()
        .from(invoicePaymentSchedule)
        .where(eq(invoicePaymentSchedule.id, req.params.id))
        .limit(1);
      if (!before) {
        return res.status(404).json({ message: "Không tìm thấy đợt thanh toán" });
      }
      const isPaidScheduleDateUpdate = isPaidInvoiceStatus(before.status)
        && (parsed.data.createdAt !== undefined || parsed.data.paidAt !== undefined);
      if (isPaidScheduleDateUpdate && !(await canEditPaidInvoiceDates(req))) {
        return res.status(403).json({ message: "Bạn không có quyền sửa ngày của đợt thanh toán đã thanh toán/đã xác nhận." });
      }

      const effectiveCreatedAt = invoiceBusinessDateOnly(
        parsed.data.createdAt ?? before.createdAt,
        parsed.data.createdAt !== undefined ? req.body?.createdAt : undefined,
      );
      const effectivePaidAt = invoiceBusinessDateOnly(
        parsed.data.paidAt !== undefined ? parsed.data.paidAt : before.paidAt,
        parsed.data.paidAt !== undefined ? req.body?.paidAt : undefined,
      );
      if (effectiveCreatedAt && effectivePaidAt && effectivePaidAt < effectiveCreatedAt) {
        return res.status(400).json({ message: "Ngày thanh toán không được trước ngày tạo." });
      }

      const {
        amount,
        baseAmount,
        promotionKeys,
        surchargeKeys,
        dueDate,
        createdAt,
        paidAt,
      } = parsed.data;
      const data: Record<string, unknown> = {};
      if (amount !== undefined) {
        if (!Number.isFinite(Number(amount)) || Number(amount) < 0) {
          return res.status(400).json({ message: "Số tiền đợt không được âm." });
        }
        data.amount = Number(amount);
      }
      if (baseAmount !== undefined) {
        if (!Number.isFinite(Number(baseAmount)) || Number(baseAmount) < 0) {
          return res.status(400).json({ message: "Số tiền cơ sở không được âm." });
        }
        data.baseAmount = Number(baseAmount);
      }
      if (promotionKeys !== undefined) data.promotionKeys = promotionKeys;
      if (surchargeKeys !== undefined) data.surchargeKeys = surchargeKeys;
      if (dueDate !== undefined) data.dueDate = dueDate;
      if (createdAt !== undefined) data.createdAt = createdAt;
      if (paidAt !== undefined) data.paidAt = paidAt;
      const userId = (req as any).user?.id ?? null;
      data.updatedBy = userId;

      if (before.invoiceId && !isPaidScheduleDateUpdate) {
        const invoice = await storage.getInvoice(before.invoiceId);
        if (isTuitionRefundInvoice(invoice)) {
          const schedules = await db
            .select()
            .from(invoicePaymentSchedule)
            .where(eq(invoicePaymentSchedule.invoiceId, before.invoiceId));
          const prospectiveSchedules = schedules.map((schedule) =>
            schedule.id === before.id && amount !== undefined
              ? { ...schedule, amount: Number(amount) }
              : schedule,
          );
          const grandTotal = parseFloat(invoice.grandTotal ?? "0") || 0;
          await assertTuitionRefundWalletSufficient(
            invoice,
            getPaidScheduleAmount(prospectiveSchedules, grandTotal),
          );
        }
      }

      const updated = await storage.updateInvoiceSchedule(req.params.id, data as any);

      if (before.invoiceId) {
        const invoice = await storage.getInvoice(before.invoiceId);
        if (isTuitionRefundInvoice(invoice)) {
          const schedules = await db
            .select()
            .from(invoicePaymentSchedule)
            .where(eq(invoicePaymentSchedule.invoiceId, before.invoiceId));
          const grandTotal = parseFloat(invoice.grandTotal ?? "0") || 0;
          await syncTuitionRefundWallet(
            invoice,
            getPaidScheduleAmount(schedules, grandTotal),
            userId,
          );
        }
      }

      if (createdAt !== undefined || paidAt !== undefined || baseAmount !== undefined || promotionKeys !== undefined || surchargeKeys !== undefined) {
        const parent = await storage.getInvoice(before.invoiceId);
        const oldContent: Record<string, unknown> = { scheduleLabel: before.label };
        const newContent: Record<string, unknown> = { scheduleLabel: before.label };
        if (createdAt !== undefined) {
          oldContent.createdAt = before.createdAt;
          newContent.createdAt = updated.createdAt;
        }
        if (paidAt !== undefined) {
          oldContent.paidAt = before.paidAt;
          newContent.paidAt = updated.paidAt;
        }
        if (baseAmount !== undefined || promotionKeys !== undefined || surchargeKeys !== undefined) {
          oldContent.baseAmount = before.baseAmount ?? before.amount;
          oldContent.amount = before.amount;
          oldContent.promotionKeys = before.promotionKeys ?? [];
          oldContent.surchargeKeys = before.surchargeKeys ?? [];
          oldContent.promotionAmount = before.promotionAmount ?? "0";
          oldContent.surchargeAmount = before.surchargeAmount ?? "0";
          newContent.baseAmount = updated.baseAmount ?? updated.amount;
          newContent.amount = updated.amount;
          newContent.promotionKeys = updated.promotionKeys ?? [];
          newContent.surchargeKeys = updated.surchargeKeys ?? [];
          newContent.promotionAmount = updated.promotionAmount ?? "0";
          newContent.surchargeAmount = updated.surchargeAmount ?? "0";
        }
        createInvoiceAuditLog({
          invoiceId: before.invoiceId,
          invoiceCode: parent?.code ?? null,
          invoiceType: parent?.type ?? null,
          subjectName: parent?.subjectName ?? null,
          grandTotal: parent?.grandTotal ?? null,
          action: baseAmount !== undefined || promotionKeys !== undefined || surchargeKeys !== undefined
            ? "Sửa khuyến mãi/phụ thu đợt thanh toán"
            : "Sửa đợt thanh toán",
          userId,
          locationId: parent?.locationId ?? null,
          oldContent,
          newContent,
        }).catch(() => {});
      }
      res.json(updated);
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  app.patch("/api/finance/invoice-schedules/:id/status", async (req, res) => {
    try {
      const { status } = req.body;
       if (!status || !["unpaid", "paid", "confirmed"].includes(status)) {
        return res.status(400).json({ message: "Trạng thái không hợp lệ" });
      }
      if (!await canSetInvoiceStatus(req, status)) {
        return res.status(403).json({ message: "Bạn không có quyền chuyển hóa đơn sang trạng thái này." });
      }
      const userId = (req as any).user?.id;

      // Fetch schedule before update to know its invoiceId, amount, and previous status
      const [scheduleBefore] = await db
        .select()
        .from(invoicePaymentSchedule)
        .where(eq(invoicePaymentSchedule.id, req.params.id))
        .limit(1);

      if (!scheduleBefore) {
        return res.status(404).json({ message: "Không tìm thấy đợt thanh toán" });
      }
      const invoice = await storage.getInvoice(scheduleBefore.invoiceId);
      if (!invoice) {
        return res.status(404).json({ message: "Không tìm thấy hóa đơn" });
      }
      const scopes = await getInvoiceVisibilityScopes(req);
      if (!isInvoiceStatusVisible(invoice.type, scheduleBefore.status, scopes)) {
        return res.status(404).json({ message: "Không tìm thấy đợt thanh toán" });
      }
      if (
        (status === "paid" || status === "unpaid")
        && scheduleBefore.status !== status
      ) {
        const blockMessage = await getFundVoucherStatusChangeBlockMessage(invoice.id, scheduleBefore.id);
        if (blockMessage) return res.status(409).json({ message: blockMessage });
      }

      const paymentMethod = typeof req.body?.paymentMethod === "string"
        ? req.body.paymentMethod.trim()
        : "";
      const startsPayment = scheduleBefore.status === "unpaid" && isPaidInvoiceStatus(status);
      const entersConfirmed = status === "confirmed" && scheduleBefore.status !== "confirmed";
      const allowedPaymentMethods = new Set(["cash", "transfer", "deposit_wallet", "card", "installment"]);
      if (startsPayment && !allowedPaymentMethods.has(paymentMethod)) {
        return res.status(400).json({ message: "Vui lòng chọn hình thức thanh toán." });
      }
      const requestedFundId = typeof req.body?.fundId === "string" ? req.body.fundId.trim() : "";
      let selectedFundId: string | undefined;
      if (entersConfirmed && requestedFundId) {
        const parsedFundId = z.string().uuid().safeParse(requestedFundId);
        if (!parsedFundId.success) return res.status(400).json({ message: "Quỹ không hợp lệ." });
        const [fund] = await db.select({
          id: financeFunds.id,
          locationId: financeFunds.locationId,
          isActive: financeFunds.isActive,
        }).from(financeFunds).where(eq(financeFunds.id, parsedFundId.data)).limit(1);
        if (!fund || !fund.isActive || fund.locationId !== invoice.locationId) {
          return res.status(400).json({ message: "Quỹ không hoạt động hoặc không thuộc cơ sở của hóa đơn." });
        }
        if (!req.isSuperAdmin && !(req.allowedLocationIds ?? []).includes(fund.locationId)) {
          return res.status(403).json({ message: "Bạn không có quyền sử dụng quỹ tại cơ sở này." });
        }
        selectedFundId = fund.id;
        const [existingFundTransaction] = await db.select({
          fundId: financeFundTransactions.fundId,
          status: financeFundTransactions.status,
        }).from(financeFundTransactions)
          .where(eq(financeFundTransactions.invoiceScheduleId, scheduleBefore.id))
          .limit(1);
        if (existingFundTransaction?.status === "confirmed" && existingFundTransaction.fundId !== selectedFundId) {
          return res.status(409).json({ message: "Phiếu quỹ của đợt này đã được xác nhận; không thể chuyển sang quỹ khác." });
        }
      }
      const hasAppliedBankAccount = Object.prototype.hasOwnProperty.call(req.body ?? {}, "appliedBankAccount");
      const parsedBankAccount = hasAppliedBankAccount
        ? invoiceStatusBankAccountSchema.safeParse(req.body.appliedBankAccount)
        : undefined;
      if ((startsPayment || entersConfirmed) && parsedBankAccount && !parsedBankAccount.success) {
        return res.status(400).json({ message: "Thông tin ngân hàng không hợp lệ." });
      }
      const paymentDetails = startsPayment || entersConfirmed ? {
        paymentMethod: startsPayment
          ? paymentMethod
          : (typeof req.body?.paymentMethod === "string" && req.body.paymentMethod.trim()
            ? req.body.paymentMethod.trim()
            : undefined),
        account: Object.prototype.hasOwnProperty.call(req.body ?? {}, "account")
          ? (typeof req.body.account === "string" ? (req.body.account.trim() || null) : null)
          : undefined,
        counterAccount: Object.prototype.hasOwnProperty.call(req.body ?? {}, "counterAccount")
          ? (typeof req.body.counterAccount === "string" ? (req.body.counterAccount.trim() || null) : null)
          : undefined,
        appliedBankAccount: parsedBankAccount?.success ? parsedBankAccount.data : undefined,
      } : undefined;

      if (scheduleBefore?.invoiceId) {
        if (isTuitionRefundInvoice(invoice)) {
          const schedules = await db
            .select()
            .from(invoicePaymentSchedule)
            .where(eq(invoicePaymentSchedule.invoiceId, scheduleBefore.invoiceId));
          const prospectiveSchedules = schedules.map((schedule) =>
            schedule.id === scheduleBefore.id ? { ...schedule, status } : schedule,
          );
          const grandTotal = parseFloat(invoice.grandTotal ?? "0") || 0;
          await assertTuitionRefundWalletSufficient(
            invoice,
            getPaidScheduleAmount(prospectiveSchedules, grandTotal),
          );
        }
      }

      const updated = await storage.updateInvoiceScheduleStatus(req.params.id, status, userId, paymentDetails);

      if (entersConfirmed && selectedFundId && invoice.locationId) {
        const invoiceCode = invoice.code?.trim() || invoice.id.slice(0, 8).toUpperCase();
        const kind = invoice.type === "Thu" ? "Nhập quỹ" : "Xuất quỹ";
        const installmentLabel = scheduleBefore.label?.trim() || scheduleBefore.code?.trim() || "đợt thanh toán";
        const title = `${kind} từ hóa đơn phiếu ${invoice.type === "Thu" ? "thu" : "chi"}: ${invoiceCode} - ${installmentLabel}`;
        const [existingFundTransaction] = await db.select().from(financeFundTransactions)
          .where(eq(financeFundTransactions.invoiceScheduleId, scheduleBefore.id))
          .limit(1);
        if (existingFundTransaction?.status !== "confirmed") {
          const voucherCode = existingFundTransaction?.voucherCode?.trim()
            || await getNextLocationCode(invoice.locationId, getFundTransactionPrefix(kind), undefined, 2);
          const [savedFundTransaction] = await db.insert(financeFundTransactions).values({
            fundId: selectedFundId,
            locationId: invoice.locationId,
            invoiceId: invoice.id,
            invoiceScheduleId: scheduleBefore.id,
            voucherCode,
            invoiceCode,
            kind,
            title,
            description: title,
            amount: scheduleBefore.amount ?? "0",
            status: "pending",
            createdBy: userId ?? null,
          }).onConflictDoUpdate({
            target: financeFundTransactions.invoiceScheduleId,
            targetWhere: sql`${financeFundTransactions.invoiceScheduleId} IS NOT NULL`,
            set: {
              fundId: selectedFundId,
              locationId: invoice.locationId,
              invoiceCode,
              kind,
              title,
              description: title,
              amount: scheduleBefore.amount ?? "0",
              updatedBy: userId ?? null,
              updatedAt: new Date(),
            },
          }).returning();
          if (savedFundTransaction) {
            try {
              await db.insert(financeFundTransactionAuditLogs).values({
                transactionId: savedFundTransaction.id,
                voucherCode: savedFundTransaction.voucherCode,
                action: existingFundTransaction ? "updated" : "created",
                userId: userId ?? null,
                locationId: savedFundTransaction.locationId,
                oldContent: existingFundTransaction
                  ? getFundTransactionAuditSnapshot(existingFundTransaction)
                  : null,
                newContent: getFundTransactionAuditSnapshot(savedFundTransaction),
              });
            } catch (auditError: any) {
              console.error("[FundTransactionAudit] invoice schedule log failed:", auditError?.message ?? auditError);
            }
          }
        }
      }

      const schedulesAfterStatusChange = await db
        .select()
        .from(invoicePaymentSchedule)
        .where(eq(invoicePaymentSchedule.invoiceId, scheduleBefore.invoiceId));
      const schedulesBeforeStatusChange = schedulesAfterStatusChange.map(schedule =>
        schedule.id === scheduleBefore.id ? scheduleBefore : schedule,
      );
      await syncSchedulePaymentSideEffects(
        invoice,
        schedulesBeforeStatusChange,
        schedulesAfterStatusChange,
        userId,
      );
      (updated as any).settleCode = schedulesAfterStatusChange
        .find(schedule => schedule.id === scheduleBefore.id)?.settleCode ?? null;

      if (scheduleBefore?.invoiceId) {
        const invoice = await storage.getInvoice(scheduleBefore.invoiceId);
        if (isTuitionRefundInvoice(invoice)) {
          const schedules = await db
            .select()
            .from(invoicePaymentSchedule)
            .where(eq(invoicePaymentSchedule.invoiceId, scheduleBefore.invoiceId));
          const grandTotal = parseFloat(invoice.grandTotal ?? "0") || 0;
          await syncTuitionRefundWallet(
            invoice,
            getPaidScheduleAmount(schedules, grandTotal),
            userId,
          );
        }
      }

      if (!isPaidInvoiceStatus(scheduleBefore.status) && isPaidInvoiceStatus(status)) {
        const scheduleLabel = scheduleBefore.label ?? scheduleBefore.code ?? null;
        const recipientIds = await resolveInvoiceRecipientUserIds(invoice);
        await sendInvoicePaidNotification(
          invoice.code,
          scheduleBefore.amount,
          recipientIds,
          invoice.id,
          scheduleLabel,
          invoice.studentId,
          invoice.note ?? invoice.description ?? null,
        );
      }

      if (scheduleBefore) {
        // Sync invoice-level paidBy/paidAt based on schedule completion
        if (scheduleBefore.invoiceId) {
          const allSchedules = await db
            .select({ id: invoicePaymentSchedule.id, status: invoicePaymentSchedule.status })
            .from(invoicePaymentSchedule)
            .where(eq(invoicePaymentSchedule.invoiceId, scheduleBefore.invoiceId));

           const allPaid = allSchedules.length > 0 && allSchedules.every(s =>
             s.id === req.params.id ? isPaidInvoiceStatus(status) : isPaidInvoiceStatus(s.status)
          );

          if (allPaid && userId) {
             const [parentBefore] = await db
               .select({ paidBy: invoices.paidBy, paidAt: invoices.paidAt })
               .from(invoices)
               .where(eq(invoices.id, scheduleBefore.invoiceId))
               .limit(1);
            await db.update(invoices)
               .set({ paidBy: parentBefore?.paidBy ?? userId, paidAt: parentBefore?.paidAt ?? new Date(), updatedBy: userId, updatedAt: new Date() })
              .where(eq(invoices.id, scheduleBefore.invoiceId));
          } else if (!allPaid) {
            await db.update(invoices)
               .set({ paidBy: null, paidAt: null, updatedBy: userId, updatedAt: new Date() })
              .where(eq(invoices.id, scheduleBefore.invoiceId));
          }
        }
      }

      if (!isInvoiceStatusVisible(invoice.type, status, scopes)) {
        return res.json({ success: true });
      }
      res.json(updated);
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  // ── BULK COLLECT (Gộp phiếu thu/chi) ──────────────────────────────────────
  app.post("/api/finance/invoices/bulk-collect", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ message: "Unauthorized" });
      const userId = (req as any).user?.id;
      const { ids, scheduleIds, paymentDate, paymentMethod, collectorName, note } = req.body ?? {};

      const invoiceIds: string[] = Array.isArray(ids) ? ids : [];
      const schedIds: string[] = Array.isArray(scheduleIds) ? scheduleIds : [];

      if (invoiceIds.length === 0 && schedIds.length === 0) {
        return res.status(400).json({ message: "Vui lòng chọn ít nhất một hoá đơn" });
      }

      const results: { id: string; ok: boolean; code?: string; error?: string }[] = [];

      for (const id of invoiceIds) {
        try {
          const before = await storage.getInvoice(id);
          if (!before) { results.push({ id, ok: false, error: "Không tìm thấy hoá đơn" }); continue; }
          if ((before.paymentSchedule?.length ?? 0) > 0) {
            results.push({
              id,
              ok: false,
              error: "Hoá đơn có các đợt thanh toán; hãy thao tác trên từng đợt con",
            });
            continue;
          }
          if (isPaidInvoiceStatus(before.status)) { results.push({ id, ok: true, code: before.code ?? undefined }); continue; }
          const blockMessage = await getFundVoucherStatusChangeBlockMessage(before.id);
          if (blockMessage) {
            results.push({ id, ok: false, code: before.code ?? undefined, error: blockMessage });
            continue;
          }

          const grandTotal = parseFloat(before.grandTotal ?? "0");
          const paidAt = paymentDate ? new Date(paymentDate) : new Date();
          if (isTuitionRefundInvoice(before)) {
            await assertTuitionRefundWalletSufficient(before, grandTotal);
          }

          // Update invoice to paid
          await db.update(invoices).set({
            status: "paid",
            paidAmount: grandTotal.toFixed(2),
            remainingAmount: "0",
            paidBy: userId ?? null,
            paidAt,
            paymentMethod: paymentMethod ?? null,
            note: note ? (before.note ? before.note + " | " + note : note) : before.note,
            updatedAt: new Date(),
          }).where(eq(invoices.id, id));

          // Mark all payment schedules as paid
          const schedules = await db.select().from(invoicePaymentSchedule).where(eq(invoicePaymentSchedule.invoiceId, id));
          for (const s of schedules) {
            if (!isPaidInvoiceStatus(s.status)) {
              await db.update(invoicePaymentSchedule).set({
                status: "paid",
                paidAt,
                paymentMethod: paymentMethod ?? null,
                paidBy: userId ?? null,
                updatedAt: new Date(),
                updatedBy: userId ?? null,
              } as any).where(eq(invoicePaymentSchedule.id, s.id));
            }
          }

          // Wallet credit logic for Thu invoices with studentId (no schedules)
          if (before.studentId && before.type === "Thu") {
            const hasSchedules = schedules.length > 0;
            if (!hasSchedules) {
              const items = before.items ?? [];
              const hocPhiAmt = computeHocPhiWalletAmount(grandTotal, items);
              const depositAmt = computeDepositWalletAmount(items);
              const [creatorName, className] = await Promise.all([
                resolveCreatorName(userId),
                resolveClassName(before.classId),
              ]);
              for (const [cat, amt] of [["Học phí", hocPhiAmt], ["Đặt cọc", depositAmt]] as [string, number][]) {
                if (amt <= 0) continue;
                const existingNet = await getNetWalletAmountByInvoiceAndCategory(before.id, cat);
                const toCredit = Math.max(0, amt - existingNet);
                if (toCredit > 0) {
                  await createWalletEntry({
                    studentId: before.studentId,
                    invoiceId: before.id,
                    type: "credit",
                    amount: toCredit,
                    category: cat,
                    action: `Thu ${cat} - Gộp phiếu`,
                    classId: before.classId,
                    className,
                    invoiceCode: before.code,
                    invoiceDescription: before.note || before.description,
                    createdBy: userId,
                    createdByName: creatorName,
                  });
                }
              }
            }
          }
          if (isTuitionRefundInvoice(before) && schedules.length === 0) {
            await syncTuitionRefundWallet(before, grandTotal, userId);
          }

          // Generate settle code
          const kode = await generateNextSettleCode(before.locationId);
          await db.update(invoices).set({ settleCode: kode }).where(eq(invoices.id, id));

          results.push({ id, ok: true, code: before.code ?? undefined });
        } catch (err: any) {
          results.push({ id, ok: false, error: err?.message ?? "Lỗi không xác định" });
        }
      }

      // ── Process individual payment schedule installments (đợt) ──────────────
      for (const schedId of schedIds) {
        try {
          const [scheduleBefore] = await db
            .select()
            .from(invoicePaymentSchedule)
            .where(eq(invoicePaymentSchedule.id, schedId))
            .limit(1);

          if (!scheduleBefore) {
            results.push({ id: schedId, ok: false, error: "Không tìm thấy đợt thanh toán" });
            continue;
          }
          if (isPaidInvoiceStatus(scheduleBefore.status)) {
            results.push({ id: schedId, ok: true, code: scheduleBefore.code ?? undefined });
            continue;
          }
          const blockMessage = await getFundVoucherStatusChangeBlockMessage(scheduleBefore.invoiceId, scheduleBefore.id);
          if (blockMessage) {
            results.push({ id: schedId, ok: false, code: scheduleBefore.code ?? undefined, error: blockMessage });
            continue;
          }

          if (scheduleBefore.invoiceId) {
            const invoice = await storage.getInvoice(scheduleBefore.invoiceId);
            if (isTuitionRefundInvoice(invoice)) {
              const schedules = await db
                .select()
                .from(invoicePaymentSchedule)
                .where(eq(invoicePaymentSchedule.invoiceId, scheduleBefore.invoiceId));
              const prospectiveSchedules = schedules.map((schedule) =>
                schedule.id === scheduleBefore.id ? { ...schedule, status: "paid" } : schedule,
              );
              const grandTotal = parseFloat(invoice.grandTotal ?? "0") || 0;
              await assertTuitionRefundWalletSufficient(
                invoice,
                getPaidScheduleAmount(prospectiveSchedules, grandTotal),
              );
            }
          }

          const paidAt = paymentDate ? new Date(paymentDate) : new Date();

          await db.update(invoicePaymentSchedule).set({
            status: "paid",
            paidAt,
            paymentMethod: paymentMethod ?? null,
            paidBy: userId ?? null,
            updatedAt: new Date(),
            updatedBy: userId ?? null,
          } as any).where(eq(invoicePaymentSchedule.id, schedId));

           // Keep the parent invoice as a denormalized summary of its
           // installments. Bulk collection must follow the same child-first
           // rules as the single-schedule status endpoint.
           if (scheduleBefore.invoiceId) {
             const parentSchedules = await db
               .select({
                 status: invoicePaymentSchedule.status,
                 amount: invoicePaymentSchedule.amount,
               })
               .from(invoicePaymentSchedule)
               .where(eq(invoicePaymentSchedule.invoiceId, scheduleBefore.invoiceId));
             const [parentInvoice] = await db
               .select({ grandTotal: invoices.grandTotal })
               .from(invoices)
               .where(eq(invoices.id, scheduleBefore.invoiceId))
               .limit(1);
             if (parentInvoice && parentSchedules.length > 0) {
               const grandTotal = parseFloat(parentInvoice.grandTotal ?? "0");
               const paidAmount = parentSchedules
                 .filter(schedule => isPaidInvoiceStatus(schedule.status))
                 .reduce((sum, schedule) => sum + parseFloat(schedule.amount ?? "0"), 0);
               const remainingAmount = Math.max(0, grandTotal - paidAmount);
                const allPaid = parentSchedules.length > 0 &&
                  parentSchedules.every(schedule => isPaidInvoiceStatus(schedule.status));
                const summaryStatus = paidAmount >= grandTotal && grandTotal > 0
                  ? "paid"
                 : paidAmount > 0
                   ? "partial"
                   : "unpaid";

               await db
                 .update(invoices)
                 .set({
                   status: summaryStatus,
                   paidAmount: paidAmount.toFixed(2),
                   remainingAmount: remainingAmount.toFixed(2),
                   paidBy: allPaid ? userId ?? null : null,
                   paidAt: allPaid ? paidAt : null,
                   updatedAt: new Date(),
                 })
                 .where(eq(invoices.id, scheduleBefore.invoiceId));
             }
           }

            const invoice = await storage.getInvoice(scheduleBefore.invoiceId);
            if (isTuitionRefundInvoice(invoice)) {
              const schedules = await db
                .select()
                .from(invoicePaymentSchedule)
                .where(eq(invoicePaymentSchedule.invoiceId, scheduleBefore.invoiceId));
              const grandTotal = parseFloat(invoice.grandTotal ?? "0") || 0;
              await syncTuitionRefundWallet(
                invoice,
                getPaidScheduleAmount(schedules, grandTotal),
                userId,
              );
            }

          const schedulesAfterBulkPayment = await db
            .select()
            .from(invoicePaymentSchedule)
            .where(eq(invoicePaymentSchedule.invoiceId, scheduleBefore.invoiceId));
          const schedulesBeforeBulkPayment = schedulesAfterBulkPayment.map(schedule =>
            schedule.id === scheduleBefore.id ? scheduleBefore : schedule,
          );
          if (invoice) {
            await syncSchedulePaymentSideEffects(
              invoice,
              schedulesBeforeBulkPayment,
              schedulesAfterBulkPayment,
              userId,
            );
          }

          results.push({ id: schedId, ok: true, code: scheduleBefore.code ?? undefined });
        } catch (err: any) {
          results.push({ id: schedId, ok: false, error: err?.message ?? "Lỗi không xác định" });
        }
      }

      const ok = results.filter(r => r.ok).length;
      const failed = results.filter(r => !r.ok).length;
      res.json({ results, summary: { total: results.length, ok, failed } });
    } catch (err: any) {
      res.status(500).json({ message: err?.message ?? "Lỗi server" });
    }
  });

  app.patch("/api/finance/invoices/:id/status", async (req, res) => {
    try {
      const { status } = req.body;
      if (!status || !["unpaid", "partial", "paid", "confirmed", "debt", "cancelled"].includes(status)) {
        return res.status(400).json({ message: "Trạng thái không hợp lệ" });
      }
      if (!await canSetInvoiceStatus(req, status)) {
        return res.status(403).json({ message: "Bạn không có quyền chuyển hóa đơn sang trạng thái này." });
      }
      const userId = (req as any).user?.id;
      const before = await storage.getInvoice(req.params.id);
      if (!before) {
        return res.status(404).json({ message: "Không tìm thấy hóa đơn" });
      }
      const scopes = await getInvoiceVisibilityScopes(req);
      if (!filterInvoiceDetailsByVisibility({ ...before }, scopes)) {
        return res.status(404).json({ message: "Không tìm thấy hóa đơn" });
      }
      if ((before?.paymentSchedule?.length ?? 0) > 0) {
        return res.status(400).json({
          message: "Hoá đơn có các đợt thanh toán; hãy thao tác trên từng đợt con.",
        });
      }
      if (
        (status === "paid" || status === "unpaid")
        && before.status !== status
      ) {
        const blockMessage = await getFundVoucherStatusChangeBlockMessage(before.id);
        if (blockMessage) return res.status(409).json({ message: blockMessage });
      }
      const paymentMethod = typeof req.body?.paymentMethod === "string"
        ? req.body.paymentMethod.trim()
        : "";
      const startsPayment = before.status === "unpaid" && isPaidInvoiceStatus(status);
      const entersConfirmed = status === "confirmed" && before.status !== "confirmed";
      const allowedPaymentMethods = new Set(["cash", "transfer", "deposit_wallet", "card", "installment"]);
      if (startsPayment && !allowedPaymentMethods.has(paymentMethod)) {
        return res.status(400).json({ message: "Vui lòng chọn hình thức thanh toán." });
      }
      let selectedFundId: string | undefined;
      const requestedFundId = typeof req.body?.fundId === "string" ? req.body.fundId.trim() : "";
      if (entersConfirmed && requestedFundId) {
        const parsedFundId = z.string().uuid().safeParse(requestedFundId);
        if (!parsedFundId.success) return res.status(400).json({ message: "Quỹ không hợp lệ." });
        const [fund] = await db.select({
          id: financeFunds.id,
          locationId: financeFunds.locationId,
          isActive: financeFunds.isActive,
        }).from(financeFunds).where(eq(financeFunds.id, parsedFundId.data)).limit(1);
        if (!fund || !fund.isActive || fund.locationId !== before.locationId) {
          return res.status(400).json({ message: "Quỹ không hoạt động hoặc không thuộc cơ sở của hóa đơn." });
        }
        if (!req.isSuperAdmin && !(req.allowedLocationIds ?? []).includes(fund.locationId)) {
          return res.status(403).json({ message: "Bạn không có quyền sử dụng quỹ tại cơ sở này." });
        }
        selectedFundId = fund.id;
      }
      const hasAppliedBankAccount = Object.prototype.hasOwnProperty.call(req.body ?? {}, "appliedBankAccount");
      const parsedBankAccount = hasAppliedBankAccount
        ? invoiceStatusBankAccountSchema.safeParse(req.body.appliedBankAccount)
        : undefined;
      if ((startsPayment || entersConfirmed) && parsedBankAccount && !parsedBankAccount.success) {
        return res.status(400).json({ message: "Thông tin ngân hàng không hợp lệ." });
      }
      const shouldUpdatePaymentDetails = startsPayment || entersConfirmed;
      const paymentDetails = shouldUpdatePaymentDetails || selectedFundId ? {
        paymentMethod: startsPayment
          ? paymentMethod
          : (typeof req.body?.paymentMethod === "string" && req.body.paymentMethod.trim()
            ? req.body.paymentMethod.trim()
            : undefined),
        account: Object.prototype.hasOwnProperty.call(req.body ?? {}, "account")
          ? (typeof req.body.account === "string" ? (req.body.account.trim() || null) : null)
          : undefined,
        counterAccount: Object.prototype.hasOwnProperty.call(req.body ?? {}, "counterAccount")
          ? (typeof req.body.counterAccount === "string" ? (req.body.counterAccount.trim() || null) : null)
          : undefined,
        appliedBankAccount: parsedBankAccount?.success ? parsedBankAccount.data : undefined,
        fundId: selectedFundId,
      } : undefined;
      const updated = await storage.updateInvoiceStatus(req.params.id, status, userId, paymentDetails);

      if (entersConfirmed && selectedFundId && updated.locationId) {
        const invoiceCode = updated.code?.trim() || updated.id.slice(0, 8).toUpperCase();
        const kind = updated.type === "Thu" ? "Nhập quỹ" : "Xuất quỹ";
        const title = `${kind} từ hóa đơn phiếu ${updated.type === "Thu" ? "thu" : "chi"}: ${invoiceCode}`;
        const [existingFundTransaction] = await db.select().from(financeFundTransactions)
          .where(and(
            eq(financeFundTransactions.invoiceId, updated.id),
            isNull(financeFundTransactions.invoiceScheduleId),
          ))
          .limit(1);
        const voucherCode = existingFundTransaction?.voucherCode?.trim()
          || await getNextLocationCode(updated.locationId, getFundTransactionPrefix(kind), undefined, 2);
        const [savedFundTransaction] = await db.insert(financeFundTransactions).values({
          fundId: selectedFundId,
          locationId: updated.locationId,
          invoiceId: updated.id,
          voucherCode,
          invoiceCode,
          kind,
          title,
          description: title,
          amount: updated.grandTotal ?? "0",
          status: "pending",
          createdBy: userId ?? null,
        }).onConflictDoUpdate({
          target: financeFundTransactions.invoiceId,
          targetWhere: sql`${financeFundTransactions.invoiceScheduleId} IS NULL`,
          set: {
            fundId: selectedFundId,
            locationId: updated.locationId,
            invoiceCode,
            kind,
            title,
            description: title,
            amount: updated.grandTotal ?? "0",
            updatedBy: userId ?? null,
            updatedAt: new Date(),
          },
        }).returning();
        if (savedFundTransaction) {
          try {
            await db.insert(financeFundTransactionAuditLogs).values({
              transactionId: savedFundTransaction.id,
              voucherCode: savedFundTransaction.voucherCode,
              action: existingFundTransaction ? "updated" : "created",
              userId: userId ?? null,
              locationId: savedFundTransaction.locationId,
              oldContent: existingFundTransaction
                ? getFundTransactionAuditSnapshot(existingFundTransaction)
                : null,
              newContent: getFundTransactionAuditSnapshot(savedFundTransaction),
            });
          } catch (auditError: any) {
            console.error("[FundTransactionAudit] invoice log failed:", auditError?.message ?? auditError);
          }
        }
      }

      if (before && before.status !== status) {
        createInvoiceAuditLog({
          invoiceId: updated.id,
          invoiceCode: updated.code ?? before.code ?? null,
          invoiceType: updated.type ?? before.type ?? null,
          subjectName: updated.subjectName ?? before.subjectName ?? null,
          grandTotal: updated.grandTotal ?? before.grandTotal ?? null,
          action: "Đổi trạng thái hoá đơn",
          userId: userId ?? null,
          locationId: updated.locationId ?? before.locationId ?? null,
          oldContent: {
            status: before.status,
            account: before.account ?? null,
            counterAccount: before.counterAccount ?? null,
            paymentMethod: before.paymentMethod ?? null,
            appliedBankAccount: before.appliedBankAccount ?? null,
            fundId: before.fundId ?? null,
          },
          newContent: {
            status: updated.status,
            account: updated.account ?? null,
            counterAccount: updated.counterAccount ?? null,
            paymentMethod: updated.paymentMethod ?? null,
            appliedBankAccount: updated.appliedBankAccount ?? null,
            fundId: updated.fundId ?? null,
          },
        }).catch(() => {});
      }

      if (before && before.studentId && before.type === "Thu") {
        const prevPaid = isPaidInvoiceStatus(before.status);
        const nowPaid = isPaidInvoiceStatus(status);
        const hasSchedules = (before.paymentSchedule ?? []).length > 0;
        if (prevPaid !== nowPaid) {
          const grandTotal = parseFloat(before.grandTotal ?? "0");
          const items = before.items ?? [];
          const hocPhiAmount = computeHocPhiWalletAmount(grandTotal, items);
          const depositAmount = computeDepositWalletAmount(items);
          const [creatorName, className] = await Promise.all([
            resolveCreatorName(userId),
            resolveClassName(before.classId),
          ]);

          for (const [cat, amt] of [["Học phí", hocPhiAmount], ["Đặt cọc", depositAmount]] as [string, number][]) {
            if (amt <= 0) continue;
            if (hasSchedules) {
              // Invoice has schedules: only create wallet entry if no entry exists yet
              // (admin directly marking paid, bypassing per-schedule flow)
              const existingNet = await getNetWalletAmountByInvoiceAndCategory(before.id, cat);
              if (nowPaid && existingNet >= amt) continue; // already credited
              if (!nowPaid && existingNet <= 0) continue;  // nothing to debit
            }
            await createWalletEntry({
              studentId: before.studentId,
              invoiceId: before.id,
              type: nowPaid ? "credit" : "debit",
              amount: amt,
              category: cat,
              action: walletActionFor(cat, nowPaid ? "credit" : "debit", before.code, status),
              classId: before.classId,
              className,
              invoiceCode: before.code,
              invoiceDescription: before.note || before.description,
              createdBy: userId,
              createdByName: creatorName,
            });
          }
        }
      }
      if (before && isTuitionRefundInvoice(before)) {
        const grandTotal = parseFloat(before.grandTotal ?? "0") || 0;
        await syncTuitionRefundWallet(
          before,
          isPaidInvoiceStatus(status) ? grandTotal : 0,
          userId,
        );
      }

      // Assign/clear settle code on invoice paid status transition (no schedules)
      if (before) {
        const prevPaid = isPaidInvoiceStatus(before.status);
        const nowPaid = isPaidInvoiceStatus(status);
        const hasSchedules = (before.paymentSchedule ?? []).length > 0;
        if (!hasSchedules && !prevPaid && nowPaid) {
          const kode = await generateNextSettleCode(before.locationId);
          await db.update(invoices).set({ settleCode: kode }).where(eq(invoices.id, before.id));

          // Send paid notification for main invoice
          const recipientIds = await resolveInvoiceRecipientUserIds(before);
          await sendInvoicePaidNotification(
            before.code,
            before.grandTotal,
            recipientIds,
            before.id,
            null,
            before.studentId,
            before.note ?? before.description ?? null,
          );
        } else if (!hasSchedules && prevPaid && !nowPaid && before.settleCode) {
          await db.update(invoices).set({ settleCode: null }).where(eq(invoices.id, before.id));
        }
      }

      if (!isInvoiceStatusVisible(updated.type, updated.status, scopes)) {
        return res.json({ success: true });
      }
      res.json(updated);
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  app.delete("/api/finance/invoice-schedules/:id", async (req, res) => {
    try {
      const invPerms = await getInvoicePermissions(req);
      if (!invPerms.canDelete) return res.status(403).json({ message: "Bạn không có quyền xoá hoá đơn." });
      await storage.deleteInvoiceSchedule(req.params.id);
      res.status(204).send();
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  app.post("/api/finance/invoices/:id/append-salary-payment", async (req, res) => {
    try {
      const amountPaid = Number(req.body.amountPaid);
      if (!amountPaid || amountPaid <= 0) {
        return res.status(400).json({ message: "amountPaid phải là số dương" });
      }
      const result = await storage.appendSalaryPayment(req.params.id, amountPaid);
      res.json(result);

      const recipientIds = await resolveInvoiceRecipientUserIds(result);
      sendInvoicePaidNotification(
        result.code,
        amountPaid,
        recipientIds,
        result.id,
        null,
        result.studentId,
        result.note ?? result.description ?? null,
      ).catch(err => console.error("[InvoiceNotify] append-salary-payment error:", err));
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  // ── Invoice Print Templates ──
  app.get("/api/finance/invoice-print-templates", async (req, res) => {
    try {
      const templates = await storage.getInvoicePrintTemplates();
      res.json(templates);
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  app.get("/api/finance/invoice-print-templates/default/:invoiceType", async (req, res) => {
    try {
      const scheduleCount = req.query.scheduleCount != null ? Number(req.query.scheduleCount) : null;
      const template = await storage.getDefaultInvoicePrintTemplate(req.params.invoiceType, isNaN(scheduleCount as number) ? null : scheduleCount);
      if (!template) return res.status(404).json({ message: "Chưa có mẫu mặc định cho loại này" });
      res.json(template);
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  app.get("/api/finance/invoice-print-templates/:id", async (req, res) => {
    try {
      const template = await storage.getInvoicePrintTemplate(req.params.id);
      if (!template) return res.status(404).json({ message: "Không tìm thấy mẫu hoá đơn" });
      res.json(template);
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  app.post("/api/finance/invoice-print-templates", async (req, res) => {
    try {
      const body = z.object({
        name: z.string().min(1),
        pageSize: z.string().default("A4"),
        invoiceType: z.string().default("Thu"),
        scope: z.string().default("general"),
        html: z.string().default(""),
      }).parse(req.body);
      const createdBy = (req.user as any)?.id ?? null;
      const template = await storage.createInvoicePrintTemplate({ ...body, createdBy });
      res.status(201).json(template);
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  app.patch("/api/finance/invoice-print-templates/:id", async (req, res) => {
    try {
      const body = z.object({
        name: z.string().min(1).optional(),
        pageSize: z.string().optional(),
        orientation: z.string().optional(),
        invoiceType: z.string().optional(),
        scope: z.string().optional(),
        html: z.string().optional(),
      }).parse(req.body);
      const template = await storage.updateInvoicePrintTemplate(req.params.id, body);
      res.json(template);
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  app.post("/api/finance/invoice-print-templates/:id/set-default", async (req, res) => {
    try {
      const { invoiceType } = z.object({ invoiceType: z.string() }).parse(req.body);
      const template = await storage.setDefaultInvoicePrintTemplate(req.params.id, invoiceType);
      res.json(template);
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  app.post("/api/finance/invoice-print-templates/:id/unset-default", async (req, res) => {
    try {
      const template = await storage.unsetDefaultInvoicePrintTemplate(req.params.id);
      res.json(template);
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  app.delete("/api/finance/invoice-print-templates/:id", async (req, res) => {
    try {
      await storage.deleteInvoicePrintTemplate(req.params.id);
      res.status(204).send();
    } catch (err: any) {
      res.status(400).json({ message: err.message });
    }
  });

  // GET /api/finance/class-revenue-report
  // Returns invoice totals grouped by class.
  // Date range filters on class session dates (sessionDate) — shows all classes that
  // have at least one session in the selected period (including those with no invoices).
  // Invoice sums cover ALL invoices for the class, not limited to the date range.
  app.get("/api/finance/class-revenue-report", async (req, res) => {
    try {
      const {
        search,
        dateFrom,
        dateTo,
        locationId,
        page = "1",
        limit = "1000",
      } = req.query as Record<string, string>;

      // Build parameterized query using the pg pool directly
      const params: string[] = [];
      const sessionWhereParts: string[] = [];
      if (dateFrom) { params.push(dateFrom); sessionWhereParts.push(`cs_filter.session_date >= $${params.length}`); }
      if (dateTo)   { params.push(dateTo);   sessionWhereParts.push(`cs_filter.session_date <= $${params.length}`); }
      const sessionWhere = sessionWhereParts.length ? `WHERE ${sessionWhereParts.join(" AND ")}` : "";

      const queryText = `
        SELECT
          c.id           AS class_id,
          c.name         AS class_name,
          c.location_id,
          COALESCE(SUM(CASE WHEN i.status <> 'cancelled' THEN i.grand_total::numeric     ELSE 0 END), 0) AS grand_total,
          COALESCE(SUM(CASE WHEN i.status <> 'cancelled' THEN i.paid_amount::numeric     ELSE 0 END), 0) AS paid_amount,
          COALESCE(SUM(CASE WHEN i.status <> 'cancelled' THEN i.remaining_amount::numeric ELSE 0 END), 0) AS remaining_amount,
          COALESCE(SUM(CASE WHEN i.status  = 'cancelled' THEN i.grand_total::numeric     ELSE 0 END), 0) AS cancelled_amount
        FROM classes c
        INNER JOIN (
          SELECT DISTINCT cs_filter.class_id
          FROM class_sessions cs_filter
          ${sessionWhere}
        ) active_classes ON active_classes.class_id = c.id
        LEFT JOIN invoices i ON i.class_id = c.id
        GROUP BY c.id, c.name, c.location_id
        ORDER BY c.name ASC
      `;

      const result = await pool.query(queryText, params);
      const rows: any[] = result.rows;

      // Apply search and location filters in JS
      let filtered = rows;
      if (search && search.trim()) {
        const q = search.toLowerCase();
        filtered = filtered.filter((r: any) => (r.class_name ?? "").toLowerCase().includes(q));
      }
      if (locationId && locationId !== "all") {
        filtered = filtered.filter((r: any) => r.location_id === locationId);
      }

      const total    = filtered.length;
      const pageNum  = Math.max(1, parseInt(page,  10));
      const limitNum = Math.max(1, parseInt(limit, 10));
      const paged    = filtered.slice((pageNum - 1) * limitNum, pageNum * limitNum);

      res.json({
        data: paged.map((r: any) => ({
          classId:         r.class_id,
          className:       r.class_name ?? "(Không tên)",
          grandTotal:      parseFloat(r.grand_total)      || 0,
          paidAmount:      parseFloat(r.paid_amount)      || 0,
          remainingAmount: parseFloat(r.remaining_amount) || 0,
          cancelledAmount: parseFloat(r.cancelled_amount) || 0,
        })),
        total,
      });
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  // ─────────────────────────────────────────────────────────────────────────
  // TUITION ALLOCATION REPORT (Phân bổ học phí)
  // Per-student, per-month breakdown of actual tuition from deducts_fee sessions
  // ─────────────────────────────────────────────────────────────────────────
  app.get("/api/finance/phan-bo-hoc-phi", async (req, res) => {
    try {
      const {
        search,
        locationId,
        dateFrom,
        dateTo,
        page  = "1",
        limit = "1000",
      } = req.query as Record<string, string>;

      // Build parameterized WHERE clause
      const params: any[] = [];
      const whereParts: string[] = [
        "ss.status IN ('scheduled','attended')",
        "afr.deducts_fee = true",
      ];
      if (dateFrom) { params.push(dateFrom); whereParts.push(`cs.session_date >= $${params.length}`); }
      if (dateTo)   { params.push(dateTo);   whereParts.push(`cs.session_date <= $${params.length}`); }
      if (locationId) { params.push(locationId); whereParts.push(`sl.location_id = $${params.length}`); }
      const whereClause = whereParts.join(" AND ");

      const mainQuery = `
        SELECT
          s.id                 AS student_id,
          COALESCE(l.name, 'Không xác định') AS location_name,
          sl.location_id,
          s.code               AS student_code,
          s.full_name,
          s.relationship,
          s.phone,
          s.email,
          s.teacher_ids,
          s.sales_by_ids,
          LEFT(cs.session_date::text, 7) AS ym,
          COALESCE(SUM(ss.session_price::numeric), 0) AS tuition,
          COALESCE(SUM(
            CASE WHEN isa.id IS NOT NULL AND COALESCE(inv_cnt.cnt, 0) > 0
              THEN i.total_promotion::numeric / inv_cnt.cnt
              ELSE 0
            END
          ), 0) AS promotion
        FROM student_sessions ss
        JOIN students s ON s.id = ss.student_id
        JOIN class_sessions cs ON cs.id = ss.class_session_id
        JOIN attendance_fee_rules afr
          ON afr.attendance_status = ss.attendance_status AND afr.deducts_fee = true
        LEFT JOIN (
          SELECT DISTINCT ON (student_id) student_id, location_id
          FROM student_locations ORDER BY student_id, created_at ASC
        ) sl ON sl.student_id = s.id
        LEFT JOIN locations l ON l.id = sl.location_id
        LEFT JOIN invoice_session_allocations isa ON isa.student_session_id = ss.id
        LEFT JOIN invoices i ON i.id = isa.invoice_id
        LEFT JOIN (
          SELECT invoice_id, COUNT(*)::numeric AS cnt
          FROM invoice_session_allocations GROUP BY invoice_id
        ) inv_cnt ON inv_cnt.invoice_id = isa.invoice_id
        WHERE ${whereClause}
        GROUP BY s.id, l.name, sl.location_id, s.code, s.full_name,
                 s.relationship, s.phone, s.email, s.teacher_ids, s.sales_by_ids, ym
        ORDER BY s.full_name, ym
      `;

      const [mainResult, staffResult] = await Promise.all([
        pool.query(mainQuery, params),
        pool.query("SELECT id, full_name FROM staff"),
      ]);

      // Build staff id → name map
      const staffMap: Record<string, string> = {};
      for (const s of staffResult.rows) {
        staffMap[s.id] = s.full_name ?? "";
      }

      // Group rows by student
      const studentMap: Record<string, any> = {};
      const monthSet = new Set<string>();

      for (const r of mainResult.rows) {
        const ym: string = r.ym;
        monthSet.add(ym);

        if (!studentMap[r.student_id]) {
          const teacherNames = ((r.teacher_ids as string[]) || [])
            .map((id) => staffMap[id] || "").filter(Boolean);
          const salesNames = ((r.sales_by_ids as string[]) || [])
            .map((id) => staffMap[id] || "").filter(Boolean);

          studentMap[r.student_id] = {
            studentId:    r.student_id,
            locationName: r.location_name  ?? "—",
            locationId:   r.location_id    ?? null,
            studentCode:  r.student_code   ?? "",
            studentName:  r.full_name      ?? "",
            relationship: r.relationship   ?? "",
            phone:        r.phone          ?? "",
            email:        r.email          ?? "",
            teachers:     teacherNames,
            salesStaff:   salesNames,
            months:       {} as Record<string, { tuition: number; promotion: number }>,
            totalTuition: 0,
            totalPromotion: 0,
          };
        }

        const tuition   = parseFloat(r.tuition)   || 0;
        const promotion = parseFloat(r.promotion)  || 0;
        studentMap[r.student_id].months[ym] = { tuition, promotion };
        studentMap[r.student_id].totalTuition   += tuition;
        studentMap[r.student_id].totalPromotion += promotion;
      }

      let rows: any[] = Object.values(studentMap);

      // Apply search filter in JS (after grouping)
      if (search && search.trim()) {
        const q = search.trim().toLowerCase();
        rows = rows.filter(r =>
          r.studentName.toLowerCase().includes(q) ||
          r.studentCode.toLowerCase().includes(q),
        );
      }

      const months  = Array.from(monthSet).sort();
      const total   = rows.length;
      const pageNum = Math.max(1, parseInt(page)  || 1);
      const limitNum= Math.min(1000, Math.max(1, parseInt(limit) || 1000));
      const paged   = rows.slice((pageNum - 1) * limitNum, pageNum * limitNum);

      res.json({ data: paged, months, total });
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  // ─────────────────────────────────────────────────────────────────────────
  // STAFF REVENUE REPORT
  // Revenue = invoice.grandTotal * commission.percentage / 100 per staff member
  // Date range filters on invoice.created_at
  // ─────────────────────────────────────────────────────────────────────────
  app.get("/api/finance/staff-revenue-report", async (req, res) => {
    try {
      const {
        search,
        dateFrom,
        dateTo,
        page = "1",
        limit = "1000",
      } = req.query as Record<string, string>;

      // Build date WHERE clause for invoices
      const params: any[] = [];
      const dateWhereParts: string[] = [];
      if (dateFrom) { params.push(dateFrom); dateWhereParts.push(`i.created_at::date >= $${params.length}`); }
      if (dateTo)   { params.push(dateTo);   dateWhereParts.push(`i.created_at::date <= $${params.length}`); }
      const dateWhere = dateWhereParts.length ? `AND ${dateWhereParts.join(" AND ")}` : "";

      // Main aggregation query: one row per staff member
      const mainQuery = `
        SELECT
          s.id          AS staff_id,
          s.full_name   AS staff_name,
          s.code        AS staff_code,
          COUNT(DISTINCT ic.invoice_id) AS invoice_count,
          COALESCE(SUM(CASE WHEN i.status <> 'cancelled'
            THEN i.grand_total::numeric * ic.percentage::numeric / 100 ELSE 0 END), 0) AS expected_revenue,
          COALESCE(SUM(CASE WHEN i.status <> 'cancelled'
            THEN i.paid_amount::numeric * ic.percentage::numeric / 100 ELSE 0 END), 0) AS actual_revenue,
          COALESCE(SUM(CASE WHEN i.status <> 'cancelled'
            THEN i.remaining_amount::numeric * ic.percentage::numeric / 100 ELSE 0 END), 0) AS remaining_revenue,
          COALESCE(SUM(CASE WHEN i.status = 'cancelled'
            THEN i.grand_total::numeric * ic.percentage::numeric / 100 ELSE 0 END), 0) AS cancelled_revenue
        FROM invoice_commissions ic
        JOIN invoices i ON i.id = ic.invoice_id ${dateWhere}
        JOIN staff s ON s.id = ic.staff_id
        GROUP BY s.id, s.full_name, s.code
        ORDER BY s.full_name ASC
      `;

      // Customer source counts per staff
      const sourceQuery = `
        SELECT
          ic.staff_id,
          cs.name   AS source_name,
          COUNT(DISTINCT i.student_id) AS student_count
        FROM invoice_commissions ic
        JOIN invoices i ON i.id = ic.invoice_id AND i.status <> 'cancelled' ${dateWhere}
        JOIN students st ON st.id = i.student_id
        JOIN crm_customer_sources cs ON cs.id = ANY(st.customer_source_ids)
        GROUP BY ic.staff_id, cs.name
        ORDER BY ic.staff_id, student_count DESC
      `;

      const [mainResult, sourceResult] = await Promise.all([
        pool.query(mainQuery, params),
        pool.query(sourceQuery, params),
      ]);

      // Build a map: staffId → [{name, count}]
      const sourceMap: Record<string, { name: string; count: number }[]> = {};
      for (const row of sourceResult.rows) {
        if (!sourceMap[row.staff_id]) sourceMap[row.staff_id] = [];
        sourceMap[row.staff_id].push({ name: row.source_name, count: parseInt(row.student_count) || 0 });
      }

      // Compose final rows
      let rows = mainResult.rows.map((r) => {
        const srcList = sourceMap[r.staff_id] ?? [];
        const totalStudents = srcList.reduce((s, x) => s + x.count, 0);
        return {
          staffId:         r.staff_id,
          staffName:       r.staff_name ?? "(Không tên)",
          staffCode:       r.staff_code ?? "",
          invoiceCount:    parseInt(r.invoice_count) || 0,
          expectedRevenue: parseFloat(r.expected_revenue) || 0,
          actualRevenue:   parseFloat(r.actual_revenue)   || 0,
          remainingRevenue:parseFloat(r.remaining_revenue)|| 0,
          cancelledRevenue:parseFloat(r.cancelled_revenue)|| 0,
          sources: srcList.map((s) => ({
            name:  s.name,
            count: s.count,
            pct:   totalStudents > 0 ? Math.round((s.count / totalStudents) * 100) : 0,
          })),
        };
      });

      // Apply search filter
      if (search && search.trim()) {
        const q = search.trim().toLowerCase();
        rows = rows.filter(r =>
          r.staffName.toLowerCase().includes(q) ||
          r.staffCode.toLowerCase().includes(q),
        );
      }

      const total = rows.length;
      const pageNum = Math.max(1, parseInt(page) || 1);
      const limitNum = Math.min(1000, Math.max(1, parseInt(limit) || 1000));
      const paged = rows.slice((pageNum - 1) * limitNum, pageNum * limitNum);

      res.json({ data: paged, total });
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  // ─────────────────────────────────────────────────────────────────────────
  // TEACHING TIME REPORT (Báo cáo Thời gian giảng dạy)
  // Groups class sessions by teacher → class with planned vs actual hours.
  // "Actual" = sessions where at least 1 student has been marked (attendanceStatus != 'pending')
  // ─────────────────────────────────────────────────────────────────────────
  app.get("/api/reports/teaching-time", async (req, res) => {
    try {
      const {
        dateFrom,
        dateTo,
        teacherId,
        locationId,
        search,
        limit = "2000",
        page = "1",
      } = req.query as Record<string, string>;

      const params: any[] = [];
      const whereParts: string[] = ["cs.status <> 'cancelled'"];

      if (dateFrom) { params.push(dateFrom); whereParts.push(`cs.session_date >= $${params.length}`); }
      if (dateTo)   { params.push(dateTo);   whereParts.push(`cs.session_date <= $${params.length}`); }

      const whereClause = whereParts.length ? `WHERE ${whereParts.join(" AND ")}` : "";

      const queryText = `
        SELECT
          sf.id                                          AS teacher_id,
          sf.full_name                                   AS teacher_name,
          sf.code                                        AS teacher_code,
          c.id                                           AS class_id,
          c.name                                         AS class_name,
          c.class_code,
          c.location_id,
          COALESCE(cp.name, co.name, '')                 AS program_name,
          COUNT(DISTINCT cs.id)::int                     AS session_count,
          COALESCE(SUM(
            GREATEST(0, EXTRACT(EPOCH FROM (st.end_time::time - st.start_time::time)) / 60)
          ), 0)::int                                     AS total_minutes,
          COALESCE(SUM(
            CASE WHEN EXISTS (
              SELECT 1 FROM student_sessions ss
              WHERE ss.class_session_id = cs.id
                AND ss.attendance_status <> 'pending'
            ) THEN GREATEST(0, EXTRACT(EPOCH FROM (st.end_time::time - st.start_time::time)) / 60)
            ELSE 0 END
          ), 0)::int                                     AS actual_minutes
        FROM class_sessions cs
        JOIN shift_templates st ON st.id = cs.shift_template_id
        JOIN classes c ON c.id = cs.class_id
        JOIN staff sf ON sf.id = ANY(cs.teacher_ids)
        LEFT JOIN course_programs cp ON cp.id = c.program_id
        LEFT JOIN courses co ON co.id = c.course_id
        ${whereClause}
        GROUP BY sf.id, sf.full_name, sf.code, c.id, c.name, c.class_code, c.location_id, cp.name, co.name
        ORDER BY sf.full_name, c.name
      `;

      const result = await pool.query(queryText, params);
      let rows: any[] = result.rows;

      if (teacherId && teacherId !== "all") {
        rows = rows.filter((r: any) => r.teacher_id === teacherId);
      }
      if (locationId && locationId !== "all") {
        rows = rows.filter((r: any) => r.location_id === locationId);
      }
      if (search && search.trim()) {
        const q = search.toLowerCase();
        rows = rows.filter((r: any) =>
          (r.teacher_name ?? "").toLowerCase().includes(q) ||
          (r.class_name ?? "").toLowerCase().includes(q) ||
          (r.class_code ?? "").toLowerCase().includes(q),
        );
      }

      const total    = rows.length;
      const pageNum  = Math.max(1, parseInt(page, 10) || 1);
      const limitNum = Math.min(2000, Math.max(1, parseInt(limit, 10) || 2000));
      const paged    = rows.slice((pageNum - 1) * limitNum, pageNum * limitNum);

      res.json({
        data: paged.map((r: any) => ({
          teacherId:      r.teacher_id,
          teacherName:    r.teacher_name ?? "(Không tên)",
          teacherCode:    r.teacher_code ?? "",
          classId:        r.class_id,
          className:      r.class_name ?? "(Không tên)",
          classCode:      r.class_code ?? "",
          locationId:     r.location_id,
          programName:    r.program_name ?? "",
          sessionCount:   r.session_count,
          totalMinutes:   r.total_minutes,
          actualMinutes:  r.actual_minutes,
          remainMinutes:  Math.max(0, r.total_minutes - r.actual_minutes),
        })),
        total,
      });
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });

  app.post("/api/finance/invoices/bulk-vat", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ message: "Unauthorized" });
      const invoicePerms = await getInvoicePermissions(req);
      if (!invoicePerms.canEdit) {
        return res.status(403).json({ message: "Bạn không có quyền sửa hoá đơn." });
      }

      const bodySchema = z.object({
        ids: z.array(z.string().uuid()).min(1).max(500),
        vatRate: z.coerce.number().int().refine(isInvoiceVatRate, "Tỷ lệ VAT không hợp lệ."),
      });
      const parsed = bodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return res.status(400).json({ message: "Dữ liệu cập nhật VAT không hợp lệ.", errors: parsed.error.errors });
      }

      const result = await bulkUpdateInvoiceVat({
        invoiceIds: parsed.data.ids,
        vatRate: parsed.data.vatRate,
        updatedBy: (req as any).user?.id ?? null,
      });

      for (const row of result.results) {
        if (row.status !== "updated") continue;
        createInvoiceAuditLog({
          invoiceId: row.id,
          invoiceCode: row.invoiceCode ?? null,
          invoiceType: row.invoiceType ?? null,
          subjectName: row.subjectName ?? null,
          grandTotal: row.newGrandTotal ?? null,
          action: "Cập nhật VAT hàng loạt",
          userId: (req as any).user?.id ?? null,
          locationId: row.locationId ?? null,
          oldContent: {
            vatRates: row.oldVatRates ?? [],
            grandTotal: row.oldGrandTotal ?? null,
          },
          newContent: {
            vatRate: parsed.data.vatRate,
            scope: "all_invoice_items",
            changedItemCount: row.changedItemCount ?? 0,
            grandTotal: row.newGrandTotal ?? null,
          },
        }).catch((error) => console.error("[InvoiceAudit] bulk VAT audit failed:", error?.message ?? error));
      }

      return res.json(result);
    } catch (err: any) {
      return res.status(500).json({ message: err?.message ?? "Không thể cập nhật VAT hàng loạt." });
    }
  });

  app.post("/api/finance/invoices/bulk-assign-commission", async (req, res) => {
    try {
      if (!req.user) return res.status(401).json({ message: "Unauthorized" });
      const { ids, commissions } = req.body ?? {};
      const invoiceIds: string[] = Array.isArray(ids) ? ids : [];
      const comms: { staffId: string; percentage: number }[] = Array.isArray(commissions) ? commissions : [];
      if (invoiceIds.length === 0) {
        return res.status(400).json({ message: "Vui lòng chọn ít nhất một hoá đơn" });
      }
      const results: { id: string; ok: boolean; error?: string }[] = [];
      for (const id of invoiceIds) {
        try {
          await saveInvoiceCommissions(id, comms);
          results.push({ id, ok: true });
        } catch (err: any) {
          results.push({ id, ok: false, error: err.message });
        }
      }
      const ok = results.filter(r => r.ok).length;
      const failed = results.filter(r => !r.ok).length;
      res.json({ results, summary: { ok, failed } });
    } catch (err: any) {
      res.status(500).json({ message: err.message });
    }
  });
}
