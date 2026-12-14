import { describe, expect, it, vi } from "vitest";
import {
  claimNextHomeworkAIVideoReview,
  finishFailedHomeworkAIVideoReview,
} from "../server/services/homework-ai-video.worker";

describe("homework video AI worker queue", () => {
  it("claims one job atomically and can recover processing jobs after lease expiry", async () => {
    let sql = "";
    const query = vi.fn(async (statement: string) => {
      sql = statement;
      return {
        rows: [{ id: "review-1", leaseToken: "lease-1", attempts: 2 }],
        rowCount: 1,
      };
    });

    const claimed = await claimNextHomeworkAIVideoReview(query);

    expect(claimed).toEqual({ id: "review-1", leaseToken: "lease-1", attempts: 2 });
    expect(sql).toContain("FOR UPDATE SKIP LOCKED");
    expect(sql).toContain("source_type IN ('video', 'combined')");
    expect(sql).toContain("status = 'processing'");
    expect(sql).toContain("leaseExpiresAt");
    expect(sql).toContain("leaseToken");
  });

  it("queues transient provider errors for a bounded retry", async () => {
    let values: unknown[] = [];
    const query = vi.fn(async (_statement: string, parameters?: unknown[]) => {
      values = parameters ?? [];
      return { rows: [], rowCount: 1 };
    });
    const formatError = vi.fn(() => ({
      code: "AI_PROVIDER_TEMPORARY",
      message: "Provider tạm thời lỗi.",
      retryable: true,
    }));

    await finishFailedHomeworkAIVideoReview(
      { id: "review-1", leaseToken: "lease-1", attempts: 1 },
      Object.assign(new Error("private provider response"), { status: 503 }),
      formatError,
      query,
    );

    expect(values[2]).toBe("queued");
    expect(values[3]).toBe("retry_wait");
    expect(values[4]).toBe(true);
    expect(values[5]).toBe(30_000);
    expect(values[7]).toBe("Provider tạm thời lỗi.");
  });

  it("marks permanent failures terminal instead of retrying", async () => {
    let values: unknown[] = [];
    const query = vi.fn(async (_statement: string, parameters?: unknown[]) => {
      values = parameters ?? [];
      return { rows: [], rowCount: 1 };
    });

    await finishFailedHomeworkAIVideoReview(
      { id: "review-1", leaseToken: "lease-1", attempts: 1 },
      Object.assign(new Error("no audio"), { code: "HOMEWORK_VIDEO_NO_AUDIO" }),
      () => ({ code: "HOMEWORK_VIDEO_NO_AUDIO", message: "Video không có tiếng.", retryable: false }),
      query,
    );

    expect(values[2]).toBe("failed");
    expect(values[4]).toBe(false);
  });
});
