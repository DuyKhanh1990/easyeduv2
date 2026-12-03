import { describe, expect, it } from "vitest";
import {
  calculateInvoiceVatAmount,
  formatInvoiceVatRate,
  INVOICE_VAT_RATES,
  isInvoiceVatRate,
  NO_VAT_RATE,
} from "./invoice-vat";

describe("invoice VAT options", () => {
  it("keeps No VAT distinct from a taxable 0% rate", () => {
    expect(INVOICE_VAT_RATES).toEqual([-1, 0, 5, 8, 10]);
    expect(isInvoiceVatRate(NO_VAT_RATE)).toBe(true);
    expect(formatInvoiceVatRate(NO_VAT_RATE)).toBe("No VAT");
    expect(formatInvoiceVatRate(0)).toBe("0%");
  });

  it("does not add tax for No VAT or 0%", () => {
    expect(calculateInvoiceVatAmount(5_000_000, NO_VAT_RATE)).toBe(0);
    expect(calculateInvoiceVatAmount(5_000_000, 0)).toBe(0);
    expect(calculateInvoiceVatAmount(5_000_000, 8)).toBe(400_000);
  });
});
