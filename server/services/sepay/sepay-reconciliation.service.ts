import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "../../db";
import {
  classes,
  invoiceAuditLogs,
  invoiceItems,
  invoicePaymentSchedule,
  invoices,
  locations,
  sepayConnectionProfiles,
  sepayWebhookEvents,
  studentWalletTransactions,
} from "@shared/schema";
import { readSePayPaymentReference } from "@shared/sepay-payment-reference";
import { emitToAll } from "../../lib/ws-hub";
import { resolveInvoiceRecipientUserIds, sendInvoicePaidNotification } from "../../lib/invoice-notification";
import { getNextLocationCode } from "../../storage/finance.storage";
import { allocateInvoiceWalletAmountsToSchedules } from "../../utils/invoice-schedule-wallet";
import { computeTuitionWalletAmount } from "../../utils/tuition-wallet";

type ProcessingStatus = "processed" | "unmatched";

interface ProcessResult {
  status: ProcessingStatus | "already_processed";
  note?: string | null;
  notification?: {
    invoice: {
      id: string;
      code: string | null;
      studentId: string | null;
      subjectName: string | null;
      note: string | null;
      description: string | null;
    };
    amount: string;
    scheduleLabel: string | null;
  };
}

function cents(value: unknown): number {
  const amount = Number(value ?? 0);
  return Number.isFinite(amount) ? Math.round(amount * 100) : Number.NaN;
}

