import { describe, expect, it } from "vitest";
import { getUniformScheduleVatRate, splitGrossScheduleAmount } from "./matbao-schedule-vat";
import { mapMatBaoVatFields, resolveMatBaoTaxAmount } from "./matbao-vat";

describe("Mắt Bão installment VAT mapping", () => {
  it("retains No VAT as distinct from taxable 0%", () => {
    expect(getUniformScheduleVatRate([
      { subtotal: "2000000", vatRate: -1 },
    ])).toBe(-1);
    expect(splitGrossScheduleAmount(500_000, -1)).toEqual({
      price: 500_000,
      taxAmount: 0,
    });
    expect(splitGrossScheduleAmount(500_000, 0)).toEqual({
      price: 500_000,
      taxAmount: 0,
    });
  });

  it("maps a No VAT installment to the No VAT field without changing its amount", () => {
    const vatRate = getUniformScheduleVatRate([{ subtotal: "2000000", vatRate: -1 }])!;
    const amount = splitGrossScheduleAmount(500_000, vatRate);
    const { TSuat } = mapMatBaoVatFields(amount.price, vatRate);
    const TThue = resolveMatBaoTaxAmount(amount.price, vatRate, amount.taxAmount);

    expect({ TSuat, TThue, TgTien: amount.price + TThue }).toEqual({
      TSuat: -1,
      TThue: 0,
      TgTien: 500_000,
    });
  });

  it.each([
    [5, 500_000, 476_190, 23_810],
    [8, 500_000, 462_963, 37_037],
    [10, 500_000, 454_545, 45_455],
  ])("splits a gross installment amount at %i%% without changing its total", (
    rate,
    gross,
    price,
    taxAmount,
  ) => {
    const result = splitGrossScheduleAmount(gross, rate);
    expect(result).toEqual({ price, taxAmount });
    expect(result.price + result.taxAmount).toBe(gross);
  });

  it("rejects a single installment line when source items have mixed VAT rates", () => {
    expect(() => getUniformScheduleVatRate([
      { subtotal: "500000", vatRate: -1 },
      { subtotal: "500000", vatRate: 10 },
    ])).toThrow("nhiều mức VAT");
  });
});
