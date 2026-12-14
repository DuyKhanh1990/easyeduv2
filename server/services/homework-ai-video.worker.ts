import { randomUUID } from "node:crypto";
import { pool } from "../db";
import { cleanupStaleHomeworkVideoTempDirs } from "./homework-video-transcription.service";

const POLL_INTERVAL_MS = 5_000;
const HEARTBEAT_INTERVAL_MS = 20_000;
const LEASE_DURATION_MS = 90_000;
const MAX_ATTEMPTS = 3;

interface ClaimedVideoReview {
  id: string;
  leaseToken: string;
  attempts: number;
}

interface WorkerOptions {
  processReview: (reviewId: string, leaseToken: string) => Promise<void>;
  formatError: (error: unknown) => { code: string; message: string; retryable: boolean };
}

type QueryRunner = (
  query: string,
  values?: unknown[],
) => Promise<{ rows: any[]; rowCount?: number | null }>;

let workerStarted = false;
let workerBusy = false;

export async function claimNextHomeworkAIVideoReview(
  queryRunner: QueryRunner = (query, values) => pool.query(query, values),
): Promise<ClaimedVideoReview | null> {
  const leaseToken = randomUUID();
  const result = await queryRunner(
    `WITH next_review AS (
       SELECT id
       FROM homework_ai_reviews
        WHERE source_type IN ('video', 'combined')
         AND decision_status = 'draft'
         AND (
           (
             status = 'queued'
             AND COALESCE(
               NULLIF(speech_analysis #>> '{processing,nextAttemptAt}', '')::timestamptz,
               '-infinity'::timestamptz
             ) <= NOW()
             AND COALESCE(NULLIF(speech_analysis #>> '{processing,attempts}', '')::int, 0) < $2
           )
           OR (
             status = 'processing'
             AND COALESCE(
               NULLIF(speech_analysis #>> '{processing,leaseExpiresAt}', '')::timestamptz,
               updated_at + INTERVAL '90 seconds'
             ) < NOW()
           )
         )
       ORDER BY created_at
       LIMIT 1
       FOR UPDATE SKIP LOCKED
     )
     UPDATE homework_ai_reviews AS review
     SET status = 'processing',
         speech_analysis = COALESCE(review.speech_analysis, '{}'::jsonb) ||
           jsonb_build_object(
             'processing',
             COALESCE(review.speech_analysis->'processing', '{}'::jsonb) ||
               jsonb_build_object(
                 'leaseToken', $1::text,
                 'leaseExpiresAt', NOW() + ($3::int * INTERVAL '1 millisecond'),
                 'nextAttemptAt', NULL,
                 'attempts', COALESCE(NULLIF(review.speech_analysis #>> '{processing,attempts}', '')::int, 0) + 1,
                 'stage', 'claimed'
               )
           ),
         updated_at = NOW(),
         error_code = NULL,
         error_message = NULL
     FROM next_review
     WHERE review.id = next_review.id
     RETURNING review.id::text AS id,
       review.speech_analysis #>> '{processing,leaseToken}' AS "leaseToken",
       (review.speech_analysis #>> '{processing,attempts}')::int AS attempts`,
    [leaseToken, MAX_ATTEMPTS, LEASE_DURATION_MS],
  );
  return result.rows[0] as ClaimedVideoReview | undefined ?? null;
}

async function heartbeatVideoReview(reviewId: string, leaseToken: string): Promise<boolean> {
  const result = await pool.query(
    `UPDATE homework_ai_reviews
     SET speech_analysis = jsonb_set(
           COALESCE(speech_analysis, '{}'::jsonb),
           '{processing}',
           COALESCE(speech_analysis->'processing', '{}'::jsonb) ||
             jsonb_build_object(
               'leaseExpiresAt', NOW() + ($3::int * INTERVAL '1 millisecond'),
               'heartbeatAt', NOW()
             ),
           true
         ),
         updated_at = NOW()
     WHERE id = $1
       AND status = 'processing'
       AND speech_analysis #>> '{processing,leaseToken}' = $2`,
    [reviewId, leaseToken, LEASE_DURATION_MS],
  );
  return result.rowCount === 1;
}

