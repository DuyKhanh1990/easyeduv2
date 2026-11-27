import { describe, expect, it } from "vitest";
import { redactSensitiveLogFields } from "./log-redaction";

describe("redactSensitiveLogFields", () => {
  it("masks credentials and personal contact fields recursively", () => {
    const response = {
      extension: "101",
      password: "sample-sip-password",
      data: [
        {
          api_secret: "sample-api-secret",
          accessToken: "sample-access-token",
          phoneNumber: "0900000000",
          displayName: "Example Person",
          safeStatus: "ready",
        },
      ],
    };

    expect(redactSensitiveLogFields(response)).toEqual({
      extension: "101",
      password: "****",
      data: [
        {
          api_secret: "****",
          accessToken: "****",
          phoneNumber: "****",
          displayName: "****",
          safeStatus: "ready",
        },
      ],
    });
    expect(response.password).toBe("sample-sip-password");
  });

  it("preserves dates and non-sensitive response fields", () => {
    const createdAt = new Date("2026-01-01T00:00:00.000Z");
    const response = { createdAt, status: "ok", userId: "sample-user-id" };

    expect(redactSensitiveLogFields(response)).toEqual({
      createdAt,
      status: "ok",
      userId: "****",
    });
  });
});
