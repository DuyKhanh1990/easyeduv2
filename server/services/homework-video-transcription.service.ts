import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { GoogleGenAI } from "@google/genai";
import OpenAI, { toFile } from "openai";
import { downloadPortalUploadToDisk } from "../lib/s3";

const execFileAsync = promisify(execFile);
const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const FFPROBE = process.env.FFPROBE_PATH || "ffprobe";

export const MAX_HOMEWORK_VIDEO_BYTES = 200 * 1024 * 1024;
export const MAX_HOMEWORK_VIDEO_DURATION_SECONDS = 60 * 60;
export const MAX_HOMEWORK_AUDIO_CHUNK_SECONDS = 8 * 60;
export const HOMEWORK_VIDEO_STT_PROVIDER_ORDER = ["openai", "gemini", "groq"] as const;

export type HomeworkVideoSTTProviderName = typeof HOMEWORK_VIDEO_STT_PROVIDER_ORDER[number];

export interface HomeworkVideoSTTProviderConfig {
  provider: HomeworkVideoSTTProviderName;
  apiKey: string;
}

export interface HomeworkVideoAudioSegment {
  index: number;
  startSeconds: number;
  endSeconds: number;
  text: string;
  provider?: HomeworkVideoSTTProviderName;
  model?: string;
}

interface AudioRange {
  index: number;
  startSeconds: number;
  endSeconds: number;
}

interface VideoProbe {
  durationSeconds: number;
  hasAudio: boolean;
}

export interface HomeworkVideoTranscription {
  transcript: string;
  segments: HomeworkVideoAudioSegment[];
  durationSeconds: number;
  model: string;
  providersUsed: HomeworkVideoSTTProviderName[];
  fallbackUsed: boolean;
  warnings: string[];
}

export interface HomeworkVideoTranscriptionDependencies {
  createTempDir: () => Promise<string>;
  download: (videoUrl: string, destination: string, maxBytes: number) => Promise<void>;
  probe: (filePath: string) => Promise<VideoProbe>;
  findSilenceBoundaries: (filePath: string) => Promise<number[]>;
  extractAudioChunk: (sourcePath: string, outputPath: string, range: AudioRange) => Promise<void>;
  readChunk: (filePath: string) => Promise<Buffer>;
  transcribeChunk: (
    audioBuffer: Buffer,
    provider: HomeworkVideoSTTProviderConfig,
  ) => Promise<{ text: string; model: string }>;
  removeTempDir: (dirPath: string) => Promise<void>;
}

function codedError(code: string, message: string): Error {
  const error = new Error(message);
  (error as any).code = code;
  return error;
}

function videoProcessingError(code: string, message: string): never {
  throw codedError(code, message);
}

export function buildHomeworkVideoAudioRanges(
  durationSeconds: number,
  silenceEndSeconds: number[] = [],
  maxChunkSeconds = MAX_HOMEWORK_AUDIO_CHUNK_SECONDS,
): AudioRange[] {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0 || maxChunkSeconds <= 0) return [];
  const silences = silenceEndSeconds
    .filter((time) => Number.isFinite(time) && time > 0 && time < durationSeconds)
    .sort((a, b) => a - b);
  const ranges: AudioRange[] = [];
  let startSeconds = 0;

  while (startSeconds < durationSeconds) {
    const targetEnd = Math.min(durationSeconds, startSeconds + maxChunkSeconds);
    let endSeconds = targetEnd;
    if (targetEnd < durationSeconds) {
      const candidates = silences.filter((time) =>
        time >= startSeconds + 60 &&
        time >= targetEnd - 45 &&
        time <= targetEnd + 30
      );
      if (candidates.length) {
        endSeconds = candidates.reduce((best, current) =>
          Math.abs(current - targetEnd) < Math.abs(best - targetEnd) ? current : best
        );
      }
    }
    if (endSeconds <= startSeconds) break;
    ranges.push({ index: ranges.length, startSeconds, endSeconds });
    startSeconds = endSeconds;
  }
  return ranges;
}

function parseSilenceEnds(stderr: string): number[] {
  return [...stderr.matchAll(/silence_end:\s*([\d.]+)/g)]
    .map((match) => Number(match[1]))
    .filter(Number.isFinite);
}

