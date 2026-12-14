import { describe, expect, it, vi } from "vitest";
import {
  buildHomeworkVideoAudioRanges,
  getHomeworkVideoTranscriptWarnings,
  MAX_HOMEWORK_VIDEO_DURATION_SECONDS,
  transcribeHomeworkVideo,
  type HomeworkVideoTranscriptionDependencies,
} from "../server/services/homework-video-transcription.service";

function fakeDependencies(
  options: {
    durationSeconds?: number;
    hasAudio?: boolean;
    texts?: string[];
    failWith?: unknown;
    failProviders?: string[];
  } = {},
) {
  const files = new Map<string, Buffer>();
  const chunks: Array<{ index: number; start: number; end: number }> = [];
  const transcribe = vi.fn(async (buffer: Buffer, provider: { provider: string }) => {
    if (options.failWith) throw options.failWith;
    if (options.failProviders?.includes(provider.provider)) {
      throw Object.assign(new Error("upstream internal details"), { status: 503 });
    }
    const index = Number(buffer.toString());
    return {
      text: options.texts?.[index] ?? `Segment ${index + 1}`,
      model: provider.provider === "openai" ? "gpt-transcribe" : `${provider.provider}-test-model`,
    };
  });
  const dependencies: HomeworkVideoTranscriptionDependencies = {
    createTempDir: async () => "/tmp/test-homework-video",
    download: async () => undefined,
    probe: async () => ({
      durationSeconds: options.durationSeconds ?? 12,
      hasAudio: options.hasAudio ?? true,
    }),
    findSilenceBoundaries: async () => [],
    extractAudioChunk: async (_source, output, range) => {
      chunks.push({ index: range.index, start: range.startSeconds, end: range.endSeconds });
      files.set(output, Buffer.from(String(range.index)));
    },
    readChunk: async (filePath) => files.get(filePath) ?? Buffer.alloc(0),
    transcribeChunk: async (buffer, provider) => transcribe(buffer, provider),
    removeTempDir: async () => undefined,
  };
  return { dependencies, chunks, transcribe };
}