function normalizeAccountNumber(value: unknown): string {
  return String(value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function bankAccountsForLocation(location: typeof locations.$inferSelect) {
  try {
    const parsed = location.bankAccounts ? JSON.parse(location.bankAccounts) : [];
    if (Array.isArray(parsed) && parsed[0]) {
      return {
        bankName: String(parsed[0].bankName ?? ""),
        bankAccount: String(parsed[0].bankAccount ?? ""),
        accountHolder: String(parsed[0].accountHolder ?? ""),
      };
    }
  } catch {
    // Old locations may only have the legacy single-account columns below.
  }
  return {
    bankName: location.bankName ?? "",
    bankAccount: location.bankAccount ?? "",
    accountHolder: location.accountHolder ?? "",
  };
}

function paidStatus(status: string | null | undefined): boolean {
  return status === "paid" || status === "confirmed";
}

function markUnmatched(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  eventId: string,
  note: string,
) {
  return tx.update(sepayWebhookEvents)
    .set({
      processingStatus: "unmatched",
      processingNote: note,
      processedAt: new Date(),
    })
    .where(eq(sepayWebhookEvents.id, eventId));
}

async function addWalletCredits(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  invoice: typeof invoices.$inferSelect,
  amounts: Array<{ category: string; amount: number }>,
): Promise<void> {
  if (!invoice.studentId || invoice.type !== "Thu") return;
  const [classRow] = invoice.classId
    ? await tx.select({ name: classes.name }).from(classes).where(eq(classes.id, invoice.classId)).limit(1)
    : [];
  const entries = amounts
    .filter(({ amount }) => Number.isFinite(amount) && amount > 0)
    .map(({ category, amount }) => ({
      studentId: invoice.studentId!,
      invoiceId: invoice.id,
      type: "credit",
      amount: amount.toFixed(2),
      category,
      action: `Cộng tiền vào tài khoản ${category} do hóa đơn ${invoice.code ?? invoice.id} thanh toán qua SePay`,
      classId: invoice.classId,
      className: classRow?.name ?? null,
      invoiceCode: invoice.code,
      invoiceDescription: invoice.note || invoice.description,
      createdBy: null,
      createdByName: "SePay",
    }));
  if (entries.length) await tx.insert(studentWalletTransactions).values(entries);
}

function auditSnapshot(invoice: typeof invoices.$inferSelect) {
  return {
    status: invoice.status,
    paidAmount: invoice.paidAmount,
    remainingAmount: invoice.remainingAmount,
    paymentMethod: invoice.paymentMethod,
    paymentNote: invoice.paymentNote,
    appliedBankAccount: invoice.appliedBankAccount,
  };
}

export async function processSePayWebhookEvent(eventId: string): Promise<ProcessResult> {
  const result = await db.transaction(async (tx): Promise<ProcessResult> => {
    await tx.execute(sql`SELECT id FROM sepay_webhook_events WHERE id = ${eventId} FOR UPDATE`);
    const [event] = await tx.select().from(sepayWebhookEvents)
      .where(eq(sepayWebhookEvents.id, eventId)).limit(1);
    if (!event) throw new Error("SePay webhook event not found");
    if (event.processingStatus !== "received") {
      return { status: "already_processed", note: event.processingNote };
    }

    const [profile] = await tx.select().from(sepayConnectionProfiles)
      .where(eq(sepayConnectionProfiles.id, event.profileId)).limit(1);
    if (!profile) {
      await markUnmatched(tx, event.id, "PROFILE_NOT_FOUND");
      return { status: "unmatched", note: "PROFILE_NOT_FOUND" };
    }
    if (profile.environment !== "live") {
      await markUnmatched(tx, event.id, "TEST_MODE_NOT_SETTLED");
      return { status: "unmatched", note: "TEST_MODE_NOT_SETTLED" };
    }

    const reference = readSePayPaymentReference(
      [event.content, event.paymentCode].filter(Boolean).join(" "),
    );
    if (!reference) {
      await markUnmatched(tx, event.id, "REFERENCE_MISSING_OR_AMBIGUOUS");
      return { status: "unmatched", note: "REFERENCE_MISSING_OR_AMBIGUOUS" };
    }
    const hexId = reference.slice(3);
    const referencedId = `${hexId.slice(0, 8)}-${hexId.slice(8, 12)}-${hexId.slice(12, 16)}-${hexId.slice(16, 20)}-${hexId.slice(20)}`;

    const [scheduleCandidate] = await tx.select({
      id: invoicePaymentSchedule.id,
      invoiceId: invoicePaymentSchedule.invoiceId,
    }).from(invoicePaymentSchedule)
      .where(eq(invoicePaymentSchedule.id, referencedId))
      .limit(1);
    const [invoiceCandidate] = await tx.select({ id: invoices.id })
      .from(invoices)
      .where(eq(invoices.id, referencedId))
      .limit(1);

    if (scheduleCandidate && invoiceCandidate) {
      await markUnmatched(tx, event.id, "REFERENCE_AMBIGUOUS");
      return { status: "unmatched", note: "REFERENCE_AMBIGUOUS" };
    }
    if (!scheduleCandidate && !invoiceCandidate) {
      await markUnmatched(tx, event.id, "REFERENCE_NOT_FOUND");
      return { status: "unmatched", note: "REFERENCE_NOT_FOUND" };
    }

    const invoiceId = scheduleCandidate?.invoiceId ?? invoiceCandidate!.id;
    await tx.execute(sql`SELECT id FROM invoices WHERE id = ${invoiceId} FOR UPDATE`);
    if (scheduleCandidate) {
      await tx.execute(sql`SELECT id FROM invoice_payment_schedule WHERE id = ${scheduleCandidate.id} FOR UPDATE`);
    }
    const [invoice] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId)).limit(1);
    if (!invoice || invoice.type !== "Thu") {
      await markUnmatched(tx, event.id, "INVOICE_NOT_PAYABLE");
      return { status: "unmatched", note: "INVOICE_NOT_PAYABLE" };
    }
    if (!invoice.locationId || !Array.isArray(profile.locationIds) || !profile.locationIds.includes(invoice.locationId)) {
      await markUnmatched(tx, event.id, "PROFILE_LOCATION_MISMATCH");
      return { status: "unmatched", note: "PROFILE_LOCATION_MISMATCH" };
    }
    if (!["unpaid", "partial", "debt"].includes(invoice.status ?? "")) {
      await markUnmatched(tx, event.id, "INVOICE_NOT_PAYABLE");
      return { status: "unmatched", note: "INVOICE_NOT_PAYABLE" };
    }

    const [location] = await tx.select().from(locations)
      .where(eq(locations.id, invoice.locationId)).limit(1);
    if (!location) {
      await markUnmatched(tx, event.id, "LOCATION_NOT_FOUND");
      return { status: "unmatched", note: "LOCATION_NOT_FOUND" };
    }
    const receivingBank = bankAccountsForLocation(location);
    if (
      !receivingBank.bankAccount ||
      normalizeAccountNumber(receivingBank.bankAccount) !== normalizeAccountNumber(event.accountNumber)
    ) {
      await markUnmatched(tx, event.id, "BANK_ACCOUNT_MISMATCH");
      return { status: "unmatched", note: "BANK_ACCOUNT_MISMATCH" };
    }

    const appliedBankAccount = {
      bankName: receivingBank.bankName || undefined,
      bankAccount: receivingBank.bankAccount,
      accountHolder: receivingBank.accountHolder || undefined,
    };
    const now = new Date();
    let scheduleLabel: string | null = null;
    let targetAmount: number;
    let invoiceAfter: typeof invoices.$inferSelect;

    if (scheduleCandidate) {
      const [schedule] = await tx.select().from(invoicePaymentSchedule)
        .where(eq(invoicePaymentSchedule.id, scheduleCandidate.id)).limit(1);
      if (!schedule || schedule.invoiceId !== invoice.id || schedule.status !== "unpaid") {
        await markUnmatched(tx, event.id, "INSTALLMENT_NOT_PAYABLE");
        return { status: "unmatched", note: "INSTALLMENT_NOT_PAYABLE" };
      }
      targetAmount = Number(schedule.amount);
      if (!Number.isFinite(targetAmount) || cents(targetAmount) !== cents(event.transferAmount)) {
        await markUnmatched(tx, event.id, "AMOUNT_MISMATCH");
        return { status: "unmatched", note: "AMOUNT_MISMATCH" };
      }

      const schedulesBefore = await tx.select().from(invoicePaymentSchedule)
        .where(eq(invoicePaymentSchedule.invoiceId, invoice.id))
        .orderBy(invoicePaymentSchedule.sortOrder);
      const schedulesAfter = schedulesBefore.map((row) =>
        row.id === schedule.id ? { ...row, status: "paid", paidAt: now, paymentMethod: "transfer" } : row,
      );
      const [updatedSchedule] = await tx.update(invoicePaymentSchedule)
        .set({
          status: "paid",
          paymentMethod: "transfer",
          appliedBankAccount,
          paidAt: now,
          paidBy: null,
          settleCode: await getNextLocationCode(invoice.locationId, "KT", tx),
          updatedAt: now,
          updatedBy: null,
        })
        .where(and(
          eq(invoicePaymentSchedule.id, schedule.id),
          eq(invoicePaymentSchedule.status, "unpaid"),
        ))
        .returning();
      if (!updatedSchedule) {
        await markUnmatched(tx, event.id, "INSTALLMENT_ALREADY_SETTLED");
        return { status: "unmatched", note: "INSTALLMENT_ALREADY_SETTLED" };
      }
      const schedulesForSummary = schedulesAfter.map((row) =>
        row.id === schedule.id ? { ...row, settleCode: updatedSchedule.settleCode } : row,
      );
      const paidAmount = schedulesForSummary
        .filter((row) => paidStatus(row.status))
        .reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
      const grandTotal = Number(invoice.grandTotal) || 0;
      const remainingAmount = Math.max(0, grandTotal - paidAmount);
      const allSchedulesPaid = schedulesForSummary.length > 0 &&
        schedulesForSummary.every((row) => paidStatus(row.status));
      const nextStatus = paidAmount >= grandTotal && grandTotal > 0
        ? "paid"
        : paidAmount > 0 ? "partial" : "unpaid";
      const paymentNote = [invoice.paymentNote, `SePay TxID: ${event.providerTransactionId}`]
        .filter(Boolean).join("\n").slice(-4000);
      const [updatedInvoice] = await tx.update(invoices).set({
        status: nextStatus,
        paidAmount: paidAmount.toFixed(2),
        remainingAmount: remainingAmount.toFixed(2),
        paidAt: allSchedulesPaid ? (invoice.paidAt ?? now) : null,
        paidBy: null,
        paymentNote,
        updatedAt: now,
        updatedBy: null,
      }).where(eq(invoices.id, invoice.id)).returning();
      invoiceAfter = updatedInvoice;
      scheduleLabel = schedule.label ?? schedule.code ?? null;

      const items = await tx.select({
        category: invoiceItems.category,
        subtotal: invoiceItems.subtotal,
      }).from(invoiceItems).where(eq(invoiceItems.invoiceId, invoice.id));
      const allocations = allocateInvoiceWalletAmountsToSchedules(grandTotal, items, schedulesForSummary);
      const walletAllocation = allocations.get(schedule.id) ?? { tuition: 0, deposit: 0 };
      await addWalletCredits(tx, invoice, [
        { category: "Học phí", amount: walletAllocation.tuition },
        { category: "Đặt cọc", amount: walletAllocation.deposit },
      ]);

      await tx.insert(invoiceAuditLogs).values({
        invoiceId: invoice.id,
        invoiceCode: invoice.code,
        invoiceType: invoice.type,
        subjectName: invoice.subjectName,
        grandTotal: invoice.grandTotal,
        action: "Thanh toán tự động qua SePay",
        userId: null,
        locationId: invoice.locationId,
        oldContent: { ...auditSnapshot(invoice), scheduleId: schedule.id, scheduleStatus: schedule.status },
        newContent: { ...auditSnapshot(updatedInvoice), scheduleId: schedule.id, scheduleStatus: "paid", paymentMethod: "transfer" },
      });

      await tx.update(sepayWebhookEvents).set({
        processingStatus: "processed",
        matchedInvoiceId: invoice.id,
        matchedScheduleId: schedule.id,
        processingNote: null,
        processedAt: now,
      }).where(eq(sepayWebhookEvents.id, event.id));

      return {
        status: "processed",
        notification: {
          invoice: {
            id: invoice.id,
            code: invoice.code,
            studentId: invoice.studentId,
            subjectName: invoice.subjectName,
            note: invoice.note,
            description: invoice.description,
          },
          amount: String(targetAmount),
          scheduleLabel,
        },
      };
    }

    const schedules = await tx.select({ id: invoicePaymentSchedule.id })
      .from(invoicePaymentSchedule)
      .where(eq(invoicePaymentSchedule.invoiceId, invoice.id));
    if (schedules.length > 0) {
      await markUnmatched(tx, event.id, "INSTALLMENT_REFERENCE_REQUIRED");
      return { status: "unmatched", note: "INSTALLMENT_REFERENCE_REQUIRED" };
    }
    const remaining = Number(invoice.remainingAmount);
    targetAmount = Number.isFinite(remaining) && remaining > 0
      ? remaining
      : Number(invoice.grandTotal);
    if (!Number.isFinite(targetAmount) || targetAmount <= 0 || cents(targetAmount) !== cents(event.transferAmount)) {
      await markUnmatched(tx, event.id, "AMOUNT_MISMATCH");
      return { status: "unmatched", note: "AMOUNT_MISMATCH" };
    }

    const [updatedInvoice] = await tx.update(invoices).set({
      status: "paid",
      paidAmount: String(invoice.grandTotal ?? "0"),
      remainingAmount: "0",
      paidAt: now,
      paidBy: null,
      paymentMethod: "transfer",
      appliedBankAccount,
      paymentNote: `SePay TxID: ${event.providerTransactionId}`,
      updatedAt: now,
      updatedBy: null,
      settleCode: await getNextLocationCode(invoice.locationId, "KT", tx),
    }).where(and(
      eq(invoices.id, invoice.id),
      inArray(invoices.status, ["unpaid", "partial", "debt"]),
    )).returning();
    if (!updatedInvoice) {
      await markUnmatched(tx, event.id, "INVOICE_ALREADY_SETTLED");
      return { status: "unmatched", note: "INVOICE_ALREADY_SETTLED" };
    }
    invoiceAfter = updatedInvoice;

    const items = await tx.select({
      category: invoiceItems.category,
      subtotal: invoiceItems.subtotal,
    }).from(invoiceItems).where(eq(invoiceItems.invoiceId, invoice.id));
    const grandTotal = Number(invoice.grandTotal) || 0;
    const tuitionAmount = computeTuitionWalletAmount(grandTotal, items);
    const depositAmount = items.reduce((sum, item) =>
      (item.category ?? "").trim() === "Đặt cọc" ? sum + (Number(item.subtotal) || 0) : sum, 0);
    await addWalletCredits(tx, invoice, [
      { category: "Học phí", amount: tuitionAmount },
      { category: "Đặt cọc", amount: depositAmount },
    ]);

    await tx.insert(invoiceAuditLogs).values({
      invoiceId: invoice.id,
      invoiceCode: invoice.code,
      invoiceType: invoice.type,
      subjectName: invoice.subjectName,
      grandTotal: invoice.grandTotal,
      action: "Thanh toán tự động qua SePay",
      userId: null,
      locationId: invoice.locationId,
      oldContent: auditSnapshot(invoice),
      newContent: auditSnapshot(invoiceAfter),
    });

    await tx.update(sepayWebhookEvents).set({
      processingStatus: "processed",
      matchedInvoiceId: invoice.id,
      matchedScheduleId: null,
      processingNote: null,
      processedAt: now,
    }).where(eq(sepayWebhookEvents.id, event.id));

    return {
      status: "processed",
      notification: {
        invoice: {
          id: invoice.id,
          code: invoice.code,
          studentId: invoice.studentId,
          subjectName: invoice.subjectName,
          note: invoice.note,
          description: invoice.description,
        },
        amount: String(targetAmount),
        scheduleLabel: null,
      },
    };
  });

  if (result.status === "processed" && result.notification) {
    emitToAll({ type: "invoice_updated" });
    resolveInvoiceRecipientUserIds(result.notification.invoice)
      .then((recipientIds) => sendInvoicePaidNotification(
        result.notification!.invoice.code,
        result.notification!.amount,
        recipientIds,
        result.notification!.invoice.id,
        result.notification!.scheduleLabel,
        result.notification!.invoice.studentId,
        result.notification!.invoice.note ?? result.notification!.invoice.description,
      ))
      .catch((error) => console.error("[SePay] Payment notification failed", error?.message ?? error));
  }
  return result;
}