export async function finishFailedHomeworkAIVideoReview(
  job: ClaimedVideoReview,
  error: unknown,
  formatError: WorkerOptions["formatError"],
  queryRunner: QueryRunner = (query, values) => pool.query(query, values),
): Promise<void> {
  const formatted = formatError(error);
  const canRetry = formatted.retryable && job.attempts < MAX_ATTEMPTS;
  const retryDelayMs = job.attempts === 1 ? 30_000 : 120_000;
  const result = await queryRunner(
    `UPDATE homework_ai_reviews
     SET status = $3,
         speech_analysis = jsonb_set(
           COALESCE(speech_analysis, '{}'::jsonb),
           '{processing}',
           COALESCE(speech_analysis->'processing', '{}'::jsonb) ||
             jsonb_build_object(
               'stage', $4::text,
               'leaseToken', NULL,
               'leaseExpiresAt', NULL,
               'nextAttemptAt', CASE WHEN $5::boolean THEN NOW() + ($6::int * INTERVAL '1 millisecond') ELSE NULL END,
               'lastFailureAt', NOW()
             ),
           true
         ),
         error_code = $7,
         error_message = $8,
         completed_at = CASE WHEN $5::boolean THEN NULL ELSE NOW() END,
         updated_at = NOW()
     WHERE id = $1
       AND status = 'processing'
       AND speech_analysis #>> '{processing,leaseToken}' = $2`,
    [
      job.id,
      job.leaseToken,
      canRetry ? "queued" : "failed",
      canRetry ? "retry_wait" : "failed",
      canRetry,
      retryDelayMs,
      formatted.code,
      formatted.message,
    ],
  );
  if (result.rowCount === 0) {
    console.warn("[Homework video AI] Failed job result ignored after lease changed.");
  }
}

async function runClaimedJob(job: ClaimedVideoReview, options: WorkerOptions): Promise<void> {
  let leaseLost = false;
  const heartbeat = setInterval(() => {
    void heartbeatVideoReview(job.id, job.leaseToken)
      .then((owned) => {
        if (!owned) leaseLost = true;
      })
      .catch(() => {
        // A later heartbeat may recover a temporary database issue; the lease
        // will still prevent another worker from claiming this job meanwhile.
      });
  }, HEARTBEAT_INTERVAL_MS);
  heartbeat.unref?.();

  try {
    await options.processReview(job.id, job.leaseToken);
    if (leaseLost) {
      console.warn("[Homework video AI] Job processing ended after lease ownership changed.");
    }
  } catch (error) {
    if (leaseLost) return;
    await finishFailedHomeworkAIVideoReview(job, error, options.formatError);
  } finally {
    clearInterval(heartbeat);
  }
}

async function poll(options: WorkerOptions): Promise<void> {
  if (workerBusy) return;
  workerBusy = true;
  try {
    const job = await claimNextHomeworkAIVideoReview();
    if (job && job.attempts > MAX_ATTEMPTS) {
      const exhausted = new Error("Worker đã khởi động lại quá nhiều lần trong khi xử lý video.");
      (exhausted as any).code = "WORKER_RESTART_EXHAUSTED";
      await finishFailedHomeworkAIVideoReview(job, exhausted, options.formatError);
    } else if (job) {
      await runClaimedJob(job, options);
    }
  } catch (error: any) {
    console.error("[Homework video AI] Worker poll failed:", error?.code || "WORKER_ERROR");
  } finally {
    workerBusy = false;
  }
}

export function startHomeworkAIVideoWorker(options: WorkerOptions): void {
  if (workerStarted) return;
  workerStarted = true;
  void cleanupStaleHomeworkVideoTempDirs().catch(() => undefined);
  const timer = setInterval(() => void poll(options), POLL_INTERVAL_MS);
  timer.unref?.();
  void poll(options);
  console.info("[Homework video AI] Background worker started.");
}

