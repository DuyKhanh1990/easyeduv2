import { describe, expect, it } from "vitest";
import { getFundTransactionPrefix } from "./fund-transaction-code";

describe("getFundTransactionPrefix", () => {
  it("assigns a separate prefix to each fund transaction type", () => {
    expect(getFundTransactionPrefix("Nhập quỹ")).toBe("NQ");
    expect(getFundTransactionPrefix("Xuất quỹ")).toBe("XQ");
    expect(getFundTransactionPrefix("Chuyển quỹ")).toBe("CQ");
  });

  it("rejects unsupported transaction types", () => {
    expect(() => getFundTransactionPrefix("Hóa đơn")).toThrow("Loại phiếu quỹ");
  });
});
