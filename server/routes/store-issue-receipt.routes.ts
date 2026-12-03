import type { Express } from "express";
import { db } from "../db";
import { sql } from "drizzle-orm";
import { eq } from "drizzle-orm";
import { getAvailableStock, getReservationConfig, logStockTransaction } from "./store-inventory.routes";
import {
  buildStockQuantityMaps,
  buildWarehouseStockMovements,
  StockQuantityMappingError,
} from "../lib/store-stock-quantity-maps";
import { createStoreIssueReceiptAuditLog } from "../storage/store-issue-receipt-audit-log.storage";
import { storage } from "../storage";
import { getNextLocationCode } from "../storage/finance.storage";
import { invoices } from "@shared/schema";
import { z } from "zod";
import {
  resolveInvoiceRecipientUserIds,
  sendInvoiceCreatedNotification,
} from "../lib/invoice-notification";
import { calculateInvoiceVatAmount, isTaxableInvoiceVatRate } from "@shared/invoice-vat";
import { calculateInvoicePromotionVat, getUniformInvoicePromotionVatRate } from "@shared/invoice-promotion-vat";
import { getBusinessDateString } from "../lib/business-date";

function formatInvoiceDate(value: string | Date | null | undefined): string {
  if (!value) return "";
  const raw = value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : String(value);
}

async function ensureIssueReceiptTables() {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS store_issue_receipts (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      code VARCHAR(50) NOT NULL UNIQUE,
      name VARCHAR(255) NOT NULL,
      location_id UUID REFERENCES locations(id) ON DELETE SET NULL,
      warehouse_id UUID REFERENCES store_warehouses(id) ON DELETE SET NULL,
      date DATE NOT NULL,
      recipient_name VARCHAR(255),
      note TEXT,
      discount DECIMAL(15,2) DEFAULT 0,
      discount_type VARCHAR(10) DEFAULT 'VND',
      surcharge DECIMAL(15,2) DEFAULT 0,
      surcharge_type VARCHAR(10) DEFAULT 'VND',
      promotion_keys JSONB DEFAULT '[]'::jsonb,
      surcharge_keys JSONB DEFAULT '[]'::jsonb,
      manual_promotion_rows JSONB DEFAULT '[]'::jsonb,
      manual_surcharge_rows JSONB DEFAULT '[]'::jsonb,
      has_invoice BOOLEAN DEFAULT FALSE,
      invoice_note TEXT,
      paid_amount DECIMAL(15,2) DEFAULT 0,
      payment_method VARCHAR(20) DEFAULT 'cash',
      payment_due_date DATE,
      status VARCHAR(50) NOT NULL DEFAULT 'completed',
      total_amount DECIMAL(15,2) DEFAULT 0,
      created_by UUID,
      created_by_name VARCHAR(255),
      created_at TIMESTAMP DEFAULT NOW() NOT NULL,
      updated_at TIMESTAMP DEFAULT NOW() NOT NULL
    )
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS store_issue_receipt_items (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      receipt_id UUID NOT NULL REFERENCES store_issue_receipts(id) ON DELETE CASCADE,
      product_id UUID REFERENCES store_products(id) ON DELETE SET NULL,
      product_code VARCHAR(100) NOT NULL,
      product_name VARCHAR(255) NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 1,
      unit_id UUID,
      unit_name VARCHAR(100),
      sale_price DECIMAL(15,2) DEFAULT 0,
      stock_before INTEGER DEFAULT 0,
      promotion_amount DECIMAL(15,2) DEFAULT 0,
      surcharge_amount DECIMAL(15,2) DEFAULT 0,
      line_total DECIMAL(15,2) DEFAULT 0,
      created_at TIMESTAMP DEFAULT NOW() NOT NULL
    )
  `);
  await db.execute(sql`
    ALTER TABLE invoices ADD COLUMN IF NOT EXISTS store_issue_receipt_id UUID
  `);
  // Ensure "Kho" income transaction category exists (used by auto-generated invoices from xuất kho)
  await db.execute(sql`
    INSERT INTO finance_transaction_categories (name, type, is_default, is_active)
    SELECT 'Kho', 'income', false, true
    WHERE NOT EXISTS (
      SELECT 1 FROM finance_transaction_categories WHERE name = 'Kho' AND type = 'income'
    )
  `);
  await db.execute(sql`ALTER TABLE store_issue_receipt_items ADD COLUMN IF NOT EXISTS price_type VARCHAR(10) DEFAULT 'money'`);
  await db.execute(sql`ALTER TABLE store_issue_receipt_items ADD COLUMN IF NOT EXISTS star_price INTEGER DEFAULT 0`);
  await db.execute(sql`ALTER TABLE store_issue_receipt_items ADD COLUMN IF NOT EXISTS total_stars INTEGER DEFAULT 0`);
  await db.execute(sql`ALTER TABLE store_issue_receipt_items ADD COLUMN IF NOT EXISTS promotion_keys JSONB DEFAULT '[]'::jsonb`);
  await db.execute(sql`ALTER TABLE store_issue_receipt_items ADD COLUMN IF NOT EXISTS surcharge_keys JSONB DEFAULT '[]'::jsonb`);
  await db.execute(sql`ALTER TABLE store_issue_receipt_items ADD COLUMN IF NOT EXISTS manual_promotion_rows JSONB DEFAULT '[]'::jsonb`);
  await db.execute(sql`ALTER TABLE store_issue_receipt_items ADD COLUMN IF NOT EXISTS manual_surcharge_rows JSONB DEFAULT '[]'::jsonb`);
  await db.execute(sql`ALTER TABLE store_issue_receipts ADD COLUMN IF NOT EXISTS promotion_keys JSONB DEFAULT '[]'::jsonb`);
  await db.execute(sql`ALTER TABLE store_issue_receipts ADD COLUMN IF NOT EXISTS surcharge_keys JSONB DEFAULT '[]'::jsonb`);
  await db.execute(sql`ALTER TABLE store_issue_receipts ADD COLUMN IF NOT EXISTS manual_promotion_rows JSONB DEFAULT '[]'::jsonb`);
  await db.execute(sql`ALTER TABLE store_issue_receipts ADD COLUMN IF NOT EXISTS manual_surcharge_rows JSONB DEFAULT '[]'::jsonb`);
  await db.execute(sql`ALTER TABLE store_issue_receipt_items ADD COLUMN IF NOT EXISTS promotion_amount DECIMAL(15,2) DEFAULT 0`);
  await db.execute(sql`ALTER TABLE store_issue_receipt_items ADD COLUMN IF NOT EXISTS surcharge_amount DECIMAL(15,2) DEFAULT 0`);
  await db.execute(sql`ALTER TABLE store_issue_receipt_items ADD COLUMN IF NOT EXISTS line_total DECIMAL(15,2) DEFAULT 0`);
  await db.execute(sql`ALTER TABLE store_issue_receipts ADD COLUMN IF NOT EXISTS recipient_id UUID`);
  await db.execute(sql`ALTER TABLE store_issue_receipts ADD COLUMN IF NOT EXISTS invoice_id UUID REFERENCES invoices(id) ON DELETE SET NULL`);
  await db.execute(sql`ALTER TABLE store_issue_receipts ADD COLUMN IF NOT EXISTS payment_method VARCHAR(20) DEFAULT 'cash'`);
  await db.execute(sql`ALTER TABLE store_issue_receipts ADD COLUMN IF NOT EXISTS payment_due_date DATE`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS student_star_transactions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      student_id UUID NOT NULL,
      delta INTEGER NOT NULL,
      reason TEXT,
      receipt_id UUID,
      receipt_code VARCHAR(50),
      created_at TIMESTAMP DEFAULT NOW() NOT NULL
    )
  `);
  console.log("[Store] Issue receipt tables ensured");
}

const issueItemSchema = z.object({
  productId: z.string().uuid().optional().nullable(),
  productCode: z.string().min(1),
  productName: z.string().min(1),
  quantity: z.number().int().min(1).default(1),
  unitId: z.string().uuid().optional().nullable(),
  unitName: z.string().optional().nullable(),
  salePrice: z.number().min(0).default(0),
  costPrice: z.number().min(0).optional().nullable(),
  stockBefore: z.number().int().min(0).default(0),
  promotionAmount: z.number().min(0).default(0),
  surchargeAmount: z.number().min(0).default(0),
  vatRate: z.number().int().refine(isTaxableInvoiceVatRate, "Tỷ lệ VAT không hợp lệ").default(0),
  lineTotal: z.number().min(0).default(0),
  priceType: z.enum(["money", "star"]).default("money"),
  starPrice: z.number().int().min(0).default(0),
  totalStars: z.number().int().min(0).default(0),
  promotionKeys: z.array(z.string()).default([]),
  surchargeKeys: z.array(z.string()).default([]),
  manualPromotionRows: z.array(z.object({
    id: z.string(),
    optionKey: z.string().optional(),
    name: z.string().trim().max(120).default(""),
    valueType: z.enum(["amount", "percent"]),
    value: z.number().min(0),
  })).default([]),
  manualSurchargeRows: z.array(z.object({
    id: z.string(),
    optionKey: z.string().optional(),
    name: z.string().trim().max(120).default(""),
    valueType: z.enum(["amount", "percent"]),
    value: z.number().min(0),
    optionVatRate: z.number().int().refine(isTaxableInvoiceVatRate).default(0),
    vatRate: z.number().int().refine(isTaxableInvoiceVatRate).default(0),
  })).default([]),
});

const issueCreateSchema = z.object({
  code: z.string().min(1, "Mã phiếu không được để trống"),
  name: z.string().min(1, "Tên phiếu không được để trống"),
  locationId: z.string({ required_error: "Vui lòng chọn cơ sở" }).uuid("Vui lòng chọn cơ sở"),
  warehouseId: z.string().uuid().optional().nullable(),
  date: z.string().min(1, "Ngày xuất không được để trống"),
  recipientName: z.string().optional().nullable(),
  recipientId: z.string().uuid().optional().nullable(),
  note: z.string().optional().nullable(),
  discount: z.number().min(0).default(0),
  discountType: z.enum(["VND", "%"]).default("VND"),
  surcharge: z.number().min(0).default(0),
  surchargeType: z.enum(["VND", "%"]).default("VND"),
  promotionKeys: z.array(z.string()).default([]),
  invoicePromotionName: z.string().trim().max(500).nullable().optional(),
  surchargeKeys: z.array(z.string()).default([]),
  manualPromotionRows: z.array(z.object({
    id: z.string(),
    optionKey: z.string().optional(),
    name: z.string().trim().max(120).default(""),
    valueType: z.enum(["amount", "percent"]),
    value: z.number().min(0),
  })).default([]),
  manualSurchargeRows: z.array(z.object({
    id: z.string(),
    optionKey: z.string().optional(),
    name: z.string().trim().max(120).default(""),
    valueType: z.enum(["amount", "percent"]),
    value: z.number().min(0),
    optionVatRate: z.number().int().refine(isTaxableInvoiceVatRate).default(0),
    vatRate: z.number().int().refine(isTaxableInvoiceVatRate).default(0),
  })).default([]),
  surchargeInvoiceLines: z.array(z.object({
    name: z.string().min(1),
    amount: z.number().min(0),
    vatRate: z.number().int().refine(isTaxableInvoiceVatRate),
  })).default([]),
  hasInvoice: z.boolean().default(false),
  invoiceNote: z.string().optional().nullable(),
  paidAmount: z.number().min(0).default(0),
  paymentMethod: z.enum(["cash", "transfer"]).default("cash"),
  paymentDueDate: z.string().optional().nullable(),
  status: z.enum(["draft", "completed"]).default("completed"),
  totalAmount: z.number().min(0).default(0),
  sessionId: z.string().optional().nullable(),
  items: z.array(issueItemSchema).default([]),
});