async function probeVideo(filePath: string): Promise<VideoProbe> {
  let output: string;
  try {
    ({ stdout: output } = await execFileAsync(FFPROBE, [
      "-v", "error",
      "-show_entries", "format=duration:stream=codec_type,duration",
      "-of", "json",
      filePath,
    ], { timeout: 30_000, maxBuffer: 1024 * 1024 }));
  } catch {
    return videoProcessingError("HOMEWORK_VIDEO_UNREADABLE", "Không đọc được thông tin video.");
  }

  try {
    const parsed = JSON.parse(output) as {
      format?: { duration?: string };
      streams?: Array<{ codec_type?: string; duration?: string }>;
    };
    const streams = parsed.streams ?? [];
    const audioStream = streams.find((stream) => stream.codec_type === "audio");
    const rawDuration = parsed.format?.duration ?? audioStream?.duration;
    const durationSeconds = Number(rawDuration);
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
      return videoProcessingError("HOMEWORK_VIDEO_UNREADABLE", "Không xác định được thời lượng video.");
    }
    if (!audioStream) {
      return videoProcessingError("HOMEWORK_VIDEO_NO_AUDIO", "Video không có luồng âm thanh.");
    }
    if (durationSeconds > MAX_HOMEWORK_VIDEO_DURATION_SECONDS) {
      return videoProcessingError(
        "HOMEWORK_VIDEO_TOO_LONG",
        `Video dài hơn giới hạn ${MAX_HOMEWORK_VIDEO_DURATION_SECONDS / 60} phút.`,
      );
    }
    return { durationSeconds, hasAudio: true };
  } catch (error: any) {
    if (error?.code?.startsWith?.("HOMEWORK_VIDEO_")) throw error;
    return videoProcessingError("HOMEWORK_VIDEO_UNREADABLE", "Không phân tích được video.");
  }
}

async function findSilenceBoundaries(filePath: string): Promise<number[]> {
  try {
    const result = await execFileAsync(FFMPEG, [
      "-nostdin",
      "-hide_banner",
      "-i", filePath,
      "-vn",
      "-af", "silencedetect=noise=-35dB:d=0.45",
      "-f", "null",
      "-",
    ], { timeout: 15 * 60_000, maxBuffer: 4 * 1024 * 1024 });
    return parseSilenceEnds(result.stderr ?? "");
  } catch (error: any) {
    // Silence detection only improves chunk boundaries; fall back to contiguous
    // fixed-duration ranges if this optional analysis fails.
    return parseSilenceEnds(String(error?.stderr ?? ""));
  }
}

async function extractAudioChunk(
  sourcePath: string,
  outputPath: string,
  range: AudioRange,
): Promise<void> {
  try {
    await execFileAsync(FFMPEG, [
      "-nostdin",
      "-v", "error",
      "-y",
      "-ss", range.startSeconds.toFixed(3),
      "-i", sourcePath,
      "-t", (range.endSeconds - range.startSeconds).toFixed(3),
      "-vn",
      "-ac", "1",
      "-ar", "16000",
      "-c:a", "libmp3lame",
      "-b:a", "48k",
      outputPath,
    ], { timeout: 15 * 60_000, maxBuffer: 1024 * 1024 });
  } catch {
    videoProcessingError("HOMEWORK_VIDEO_AUDIO_EXTRACTION_FAILED", "Không tách được âm thanh từ video.");
  }
}

async function transcribeAudioChunk(
  audioBuffer: Buffer,
  provider: HomeworkVideoSTTProviderConfig,
): Promise<{ text: string; model: string }> {
  if (provider.provider === "openai") {
    const model = "gpt-transcribe";
    const client = new OpenAI({ apiKey: provider.apiKey, maxRetries: 0 });
    const file = await toFile(audioBuffer, "homework-audio.mp3");
    const response = await client.audio.transcriptions.create({
      file,
      model,
      response_format: "json",
    });
    return { text: response.text, model };
  }

  if (provider.provider === "groq") {
    const model = "whisper-large-v3-turbo";
    const client = new OpenAI({
      apiKey: provider.apiKey,
      baseURL: "https://api.groq.com/openai/v1",
      maxRetries: 0,
    });
    const file = await toFile(audioBuffer, "homework-audio.mp3");
    const response = await client.audio.transcriptions.create({
      file,
      model,
      response_format: "json",
    });
    return { text: response.text, model };
  }

  const model = "gemini-4-hydrogen";
  const client = new GoogleGenAI({ apiKey: provider.apiKey });
  const response = await client.models.generateContent({
    model,
    contents: [{
      role: "user",
      parts: [
        {
          text: [
            "Transcribe the spoken words in this audio exactly.",
            "Keep the original language; do not translate, summarize, or add speaker labels.",
            "Return only the transcript. If no intelligible speech is audible, return an empty response.",
          ].join(" "),
        },
        {
          inlineData: {
            mimeType: "audio/mpeg",
            data: audioBuffer.toString("base64"),
          },
        },
      ],
    }],
  });
  return { text: response.text?.trim() ?? "", model };
}