describe("homework video transcription", () => {
  it("splits long video into contiguous, ordered pieces and prefers nearby silence", () => {
    const ranges = buildHomeworkVideoAudioRanges(1_800, [455, 975, 1_580]);
    expect(ranges.length).toBeGreaterThan(1);
    expect(ranges[0].endSeconds).toBe(455);
    expect(ranges[1].startSeconds).toBe(455);
    for (let index = 1; index < ranges.length; index += 1) {
      expect(ranges[index].startSeconds).toBe(ranges[index - 1].endSeconds);
    }
    expect(ranges[0].startSeconds).toBe(0);
    expect(ranges.at(-1)?.endSeconds).toBe(1_800);
  });

  it("transcribes each audio chunk once and joins results in source order", async () => {
    const { dependencies, chunks, transcribe } = fakeDependencies({
      durationSeconds: 1_200,
      texts: ["First sentence.", "Second sentence.", "Third sentence."],
    });
    const savedProgress: string[] = [];
    const result = await transcribeHomeworkVideo({
      videoUrl: "https://storage.example/video.mp4",
      providers: [{ provider: "openai", apiKey: "test-center-key" }],
      onSegment: async (segments) => savedProgress.push(segments.map((segment) => segment.text).join("|")),
    }, dependencies);

    expect(chunks).toHaveLength(3);
    expect(transcribe).toHaveBeenCalledTimes(3);
    expect(transcribe.mock.calls.every(([, provider]) => provider.provider === "openai")).toBe(true);
    expect(result.transcript).toBe("First sentence.\n\nSecond sentence.\n\nThird sentence.");
    expect(result.providersUsed).toEqual(["openai"]);
    expect(result.fallbackUsed).toBe(false);
    expect(result.segments.map((segment) => segment.index)).toEqual([0, 1, 2]);
    expect(savedProgress.at(-1)).toBe("First sentence.|Second sentence.|Third sentence.");
  });

  it("rejects a video with no audio track before calling OpenAI", async () => {
    const { dependencies, transcribe } = fakeDependencies({ hasAudio: false });
    await expect(transcribeHomeworkVideo({
      videoUrl: "https://storage.example/no-audio.mp4",
      providers: [{ provider: "openai", apiKey: "test-center-key" }],
    }, dependencies)).rejects.toMatchObject({ code: "HOMEWORK_VIDEO_NO_AUDIO" });
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("refuses to score a silent or unrecognized recording", async () => {
    const { dependencies } = fakeDependencies({ texts: ["", ""] });
    await expect(transcribeHomeworkVideo({
      videoUrl: "https://storage.example/silence.mp4",
      providers: [
        { provider: "openai", apiKey: "openai-key" },
        { provider: "gemini", apiKey: "gemini-key" },
        { provider: "groq", apiKey: "groq-key" },
      ],
    }, dependencies)).rejects.toMatchObject({ code: "HOMEWORK_VIDEO_NO_SPEECH" });
  });

  it("does not resend audio chunks that were already recognized as silent", async () => {
    const { dependencies, transcribe } = fakeDependencies({ durationSeconds: 12 });
    await expect(transcribeHomeworkVideo({
      videoUrl: "https://storage.example/silence.mp4",
      providers: [{ provider: "openai", apiKey: "test-center-key" }],
      existingSegments: [{ index: 0, startSeconds: 0, endSeconds: 12, text: "" }],
    }, dependencies)).rejects.toMatchObject({ code: "HOMEWORK_VIDEO_NO_SPEECH" });
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("marks API failures for the worker to retry without exposing provider details", async () => {
    const { dependencies } = fakeDependencies({
      failWith: Object.assign(new Error("secret provider response"), { status: 503 }),
    });
    await expect(transcribeHomeworkVideo({
      videoUrl: "https://storage.example/temporary-api-error.mp4",
      providers: [
        { provider: "openai", apiKey: "openai-key" },
        { provider: "gemini", apiKey: "gemini-key" },
        { provider: "groq", apiKey: "groq-key" },
      ],
    }, dependencies)).rejects.toMatchObject({
      code: "AI_STT_PROVIDERS_FAILED",
      retryable: true,
      message: "Các nhà cung cấp Speech-to-Text hiện không xử lý được đoạn âm thanh.",
    });
  });

  it("falls back from OpenAI to Gemini and Groq only after provider failures", async () => {
    const { dependencies, transcribe } = fakeDependencies({ failProviders: ["openai", "gemini"] });
    const result = await transcribeHomeworkVideo({
      videoUrl: "https://storage.example/provider-fallback.mp4",
      providers: [
        { provider: "openai", apiKey: "openai-key" },
        { provider: "gemini", apiKey: "gemini-key" },
        { provider: "groq", apiKey: "groq-key" },
      ],
    }, dependencies);

    expect(transcribe.mock.calls.map(([, provider]) => provider.provider)).toEqual(["openai", "gemini", "groq"]);
    expect(result.transcript).toBe("Segment 1");
    expect(result.providersUsed).toEqual(["groq"]);
    expect(result.fallbackUsed).toBe(true);
    expect(result.segments[0]).toMatchObject({ provider: "groq", model: "groq-test-model" });
  });

  it("stops after the first successful provider and avoids unnecessary AI charges", async () => {
    const { dependencies, transcribe } = fakeDependencies();
    const result = await transcribeHomeworkVideo({
      videoUrl: "https://storage.example/provider-success.mp4",
      providers: [
        { provider: "openai", apiKey: "openai-key" },
        { provider: "gemini", apiKey: "gemini-key" },
        { provider: "groq", apiKey: "groq-key" },
      ],
    }, dependencies);

    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(transcribe.mock.calls.map(([, provider]) => provider.provider)).toEqual(["openai"]);
    expect(result.providersUsed).toEqual(["openai"]);
    expect(result.fallbackUsed).toBe(false);
  });

  it("warns every teacher to check noisy or multi-speaker transcripts", () => {
    const warnings = getHomeworkVideoTranscriptWarnings([
      { index: 0, startSeconds: 0, endSeconds: 8, text: "Speaker one. Speaker two." },
      { index: 1, startSeconds: 8, endSeconds: 16, text: "" },
    ]);
    expect(warnings.join(" ")).toContain("không cung cấp điểm tin cậy");
    expect(warnings.join(" ")).toContain("nhiều người");
    expect(warnings.join(" ")).toContain("không nhận diện được lời nói");
    expect(warnings.join(" ")).toContain("không chấm phát âm");
  });

  it("rejects videos beyond the configured processing duration", async () => {
    const { dependencies } = fakeDependencies({
      durationSeconds: MAX_HOMEWORK_VIDEO_DURATION_SECONDS + 1,
    });
    await expect(transcribeHomeworkVideo({
      videoUrl: "https://storage.example/too-long.mp4",
      providers: [{ provider: "openai", apiKey: "test-center-key" }],
    }, dependencies)).rejects.toMatchObject({ code: "HOMEWORK_VIDEO_TOO_LONG" });
  });
});