async function validateIssueWarehouseLocation(locationId: string, warehouseId?: string | null): Promise<string | null> {
  if (!warehouseId) return null;
  const result = await db.execute(sql`
    SELECT location_id FROM store_warehouses WHERE id = ${warehouseId} LIMIT 1
  `);
  const warehouse = result.rows[0] as { location_id: string | null } | undefined;
  if (!warehouse) return "Không tìm thấy kho đã chọn";
  if (warehouse.location_id !== locationId) return "Cơ sở của phiếu phải trùng với cơ sở được gán cho kho";
  return null;
}

async function getStudentStarBalance(studentId: string): Promise<{ earned: number; spent: number; available: number }> {
  const earnedRow = await db.execute(sql`
    SELECT COALESCE(SUM((rating_val)::numeric), 0)::int AS total_earned
    FROM student_sessions ss,
         jsonb_each(ss.review_data) AS teacher_entry(teacher_key, teacher_data),
         jsonb_each(teacher_data->'criteriaRatings') AS rating_entry(criteria_key, rating_val)
    WHERE ss.student_id = ${studentId}
      AND ss.review_data IS NOT NULL
      AND jsonb_typeof(ss.review_data) = 'object'
      AND (rating_val)::text ~ '^[0-9]+(\.[0-9]+)?$'
  `);
  const earned = Number((earnedRow.rows[0] as any)?.total_earned ?? 0);

  const spentRow = await db.execute(sql`
    SELECT COALESCE(SUM(ABS(delta)), 0)::int AS total_spent
    FROM student_star_transactions
    WHERE student_id = ${studentId} AND delta < 0
  `);
  const spent = Number((spentRow.rows[0] as any)?.total_spent ?? 0);
  return { earned, spent, available: Math.max(0, earned - spent) };
}

async function deductStudentStars(studentId: string, stars: number, receiptId: string, receiptCode: string) {
  await db.execute(sql`
    INSERT INTO student_star_transactions (student_id, delta, reason, receipt_id, receipt_code)
    VALUES (${studentId}, ${-stars}, ${'Xuất kho ' + receiptCode}, ${receiptId}, ${receiptCode})
  `);
}

async function refundStudentStars(studentId: string, stars: number, receiptId: string, receiptCode: string) {
  await db.execute(sql`
    INSERT INTO student_star_transactions (student_id, delta, reason, receipt_id, receipt_code)
    VALUES (${studentId}, ${stars}, ${'Hoàn sao hủy phiếu ' + receiptCode}, ${receiptId}, ${receiptCode})
  `);
}

async function validateAndDecreaseInventory(
  warehouseId: string,
  items: { productId?: string | null; quantity: number; productName: string }[],
  sessionId?: string | null,
  receiptId?: string | null,
): Promise<string[]> {
  const errors: string[] = [];
  const sid = sessionId && sessionId.trim() ? sessionId.trim() : "__none__";
  const aggregated = new Map<string, { productName: string; quantity: number }>();
  for (const item of items) {
    if (!item.productId) continue;
    const existing = aggregated.get(item.productId);
    aggregated.set(item.productId, {
      productName: existing?.productName ?? item.productName,
      quantity: (existing?.quantity ?? 0) + item.quantity,
    });
  }
  for (const [productId, item] of aggregated) {
    const available = await getAvailableStock({
      productId,
      warehouseId,
      sessionId: sid,
      receiptId,
    });
    if (available < item.quantity) {
      errors.push(`• ${item.productName}: khả dụng ${available}, yêu cầu xuất ${item.quantity}`);
    }
  }
  return errors;
}

async function decreaseInventory(
  warehouseId: string,
  items: { productId?: string | null; quantity: number }[],
) {
  for (const item of items) {
    if (!item.productId) continue;
    await db.execute(sql`
      INSERT INTO store_inventory (product_id, warehouse_id, quantity, updated_at)
      VALUES (${item.productId}, ${warehouseId}, 0, NOW())
      ON CONFLICT (product_id, warehouse_id)
      DO UPDATE SET quantity = GREATEST(0, store_inventory.quantity - ${item.quantity}), updated_at = NOW()
    `);
  }
}

async function increaseInventory(
  warehouseId: string,
  items: { productId?: string | null; quantity: number }[],
) {
  for (const item of items) {
    if (!item.productId) continue;
    await db.execute(sql`
      INSERT INTO store_inventory (product_id, warehouse_id, quantity, updated_at)
      VALUES (${item.productId}, ${warehouseId}, ${item.quantity}, NOW())
      ON CONFLICT (product_id, warehouse_id)
      DO UPDATE SET quantity = store_inventory.quantity + ${item.quantity}, updated_at = NOW()
    `);
  }
}

async function createIssueInvoice(params: {
  receiptId: string;
  receiptCode: string;
  receiptDate: string;
  recipientName: string | null | undefined;
  recipientId: string | null | undefined;
  locationId: string | null | undefined;
  invoiceNote: string | null | undefined;
  discount: number;
  discountType: "VND" | "%";
  surcharge: number;
  surchargeType: "VND" | "%";
  invoicePromotionKeys: string[];
  invoicePromotionName?: string | null;
  invoiceSurchargeKeys: string[];
  surchargeInvoiceLines: { name: string; amount: number; vatRate: number }[];
  paidAmount: number;
  paymentMethod: "cash" | "transfer";
  paymentDueDate: string | null | undefined;
  items: {
    quantity: number;
    productName: string;
    salePrice: number;
    promotionKeys: string[];
    manualPromotionRows: { id: string; optionKey?: string; name?: string; valueType: "amount" | "percent"; value: number }[];
    surchargeKeys: string[];
    promotionAmount: number;
    surchargeAmount: number;
    vatRate: number;
    lineTotal: number;
  }[];
  createdBy: string | null | undefined;
  createdByName: string | null | undefined;
}): Promise<{
  id: string;
  code: string | null;
  grandTotal: string | number | null;
  description: string | null;
  status: string | null;
}> {
  const subjectName = params.recipientName?.trim() || "Người nhận hàng";
  const num = parseInt(params.receiptCode.replace("PXK-", "")) || 0;
  const numStr = num ? String(num).padStart(2, "0") : "01";
  const itemListStr = params.items
    .map(i => `${i.productName} SL:${i.quantity}`)
    .join("; ");
  const autoDescription = `Hoá đơn Phiếu xuất kho số ${numStr} ngày ${formatInvoiceDate(params.receiptDate)} bao gồm: ${itemListStr}`;
  const description = params.invoiceNote?.trim()
    ? params.invoiceNote.trim()
    : autoDescription;

  const subtotal = params.items.reduce((s, i) => s + i.quantity * i.salePrice, 0);
  const itemAmounts = params.items.map(item => {
    const beforeVat = Math.max(0, item.quantity * item.salePrice - item.promotionAmount + item.surchargeAmount);
    const vatRate = Number(item.vatRate ?? 0);
    if (!isTaxableInvoiceVatRate(vatRate)) throw new Error("Tỷ lệ VAT không hợp lệ.");
    return { beforeVat, vatRate, vatAmount: calculateInvoiceVatAmount(beforeVat, vatRate) };
  });
  const lineSubtotal = itemAmounts.reduce((sum, item) => sum + item.beforeVat, 0);
  const itemVatTotal = itemAmounts.reduce((sum, item) => sum + item.vatAmount, 0);
  const itemPromotionAmt = params.items.reduce((s, i) => s + (i.promotionAmount || 0), 0);
  const itemSurchargeAmt = params.items.reduce((s, i) => s + (i.surchargeAmount || 0), 0);
  const discountAmt = params.discountType === "VND" ? params.discount : lineSubtotal * params.discount / 100;
  const invoicePromotionVatItems = itemAmounts.map(item => ({
    category: "Kho",
    vatRate: item.vatRate,
    subtotal: item.beforeVat,
  }));
  const invoicePromotionVatRate = getUniformInvoicePromotionVatRate(invoicePromotionVatItems);
  if (params.invoicePromotionName && discountAmt > 0 && invoicePromotionVatRate === null) {
    throw new Error("VAT hàng hóa không đồng nhất. Hãy áp dụng khuyến mãi ở từng dòng.");
  }
  const invoicePromotionVatAmount = params.invoicePromotionName
    ? calculateInvoicePromotionVat(discountAmt, invoicePromotionVatItems)
    : 0;
  const totalVat = Math.max(0, itemVatTotal - invoicePromotionVatAmount);
  const surchargeAmt = params.surchargeType === "VND" ? params.surcharge : lineSubtotal * params.surcharge / 100;
  const surchargeInvoiceLines = params.surchargeInvoiceLines.length > 0
    ? params.surchargeInvoiceLines
    : surchargeAmt > 0 ? [{ name: "Phụ thu xuất kho", amount: surchargeAmt, vatRate: 0 }] : [];
  const surchargeLinesTotal = surchargeInvoiceLines.reduce((sum, line) => sum + line.amount, 0);
  if (surchargeInvoiceLines.length > 0 && Math.abs(surchargeLinesTotal - surchargeAmt) > 0.01) {
    throw new Error("Tổng các dòng phụ thu không khớp với tổng phụ thu phiếu xuất kho.");
  }
  const surchargeVatAmount = surchargeInvoiceLines.reduce(
    (sum, line) => sum + calculateInvoiceVatAmount(line.amount, line.vatRate),
    0,
  );
  const grandTotal = Math.max(0, lineSubtotal - discountAmt + surchargeAmt + totalVat + surchargeVatAmount);
  const totalPromotion = itemPromotionAmt + discountAmt;
  const totalSurcharge = itemSurchargeAmt + surchargeAmt;

  const paid = Math.min(params.paidAmount, grandTotal);
  const remaining = Math.max(0, grandTotal - paid);
  const invStatus = (grandTotal === 0 && lineSubtotal > 0) || (grandTotal > 0 && paid >= grandTotal)
    ? "paid"
    : paid > 0
      ? "partial"
      : "unpaid";
  const paymentAt = invStatus === "paid" ? new Date() : null;
  const today = getBusinessDateString();
  const dueDate = params.paymentDueDate?.trim() || today;

  const paymentSchedule = paid > 0 && remaining > 0
    ? [
        {
          label: "ĐỢT 1",
          amount: String(paid),
          dueDate: today,
          status: "paid",
          paidAt: paymentAt,
          paidBy: params.createdBy ?? null,
          paymentMethod: params.paymentMethod,
        },
        {
          label: "ĐỢT 2",
          amount: String(remaining),
          dueDate,
          status: "unpaid",
          paymentMethod: params.paymentMethod,
        },
      ]
    : [];
  const hasPaymentSchedule = paymentSchedule.length > 0;
  const inv = await storage.createInvoice({
    type: "Thu",
    locationId: params.locationId ?? null,
    studentId: params.recipientId ?? null,
    subjectName,
    category: "Kho",
    account: "111",
    counterAccount: "511",
    description,
    totalAmount: String(subtotal),
    totalPromotion: String(totalPromotion),
    totalSurcharge: String(totalSurcharge),
    invoicePromotionKeys: params.invoicePromotionKeys ?? [],
    invoicePromotionName: params.invoicePromotionName?.trim() || null,
    invoiceSurchargeKeys: [],
    invoicePromotionAmount: String(discountAmt),
    invoiceSurchargeAmount: "0",
    grandTotal: String(grandTotal),
    deduction: "0",
    paidAmount: String(paid),
    remainingAmount: String(remaining),
    dueDate,
    paymentMethod: hasPaymentSchedule ? null : params.paymentMethod,
    status: invStatus,
    paidAt: paymentAt,
    paidBy: paymentAt ? params.createdBy ?? null : null,
    createdBy: params.createdBy ?? null,
    updatedBy: params.createdBy ?? null,
    storeIssueReceiptId: params.receiptId,
    items: [
      ...params.items.map((item, index) => ({
        packageName: item.productName,
        packageType: "Kho",
        unitPrice: String(item.salePrice),
        quantity: item.quantity,
        promotionKeys: item.promotionKeys ?? [],
        manualPromotionRows: item.manualPromotionRows ?? [],
        surchargeKeys: item.surchargeKeys ?? [],
        promotionAmount: String(item.promotionAmount || 0),
        surchargeAmount: String(item.surchargeAmount || 0),
        subtotal: String(itemAmounts[index].beforeVat),
        vatRate: itemAmounts[index].vatRate,
        category: "Kho",
      })),
      ...surchargeInvoiceLines.map(line => ({
        packageName: line.name,
        packageType: null,
        unitPrice: String(line.amount),
        quantity: 1,
        promotionKeys: [],
        surchargeKeys: [],
        promotionAmount: "0",
        surchargeAmount: "0",
        subtotal: String(line.amount),
        vatRate: line.vatRate,
        category: "Phụ thu",
      })),
    ],
    paymentSchedule,
  });
  await db.execute(sql`
    UPDATE store_issue_receipts SET invoice_id = ${inv.id} WHERE id = ${params.receiptId}
  `);
  if (invStatus === "paid" && !hasPaymentSchedule) {
    const settleCode = await getNextLocationCode(params.locationId, "KT");
    await db.update(invoices).set({ settleCode }).where(eq(invoices.id, inv.id));
    inv.settleCode = settleCode;
  }

  return {
    id: inv.id,
    code: inv.code ?? null,
    grandTotal: inv.grandTotal ?? String(grandTotal),
    description: inv.description ?? description,
    status: inv.status ?? invStatus,
  };
}

