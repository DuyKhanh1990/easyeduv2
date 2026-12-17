import { describe, expect, it } from "vitest";
import {
  readFundImportJson,
  summarizeFundImportRows,
} from "../client/src/pages/finance/components/fundTransactionImportPreviewUtils";

describe("fund transaction import preview counts", () => {
  it("counts transfer pairs as one voucher and reports other repeated voucher numbers", () => {
    const summary = summarizeFundImportRows([
      { "Số phiếu": "IN-1", "Loại": "Nhập quỹ", "Quỹ": "Tiền mặt" },
      { "Số phiếu": "OUT-1", "Loại": "Xuất quỹ", "Quỹ": "Tiền mặt" },
      { "Số phiếu": "OUT-1", "Loại": "Xuất quỹ", "Quỹ": "Tiền mặt" },
      { "Số phiếu": "TR-1", "Loại": "Chuyển quỹ", "Quỹ": "Quỹ A" },
      { "Số phiếu": "TR-1", "Loại": "Chuyển quỹ", "Quỹ": "Quỹ B" },
      { "Số phiếu": "", "Loại": "Loại khác" },
    ]);

    expect(summary).toMatchObject({
      totalRows: 6,
      rowCounts: { "Nhập quỹ": 1, "Xuất quỹ": 2, "Chuyển quỹ": 2 },
      voucherCounts: { "Nhập quỹ": 1, "Xuất quỹ": 1, "Chuyển quỹ": 1 },
      unknownTypeRows: 1,
      duplicateVoucherGroups: 1,
      transferRows: 2,
      transferPairs: 1,
      malformedTransferGroups: 0,
    });
  });

  it("reads the API envelope, verifies declared total, and recognizes numeric transaction kinds", () => {
    const result = readFundImportJson(JSON.stringify({
      code: 200,
      data: {
        total: 3,
        data: [
          { procedureNumber: 101, type: 1, fund: 12, location: 4, status: 1, invoices: [{ code: 5001 }] },
          { procedureNumber: 102, type: -1, fund: 13, fromFund: 12, location: 4, status: 0, invoices: [] },
          { procedureNumber: 103, type: 9, fund: 14, location: 5, status: 1, invoices: [] },
        ],
      },
    }));

    expect(result.summary).toMatchObject({
      totalRows: 3,
      declaredTotal: 3,
      totalMatches: true,
      voucherCounts: { "Nhập quỹ": 1, "Xuất quỹ": 0, "Chuyển quỹ": 1 },
      unknownTypeRows: 1,
      invoiceLinkedRows: 1,
      fundIdCount: 3,
      locationIdCount: 2,
      statusCounts: { "1": 2, "0": 1 },
    });
  });

  it("reports a mismatch between the API total and parsed JSON rows", () => {
    const result = readFundImportJson(JSON.stringify({
      data: {
        total: 10,
        data: [{ procedureNumber: 1, type: 1, fund: 12, location: 4 }],
      },
    }));
    expect(result.summary.totalMatches).toBe(false);
  });
});
