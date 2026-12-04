import { describe, expect, it } from "vitest";
import { getProjectedFundBalanceCents } from "./fund-transaction-balance";

describe("getProjectedFundBalanceCents", () => {
  it("subtracts a confirmed payment from available fund balance", () => {
    expect(getProjectedFundBalanceCents(10_000, "Xuất quỹ", 6_000, "confirmed")).toBe(4_000);
  });

  it("allows a transition only when the projected balance stays nonnegative", () => {
    expect(getProjectedFundBalanceCents(10_000, "Xuất quỹ", 12_000, "confirmed")).toBe(-2_000);
  });

  it("removes a confirmed receipt when returning it to pending", () => {
    expect(getProjectedFundBalanceCents(3_000, "Nhập quỹ", 8_000, "pending")).toBe(3_000);
  });

  it("keeps a negative base balance invalid even when the target is pending", () => {
    expect(getProjectedFundBalanceCents(-500, "Nhập quỹ", 800, "pending")).toBe(-500);
  });
});