async function notifyIssueInvoiceCreated(
  invoice: {
    id: string;
    code: string | null;
    grandTotal: string | number | null;
    description: string | null;
    status: string | null;
  },
  recipientId: string | null | undefined,
  recipientName: string | null | undefined,
  creatorUserId: string | null | undefined,
): Promise<void> {
  try {
    // Student recipients use studentId. Staff recipients are represented by
    // "[CODE] Name" in subjectName, so resolve their user separately and use
    // the staff-only notification policy from the shared helper.
    const recipientUserIds = await resolveInvoiceRecipientUserIds({
      studentId: recipientId ?? null,
      subjectName: recipientName ?? null,
    });
    const extraRecipientUserId = recipientId ? null : (recipientUserIds[0] ?? null);

    await sendInvoiceCreatedNotification(
      invoice.code,
      invoice.grandTotal,
      recipientId ?? null,
      creatorUserId,
      invoice.id,
      extraRecipientUserId,
      invoice.description,
      invoice.status,
    );
  } catch (err) {
    // The stock issue and invoice are already committed; notification failure
    // must not turn a successful export into a false error response.
    console.error("[InvoiceNotify] STORE issue invoice creation error:", invoice.code, err);
  }
}

export async function createIssueReceiptsForInvoice(params: {
  invoiceId: string;
  invoiceCode: string;
  locationId: string | null | undefined;
  userId: string | null | undefined;
  userName: string | null | undefined;
  recipientName?: string | null;
  items: Array<{
    storeProductId: string;
    storeProductCode: string;
    productName: string;
    warehouseId: string;
    quantity: number;
    salePrice: number;
    unitId?: string | null;
    unitName?: string | null;
  }>;
}): Promise<string[]> {
  const byWarehouse = new Map<string, typeof params.items>();
  for (const item of params.items) {
    if (!byWarehouse.has(item.warehouseId)) byWarehouse.set(item.warehouseId, []);
    byWarehouse.get(item.warehouseId)!.push(item);
  }

  const receiptIds: string[] = [];

  for (const [warehouseId, warehouseItems] of byWarehouse) {
    const warehouseResult = await db.execute(sql`
      SELECT location_id FROM store_warehouses WHERE id = ${warehouseId} LIMIT 1
    `);
    const warehouseLocationId = (warehouseResult.rows[0] as { location_id: string | null } | undefined)?.location_id;
    if (!warehouseLocationId) {
      throw new Error(`Không thể tạo phiếu xuất: kho ${warehouseId} chưa được gán cơ sở.`);
    }
    const errors = await validateAndDecreaseInventory(
      warehouseId,
      warehouseItems.map(i => ({ productId: i.storeProductId, quantity: i.quantity, productName: i.productName })),
    );
    if (errors.length > 0) {
      throw new Error("Không đủ tồn kho:\n" + errors.join("\n"));
    }

    const nextCodeRow = await db.execute(sql`
      SELECT MAX(CAST(SUBSTRING(code FROM 5) AS INTEGER)) AS max_num
      FROM store_issue_receipts WHERE code ~ '^PXK-[0-9]+$'
    `);
    const maxNum = (nextCodeRow.rows[0] as any)?.max_num ?? 0;
    const code = `PXK-${String((parseInt(String(maxNum)) || 0) + 1).padStart(2, "0")}`;

    const totalAmount = warehouseItems.reduce((s, i) => s + i.quantity * i.salePrice, 0);

    const receiptResult = await db.execute(sql`
      INSERT INTO store_issue_receipts (
        code, name, location_id, warehouse_id, date,
        invoice_id, status, total_amount, created_by, created_by_name,
        recipient_name, has_invoice
      ) VALUES (
        ${code},
        ${"Xuất kho " + params.invoiceCode},
        ${warehouseLocationId},
        ${warehouseId},
        CURRENT_DATE,
        ${params.invoiceId},
        'completed',
        ${totalAmount},
        ${params.userId ?? null},
        ${params.userName ?? null},
        ${params.recipientName ?? null},
        true
      )
      RETURNING id
    `);
    const receiptId = (receiptResult.rows[0] as any).id as string;

    for (const item of warehouseItems) {
      const stockRow = await db.execute(sql`
        SELECT COALESCE(SUM(quantity_delta), 0)::int AS stock
        FROM store_stock_transactions
        WHERE product_id = ${item.storeProductId} AND warehouse_id = ${warehouseId}
      `);
      const stockBefore = Number((stockRow.rows[0] as any)?.stock ?? 0);

      await db.execute(sql`
        INSERT INTO store_issue_receipt_items (
          receipt_id, product_id, product_code, product_name,
          quantity, unit_id, unit_name, sale_price, stock_before
        ) VALUES (
          ${receiptId}, ${item.storeProductId}, ${item.storeProductCode},
          ${item.productName}, ${item.quantity},
          ${item.unitId ?? null}, ${item.unitName ?? null},
          ${item.salePrice}, ${stockBefore}
        )
      `);

      await logStockTransaction({
        productId: item.storeProductId,
        warehouseId,
        receiptId,
        receiptCode: code,
        type: "export",
        quantityDelta: -item.quantity,
        status: "completed",
        description: `Xuất kho phiếu thu ${params.invoiceCode}`,
        createdBy: params.userId ?? null,
        createdByName: params.userName ?? null,
      });
    }

    receiptIds.push(receiptId);
  }

  return receiptIds;
}

export async function cancelIssueReceiptForInvoice(receiptId: string, userId: string | null | undefined, userName: string | null | undefined): Promise<void> {
  const existingRow = await db.execute(sql`SELECT * FROM store_issue_receipts WHERE id = ${receiptId}`);
  const existing = existingRow.rows[0] as any;
  if (!existing || existing.status === "cancelled") return;

  const itemsRow = await db.execute(sql`SELECT * FROM store_issue_receipt_items WHERE receipt_id = ${receiptId}`);
  const items = itemsRow.rows as any[];

  if (existing.warehouse_id && items.length > 0) {
    await increaseInventory(
      existing.warehouse_id,
      items.map(i => ({ productId: i.product_id, quantity: i.quantity })),
    );
    for (const item of items) {
      if (!item.product_id) continue;
      await logStockTransaction({
        productId: item.product_id,
        warehouseId: existing.warehouse_id,
        receiptId,
        receiptCode: existing.code || receiptId,
        type: "cancel_export",
        quantityDelta: item.quantity,
        status: "cancelled",
        description: `Hủy phiếu ${existing.code || receiptId} khi xóa phiếu thu`,
        createdBy: userId ?? null,
        createdByName: userName ?? null,
      });
    }
  }

  await db.execute(sql`
    UPDATE store_issue_receipts
    SET status = 'cancelled', has_invoice = FALSE, updated_at = NOW()
    WHERE id = ${receiptId}
  `);
}

