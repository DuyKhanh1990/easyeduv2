import type { Express } from "express";
import { db } from "../db";
import { sql } from "drizzle-orm";
import { reconcileCostGroupAvailability } from "../utils/store-cost-group-availability";

async function ensureInventoryExtTables() {
  // Reservations table (giữ chỗ)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS store_inventory_reservations (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      session_id VARCHAR(100) NOT NULL,
      product_id UUID NOT NULL,
      warehouse_id UUID NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 1,
      expires_at TIMESTAMP NOT NULL,
      created_at TIMESTAMP DEFAULT NOW() NOT NULL,
      UNIQUE (session_id, product_id, warehouse_id)
    )
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS idx_reservations_expires ON store_inventory_reservations(expires_at)
  `);

  // Reservation config table (cấu hình thời gian giữ chỗ)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS store_reservation_config (
      id INTEGER PRIMARY KEY DEFAULT 1,
      session_minutes INTEGER NOT NULL DEFAULT 5,
      draft_minutes INTEGER NOT NULL DEFAULT 1440
    )
  `);
  await db.execute(sql`
    INSERT INTO store_reservation_config (id, session_minutes, draft_minutes)
    VALUES (1, 5, 1440)
    ON CONFLICT (id) DO NOTHING
  `);

  // Stock transactions table (lịch sử biến động kho — source of truth)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS store_stock_transactions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      product_id UUID NOT NULL,
      warehouse_id UUID NOT NULL,
      receipt_id UUID,
      receipt_code VARCHAR(50),
      type VARCHAR(50) NOT NULL,
      quantity_delta INTEGER NOT NULL,
      status VARCHAR(50) DEFAULT 'completed',
      description TEXT,
      created_by UUID,
      created_by_name VARCHAR(255),
      created_at TIMESTAMP DEFAULT NOW() NOT NULL
    )
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS idx_sst_product_warehouse ON store_stock_transactions(product_id, warehouse_id)
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS idx_sst_receipt_id ON store_stock_transactions(receipt_id)
  `);

  // ── MIGRATION: populate transactions from existing completed receipts ────────
  await db.execute(sql`
    INSERT INTO store_stock_transactions
      (product_id, warehouse_id, receipt_id, receipt_code, type, quantity_delta, status, created_by, created_by_name, created_at)
    SELECT
      ri.product_id, sr.warehouse_id, sr.id, sr.code,
      'import', ri.quantity, 'completed',
      sr.created_by, sr.created_by_name, sr.created_at
    FROM store_receipt_items ri
    JOIN store_receipts sr ON sr.id = ri.receipt_id
    WHERE sr.status = 'completed'
      AND ri.product_id IS NOT NULL
      AND sr.warehouse_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM store_stock_transactions t
        WHERE t.receipt_id = sr.id AND t.product_id = ri.product_id
      )
  `);

  await db.execute(sql`
    INSERT INTO store_stock_transactions
      (product_id, warehouse_id, receipt_id, receipt_code, type, quantity_delta, status, created_by, created_by_name, created_at)
    SELECT
      ii.product_id, ir.warehouse_id, ir.id, ir.code,
      'export', -ii.quantity, 'completed',
      ir.created_by, ir.created_by_name, ir.created_at
    FROM store_issue_receipt_items ii
    JOIN store_issue_receipts ir ON ir.id = ii.receipt_id
    WHERE ir.status = 'completed'
      AND ii.product_id IS NOT NULL
      AND ir.warehouse_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM store_stock_transactions t
        WHERE t.receipt_id = ir.id AND t.product_id = ii.product_id
      )
  `);

  // ── RECOMPUTE store_inventory.quantity from store_stock_transactions (includes transfers) ───
  // Dùng store_stock_transactions làm nguồn sự thật duy nhất — bao gồm nhập/xuất/chuyển kho
  await db.execute(sql`
    UPDATE store_inventory si
    SET
      quantity = GREATEST(0, COALESCE((
        SELECT SUM(t.quantity_delta)
        FROM store_stock_transactions t
        WHERE t.product_id = si.product_id
          AND t.warehouse_id = si.warehouse_id
      ), 0)),
      updated_at = NOW()
  `);

  console.log("[Store] Inventory ext tables ensured");
}

export async function cleanupExpiredReservations() {
  await db.execute(sql`DELETE FROM store_inventory_reservations WHERE expires_at < NOW()`);
}

export async function getReservationConfig(): Promise<{ sessionMinutes: number; draftMinutes: number }> {
  try {
    const rows = await db.execute(sql`SELECT session_minutes, draft_minutes FROM store_reservation_config LIMIT 1`);
    const row = rows.rows[0] as any;
    return {
      sessionMinutes: Math.max(1, parseInt(String(row?.session_minutes ?? 5))),
      draftMinutes: Math.max(1, parseInt(String(row?.draft_minutes ?? 1440))),
    };
  } catch {
    return { sessionMinutes: 5, draftMinutes: 1440 };
  }
}

export async function getAvailableStock(params: {
  productId: string;
  warehouseId: string;
  sessionId?: string | null;
  receiptId?: string | null;
}): Promise<number> {
  await cleanupExpiredReservations();
  const { draftMinutes } = await getReservationConfig();
  const draftCutoff = new Date(Date.now() - draftMinutes * 60 * 1000).toISOString();
  const sessionId = params.sessionId?.trim() || "__none__";
  const result = await db.execute(sql`
    SELECT GREATEST(0,
      COALESCE((
        SELECT SUM(t.quantity_delta)
        FROM store_stock_transactions t
        WHERE t.product_id = ${params.productId} AND t.warehouse_id = ${params.warehouseId}
      ), 0)
      - COALESCE((
        SELECT SUM(r.quantity)
        FROM store_inventory_reservations r
        WHERE r.product_id = ${params.productId}
          AND r.warehouse_id = ${params.warehouseId}
          AND r.expires_at > NOW()
          AND r.session_id != ${sessionId}
      ), 0)
      - COALESCE((
        SELECT SUM(ii.quantity)
        FROM store_issue_receipt_items ii
        JOIN store_issue_receipts ir ON ir.id = ii.receipt_id
        WHERE ii.product_id = ${params.productId}
          AND ir.warehouse_id = ${params.warehouseId}
          AND ir.status = 'draft'
          AND ir.updated_at > ${draftCutoff}
          ${params.receiptId ? sql`AND ir.id != ${params.receiptId}::uuid` : sql``}
      ), 0)
    ) AS available
  `);
  return Math.max(0, Number((result.rows[0] as any)?.available ?? 0));
}

// ── LOG STOCK TRANSACTION ───────────────────────────────────────────────────────
export async function logStockTransaction(params: {
  productId: string;
  warehouseId: string;
  receiptId: string;
  receiptCode: string;
  type: "import" | "export" | "edit_import" | "edit_export" | "cancel_import" | "cancel_export";
  quantityDelta: number;
  status?: string;
  description?: string | null;
  createdBy?: string | null;
  createdByName?: string | null;
  createdAt?: string | null;
}) {
  try {
    if (params.createdAt) {
      await db.execute(sql`
        INSERT INTO store_stock_transactions
          (product_id, warehouse_id, receipt_id, receipt_code, type, quantity_delta, status, description, created_by, created_by_name, created_at)
        VALUES
          (${params.productId}, ${params.warehouseId}, ${params.receiptId}, ${params.receiptCode},
           ${params.type}, ${params.quantityDelta}, ${params.status ?? "completed"},
           ${params.description ?? null}, ${params.createdBy ?? null}, ${params.createdByName ?? null},
           ${params.createdAt})
      `);
    } else {
      await db.execute(sql`
        INSERT INTO store_stock_transactions
          (product_id, warehouse_id, receipt_id, receipt_code, type, quantity_delta, status, description, created_by, created_by_name)
        VALUES
          (${params.productId}, ${params.warehouseId}, ${params.receiptId}, ${params.receiptCode},
           ${params.type}, ${params.quantityDelta}, ${params.status ?? "completed"},
           ${params.description ?? null}, ${params.createdBy ?? null}, ${params.createdByName ?? null})
      `);
    }
  } catch (err) {
    console.error("[StockTransaction] log error:", err);
  }
}

export async function registerStoreInventoryRoutes(app: Express) {
  await ensureInventoryExtTables();

  // ── LIST INVENTORY ──────────────────────────────────────────────────────────
  app.get("/api/store/reservation-config", async (req, res) => {
    if (!req.user) return res.status(401).json({ message: "Unauthorized" });
    res.json(await getReservationConfig());
  });

  app.put("/api/store/reservation-config", async (req, res) => {
    if (!req.user) return res.status(401).json({ message: "Unauthorized" });
    const sessionMinutes = Math.max(1, parseInt(String(req.body.sessionMinutes ?? 5)));
    const draftMinutes = Math.max(1, parseInt(String(req.body.draftMinutes ?? 1440)));
    try {
      await db.execute(sql`
        UPDATE store_reservation_config
        SET session_minutes = ${sessionMinutes}, draft_minutes = ${draftMinutes}
        WHERE id = 1
      `);
      res.json({ sessionMinutes, draftMinutes });
    } catch (err) {
      console.error("[ReservationConfig] PUT error:", err);
      res.status(500).json({ message: "Lỗi khi lưu cấu hình" });
    }
  });

  app.get("/api/store/inventory/cost-groups", async (req, res) => {
    if (!req.user) return res.status(401).json({ message: "Unauthorized" });
    const { warehouseId, q, receiptId, sessionId } = req.query as {
      warehouseId?: string;
      q?: string;
      receiptId?: string;
      sessionId?: string;
    };
    if (!warehouseId) return res.status(400).json({ message: "Vui lòng chọn kho" });
    const cfg = await getReservationConfig();
    const draftCutoff = new Date(Date.now() - cfg.draftMinutes * 60 * 1000).toISOString();
    const search = q?.trim() ? `%${q.trim()}%` : null;
    const activeSessionId = sessionId?.trim() || "__none__";
    const activeReceiptId = receiptId?.trim() || null;
    try {
      const rows = await db.execute(sql`
        WITH cost_movements AS (
          SELECT
            ri.product_id,
            sr.warehouse_id,
            COALESCE(ri.cost_price, 0)::numeric AS cost_price,
            SUM(ri.quantity)::int AS quantity_delta
          FROM store_receipt_items ri
          JOIN store_receipts sr ON sr.id = ri.receipt_id
          WHERE sr.warehouse_id = ${warehouseId}::uuid
            AND sr.status = 'completed'
            AND ri.product_id IS NOT NULL
          GROUP BY ri.product_id, sr.warehouse_id, COALESCE(ri.cost_price, 0)

          UNION ALL

          SELECT
            ti.product_id,
            t.to_warehouse_id AS warehouse_id,
            COALESCE(ti.cost_price, ti.unit_price, 0)::numeric AS cost_price,
            SUM(ti.quantity)::int AS quantity_delta
          FROM store_transfer_items ti
          JOIN store_transfers t ON t.id = ti.transfer_id
          WHERE t.to_warehouse_id = ${warehouseId}::uuid
            AND t.status = 'completed'
          GROUP BY ti.product_id, t.to_warehouse_id, COALESCE(ti.cost_price, ti.unit_price, 0)

          UNION ALL

          SELECT
            ti.product_id,
            t.from_warehouse_id AS warehouse_id,
            COALESCE(ti.cost_price, ti.unit_price, 0)::numeric AS cost_price,
            -SUM(ti.quantity)::int AS quantity_delta
          FROM store_transfer_items ti
          JOIN store_transfers t ON t.id = ti.transfer_id
          WHERE t.from_warehouse_id = ${warehouseId}::uuid
            AND t.status IN ('transferring', 'completed')
          GROUP BY ti.product_id, t.from_warehouse_id, COALESCE(ti.cost_price, ti.unit_price, 0)

          UNION ALL

          SELECT
            ii.product_id,
            ir.warehouse_id,
            ii.cost_price::numeric AS cost_price,
            -SUM(ii.quantity)::int AS quantity_delta
          FROM store_issue_receipt_items ii
          JOIN store_issue_receipts ir ON ir.id = ii.receipt_id
          WHERE ir.warehouse_id = ${warehouseId}::uuid
            AND ii.product_id IS NOT NULL
            AND ii.cost_price IS NOT NULL
            AND (
              ir.status = 'completed'
              OR (
                ir.status = 'draft'
                AND ir.updated_at > ${draftCutoff}
                AND (${activeReceiptId}::uuid IS NULL OR ir.id <> ${activeReceiptId}::uuid)
              )
            )
          GROUP BY ii.product_id, ir.warehouse_id, ii.cost_price
        ),
        cost_groups AS (
          SELECT product_id, warehouse_id, cost_price, SUM(quantity_delta)::int AS stock
          FROM cost_movements
          GROUP BY product_id, warehouse_id, cost_price
          HAVING SUM(quantity_delta) > 0
        ),
        group_totals AS (
          SELECT product_id, warehouse_id, SUM(stock)::int AS grouped_stock
          FROM cost_groups
          GROUP BY product_id, warehouse_id
        ),
        inventory_totals AS (
          SELECT product_id, warehouse_id, COALESCE(SUM(quantity_delta), 0)::int AS actual_stock
          FROM store_stock_transactions
          WHERE warehouse_id = ${warehouseId}::uuid
          GROUP BY product_id, warehouse_id
        ),
        active_reservations AS (
          SELECT r.product_id, r.warehouse_id, r.quantity
          FROM store_inventory_reservations r
          WHERE r.warehouse_id = ${warehouseId}::uuid
            AND r.expires_at > NOW()
            AND r.session_id <> ${activeSessionId}

          UNION ALL

          SELECT ii.product_id, ir.warehouse_id, ii.quantity
          FROM store_issue_receipt_items ii
          JOIN store_issue_receipts ir ON ir.id = ii.receipt_id
          WHERE ir.warehouse_id = ${warehouseId}::uuid
            AND ir.status = 'draft'
            AND ir.updated_at > ${draftCutoff}
            AND (${activeReceiptId}::uuid IS NULL OR ir.id <> ${activeReceiptId}::uuid)
        ),
        reservation_totals AS (
          SELECT product_id, warehouse_id, COALESCE(SUM(quantity), 0)::int AS reserved_qty
          FROM active_reservations
          GROUP BY product_id, warehouse_id
        ),
        available_stock AS (
          SELECT
            it.product_id,
            it.warehouse_id,
            GREATEST(
              0,
              GREATEST(it.actual_stock, 0) - COALESCE(rt.reserved_qty, 0)
            )::int AS available_stock
          FROM inventory_totals it
          LEFT JOIN reservation_totals rt
            ON rt.product_id = it.product_id AND rt.warehouse_id = it.warehouse_id
        ),
        candidate_products AS (
          SELECT
            sp.id,
            sp.code,
            sp.name,
            sp.sale_price,
            sp.star_price,
            sp.unit_id,
            pa.product_id,
            pa.warehouse_id,
            pa.available_stock,
            COALESCE(gt.grouped_stock, 0)::int AS grouped_stock
          FROM available_stock pa
          JOIN store_products sp ON sp.id = pa.product_id
          LEFT JOIN group_totals gt
            ON gt.product_id = pa.product_id AND gt.warehouse_id = pa.warehouse_id
          WHERE (${search}::text IS NULL OR sp.name ILIKE ${search} OR sp.code ILIKE ${search})
            AND sp.status = 'active'
            AND pa.available_stock > 0
          ORDER BY sp.name, sp.id
          LIMIT 200
        )
        SELECT
          cp.id,
          cp.id AS "productId",
          cp.id AS product_id,
          cp.code,
          cp.name,
          cg.cost_price,
          COALESCE(sp.cost_price, 0) AS product_cost_price,
          COALESCE(sp.cost_price, 0) AS "productCostPrice",
          cp.sale_price,
          cp.star_price,
          cp.unit_id,
          u.name AS unit_name,
          COALESCE(cg.stock, 0)::int AS "groupStock",
          cp.available_stock AS "availableStock"
        FROM candidate_products cp
        LEFT JOIN cost_groups cg
          ON cg.product_id = cp.product_id AND cg.warehouse_id = cp.warehouse_id
        JOIN store_products sp ON sp.id = cp.id
        LEFT JOIN store_units u ON u.id = cp.unit_id
        ORDER BY cp.name, cg.cost_price NULLS LAST
      `);
      return res.json(reconcileCostGroupAvailability(rows.rows as any));
    } catch (err) {
      console.error("[Store] cost group search error:", err);
      return res.status(500).json({ message: "Lỗi tải nhóm giá nhập" });
    }
  });

  app.get("/api/store/inventory", async (req, res) => {
    if (!req.user) return res.status(401).json({ message: "Unauthorized" });
    await cleanupExpiredReservations();
    const { q, warehouseId, status, dateFrom, dateTo } = req.query as {
      q?: string;
      warehouseId?: string;
      status?: string;
      dateFrom?: string;
      dateTo?: string;
    };
    const cfg = await getReservationConfig();
    const draftCutoff = new Date(Date.now() - cfg.draftMinutes * 60 * 1000).toISOString();
    try {
      const page = Math.max(1, parseInt(String(req.query.page ?? "1"), 10) || 1);
      const pageSize = Math.min(100, Math.max(1, parseInt(String(req.query.pageSize ?? "20"), 10) || 20));
      const offset = (page - 1) * pageSize;
      const filters = [sql`TRUE`];
      if (q?.trim()) {
        const pattern = `%${q.trim()}%`;
        filters.push(sql`(sp.name ILIKE ${pattern} OR sp.code ILIKE ${pattern})`);
      }
      if (warehouseId && warehouseId !== "all") filters.push(sql`sw.id = ${warehouseId}::uuid`);
      if (!req.isSuperAdmin && req.allowedLocationIds?.length) {
        filters.push(sql`sw.location_id IN (${sql.join(req.allowedLocationIds.map((id: string) => sql`${id}::uuid`), sql`, `)})`);
      }
      if (dateFrom?.trim()) filters.push(sql`si.updated_at >= ${dateFrom.trim()}::date`);
      if (dateTo?.trim()) filters.push(sql`si.updated_at < (${dateTo.trim()}::date + 1)`);
      const where = sql.join(filters, sql` AND `);
      const statusFilter = status === "out" || status === "low" || status === "ok"
        ? sql`WHERE status = ${status}`
        : sql``;

      const inventoryCtes = sql`
        WITH inventory_scope AS (
          SELECT
            sp.id AS product_id,
            sp.code,
            sp.name,
            COALESCE(sp.cost_price, 0) AS cost_price,
            sw.id AS warehouse_id,
            sw.name AS warehouse_name,
            COALESCE(sw.min_stock, 0)::int AS min_stock,
            si.updated_at
          FROM store_products sp
          JOIN store_inventory si ON si.product_id = sp.id
          JOIN store_warehouses sw ON sw.id = si.warehouse_id
          WHERE ${where}
        ),
        stock_totals AS (
          SELECT t.product_id, t.warehouse_id,
            COALESCE(SUM(t.quantity_delta), 0)::int AS actual_stock,
            (
              COALESCE(SUM(t.quantity_delta) FILTER (
                WHERE t.type IN ('import', 'transfer_in') AND t.quantity_delta > 0
              ), 0)
              + COALESCE(SUM(t.quantity_delta) FILTER (
                WHERE t.type IN ('edit_import', 'edit_export') AND t.quantity_delta > 0
              ), 0)
              + COALESCE(SUM(t.quantity_delta) FILTER (
                WHERE t.type = 'cancel_import' AND t.quantity_delta < 0
              ), 0)
            )::int AS total_import,
            (
              COALESCE(SUM(-t.quantity_delta) FILTER (
                WHERE t.type IN ('export', 'transfer_out') AND t.quantity_delta < 0
              ), 0)
              + COALESCE(SUM(-t.quantity_delta) FILTER (
                WHERE t.type IN ('edit_import', 'edit_export') AND t.quantity_delta < 0
              ), 0)
              - COALESCE(SUM(t.quantity_delta) FILTER (
                WHERE t.type = 'cancel_export' AND t.quantity_delta > 0
              ), 0)
            )::int AS total_export
          FROM store_stock_transactions t
          WHERE EXISTS (
            SELECT 1 FROM inventory_scope scope
            WHERE scope.product_id = t.product_id AND scope.warehouse_id = t.warehouse_id
          )
          GROUP BY t.product_id, t.warehouse_id
        ),
        reservation_totals AS (
          SELECT product_id, warehouse_id, COALESCE(SUM(quantity), 0)::int AS reserved_qty
          FROM (
            SELECT r.product_id, r.warehouse_id, r.quantity
            FROM store_inventory_reservations r
            WHERE r.expires_at > NOW()
              AND EXISTS (
                SELECT 1 FROM inventory_scope scope
                WHERE scope.product_id = r.product_id AND scope.warehouse_id = r.warehouse_id
              )
            UNION ALL
            SELECT ii.product_id, ir.warehouse_id, ii.quantity
            FROM store_issue_receipt_items ii
            JOIN store_issue_receipts ir ON ir.id = ii.receipt_id
            WHERE ir.status = 'draft' AND ir.updated_at > ${draftCutoff}
              AND EXISTS (
                SELECT 1 FROM inventory_scope scope
                WHERE scope.product_id = ii.product_id AND scope.warehouse_id = ir.warehouse_id
              )
          ) active_reservations
          GROUP BY product_id, warehouse_id
        ),
        raw_rows AS (
          SELECT
            COALESCE(st.actual_stock, 0)::int AS raw_actual_stock,
            COALESCE(st.total_import, 0)::int AS total_import,
            COALESCE(st.total_export, 0)::int AS total_export,
            COALESCE(rt.reserved_qty, 0)::int AS raw_reserved_qty,
            scope.*
          FROM inventory_scope scope
          LEFT JOIN stock_totals st ON st.product_id = scope.product_id AND st.warehouse_id = scope.warehouse_id
          LEFT JOIN reservation_totals rt ON rt.product_id = scope.product_id AND rt.warehouse_id = scope.warehouse_id
        ),
        calculated AS (
          SELECT
            product_id AS "productId",
            code,
            name,
            cost_price AS "costPrice",
            warehouse_id AS "warehouseId",
            COALESCE(warehouse_name, 'N/A') AS "warehouseName",
            total_import AS "totalImport",
            total_export AS "totalExport",
            GREATEST(raw_actual_stock, 0)::int AS "actualStock",
            LEAST(raw_reserved_qty, GREATEST(raw_actual_stock, 0))::int AS "reservedQty",
            GREATEST(
              0,
              GREATEST(raw_actual_stock, 0) - LEAST(raw_reserved_qty, GREATEST(raw_actual_stock, 0))
            )::int AS "availableQty",
            CASE
              WHEN GREATEST(raw_actual_stock, 0) <= 0 THEN 'out'
              WHEN GREATEST(raw_actual_stock, 0) <= min_stock THEN 'low'
              ELSE 'ok'
            END AS status,
            updated_at AS "updatedAt"
          FROM raw_rows
        )
      `;
      const [countResult, pageResult] = await Promise.all([
        db.execute(sql`
          ${inventoryCtes}
          SELECT COUNT(*)::int AS total
          FROM calculated
          ${statusFilter}
        `),
        db.execute(sql`
          ${inventoryCtes}
          SELECT *
          FROM calculated
          ${statusFilter}
          ORDER BY name, "warehouseName", "productId", "warehouseId"
          LIMIT ${pageSize} OFFSET ${offset}
        `),
      ]);
      res.json({
        data: pageResult.rows,
        total: Number((countResult.rows[0] as any)?.total ?? 0),
      });
    } catch (err) {
      console.error("[Inventory] GET list error:", err);
      res.status(500).json({ message: "Lỗi khi lấy danh sách tồn kho" });
    }
  });

  // ── INVENTORY HISTORY ───────────────────────────────────────────────────────
  app.get("/api/store/inventory/:productId/history", async (req, res) => {
    if (!req.user) return res.status(401).json({ message: "Unauthorized" });
    const { productId } = req.params;
    const { warehouseId } = req.query as { warehouseId?: string };
    const search = String(req.query.q ?? "").trim().slice(0, 200);
    const typeFilter = String(req.query.type ?? "").trim();
    const createdByFilter = String(req.query.createdBy ?? "").trim();
    const dateFrom = String(req.query.dateFrom ?? "").trim();
    const dateTo = String(req.query.dateTo ?? "").trim();
    const allowedTypes = [
      "import", "export", "edit_import", "edit_export",
      "cancel_import", "cancel_export", "transfer_in", "transfer_out",
    ];
    const validDate = (value: string) =>
      !value || (/^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)));
    if (typeFilter && !allowedTypes.includes(typeFilter)) {
      return res.status(400).json({ message: "Loại biến động không hợp lệ" });
    }
    if (!validDate(dateFrom) || !validDate(dateTo) || (dateFrom && dateTo && dateFrom > dateTo)) {
      return res.status(400).json({ message: "Khoảng thời gian không hợp lệ" });
    }
    const requestedPageSize = Number.parseInt(String(req.query.pageSize ?? "50"), 10);
    const pageSize = requestedPageSize === 100 ? 100 : 50;
    const requestedPage = Number.parseInt(String(req.query.page ?? "1"), 10);
    const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
    const offset = (page - 1) * pageSize;
    const scopeFilters = [sql`t.product_id = ${productId}`];
    if (warehouseId) scopeFilters.push(sql`t.warehouse_id = ${warehouseId}`);
    const scopeWhere = sql.join(scopeFilters, sql` AND `);
    const historyFilters = [...scopeFilters];
    if (typeFilter) historyFilters.push(sql`t.type = ${typeFilter}`);
    if (createdByFilter) historyFilters.push(sql`t.created_by_name = ${createdByFilter}`);
    if (dateFrom) historyFilters.push(sql`t.created_at >= ${dateFrom}::date`);
    if (dateTo) historyFilters.push(sql`t.created_at < (${dateTo}::date + 1)`);
    if (search) {
      const pattern = `%${search}%`;
      historyFilters.push(sql`(
        COALESCE(t.receipt_code, '') ILIKE ${pattern}
        OR t.type ILIKE ${pattern}
        OR (CASE t.type
          WHEN 'import' THEN 'Nhập kho'
          WHEN 'export' THEN 'Xuất kho'
          WHEN 'edit_import' THEN 'Sửa nhập kho'
          WHEN 'edit_export' THEN 'Sửa xuất kho'
          WHEN 'cancel_import' THEN 'Hủy nhập kho'
          WHEN 'cancel_export' THEN 'Hủy xuất kho'
          WHEN 'transfer_in' THEN 'Chuyển kho vào'
          WHEN 'transfer_out' THEN 'Chuyển kho ra'
          ELSE t.type
        END) ILIKE ${pattern}
        OR t.quantity_delta::text ILIKE ${pattern}
        OR (CASE WHEN t.quantity_delta > 0 THEN '+' ELSE '' END || t.quantity_delta::text) ILIKE ${pattern}
        OR t.status ILIKE ${pattern}
        OR (CASE t.status
          WHEN 'completed' THEN 'Hoàn thành'
          WHEN 'draft' THEN 'Nháp'
          WHEN 'cancelled' THEN 'Đã hủy'
          ELSE t.status
        END) ILIKE ${pattern}
        OR COALESCE(t.description, '') ILIKE ${pattern}
        OR COALESCE(t.created_by_name, '') ILIKE ${pattern}
        OR to_char(t.created_at, 'DD/MM/YYYY HH24:MI') ILIKE ${pattern}
        OR to_char(t.created_at, 'YYYY-MM-DD') ILIKE ${pattern}
      )`);
    }
    const historyWhere = sql.join(historyFilters, sql` AND `);
    try {
      const [rows, count, summary, creators] = await Promise.all([
        db.execute(sql`
          SELECT
            t.created_at    AS time,
            t.receipt_code,
            t.type,
            t.quantity_delta,
            t.status,
            t.description,
            t.created_by_name AS created_by
          FROM store_stock_transactions t
          WHERE ${historyWhere}
          ORDER BY t.created_at DESC, t.id DESC
          LIMIT ${pageSize} OFFSET ${offset}
        `),
        db.execute(sql`
          SELECT COUNT(*)::int AS total
          FROM store_stock_transactions t
          WHERE ${historyWhere}
        `),
        db.execute(sql`
          SELECT
            COALESCE(SUM(quantity_delta) FILTER (WHERE type = 'import'), 0)::int AS import_qty,
            COALESCE(SUM(quantity_delta) FILTER (WHERE type = 'export'), 0)::int AS export_qty,
            COALESCE(SUM(quantity_delta) FILTER (WHERE type = 'transfer_in'), 0)::int AS transfer_in_qty,
            COALESCE(SUM(quantity_delta) FILTER (WHERE type = 'transfer_out'), 0)::int AS transfer_out_qty,
            COALESCE(SUM(quantity_delta) FILTER (
              WHERE type = 'cancel_export' AND quantity_delta > 0
            ), 0)::int AS cancel_export_qty,
            COALESCE(SUM(quantity_delta) FILTER (
              WHERE type = 'cancel_import' AND quantity_delta < 0
            ), 0)::int AS cancel_import_qty,
            COALESCE(SUM(quantity_delta) FILTER (
              WHERE type IN ('edit_import', 'edit_export')
                AND quantity_delta > 0
            ), 0)::int AS adjustment_in_qty,
            COALESCE(SUM(quantity_delta) FILTER (
              WHERE type IN ('edit_import', 'edit_export')
                AND quantity_delta < 0
            ), 0)::int AS adjustment_out_qty,
            COALESCE(SUM(quantity_delta) FILTER (
              WHERE type = 'edit_import' AND quantity_delta > 0
            ), 0)::int AS adjustment_in_import_qty,
            COALESCE(SUM(quantity_delta) FILTER (
              WHERE type = 'edit_export' AND quantity_delta > 0
            ), 0)::int AS adjustment_in_export_qty,
            COALESCE(SUM(quantity_delta) FILTER (
              WHERE type = 'edit_import' AND quantity_delta < 0
            ), 0)::int AS adjustment_out_import_qty,
            COALESCE(SUM(quantity_delta) FILTER (
              WHERE type = 'edit_export' AND quantity_delta < 0
            ), 0)::int AS adjustment_out_export_qty
          FROM store_stock_transactions
          WHERE product_id = ${productId}
            AND ${warehouseId ? sql`warehouse_id = ${warehouseId}` : sql`TRUE`}
        `),
        db.execute(sql`
          SELECT DISTINCT t.created_by_name AS name
          FROM store_stock_transactions t
          WHERE ${scopeWhere}
            AND COALESCE(BTRIM(t.created_by_name), '') <> ''
          ORDER BY name
        `),
      ]);
      res.json({
        history: rows.rows,
        total: Number((count.rows[0] as any)?.total ?? 0),
        page,
        pageSize,
        summary: summary.rows[0],
        creators: creators.rows.map((row: any) => String(row.name)),
      });
    } catch (err) {
      console.error("[Inventory] GET history error:", err);
      res.status(500).json({ message: "Lỗi khi lấy lịch sử tồn kho" });
    }
  });

  // ── RESERVATIONS ────────────────────────────────────────────────────────────

  app.post("/api/store/reservations", async (req, res) => {
    if (!req.user) return res.status(401).json({ message: "Unauthorized" });
    await cleanupExpiredReservations();
    const { sessionId, productId, warehouseId, quantity } = req.body;
    if (!sessionId || !productId || !warehouseId || !Number.isInteger(quantity) || quantity <= 0) {
      return res.status(400).json({ message: "Thiếu thông tin giữ chỗ" });
    }
    try {
      const available = await getAvailableStock({ productId, warehouseId, sessionId });
      if (quantity > available) {
        return res.status(409).json({
          message: `Số lượng khả dụng là ${available}, không thể giữ chỗ ${quantity}`,
          available,
        });
      }
      const cfg = await getReservationConfig();
      const expiresAt = new Date(Date.now() + cfg.sessionMinutes * 60 * 1000).toISOString();
      await db.execute(sql`
        INSERT INTO store_inventory_reservations
          (session_id, product_id, warehouse_id, quantity, expires_at)
        VALUES
          (${sessionId}, ${productId}, ${warehouseId}, ${quantity}, ${expiresAt})
        ON CONFLICT (session_id, product_id, warehouse_id)
        DO UPDATE SET quantity = ${quantity}, expires_at = ${expiresAt}
      `);
      res.json({ success: true });
    } catch (err) {
      console.error("[Inventory] POST reservation error:", err);
      res.status(500).json({ message: "Lỗi khi giữ chỗ sản phẩm" });
    }
  });

  app.delete("/api/store/reservations/:sessionId", async (req, res) => {
    if (!req.user) return res.status(401).json({ message: "Unauthorized" });
    try {
      await db.execute(sql`
        DELETE FROM store_inventory_reservations WHERE session_id = ${req.params.sessionId}
      `);
      res.json({ success: true });
    } catch (err) {
      console.error("[Inventory] DELETE session reservations error:", err);
      res.status(500).json({ message: "Lỗi khi hủy giữ chỗ" });
    }
  });

  app.delete("/api/store/reservations/:sessionId/:productId/:warehouseId", async (req, res) => {
    if (!req.user) return res.status(401).json({ message: "Unauthorized" });
    try {
      await db.execute(sql`
        DELETE FROM store_inventory_reservations
        WHERE session_id   = ${req.params.sessionId}
          AND product_id   = ${req.params.productId}
          AND warehouse_id = ${req.params.warehouseId}
      `);
      res.json({ success: true });
    } catch (err) {
      console.error("[Inventory] DELETE product reservation error:", err);
      res.status(500).json({ message: "Lỗi khi hủy giữ chỗ sản phẩm" });
    }
  });
}
