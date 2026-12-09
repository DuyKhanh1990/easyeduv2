import crypto from "node:crypto";
import type { Express, Request } from "express";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { sepayConnectionProfiles, sepayWebhookEvents } from "@shared/schema";
import { decrypt } from "../services/crypto.service";
import { processSePayWebhookEvent } from "../services/sepay/sepay-reconciliation.service";

const webhookPayloadSchema = z.object({
  id: z.union([z.string(), z.number().finite()])
    .transform((value) => String(value).trim())
    .pipe(z.string().min(1).max(150)),
  transferType: z.string().trim().transform((value) => value.toLowerCase()),
  transferAmount: z.union([z.number().finite(), z.string().trim().min(1).max(50)])
    .transform((value) => typeof value === "number" ? value : Number(value))
    .refine((value) => Number.isFinite(value) && value > 0),
  accountNumber: z.union([z.string(), z.number().finite()])
    .transform((value) => String(value).trim())
    .pipe(z.string().min(1).max(100)),
  subAccount: z.union([z.string(), z.number().finite()]).nullish()
    .transform((value) => value == null ? null : String(value).trim().slice(0, 150)),
  code: z.union([z.string(), z.number().finite()]).nullish()
    .transform((value) => value == null ? null : String(value).trim().slice(0, 150)),
  content: z.string().nullish().transform((value) => value ?? null),
  transactionDate: z.union([z.string(), z.number().finite()]).nullish()
    .transform((value) => value == null ? null : String(value).slice(0, 50)),
  referenceCode: z.union([z.string(), z.number().finite()]).nullish()
    .transform((value) => value == null ? null : String(value).trim().slice(0, 150)),
}).passthrough();

function cents(value: unknown): number {
  const amount = Number(value ?? 0);
  return Number.isFinite(amount) ? Math.round(amount * 100) : Number.NaN;
}

function verifySePaySignature(
  rawBody: Buffer,
  timestamp: string,
  signatureHeader: string | undefined,
  secret: string,
): boolean {
  if (!/^\d{10}$/.test(timestamp)) return false;
  const timestampSeconds = Number(timestamp);
  if (!Number.isSafeInteger(timestampSeconds)) return false;
  if (Math.abs(Math.floor(Date.now() / 1000) - timestampSeconds) > 300) return false;

  const match = signatureHeader?.match(/^sha256=([0-9a-f]{64})$/i);
  if (!match) return false;

  const signedPayload = Buffer.concat([Buffer.from(`${timestamp}.`, "utf8"), rawBody]);
  const expected = crypto.createHmac("sha256", secret).update(signedPayload).digest();
  const provided = Buffer.from(match[1], "hex");
  return expected.length === provided.length && crypto.timingSafeEqual(expected, provided);
}

export function registerSePayWebhookRoutes(app: Express) {
  app.post("/api/sepay/webhook/:profileId", async (req: Request, res) => {
    const profileId = z.string().uuid().safeParse(req.params.profileId);
    if (!profileId.success) return res.status(404).json({ success: false });

    const rawBody = (req as Request & { rawBody?: unknown }).rawBody;
    if (!Buffer.isBuffer(rawBody)) return res.status(400).json({ success: false });

    try {
      const [profile] = await db
        .select()
        .from(sepayConnectionProfiles)
        .where(eq(sepayConnectionProfiles.id, profileId.data));
      if (!profile) return res.status(404).json({ success: false });
      if (!profile.webhookSecretEncrypted) return res.status(503).json({ success: false });

      const timestamp = req.get("X-SePay-Timestamp") || "";
      const signature = req.get("X-SePay-Signature");
      const secret = decrypt(profile.webhookSecretEncrypted);
      if (!verifySePaySignature(rawBody, timestamp, signature, secret)) {
        return res.status(401).json({ success: false });
      }

      const parsed = webhookPayloadSchema.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ success: false });
      const payload = parsed.data;

      // Outgoing transfers do not settle tuition invoices. Acknowledge them so
      // SePay does not retry a notification the integration intentionally ignores.
      if (payload.transferType !== "in") return res.status(200).json({ success: true });

      const [inserted] = await db
        .insert(sepayWebhookEvents)
        .values({
          profileId: profile.id,
          providerTransactionId: payload.id,
          accountNumber: payload.accountNumber,
          subAccount: payload.subAccount,
          transferType: payload.transferType,
          transferAmount: String(payload.transferAmount),
          content: payload.content,
          paymentCode: payload.code,
          transactionDate: payload.transactionDate,
          referenceCode: payload.referenceCode,
        })
        .onConflictDoNothing({
          target: [sepayWebhookEvents.profileId, sepayWebhookEvents.providerTransactionId],
        })
        .returning({ id: sepayWebhookEvents.id });
      let eventId = inserted?.id;

      if (!eventId) {
        const [existing] = await db.select({
          id: sepayWebhookEvents.id,
          accountNumber: sepayWebhookEvents.accountNumber,
          transferAmount: sepayWebhookEvents.transferAmount,
          content: sepayWebhookEvents.content,
        }).from(sepayWebhookEvents).where(and(
          eq(sepayWebhookEvents.profileId, profile.id),
          eq(sepayWebhookEvents.providerTransactionId, payload.id),
        )).limit(1);
        if (!existing) throw new Error("SePay transaction could not be persisted");
        const samePayload =
          existing.accountNumber === payload.accountNumber &&
          cents(existing.transferAmount) === cents(payload.transferAmount) &&
          (existing.content ?? "") === (payload.content ?? "");
        if (!samePayload) {
          return res.status(409).json({ success: false });
        }
        eventId = existing.id;
      }

      await processSePayWebhookEvent(eventId);
      return res.status(200).json({ success: true });
    } catch (error) {
      console.error("[SePay webhook] Failed to authenticate or persist incoming event");
      return res.status(500).json({ success: false });
    }
  });
}