function isRetryableSTTProviderError(error: unknown): boolean {
  const source = error as any;
  const status = Number(source?.status ?? source?.statusCode ?? source?.response?.status ?? 0);
  const code = String(source?.code ?? "").toLowerCase();
  const message = String(source?.message ?? "").toLowerCase();
  const quotaExhausted = /credit|billing|quota|insufficient/.test(`${code} ${message}`);
  if (quotaExhausted) return false;
  return [408, 425, 429, 500, 502, 503, 504].includes(status) ||
    /^(econnreset|econnrefused|etimedout|eai_again|enetunreach)$/.test(code);
}

const defaultTranscriptionDependencies: HomeworkVideoTranscriptionDependencies = {
  createTempDir: () => fs.mkdtemp(path.join(os.tmpdir(), "homework-video-ai-")),
  download: downloadPortalUploadToDisk,
  probe: probeVideo,
  findSilenceBoundaries,
  extractAudioChunk,
  readChunk: (filePath) => fs.readFile(filePath),
  transcribeChunk: transcribeAudioChunk,
  removeTempDir: (dirPath) => fs.rm(dirPath, { recursive: true, force: true }),
};

export function getHomeworkVideoTranscriptWarnings(
  segments: HomeworkVideoAudioSegment[],
  providersUsed: HomeworkVideoSTTProviderName[] = [],
  fallbackUsed = false,
): string[] {
  const warnings = [
    "Dịch vụ Speech-to-Text không cung cấp điểm tin cậy; giáo viên cần đối chiếu transcript với video gốc trước khi xác nhận.",
    "Transcript không phân biệt chắc chắn người nói. Nếu video có nhiều người, giáo viên cần kiểm tra đúng phần lời của học viên.",
    "Giai đoạn này chỉ đánh giá nội dung transcript; không chấm phát âm, trọng âm hoặc ngữ điệu.",
  ];
  if (segments.some((segment) => !segment.text.trim())) {
    warnings.push("Có đoạn âm thanh không nhận diện được lời nói; hãy kiểm tra các mốc thời gian tương ứng trong video.");
  }
  if (fallbackUsed || providersUsed.length > 1 || providersUsed.some((provider) => provider !== "openai")) {
    warnings.push(`Đã dùng Speech-to-Text: ${providersUsed.join(", ")}.`);
  }
  return warnings;
}