export async function registerStoreIssueReceiptRoutes(app: Express) {
  await ensureIssueReceiptTables();

  // ── STAR BALANCE ───────────────────────────────────────────────────────────
  app.get("/api/students/:id/star-balance", async (req, res) => {
    if (!req.user) return res.status(401).json({ message: "Unauthorized" });
    try {
      const balance = await getStudentStarBalance(req.params.id);
      res.json(balance);
    } catch (err) {
      res.status(500).json({ message: (err as any).message });
    }
  });

  // ── NEXT CODE ──────────────────────────────────────────────────────────────
  app.get("/api/store/issue-receipts/next-code", async (req, res) => {
    try {
      const result = await db.execute(sql`
        SELECT MAX(CAST(SUBSTRING(code FROM 5) AS INTEGER)) as max_num
        FROM store_issue_receipts
        WHERE code ~ '^PXK-[0-9]+$'
      `);
      const maxNum = (result.rows[0] as any)?.max_num ?? 0;
      const nextNum = (parseInt(String(maxNum)) || 0) + 1;
      const nextCode = `PXK-${String(nextNum).padStart(2, "0")}`;
      res.json({ code: nextCode, num: nextNum });
    } catch (err) {
      console.error("[IssueReceipt] next-code error:", err);
      res.json({ code: "PXK-01", num: 1 });
    }
  });

  // ── LIST ───────────────────────────────────────────────────────────────────
  app.get("/api/store/issue-receipts", async (req, res) => {
    if (!req.user) return res.status(401).json({ message: "Unauthorized" });
    const { allowedLocationIds, isSuperAdmin } = req;
    try {
      const query = req.query as Record<string, string | undefined>;
      const hasPagination = query.limit !== undefined || query.offset !== undefined || query.exportAll === "true";
      const filters = [sql`TRUE`];
      if (!isSuperAdmin && allowedLocationIds?.length) {
        filters.push(sql`r.location_id IN (${sql.join(allowedLocationIds.map((id: string) => sql`${id}::uuid`), sql`, `)})`);
      }
      if (query.search?.trim()) {
        const pattern = `%${query.search.trim()}%`;
        filters.push(sql`(
          r.code ILIKE ${pattern} OR r.name ILIKE ${pattern}
          OR COALESCE(r.recipient_name, '') ILIKE ${pattern}
          OR COALESCE(w.name, '') ILIKE ${pattern}
          OR COALESCE(l.name, '') ILIKE ${pattern}
          OR COALESCE(r.created_by_name, '') ILIKE ${pattern}
        )`);
      }
      if (query.dateFrom) filters.push(sql`r.created_at >= ${query.dateFrom}::timestamptz`);
      if (query.dateTo) filters.push(sql`r.created_at <= ${query.dateTo}::timestamptz`);
      if (query.locationId && query.locationId !== "all") filters.push(sql`r.location_id = ${query.locationId}::uuid`);
      if (query.warehouseId && query.warehouseId !== "all") filters.push(sql`r.warehouse_id = ${query.warehouseId}::uuid`);
      if (query.status && query.status !== "all") filters.push(sql`r.status = ${query.status}`);

      const parseList = (value?: string) => {
        try {
          const parsed = JSON.parse(value || "[]");
          return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string" && item.length > 0) : [];
        } catch {
          return [];
        }
      };
      const productCodes = parseList(query.productCodes);
      const productNames = parseList(query.productNames);
      if (productCodes.length) filters.push(sql`
        EXISTS (
          SELECT 1 FROM store_issue_receipt_items filter_item
          WHERE filter_item.receipt_id = r.id
            AND filter_item.product_code::text IN (${sql.join(productCodes.map(code => sql`${code}`), sql`, `)})
        )
      `);
      if (productNames.length) filters.push(sql`
        EXISTS (
          SELECT 1 FROM store_issue_receipt_items filter_item
          WHERE filter_item.receipt_id = r.id
            AND filter_item.product_name::text IN (${sql.join(productNames.map(name => sql`${name}`), sql`, `)})
        )
      `);

      const filteredReceipts = sql`
        SELECT
          r.id, r.code, r.name, r.date, r.status,
          r.has_invoice, r.total_amount, r.note,
          r.discount, r.discount_type, r.surcharge, r.surcharge_type,
          r.recipient_name, r.paid_amount,
          r.created_by, r.created_by_name, r.created_at,
          r.location_id, r.warehouse_id,
          l.name AS location_name,
          w.name AS warehouse_name
        FROM store_issue_receipts r
        LEFT JOIN locations l ON l.id = r.location_id
        LEFT JOIN store_warehouses w ON w.id = r.warehouse_id
        WHERE ${sql.join(filters, sql` AND `)}
      `;
      if (!hasPagination) {
        const rows = await db.execute(sql`
          SELECT filtered.*,
            COALESCE(items.item_count, 0)::int AS item_count,
            COALESCE(items.total_quantity, 0)::int AS total_quantity,
            COALESCE(items.product_codes, ARRAY[]::text[]) AS product_codes,
            COALESCE(items.product_names, ARRAY[]::text[]) AS product_names
          FROM (${filteredReceipts}) filtered
          LEFT JOIN LATERAL (
            SELECT COUNT(*)::int AS item_count,
              COALESCE(SUM(i.quantity), 0)::int AS total_quantity,
              COALESCE(ARRAY_AGG(DISTINCT i.product_code::text) FILTER (WHERE i.product_code IS NOT NULL), ARRAY[]::text[]) AS product_codes,
              COALESCE(ARRAY_AGG(DISTINCT i.product_name::text) FILTER (WHERE i.product_name IS NOT NULL), ARRAY[]::text[]) AS product_names
            FROM store_issue_receipt_items i
            WHERE i.receipt_id = filtered.id
          ) items ON TRUE
          ORDER BY filtered.created_at DESC, filtered.id DESC
        `);
        return res.json(rows.rows);
      }

      const exportAll = query.exportAll === "true";
      const limit = Math.min(500, Math.max(1, Number.parseInt(query.limit || "20", 10) || 20));
      const offset = Math.max(0, Number.parseInt(query.offset || "0", 10) || 0);
      const pageLimit = exportAll ? sql`` : sql`LIMIT ${limit} OFFSET ${offset}`;
      const [rows, aggregate] = await Promise.all([
        db.execute(sql`
          WITH matching AS (${filteredReceipts}),
          page_receipts AS (
            SELECT * FROM matching
            ORDER BY created_at DESC, id DESC
            ${pageLimit}
          )
          SELECT page_receipts.*,
            COALESCE(items.item_count, 0)::int AS item_count,
            COALESCE(items.total_quantity, 0)::int AS total_quantity,
            COALESCE(items.product_codes, ARRAY[]::text[]) AS product_codes,
            COALESCE(items.product_names, ARRAY[]::text[]) AS product_names
          FROM page_receipts
          LEFT JOIN LATERAL (
            SELECT COUNT(*)::int AS item_count,
              COALESCE(SUM(i.quantity), 0)::int AS total_quantity,
              COALESCE(ARRAY_AGG(DISTINCT i.product_code::text) FILTER (WHERE i.product_code IS NOT NULL), ARRAY[]::text[]) AS product_codes,
              COALESCE(ARRAY_AGG(DISTINCT i.product_name::text) FILTER (WHERE i.product_name IS NOT NULL), ARRAY[]::text[]) AS product_names
            FROM store_issue_receipt_items i
            WHERE i.receipt_id = page_receipts.id
          ) items ON TRUE
          ORDER BY page_receipts.created_at DESC, page_receipts.id DESC
        `),
        db.execute(sql`
          WITH matching AS (${filteredReceipts}),
          receipt_totals AS (
            SELECT COUNT(*)::int AS total,
              COALESCE(SUM(total_amount) FILTER (WHERE status = 'completed'), 0)::numeric AS total_amount
            FROM matching
          ),
          item_totals AS (
            SELECT COUNT(i.id) FILTER (WHERE m.status = 'completed')::int AS item_count,
              COALESCE(SUM(i.quantity) FILTER (WHERE m.status = 'completed'), 0)::int AS total_quantity
            FROM matching m
            LEFT JOIN store_issue_receipt_items i ON i.receipt_id = m.id
          )
          SELECT
            receipt_totals.total, receipt_totals.total_amount,
            item_totals.item_count, item_totals.total_quantity
          FROM receipt_totals CROSS JOIN item_totals
        `),
      ]);
      return res.json({ rows: rows.rows, ...(aggregate.rows[0] || {}) });
    } catch (err) {
      console.error("[IssueReceipt] GET list error:", err);
      res.status(500).json({ message: "Lỗi khi lấy danh sách phiếu xuất kho" });
    }
  });

  app.get("/api/store/issue-receipts/filter-options", async (req, res) => {
    if (!req.user) return res.status(401).json({ message: "Unauthorized" });
    const { allowedLocationIds, isSuperAdmin } = req;
    const locationFilter = !isSuperAdmin && allowedLocationIds?.length
      ? sql`AND r.location_id IN (${sql.join(allowedLocationIds.map((id: string) => sql`${id}::uuid`), sql`, `)})`
      : sql``;
    try {
      const [locations, warehouses, products] = await Promise.all([
        db.execute(sql`SELECT DISTINCT r.location_id AS id, l.name FROM store_issue_receipts r JOIN locations l ON l.id = r.location_id WHERE TRUE ${locationFilter} ORDER BY l.name`),
        db.execute(sql`SELECT DISTINCT r.warehouse_id AS id, w.name FROM store_issue_receipts r JOIN store_warehouses w ON w.id = r.warehouse_id WHERE TRUE ${locationFilter} ORDER BY w.name`),
        db.execute(sql`
          SELECT DISTINCT i.product_code::text AS code, i.product_name::text AS name
          FROM store_issue_receipt_items i JOIN store_issue_receipts r ON r.id = i.receipt_id
          WHERE TRUE ${locationFilter}
          ORDER BY code, name
        `),
      ]);
      res.json({ locations: locations.rows, warehouses: warehouses.rows, products: products.rows });
    } catch (err) {
      console.error("[IssueReceipt] filter options error:", err);
      res.status(500).json({ message: "Lỗi khi lấy bộ lọc phiếu xuất kho" });
    }
  });

  // ── HISTORY ────────────────────────────────────────────────────────────────
  app.get("/api/store/issue-receipts/history", async (req, res) => {
    if (!req.user) return res.status(401).json({ message: "Unauthorized" });
    const { allowedLocationIds, isSuperAdmin } = req;
    const { dateFrom, dateTo, locationId, limit = "100", offset = "0" } = req.query as Record<string, string>;

    const locFilter = (() => {
      if (locationId && locationId !== "__all__") return `AND r.location_id = '${locationId}'`;
      if (!isSuperAdmin && allowedLocationIds?.length) {
        return `AND (r.location_id IS NULL OR r.location_id = ANY(ARRAY[${allowedLocationIds.map((id: string) => `'${id}'`).join(",")}]::uuid[]))`;
      }
      return "";
    })();
    const userLocFilter = ""; // merged into locFilter above
    const auditLocFilter = (() => {
      if (locationId && locationId !== "__all__") return `AND ral.location_id = '${locationId}'::uuid`;
      if (!isSuperAdmin && allowedLocationIds?.length) {
        return `AND (ral.location_id IS NULL OR ral.location_id = ANY(ARRAY[${allowedLocationIds.map((id: string) => `'${id}'`).join(",")}]::uuid[]))`;
      }
      return "";
    })();
    const dateFilter = (() => {
      const parts: string[] = [];
      if (dateFrom) parts.push(`base.ev_time >= '${dateFrom}'::date`);
      if (dateTo)   parts.push(`base.ev_time <  ('${dateTo}'::date + INTERVAL '1 day')`);
      return parts.length ? "AND " + parts.join(" AND ") : "";
    })();

    try {
      const baseUnion = `
          -- created
          SELECT
            'created'::text                           AS ev_type,
            r.created_at                              AS ev_time,
            r.id::text                                AS receipt_id,
            r.code                                    AS receipt_code,
            r.name                                    AS receipt_name,
            r.status,
            r.total_amount::text                      AS total_amount,
            r.note,
            w.name                                    AS warehouse_name,
            r.recipient_name                          AS supplier_name,
            l.name                                    AS location_name,
            r.created_by_name,
            NULL::text                                AS old_content_json,
            NULL::text                                AS new_content_json
          FROM store_issue_receipts r
          LEFT JOIN store_warehouses w ON w.id = r.warehouse_id
          LEFT JOIN locations l ON l.id = r.location_id
          WHERE 1=1 ${locFilter}

          UNION ALL

          -- completed (phiếu đã xuất kho)
          SELECT
            'completed'::text,
            r.updated_at,
            r.id::text, r.code, r.name, r.status,
            r.total_amount::text, r.note,
            w.name, r.recipient_name, l.name, r.created_by_name,
            NULL::text, NULL::text
          FROM store_issue_receipts r
          LEFT JOIN store_warehouses w ON w.id = r.warehouse_id
          LEFT JOIN locations l ON l.id = r.location_id
          WHERE r.status = 'completed'
            AND r.updated_at IS DISTINCT FROM r.created_at
            ${locFilter}

          UNION ALL

          -- cancelled
          SELECT
            'cancelled'::text,
            r.updated_at,
            r.id::text, r.code, r.name, r.status,
            r.total_amount::text, r.note,
            w.name, r.recipient_name, l.name, r.created_by_name,
            NULL::text, NULL::text
          FROM store_issue_receipts r
          LEFT JOIN store_warehouses w ON w.id = r.warehouse_id
          LEFT JOIN locations l ON l.id = r.location_id
          WHERE r.status = 'cancelled'
            AND r.updated_at IS DISTINCT FROM r.created_at
            ${locFilter}

          UNION ALL

          -- edited
          SELECT
            'edited'::text,
            ral.created_at,
            ral.receipt_id,
            ral.receipt_code,
            COALESCE(r.name, ral.receipt_code)        AS receipt_name,
            COALESCE(r.status, 'unknown')             AS status,
            COALESCE(r.total_amount::text, '0')       AS total_amount,
            r.note,
            w.name                                    AS warehouse_name,
            r.recipient_name                          AS supplier_name,
            COALESCE(l.name, l2.name)                 AS location_name,
            ral.user_name                             AS created_by_name,
            ral.old_content::text                     AS old_content_json,
            ral.new_content::text                     AS new_content_json
          FROM store_issue_receipt_audit_logs ral
          LEFT JOIN store_issue_receipts r  ON r.id::text = ral.receipt_id
          LEFT JOIN store_warehouses w      ON w.id = r.warehouse_id
          LEFT JOIN locations l             ON l.id = r.location_id
          LEFT JOIN locations l2            ON l2.id = ral.location_id
          WHERE ral.action = 'edited'
            ${auditLocFilter}

          UNION ALL

          -- deleted
          SELECT
            'deleted'::text,
            ral.created_at,
            ral.receipt_id,
            ral.receipt_code,
            COALESCE(ral.old_content->>'Tên phiếu', ral.receipt_code),
            'deleted'                                 AS status,
            COALESCE(ral.old_content->>'Tổng tiền', '0'),
            ral.old_content->>'Ghi chú',
            ral.old_content->>'Kho',
            ral.old_content->>'Người nhận',
            l.name                                    AS location_name,
            ral.user_name                             AS created_by_name,
            ral.old_content::text                     AS old_content_json,
            NULL::text                                AS new_content_json
          FROM store_issue_receipt_audit_logs ral
          LEFT JOIN locations l ON l.id = ral.location_id
          WHERE ral.action = 'deleted'
            ${auditLocFilter}
      `;

      const dateWhere = dateFilter ? `WHERE ${dateFilter.replace(/^AND /, "")}` : "";

      const query = `
        SELECT * FROM (${baseUnion}) base
        ${dateWhere}
        ORDER BY ev_time DESC
        LIMIT ${parseInt(limit)} OFFSET ${parseInt(offset)}
      `;

      const countQuery = `
        SELECT COUNT(*) AS total FROM (${baseUnion}) base
        ${dateWhere}
      `;

      const [rows, countRows] = await Promise.all([
        db.execute(sql.raw(query)),
        db.execute(sql.raw(countQuery)),
      ]);

      res.json({
        events: rows.rows,
        total: parseInt(String((countRows.rows[0] as any)?.total ?? 0)),
      });
    } catch (err) {
      console.error("[IssueReceipt] history error:", err);
      res.status(500).json({ message: "Lỗi khi lấy lịch sử phiếu xuất kho" });
    }
  });

  // ── GET DETAIL ─────────────────────────────────────────────────────────────
  app.get("/api/store/issue-receipts/:id", async (req, res) => {
    if (!req.user) return res.status(401).json({ message: "Unauthorized" });
    try {
      const receiptResult = await db.execute(sql`
        SELECT r.*, l.name AS location_name, w.name AS warehouse_name
        FROM store_issue_receipts r
        LEFT JOIN locations l ON l.id = r.location_id
        LEFT JOIN store_warehouses w ON w.id = r.warehouse_id
        WHERE r.id = ${req.params.id}
      `);
      const receipt = receiptResult.rows[0];
      if (!receipt) return res.status(404).json({ message: "Không tìm thấy phiếu" });

      const items = await db.execute(sql`
        SELECT i.*, sp.code AS product_code_ref, u.name AS unit_name_ref,
          COALESCE(inv.quantity, 0) AS current_stock
        FROM store_issue_receipt_items i
        LEFT JOIN store_products sp ON sp.id = i.product_id
        LEFT JOIN store_units u ON u.id = i.unit_id
        LEFT JOIN store_inventory inv ON inv.product_id = i.product_id
          AND inv.warehouse_id = (SELECT warehouse_id FROM store_issue_receipts WHERE id = ${req.params.id})
        WHERE i.receipt_id = ${req.params.id}
        ORDER BY i.created_at
      `);

      const r = receipt as any;
      res.json({
        id: r.id,
        code: r.code,
        name: r.name,
        locationId: r.location_id,
        warehouseId: r.warehouse_id,
        date: r.date,
        recipientName: r.recipient_name,
        note: r.note,
        discount: r.discount,
        discountType: r.discount_type,
        surcharge: r.surcharge,
        surchargeType: r.surcharge_type,
        promotionKeys: r.promotion_keys ?? [],
        surchargeKeys: r.surcharge_keys ?? [],
        manualPromotionRows: r.manual_promotion_rows ?? [],
        manualSurchargeRows: r.manual_surcharge_rows ?? [],
        hasInvoice: r.has_invoice,
        invoiceNote: r.invoice_note,
        paidAmount: r.paid_amount,
        paymentMethod: r.payment_method ?? "cash",
        paymentDueDate: r.payment_due_date ? String(r.payment_due_date).slice(0, 10) : null,
        status: r.status,
        totalAmount: r.total_amount,
        createdByName: r.created_by_name,
        items: (items.rows as any[]).map(i => ({
          id: i.id,
          productId: i.product_id,
          productCode: i.product_code,
          productName: i.product_name,
          quantity: i.quantity,
          unitId: i.unit_id,
          unitName: i.unit_name || i.unit_name_ref,
          salePrice: i.sale_price,
          costPrice: i.cost_price,
          vatRate: i.vat_rate ?? 0,
          stockBefore: i.stock_before,
          promotionAmount: i.promotion_amount ?? 0,
          surchargeAmount: i.surcharge_amount ?? 0,
          lineTotal: i.line_total ?? 0,
          currentStock: i.current_stock,
          priceType: i.price_type ?? "money",
          starPrice: i.star_price ?? 0,
          totalStars: i.total_stars ?? 0,
          promotionKeys: i.promotion_keys ?? [],
          surchargeKeys: i.surcharge_keys ?? [],
          manualPromotionRows: i.manual_promotion_rows ?? [],
          manualSurchargeRows: i.manual_surcharge_rows ?? [],
        })),
      });
    } catch (err) {
      console.error("[IssueReceipt] GET detail error:", err);
      res.status(500).json({ message: "Lỗi khi lấy chi tiết phiếu" });
    }
  });

  // ── CREATE ─────────────────────────────────────────────────────────────────
  app.post("/api/store/issue-receipts", async (req, res) => {
    if (!req.user) return res.status(401).json({ message: "Unauthorized" });
    const user = req.user as any;
    try {
      const parsed = issueCreateSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: parsed.error.errors[0].message });
      const { items, sessionId, ...receiptData } = parsed.data;
      const locationError = await validateIssueWarehouseLocation(receiptData.locationId, receiptData.warehouseId);
      if (locationError) return res.status(400).json({ message: locationError });
      if (receiptData.status === "completed" && !receiptData.warehouseId) {
        return res.status(400).json({ message: "Phiếu xuất đã hoàn tất phải chọn kho" });
      }

      if (receiptData.status === "completed" && receiptData.warehouseId && items.length > 0) {
        const errors = await validateAndDecreaseInventory(receiptData.warehouseId, items, sessionId);
        if (errors.length > 0) {
          return res.status(409).json({
            message: `Tồn kho không đủ để xuất:\n${errors.join("\n")}`,
          });
        }
      }

      // Validate star balance if there are star-priced items and a recipient student
      if (receiptData.status === "completed" && receiptData.recipientId) {
        const totalStarsNeeded = items
          .filter(i => i.priceType === "star")
          .reduce((sum, i) => sum + i.quantity * (i.starPrice ?? 0), 0);
        if (totalStarsNeeded > 0) {
          const balance = await getStudentStarBalance(receiptData.recipientId);
          if (balance.available < totalStarsNeeded) {
            return res.status(409).json({
              message: `Học viên không đủ sao. Cần ${totalStarsNeeded} sao, hiện có ${balance.available} sao.`,
              starInsufficient: true,
              required: totalStarsNeeded,
              available: balance.available,
            });
          }
        }
      }

      const insertResult = await db.execute(sql`
        INSERT INTO store_issue_receipts (
          code, name, location_id, warehouse_id, date, recipient_name, recipient_id, note,
          discount, discount_type, surcharge, surcharge_type,
          promotion_keys, surcharge_keys, manual_promotion_rows, manual_surcharge_rows,
          has_invoice, invoice_note, paid_amount, payment_method, payment_due_date, status, total_amount,
          created_by, created_by_name
        ) VALUES (
          ${receiptData.code}, ${receiptData.name},
          ${receiptData.locationId ?? null}, ${receiptData.warehouseId ?? null},
          ${receiptData.date}, ${receiptData.recipientName ?? null}, ${receiptData.recipientId ?? null},
          ${receiptData.note ?? null},
          ${receiptData.discount}, ${receiptData.discountType},
          ${receiptData.surcharge}, ${receiptData.surchargeType},
          ${JSON.stringify(receiptData.promotionKeys ?? [])}::jsonb,
          ${JSON.stringify(receiptData.surchargeKeys ?? [])}::jsonb,
          ${JSON.stringify(receiptData.manualPromotionRows ?? [])}::jsonb,
          ${JSON.stringify(receiptData.manualSurchargeRows ?? [])}::jsonb,
          ${receiptData.hasInvoice}, ${receiptData.invoiceNote ?? null},
          ${receiptData.paidAmount}, ${receiptData.paymentMethod}, ${receiptData.paymentDueDate ?? null},
          ${receiptData.status}, ${receiptData.totalAmount},
          ${user.id}, ${user.fullName || user.username}
        ) RETURNING *
      `);

      const r = insertResult.rows[0] as any;

      if (items.length > 0) {
        for (const item of items) {
          await db.execute(sql`
            INSERT INTO store_issue_receipt_items (
              receipt_id, product_id, product_code, product_name,
              quantity, unit_id, unit_name, sale_price, cost_price, stock_before,
              price_type, star_price, total_stars,
              promotion_keys, surcharge_keys, manual_promotion_rows, manual_surcharge_rows,
              promotion_amount, surcharge_amount, vat_rate, line_total
            ) VALUES (
              ${r.id}, ${item.productId ?? null}, ${item.productCode}, ${item.productName},
              ${item.quantity}, ${item.unitId ?? null}, ${item.unitName ?? null},
              ${item.salePrice}, ${item.costPrice ?? null}, ${item.stockBefore},
              ${item.priceType ?? "money"}, ${item.starPrice ?? 0},
              ${item.priceType === "star" ? item.quantity * (item.starPrice ?? 0) : 0},
              ${JSON.stringify(item.promotionKeys ?? [])}::jsonb,
              ${JSON.stringify(item.surchargeKeys ?? [])}::jsonb,
              ${JSON.stringify(item.manualPromotionRows ?? [])}::jsonb,
              ${JSON.stringify(item.manualSurchargeRows ?? [])}::jsonb,
              ${item.promotionAmount ?? 0}, ${item.surchargeAmount ?? 0}, ${item.vatRate ?? 0}, ${item.lineTotal ?? 0}
            )
          `);
        }
      }

      if (receiptData.status === "completed" && receiptData.warehouseId && items.length > 0) {
        await decreaseInventory(receiptData.warehouseId, items);
        for (const item of items) {
          if (!item.productId) continue;
          await logStockTransaction({
            productId: item.productId,
            warehouseId: receiptData.warehouseId,
            receiptId: r.id,
            receiptCode: r.code,
            type: "export",
            quantityDelta: -item.quantity,
            createdBy: user.id,
            createdByName: user.fullName || user.username,
          });
        }
      }

      // Deduct stars from student if applicable
      if (receiptData.status === "completed" && receiptData.recipientId) {
        const totalStarsNeeded = items
          .filter(i => i.priceType === "star")
          .reduce((sum, i) => sum + i.quantity * (i.starPrice ?? 0), 0);
        if (totalStarsNeeded > 0) {
          await deductStudentStars(receiptData.recipientId, totalStarsNeeded, r.id, r.code);
        }
      }

      // Release session reservations after successful save
      if (sessionId) {
        try {
          await db.execute(sql`
            DELETE FROM store_inventory_reservations WHERE session_id = ${sessionId}
          `);
        } catch (_) {}
      }

      if (receiptData.hasInvoice && receiptData.status === "completed") {
        const issueInvoice = await createIssueInvoice({
          receiptId: r.id,
          receiptCode: r.code,
          receiptDate: receiptData.date,
          recipientName: receiptData.recipientName,
          recipientId: receiptData.recipientId ?? null,
          locationId: receiptData.locationId,
          invoiceNote: receiptData.invoiceNote,
          discount: receiptData.discount,
          discountType: receiptData.discountType,
          surcharge: receiptData.surcharge,
          surchargeType: receiptData.surchargeType,
          invoicePromotionKeys: receiptData.promotionKeys ?? [],
          invoicePromotionName: receiptData.invoicePromotionName ?? null,
          invoiceSurchargeKeys: receiptData.surchargeKeys ?? [],
          surchargeInvoiceLines: receiptData.surchargeInvoiceLines ?? [],
          paidAmount: receiptData.paidAmount,
          paymentMethod: receiptData.paymentMethod,
          paymentDueDate: receiptData.paymentDueDate,
          items: items.map(i => ({
            quantity: i.quantity,
            productName: i.productName,
            salePrice: i.priceType === "star" ? 0 : i.salePrice,
            promotionKeys: i.promotionKeys ?? [],
            manualPromotionRows: i.manualPromotionRows ?? [],
            surchargeKeys: i.surchargeKeys ?? [],
            promotionAmount: i.priceType === "star" ? 0 : i.promotionAmount ?? 0,
            surchargeAmount: i.priceType === "star" ? 0 : i.surchargeAmount ?? 0,
            vatRate: i.priceType === "star" ? 0 : i.vatRate ?? 0,
            lineTotal: i.priceType === "star" ? 0 : i.lineTotal ?? i.quantity * i.salePrice,
          })),
          createdBy: user.id,
          createdByName: user.fullName || user.username,
        });
        await notifyIssueInvoiceCreated(
          issueInvoice,
          receiptData.recipientId,
          receiptData.recipientName,
          user.id,
        );

        await db.execute(sql`
          UPDATE store_issue_receipts SET has_invoice = TRUE WHERE id = ${r.id}
        `);
      }

      res.status(201).json(r);
    } catch (err: any) {
      if (err?.code === "23505") return res.status(409).json({ message: "Mã phiếu đã tồn tại" });
      console.error("[IssueReceipt] POST error:", err);
      res.status(500).json({ message: "Lỗi khi tạo phiếu xuất kho" });
    }
  });

  // ── UPDATE ─────────────────────────────────────────────────────────────────
  app.patch("/api/store/issue-receipts/:id", async (req, res) => {
    if (!req.user) return res.status(401).json({ message: "Unauthorized" });
    const user = req.user as any;
    try {
      const parsed = issueCreateSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ message: parsed.error.errors[0].message });
      const { items, ...receiptData } = parsed.data;

      const existingRow = await db.execute(sql`
        SELECT * FROM store_issue_receipts WHERE id = ${req.params.id}
      `);
      const existing = existingRow.rows[0] as any;
      if (!existing) return res.status(404).json({ message: "Không tìm thấy phiếu" });

      const locationError = await validateIssueWarehouseLocation(
        receiptData.locationId,
        receiptData.warehouseId ?? existing.warehouse_id,
      );
      if (locationError) return res.status(400).json({ message: locationError });

      if (existing.status === "cancelled") {
        return res.status(400).json({ message: "Không thể sửa phiếu đã bị hủy" });
      }
      if (receiptData.status === "completed" && !(receiptData.warehouseId ?? existing.warehouse_id)) {
        return res.status(400).json({ message: "Phiếu xuất đã hoàn tất phải chọn kho" });
      }
      if (existing.status === "completed" && receiptData.status === "draft") {
        return res.status(409).json({ message: "Không thể chuyển phiếu đã hoàn tất về trạng thái nháp" });
      }

      // Kiểm tra hóa đơn liên kết có đang ở trạng thái đã/một phần thanh toán không
      const linkedInvCheck = await db.execute(sql`
        SELECT id, code, status FROM invoices WHERE store_issue_receipt_id = ${req.params.id} LIMIT 1
      `);
      if (linkedInvCheck.rows.length > 0) {
        const inv = linkedInvCheck.rows[0] as any;
        if (inv.status === "paid" || inv.status === "partial") {
          const statusLabel = inv.status === "paid" ? "Đã thanh toán" : "Thanh toán một phần";
          return res.status(409).json({
            message: `Phiếu ${existing.code} có hoá đơn ${inv.code} ${statusLabel}, vui lòng chuyển hoá đơn sang Trạng thái: Chưa thanh toán để thực hiện việc chỉnh sửa`,
            invoiceLocked: true,
            invoiceCode: inv.code,
            invoiceStatus: inv.status,
          });
        }
      }

      const oldItemsRow = await db.execute(sql`
        SELECT * FROM store_issue_receipt_items WHERE receipt_id = ${req.params.id}
      `);
      const oldItems = oldItemsRow.rows as any[];

      // ── Audit: snapshot before edit ───────────────────────────────────────
      const [auditOldWh, auditOldLoc] = await Promise.all([
        existing.warehouse_id
          ? db.execute(sql`SELECT name FROM store_warehouses WHERE id = ${existing.warehouse_id} LIMIT 1`)
          : Promise.resolve({ rows: [] }),
        existing.location_id
          ? db.execute(sql`SELECT name FROM locations WHERE id = ${existing.location_id} LIMIT 1`)
          : Promise.resolve({ rows: [] }),
      ]);
      const issueBeforeSnap: Record<string, any> = {
        "Tên phiếu":     existing.name,
        "Trạng thái":    existing.status === "completed" ? "Đã xuất kho" : "Nháp",
        "Tổng tiền":     String(existing.total_amount ?? "0"),
        "Kho":           (auditOldWh.rows[0] as any)?.name ?? null,
        "Người nhận":    existing.recipient_name ?? null,
        "Cơ sở":         (auditOldLoc.rows[0] as any)?.name ?? null,
        "Chiết khấu":    `${existing.discount ?? 0} ${existing.discount_type ?? "VND"}`,
        "Phụ thu":       `${existing.surcharge ?? 0} ${existing.surcharge_type ?? "VND"}`,
        "Hình thức thanh toán": existing.payment_method ?? "cash",
        "Hạn thanh toán": existing.payment_due_date ? String(existing.payment_due_date).slice(0, 10) : null,
        "Phiếu thu":     existing.has_invoice ? "Có" : "Không",
        "Ghi chú":       existing.note ?? null,
        "Số sản phẩm":   oldItems.length,
        "Tổng số lượng": oldItems.reduce((s: number, i: any) => s + i.quantity, 0),
      };
      // ─────────────────────────────────────────────────────────────────────

      if (existing.status === "completed" && existing.warehouse_id) {
        const { oldQtyMap, newQtyMap } = buildStockQuantityMaps(oldItems, items);
        const targetWarehouseId = receiptData.warehouseId ?? existing.warehouse_id;
        const movements = buildWarehouseStockMovements(
          oldQtyMap,
          newQtyMap,
          existing.warehouse_id,
          targetWarehouseId,
          -1,
        );

        const errors: string[] = [];
        for (const movement of movements) {
          if (movement.quantityDelta >= 0) continue;
          const available = await getAvailableStock({
            productId: movement.productId,
            warehouseId: movement.warehouseId,
            sessionId: receiptData.sessionId,
            receiptId: req.params.id,
          });
          if (available < -movement.quantityDelta) {
            const name = oldQtyMap[movement.productId]?.name ??
              items.find(i => i.productId === movement.productId)?.productName ??
              movement.productId;
            errors.push(`• ${name}: khả dụng tại kho cần xuất ${available}, không đủ số lượng tăng thêm ${-movement.quantityDelta}`);
          }
        }

        if (errors.length > 0) {
          return res.status(409).json({
            message: `Tồn kho không đủ để xuất:\n${errors.join("\n")}`,
          });
        }

        const editUser = req.user as any;
        const existingCode = existing.code || req.params.id;
        for (const movement of movements) {
          await db.execute(sql`
            INSERT INTO store_inventory (product_id, warehouse_id, quantity, updated_at)
            VALUES (${movement.productId}, ${movement.warehouseId}, ${Math.max(0, movement.quantityDelta)}, NOW())
            ON CONFLICT (product_id, warehouse_id)
            DO UPDATE SET quantity = GREATEST(0, store_inventory.quantity + ${movement.quantityDelta}), updated_at = NOW()
          `);
          const oldQty = oldQtyMap[movement.productId]?.qty ?? 0;
          const newQty = newQtyMap[movement.productId] ?? 0;
          await logStockTransaction({
            productId: movement.productId,
            warehouseId: movement.warehouseId,
            receiptId: req.params.id,
            receiptCode: existingCode,
            type: "edit_export",
            quantityDelta: movement.quantityDelta,
            description: `Sửa ${existingCode}: Xuất cũ ${oldQty} → mới ${newQty}${existing.warehouse_id !== targetWarehouseId ? `; chuyển kho ${existing.warehouse_id} → ${targetWarehouseId}` : ""}`,
            createdBy: editUser.id,
            createdByName: editUser.fullName || editUser.username,
          });
        }
      } else if (existing.status === "draft" && receiptData.status === "completed" && receiptData.warehouseId) {
        const errors = await validateAndDecreaseInventory(receiptData.warehouseId, items, null, req.params.id);
        if (errors.length > 0) {
          return res.status(409).json({ message: `Tồn kho không đủ:\n${errors.join("\n")}` });
        }
        await decreaseInventory(receiptData.warehouseId, items);
        const draftUser = req.user as any;
        for (const item of items) {
          if (!item.productId) continue;
          await logStockTransaction({
            productId: item.productId,
            warehouseId: receiptData.warehouseId,
            receiptId: req.params.id,
            receiptCode: existing.code || req.params.id,
            type: "export",
            quantityDelta: -item.quantity,
            createdBy: draftUser.id,
            createdByName: draftUser.fullName || draftUser.username,
          });
        }
      }

      await db.execute(sql`
        UPDATE store_issue_receipts SET
          code = ${receiptData.code},
          name = ${receiptData.name},
          location_id = ${receiptData.locationId ?? null},
          warehouse_id = ${receiptData.warehouseId ?? existing.warehouse_id},
          date = ${receiptData.date},
          recipient_name = ${receiptData.recipientName ?? null},
          note = ${receiptData.note ?? null},
          discount = ${receiptData.discount},
          discount_type = ${receiptData.discountType},
          surcharge = ${receiptData.surcharge},
          surcharge_type = ${receiptData.surchargeType},
          promotion_keys = ${JSON.stringify(receiptData.promotionKeys ?? [])}::jsonb,
          surcharge_keys = ${JSON.stringify(receiptData.surchargeKeys ?? [])}::jsonb,
          manual_promotion_rows = ${JSON.stringify(receiptData.manualPromotionRows ?? [])}::jsonb,
          manual_surcharge_rows = ${JSON.stringify(receiptData.manualSurchargeRows ?? [])}::jsonb,
          has_invoice = ${receiptData.hasInvoice},
          invoice_note = ${receiptData.invoiceNote ?? null},
          paid_amount = ${receiptData.paidAmount},
          payment_method = ${receiptData.paymentMethod},
          payment_due_date = ${receiptData.paymentDueDate ?? null},
          status = ${receiptData.status},
          total_amount = ${receiptData.totalAmount},
          updated_at = NOW()
        WHERE id = ${req.params.id}
      `);

      await db.execute(sql`DELETE FROM store_issue_receipt_items WHERE receipt_id = ${req.params.id}`);
      for (const item of items) {
        await db.execute(sql`
          INSERT INTO store_issue_receipt_items (
            receipt_id, product_id, product_code, product_name,
            quantity, unit_id, unit_name, sale_price, cost_price, stock_before,
            price_type, star_price, total_stars,
            promotion_keys, surcharge_keys, manual_promotion_rows, manual_surcharge_rows,
            promotion_amount, surcharge_amount, vat_rate, line_total
          ) VALUES (
            ${req.params.id}, ${item.productId ?? null}, ${item.productCode}, ${item.productName},
            ${item.quantity}, ${item.unitId ?? null}, ${item.unitName ?? null},
            ${item.salePrice}, ${item.costPrice ?? null}, ${item.stockBefore},
            ${item.priceType ?? "money"}, ${item.starPrice ?? 0},
            ${item.priceType === "star" ? item.quantity * (item.starPrice ?? 0) : 0},
            ${JSON.stringify(item.promotionKeys ?? [])}::jsonb,
            ${JSON.stringify(item.surchargeKeys ?? [])}::jsonb,
            ${JSON.stringify(item.manualPromotionRows ?? [])}::jsonb,
            ${JSON.stringify(item.manualSurchargeRows ?? [])}::jsonb,
            ${item.promotionAmount ?? 0}, ${item.surchargeAmount ?? 0}, ${item.vatRate ?? 0}, ${item.lineTotal ?? 0}
          )
        `);
      }

      // ── Audit: log sửa phiếu ─────────────────────────────────────────────
      try {
        const [auditNewWh, auditNewLoc] = await Promise.all([
          receiptData.warehouseId
            ? db.execute(sql`SELECT name FROM store_warehouses WHERE id = ${receiptData.warehouseId} LIMIT 1`)
            : Promise.resolve({ rows: [] }),
          receiptData.locationId
            ? db.execute(sql`SELECT name FROM locations WHERE id = ${receiptData.locationId} LIMIT 1`)
            : Promise.resolve({ rows: [] }),
        ]);
        const issueAfterSnap: Record<string, any> = {
          "Tên phiếu":     receiptData.name,
          "Trạng thái":    receiptData.status === "completed" ? "Đã xuất kho" : "Nháp",
          "Tổng tiền":     String(receiptData.totalAmount ?? "0"),
          "Kho":           (auditNewWh.rows[0] as any)?.name ?? null,
          "Người nhận":    receiptData.recipientName ?? null,
          "Cơ sở":         (auditNewLoc.rows[0] as any)?.name ?? null,
          "Chiết khấu":    `${receiptData.discount ?? 0} ${receiptData.discountType ?? "VND"}`,
          "Phụ thu":       `${receiptData.surcharge ?? 0} ${receiptData.surchargeType ?? "VND"}`,
          "Hình thức thanh toán": receiptData.paymentMethod ?? "cash",
          "Hạn thanh toán": receiptData.paymentDueDate ?? null,
          "Phiếu thu":     receiptData.hasInvoice ? "Có" : "Không",
          "Ghi chú":       receiptData.note ?? null,
          "Số sản phẩm":   items.length,
          "Tổng số lượng": items.reduce((s: number, i: any) => s + i.quantity, 0),
        };

        // Per-item diff
        type IItemKey = string;
        const iItemKey = (i: { productId?: string | null; productCode: string }) =>
          i.productId || `code:${i.productCode}`;
        const iItemLabel = (i: { productName: string; productCode: string }) =>
          `📦 ${i.productName || i.productCode}`;

        const oldIssueItemMap = new Map<IItemKey, { qty: number; price: string; label: string }>();
        for (const oi of oldItems as any[]) {
          const k = iItemKey({ productId: oi.product_id, productCode: oi.product_code });
          const prev = oldIssueItemMap.get(k);
          oldIssueItemMap.set(k, {
            qty:   (prev?.qty ?? 0) + oi.quantity,
            price: String(oi.sale_price ?? "0"),
            label: iItemLabel({ productName: oi.product_name, productCode: oi.product_code }),
          });
        }

        const newIssueItemMap = new Map<IItemKey, { qty: number; price: string; label: string }>();
        for (const ni of items) {
          const k = iItemKey(ni);
          const prev = newIssueItemMap.get(k);
          newIssueItemMap.set(k, {
            qty:   (prev?.qty ?? 0) + ni.quantity,
            price: String(ni.salePrice ?? "0"),
            label: iItemLabel(ni),
          });
        }

        const allIssueKeys = new Set([...oldIssueItemMap.keys(), ...newIssueItemMap.keys()]);
        for (const k of allIssueKeys) {
          const o = oldIssueItemMap.get(k);
          const n = newIssueItemMap.get(k);
          const label = o?.label ?? n?.label ?? k;
          const oldVal = o ? `SL: ${o.qty}, Giá: ${o.price}` : null;
          const newVal = n ? `SL: ${n.qty}, Giá: ${n.price}` : null;
          if (oldVal !== newVal) {
            issueBeforeSnap[label] = oldVal;
            issueAfterSnap[label]  = newVal;
          }
        }

        const oldIssueDiff: Record<string, any> = {};
        const newIssueDiff: Record<string, any> = {};
        for (const key of Object.keys(issueBeforeSnap)) {
          if (String(issueBeforeSnap[key] ?? "") !== String(issueAfterSnap[key] ?? "")) {
            oldIssueDiff[key] = issueBeforeSnap[key];
            newIssueDiff[key] = issueAfterSnap[key];
          }
        }
        if (Object.keys(oldIssueDiff).length > 0) {
          await createStoreIssueReceiptAuditLog({
            receiptId:   req.params.id,
            receiptCode: receiptData.code,
            action:      "edited",
            userId:      user.id ?? null,
            userName:    user.fullName || user.username,
            locationId:  receiptData.locationId ?? null,
            oldContent:  oldIssueDiff,
            newContent:  newIssueDiff,
          });
        }
      } catch (auditErr) {
        console.error("[IssueReceipt] PATCH audit log error:", auditErr);
      }
      // ─────────────────────────────────────────────────────────────────────

      if (existing.has_invoice || receiptData.hasInvoice) {
        await db.execute(sql`DELETE FROM invoices WHERE store_issue_receipt_id = ${req.params.id}`);
        if (receiptData.hasInvoice && receiptData.status === "completed") {
          const issueInvoice = await createIssueInvoice({
            receiptId: req.params.id,
            receiptCode: receiptData.code,
            receiptDate: receiptData.date,
            recipientName: receiptData.recipientName,
            recipientId: receiptData.recipientId ?? null,
            locationId: receiptData.locationId,
            invoiceNote: receiptData.invoiceNote,
            discount: receiptData.discount,
            discountType: receiptData.discountType,
            surcharge: receiptData.surcharge,
            surchargeType: receiptData.surchargeType,
            invoicePromotionKeys: receiptData.promotionKeys ?? [],
            invoicePromotionName: receiptData.invoicePromotionName ?? null,
            invoiceSurchargeKeys: receiptData.surchargeKeys ?? [],
            surchargeInvoiceLines: receiptData.surchargeInvoiceLines ?? [],
            paidAmount: receiptData.paidAmount,
            paymentMethod: receiptData.paymentMethod,
            paymentDueDate: receiptData.paymentDueDate,
            items: items.map(i => ({
              quantity: i.quantity,
              productName: i.productName,
              salePrice: i.priceType === "star" ? 0 : i.salePrice,
              promotionKeys: i.promotionKeys ?? [],
              manualPromotionRows: i.manualPromotionRows ?? [],
              surchargeKeys: i.surchargeKeys ?? [],
              promotionAmount: i.priceType === "star" ? 0 : i.promotionAmount ?? 0,
              surchargeAmount: i.priceType === "star" ? 0 : i.surchargeAmount ?? 0,
              vatRate: i.priceType === "star" ? 0 : i.vatRate ?? 0,
              lineTotal: i.priceType === "star" ? 0 : i.lineTotal ?? i.quantity * i.salePrice,
            })),
            createdBy: user.id,
            createdByName: user.fullName || user.username,
          });
          await notifyIssueInvoiceCreated(
            issueInvoice,
            receiptData.recipientId,
            receiptData.recipientName,
            user.id,
          );
          await db.execute(sql`
            UPDATE store_issue_receipts SET has_invoice = TRUE WHERE id = ${req.params.id}
          `);
        }
      }

      const updatedRow = await db.execute(sql`SELECT * FROM store_issue_receipts WHERE id = ${req.params.id}`);
      res.json(updatedRow.rows[0]);
    } catch (err: any) {
      if (err?.code === "23505") return res.status(409).json({ message: "Mã phiếu đã tồn tại" });
      if (err instanceof StockQuantityMappingError) return res.status(409).json({ message: err.message });
      console.error("[IssueReceipt] PATCH error:", err);
      res.status(500).json({ message: "Lỗi khi cập nhật phiếu xuất kho" });
    }
  });

  // ── DELETE / CANCEL ────────────────────────────────────────────────────────
  app.delete("/api/store/issue-receipts/:id", async (req, res) => {
    if (!req.user) return res.status(401).json({ message: "Unauthorized" });
    try {
      const existingRow = await db.execute(sql`
        SELECT * FROM store_issue_receipts WHERE id = ${req.params.id}
      `);
      const existing = existingRow.rows[0] as any;
      if (!existing) return res.status(404).json({ message: "Không tìm thấy phiếu" });

      if (existing.status === "cancelled") {
        return res.status(400).json({ message: "Phiếu đã bị hủy trước đó" });
      }

      // Draft → xóa vật lý, không cần hoàn tồn (draft không ảnh hưởng tồn kho)
      if (existing.status === "draft") {
        // Audit: snapshot trước khi xóa
        try {
          const draftItemsRow = await db.execute(sql`
            SELECT product_name, product_code, quantity, sale_price
            FROM store_issue_receipt_items WHERE receipt_id = ${req.params.id}
          `);
          const draftItems = draftItemsRow.rows as any[];
          const deleteUser = req.user as any;

          const itemSnap: Record<string, any> = {};
          const itemAggMap = new Map<string, { qty: number; price: string }>();
          for (const di of draftItems) {
            const label = `📦 ${di.product_name || di.product_code}`;
            const prev = itemAggMap.get(label);
            itemAggMap.set(label, { qty: (prev?.qty ?? 0) + di.quantity, price: String(di.sale_price ?? "0") });
          }
          for (const [label, { qty, price }] of itemAggMap) {
            itemSnap[label] = `SL: ${qty}, Giá: ${price}`;
          }

          const [delWh, delLoc] = await Promise.all([
            existing.warehouse_id
              ? db.execute(sql`SELECT name FROM store_warehouses WHERE id = ${existing.warehouse_id} LIMIT 1`)
              : Promise.resolve({ rows: [] }),
            existing.location_id
              ? db.execute(sql`SELECT name FROM locations WHERE id = ${existing.location_id} LIMIT 1`)
              : Promise.resolve({ rows: [] }),
          ]);

          await createStoreIssueReceiptAuditLog({
            receiptId:   req.params.id,
            receiptCode: existing.code,
            action:      "deleted",
            userId:      deleteUser.id ?? null,
            userName:    deleteUser.fullName || deleteUser.username,
            locationId:  existing.location_id ?? null,
            oldContent: {
              "Tên phiếu":     existing.name,
              "Trạng thái":    "Nháp",
              "Tổng tiền":     String(existing.total_amount ?? "0"),
              "Kho":           (delWh.rows[0] as any)?.name ?? null,
              "Người nhận":    existing.recipient_name ?? null,
              "Cơ sở":         (delLoc.rows[0] as any)?.name ?? null,
              "Ghi chú":       existing.note ?? null,
              "Số sản phẩm":   draftItems.length,
              "Tổng số lượng": draftItems.reduce((s: number, i: any) => s + i.quantity, 0),
              ...itemSnap,
            },
            newContent: null,
          });
        } catch (auditErr) {
          console.error("[IssueReceipt] DELETE audit log error:", auditErr);
        }

        await db.execute(sql`DELETE FROM invoices WHERE store_issue_receipt_id = ${req.params.id}`);
        await db.execute(sql`DELETE FROM store_issue_receipt_items WHERE receipt_id = ${req.params.id}`);
        await db.execute(sql`DELETE FROM store_issue_receipts WHERE id = ${req.params.id}`);
        return res.json({ success: true, action: "deleted" });
      }

      // Completed → kiểm tra xem đã phát sinh hóa đơn có thanh toán chưa
      if (existing.status === "completed") {
        const linkedInvRow = await db.execute(sql`
          SELECT id, code, status FROM invoices WHERE store_issue_receipt_id = ${req.params.id} LIMIT 1
        `);
        if (linkedInvRow.rows.length > 0) {
          const inv = linkedInvRow.rows[0] as any;
          if (inv.status === "paid" || inv.status === "partial") {
            const statusLabel = inv.status === "paid" ? "Đã thanh toán" : "Thanh toán một phần";
            return res.status(409).json({
              message: `Phiếu ${existing.code} có hoá đơn ${inv.code} ${statusLabel}, vui lòng chuyển hoá đơn sang Trạng thái: Chưa thanh toán để thực hiện việc chỉnh sửa`,
              invoiceLocked: true,
              invoiceCode: inv.code,
              invoiceStatus: inv.status,
            });
          }
          // Hóa đơn chưa thanh toán → xóa hóa đơn
          await db.execute(sql`DELETE FROM invoices WHERE store_issue_receipt_id = ${req.params.id}`);
        }

        // Hoàn trả tồn kho
        const itemsRow = await db.execute(sql`
          SELECT * FROM store_issue_receipt_items WHERE receipt_id = ${req.params.id}
        `);
        const items = itemsRow.rows as any[];
        if (existing.warehouse_id && items.length > 0) {
          await increaseInventory(
            existing.warehouse_id,
            items.map(i => ({ productId: i.product_id, quantity: i.quantity })),
          );
          const cancelUser = req.user as any;
          for (const item of items) {
            if (!item.product_id) continue;
            await logStockTransaction({
              productId: item.product_id,
              warehouseId: existing.warehouse_id,
              receiptId: req.params.id,
              receiptCode: existing.code || req.params.id,
              type: "cancel_export",
              quantityDelta: item.quantity,
              status: "cancelled",
              description: `Hủy phiếu ${existing.code || req.params.id}`,
              createdBy: cancelUser.id,
              createdByName: cancelUser.fullName || cancelUser.username,
            });
          }
        }

        // Hoàn sao nếu có trừ sao trước đó
        const starDeductRow = await db.execute(sql`
          SELECT student_id, ABS(delta) AS stars
          FROM student_star_transactions
          WHERE receipt_id = ${req.params.id} AND delta < 0
          LIMIT 1
        `);
        if (starDeductRow.rows.length > 0) {
          const sd = starDeductRow.rows[0] as any;
          await refundStudentStars(sd.student_id, Number(sd.stars), req.params.id, existing.code || req.params.id);
        }

        // Đổi trạng thái → cancelled (không xóa vật lý)
        await db.execute(sql`
          UPDATE store_issue_receipts
          SET status = 'cancelled', has_invoice = FALSE, updated_at = NOW()
          WHERE id = ${req.params.id}
        `);
        return res.json({ success: true, action: "cancelled" });
      }

      return res.status(400).json({ message: "Trạng thái phiếu không hợp lệ" });
    } catch (err) {
      console.error("[IssueReceipt] DELETE error:", err);
      res.status(500).json({ message: "Lỗi khi xử lý phiếu xuất kho" });
    }
  });

  // ── INVENTORY SEARCH (for issue receipts — only shows products with stock > 0) ──
  // Accepts warehouseId (single warehouse) OR locationId (all warehouses of a location)
  app.get("/api/store/issue-inventory/search", async (req, res) => {
    if (!req.user) return res.status(401).json({ message: "Unauthorized" });
    const { warehouseId, locationId, q, sessionId, receiptId } = req.query as {
      warehouseId?: string; locationId?: string; q?: string; sessionId?: string; receiptId?: string;
    };
    const sid = sessionId && sessionId.trim() ? sessionId.trim() : "__none__";
    const rid = receiptId && receiptId.trim() ? receiptId.trim() : null;
    const draftExcludeFilter = rid ? sql`AND ir.id != ${rid}::uuid` : sql``;

    try {
      const { draftMinutes } = await getReservationConfig();
      const draftCutoff = new Date(Date.now() - draftMinutes * 60 * 1000).toISOString();

      if (locationId && locationId.trim()) {
        // Search all warehouses for a given location — used by invoice Kho picker
        const lid = locationId.trim();
        const rows = await db.execute(sql`
          SELECT sub.*
          FROM (
            SELECT
              sp.id, sp.code, sp.name,
              sp.cost_price, sp.sale_price,
              sp.star_price,
              sp.category_id, sp.unit_id,
              u.name AS unit_name,
              sw.id AS warehouse_id,
              sw.name AS warehouse_name,
              GREATEST(0,
                COALESCE((
                  SELECT SUM(t.quantity_delta)
                  FROM store_stock_transactions t
                  WHERE t.product_id = sp.id AND t.warehouse_id = sw.id
                ), 0)
                - COALESCE((
                  SELECT SUM(r.quantity)
                  FROM store_inventory_reservations r
                  WHERE r.product_id = sp.id
                    AND r.warehouse_id = sw.id
                    AND r.expires_at > NOW()
                    AND r.session_id != ${sid}
                ), 0)
                - COALESCE((
                  SELECT SUM(ii.quantity)
                  FROM store_issue_receipt_items ii
                  JOIN store_issue_receipts ir ON ir.id = ii.receipt_id
                  WHERE ii.product_id = sp.id
                    AND ir.warehouse_id = sw.id
                    AND ir.status = 'draft'
                    AND ir.updated_at > ${draftCutoff}
                    ${draftExcludeFilter}
                ), 0)
              ) AS stock
            FROM store_products sp
            CROSS JOIN store_warehouses sw
            LEFT JOIN store_units u ON u.id = sp.unit_id
            WHERE sw.location_id = ${lid}
              AND ${q ? sql`(sp.name ILIKE ${'%' + q + '%'} OR sp.code ILIKE ${'%' + q + '%'})` : sql`TRUE`}
          ) sub
          WHERE sub.stock > 0
          ORDER BY sub.name, sub.warehouse_name
          LIMIT 50
        `);
        return res.json(rows.rows);
      }

      // Single warehouse search (original behaviour)
      const wid = warehouseId ?? "";
      const rows = await db.execute(sql`
        SELECT sub.*
        FROM (
          SELECT
            sp.id, sp.code, sp.name,
            sp.cost_price, sp.sale_price,
            sp.star_price,
            sp.category_id, sp.unit_id,
            u.name AS unit_name,
            GREATEST(0,
              COALESCE((
                SELECT SUM(t.quantity_delta)
                FROM store_stock_transactions t
                WHERE t.product_id = sp.id AND t.warehouse_id = ${wid}
              ), 0)
              - COALESCE((
                SELECT SUM(r.quantity)
                FROM store_inventory_reservations r
                WHERE r.product_id = sp.id
                  AND r.warehouse_id = ${wid}
                  AND r.expires_at > NOW()
                  AND r.session_id != ${sid}
              ), 0)
              - COALESCE((
                SELECT SUM(ii.quantity)
                FROM store_issue_receipt_items ii
                JOIN store_issue_receipts ir ON ir.id = ii.receipt_id
                WHERE ii.product_id = sp.id
                  AND ir.warehouse_id = ${wid}
                  AND ir.status = 'draft'
                  AND ir.updated_at > ${draftCutoff}
                  ${draftExcludeFilter}
              ), 0)
            ) AS stock
          FROM store_products sp
          LEFT JOIN store_inventory inv
            ON inv.product_id = sp.id AND inv.warehouse_id = ${wid}
          LEFT JOIN store_units u ON u.id = sp.unit_id
          WHERE ${q ? sql`(sp.name ILIKE ${'%' + q + '%'} OR sp.code ILIKE ${'%' + q + '%'})` : sql`TRUE`}
        ) sub
        WHERE sub.stock > 0
        ORDER BY sub.name
        LIMIT 50
      `);
      res.json(rows.rows);
    } catch (err) {
      console.error("[IssueReceipt] inventory search error:", err);
      res.status(500).json({ message: "Lỗi tìm kiếm sản phẩm" });
    }
  });
}
