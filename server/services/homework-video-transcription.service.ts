import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import OpenAI, { toFile } from "openai";
import { downloadPortalUploadToDisk } from "../lib/s3";

const execFileAsync = promisify(execFile);
const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const FFPROBE = process.env.FFPROBE_PATH || "ffprobe";

export const MAX_HOMEWORK_VIDEO_BYTES = 200 * 1024 * 1024;
export const MAX_HOMEWORK_VIDEO_DURATION_SECONDS = 60 * 60;
export const MAX_HOMEWORK_AUDIO_CHUNK_SECONDS = 8 * 60;

export interface HomeworkVideoAudioSegment {
  index: number;
  startSeconds: number;
  endSeconds: number;
  text: string;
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
  warnings: string[];
}

export interface HomeworkVideoTranscriptionDependencies {
  createTempDir: () => Promise<string>;
  download: (videoUrl: string, destination: string, maxBytes: number) => Promise<void>;
  probe: (filePath: string) => Promise<VideoProbe>;
  findSilenceBoundaries: (filePath: string) => Promise<number[]>;
  extractAudioChunk: (sourcePath: string, outputPath: string, range: AudioRange) => Promise<void>;
  readChunk: (filePath: string) => Promise<Buffer>;
  transcribeChunk: (audioBuffer: Buffer, apiKey: string) => Promise<{ text: string; model: string }>;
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

async function transcribeAudioChunk(audioBuffer: Buffer, apiKey: string): Promise<{ text: string; model: string }> {
  const client = new OpenAI({ apiKey, maxRetries: 0 });
  const file = await toFile(audioBuffer, "homework-audio.mp3");
  const response = await client.audio.transcriptions.create({
    file,
    model: "gpt-transcribe",
    response_format: "json",
  });
  return { text: response.text, model: "gpt-transcribe" };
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
): string[] {
  const warnings = [
    "Dịch vụ Speech-to-Text không cung cấp điểm tin cậy; giáo viên cần đối chiếu transcript với video gốc trước khi xác nhận.",
    "Transcript không phân biệt chắc chắn người nói. Nếu video có nhiều người, giáo viên cần kiểm tra đúng phần lời của học viên.",
    "Giai đoạn này chỉ đánh giá nội dung transcript; không chấm phát âm, trọng âm hoặc ngữ điệu.",
  ];
  if (segments.some((segment) => !segment.text.trim())) {
    warnings.push("Có đoạn âm thanh không nhận diện được lời nói; hãy kiểm tra các mốc thời gian tương ứng trong video.");
  }
  return warnings;
}

export async function transcribeHomeworkVideo(input: {
  videoUrl: string;
  openAiApiKey: string;
  existingSegments?: HomeworkVideoAudioSegment[];
  onSegment?: (segments: HomeworkVideoAudioSegment[]) => Promise<void>;
}, dependencies: Partial<HomeworkVideoTranscriptionDependencies> = {}): Promise<HomeworkVideoTranscription> {
  const deps = { ...defaultTranscriptionDependencies, ...dependencies };
  if (!input.openAiApiKey.trim()) {
    return videoProcessingError("AI_OPENAI_KEY_REQUIRED", "Trung tâm chưa cấu hình API Key OpenAI cho Speech-to-Text.");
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
    let model = "gpt-transcribe";
    for (const range of ranges) {
      const cached = input.existingSegments?.find((segment) =>
        segment.index === range.index &&
        Math.abs(segment.startSeconds - range.startSeconds) < 0.5 &&
        Math.abs(segment.endSeconds - range.endSeconds) < 0.5
      );
      let text = cached?.text ?? "";
      if (!cached) {
        const chunkPath = path.join(tempDir, `audio-${String(range.index).padStart(3, "0")}.mp3`);
        await deps.extractAudioChunk(sourcePath, chunkPath, range);
        const chunkBuffer = await deps.readChunk(chunkPath);
        const transcription = await deps.transcribeChunk(chunkBuffer, input.openAiApiKey);
        text = transcription.text.trim();
        model = transcription.model;
      }
      segments.push({
        index: range.index,
        startSeconds: range.startSeconds,
        endSeconds: range.endSeconds,
        text,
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
      model,
      warnings: getHomeworkVideoTranscriptWarnings(segments),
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