export async function transcribeHomeworkVideo(input: {
  videoUrl: string;
  providers: HomeworkVideoSTTProviderConfig[];
  existingSegments?: HomeworkVideoAudioSegment[];
  existingProvider?: string | null;
  onSegment?: (segments: HomeworkVideoAudioSegment[]) => Promise<void>;
}, dependencies: Partial<HomeworkVideoTranscriptionDependencies> = {}): Promise<HomeworkVideoTranscription> {
  const deps = { ...defaultTranscriptionDependencies, ...dependencies };
  const providers = HOMEWORK_VIDEO_STT_PROVIDER_ORDER
    .map((providerName) => input.providers.find((provider) =>
      provider.provider === providerName && provider.apiKey.trim()
    ))
    .filter((provider): provider is HomeworkVideoSTTProviderConfig => !!provider);
  if (!providers.length) {
    return videoProcessingError(
      "AI_STT_NOT_CONFIGURED",
      "Chưa có API Key OpenAI, Gemini hoặc Groq đang hoạt động cho Speech-to-Text.",
    );
  }

  const tempDir = await deps.createTempDir();
  const sourcePath = path.join(tempDir, "source-video");
  try {
    await deps.download(input.videoUrl, sourcePath, MAX_HOMEWORK_VIDEO_BYTES);
    const probe = await deps.probe(sourcePath);
    if (probe.durationSeconds > MAX_HOMEWORK_VIDEO_DURATION_SECONDS) {
      return videoProcessingError(
        "HOMEWORK_VIDEO_TOO_LONG",
        `Video dài hơn giới hạn ${MAX_HOMEWORK_VIDEO_DURATION_SECONDS / 60} phút.`,
      );
    }
    if (!probe.hasAudio) {
      return videoProcessingError("HOMEWORK_VIDEO_NO_AUDIO", "Video không có luồng âm thanh.");
    }
    const silenceEnds = await deps.findSilenceBoundaries(sourcePath);
    const ranges = buildHomeworkVideoAudioRanges(probe.durationSeconds, silenceEnds);
    if (!ranges.length) {
      return videoProcessingError("HOMEWORK_VIDEO_UNREADABLE", "Không tạo được các đoạn âm thanh cần nhận diện.");
    }

    const segments: HomeworkVideoAudioSegment[] = [];
    const providersUsed = new Set<HomeworkVideoSTTProviderName>();
    let fallbackUsed = false;
    let encounteredProviderFailure = false;
    for (const range of ranges) {
      const cached = input.existingSegments?.find((segment) =>
        segment.index === range.index &&
        Math.abs(segment.startSeconds - range.startSeconds) < 0.5 &&
        Math.abs(segment.endSeconds - range.endSeconds) < 0.5
      );
      let text = cached?.text ?? "";
      let usedProvider = cached?.provider;
      let usedModel = cached?.model;
      if (!cached) {
        const chunkPath = path.join(tempDir, `audio-${String(range.index).padStart(3, "0")}.mp3`);
        await deps.extractAudioChunk(sourcePath, chunkPath, range);
        const chunkBuffer = await deps.readChunk(chunkPath);
        let emptyTranscript: { provider: HomeworkVideoSTTProviderName; model: string } | null = null;
        const failures: Array<{ provider: HomeworkVideoSTTProviderName; retryable: boolean }> = [];
        for (const [providerIndex, provider] of providers.entries()) {
          try {
            const transcription = await deps.transcribeChunk(chunkBuffer, provider);
            text = transcription.text.trim();
            usedProvider = provider.provider;
            usedModel = transcription.model;
            if (text) {
              if (providerIndex > 0 || encounteredProviderFailure) fallbackUsed = true;
              break;
            }
            emptyTranscript = { provider: provider.provider, model: transcription.model };
          } catch (error) {
            encounteredProviderFailure = true;
            failures.push({
              provider: provider.provider,
              retryable: isRetryableSTTProviderError(error),
            });
          }
        }
        if (!text && emptyTranscript) {
          usedProvider = emptyTranscript.provider;
          usedModel = emptyTranscript.model;
        } else if (!text && failures.length === providers.length) {
          const error = new Error("Các nhà cung cấp Speech-to-Text hiện không xử lý được đoạn âm thanh.");
          (error as any).code = "AI_STT_PROVIDERS_FAILED";
          (error as any).retryable = failures.some((failure) => failure.retryable);
          (error as any).homeworkTranscriptionFailures = failures.map(({ provider, retryable }) => ({ provider, retryable }));
          throw error;
        }
      }
      if (usedProvider) providersUsed.add(usedProvider);
      else if (
        input.existingProvider &&
        HOMEWORK_VIDEO_STT_PROVIDER_ORDER.includes(input.existingProvider as HomeworkVideoSTTProviderName)
      ) {
        providersUsed.add(input.existingProvider as HomeworkVideoSTTProviderName);
      }
      segments.push({
        index: range.index,
        startSeconds: range.startSeconds,
        endSeconds: range.endSeconds,
        text,
        ...(usedProvider ? { provider: usedProvider } : {}),
        ...(usedModel ? { model: usedModel } : {}),
      });
      await input.onSegment?.([...segments]);
    }

    const transcript = segments.map((segment) => segment.text).filter(Boolean).join("\n\n");
    if (!transcript.trim()) {
      return videoProcessingError(
        "HOMEWORK_VIDEO_NO_SPEECH",
        "AI không nhận diện được lời nói trong video. Hãy kiểm tra âm thanh/video trước khi chấm.",
      );
    }
    return {
      transcript,
      segments,
      durationSeconds: probe.durationSeconds,
      model: [...new Set(segments.map((segment) => segment.model).filter(Boolean))].join(", ") || "unknown",
      providersUsed: [...providersUsed],
      fallbackUsed,
      warnings: getHomeworkVideoTranscriptWarnings(segments, [...providersUsed], fallbackUsed),
    };
  } finally {
    await deps.removeTempDir(tempDir).catch(() => undefined);
  }
}

export async function cleanupStaleHomeworkVideoTempDirs(maxAgeMs = 24 * 60 * 60 * 1000): Promise<void> {
  const now = Date.now();
  const entries = await fs.readdir(os.tmpdir(), { withFileTypes: true }).catch(() => []);
  await Promise.all(entries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("homework-video-ai-"))
    .map(async (entry) => {
      const dirPath = path.join(os.tmpdir(), entry.name);
      const stat = await fs.stat(dirPath).catch(() => null);
      if (stat && now - stat.mtimeMs > maxAgeMs) {
        await fs.rm(dirPath, { recursive: true, force: true }).catch(() => undefined);
      }
    }));
}
