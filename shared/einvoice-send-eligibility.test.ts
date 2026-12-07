import { describe, expect, it } from "vitest";
import { canSendEInvoice, getEInvoiceSendBlockReason } from "./einvoice-send-eligibility";

describe("e-invoice send eligibility", () => {
  it("allows either action before an invoice has been sent", () => {
    expect(canSendEInvoice(null, false)).toBe(true);
    expect(canSendEInvoice(null, true)).toBe(true);
  });

  it("locks only draft after a successful draft send", () => {
    expect(getEInvoiceSendBlockReason("draft", false)).toBe("already_draft");
    expect(canSendEInvoice("draft", true)).toBe(true);
  });

  it("locks both actions after a successful publish", () => {
    expect(getEInvoiceSendBlockReason("published", false)).toBe("already_published");
    expect(getEInvoiceSendBlockReason("published", true)).toBe("already_published");
  });

  it("allows retrying an action when the previous send failed", () => {
    expect(canSendEInvoice(null, false)).toBe(true);
    expect(canSendEInvoice(null, true)).toBe(true);
  });
});
