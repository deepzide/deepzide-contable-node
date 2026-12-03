/**
 * Receiving the service's webhooks: verify them before trusting a single byte (Standard Webhooks).
 *
 * The service signs `<webhook-id>.<webhook-timestamp>.<body>` with HMAC-SHA256 and the subscription's secret
 * (`whsec_<base64>`) and sends `webhook-signature: v1,<base64>`; during the 24 hours after a rotation there are
 * two signatures, separated by a space. The receiver must:
 *
 * 1. verify the signature over the **raw** body (before parsing it) and the timestamp (5 minutes);
 * 2. be idempotent by `webhook-id`: the same event may arrive more than once;
 * 3. answer 2xx once applied, 409 when it lacks a dependency (the service retries), quickly (10 s).
 *
 * @module
 */

import { fromBase64, toBase64, utf8 } from "./encoding.js";
import { WebhookVerificationError } from "./errors.js";
import type { Sobre } from "./types.js";

const PREFIX = "whsec_";
/** How old (or how far in the future) a webhook may be, in seconds: older ones are replays. */
export const TOLERANCE_SECONDS = 5 * 60;

/** The request's headers: a fetch `Headers`, or a plain object such as Node's `IncomingHttpHeaders`, in any case. */
export type WebhookHeaders = Headers | Record<string, string | readonly string[] | undefined>;

export interface VerifyOptions {
  /** Seconds of tolerance for the timestamp (default 300). */
  toleranceSeconds?: number;
  /** The current time in seconds since the epoch (for tests). */
  now?: number;
}

type HmacKey = Awaited<ReturnType<typeof globalThis.crypto.subtle.importKey>>;

async function hmacKey(secret: string): Promise<HmacKey> {
  const raw = fromBase64(secret.startsWith(PREFIX) ? secret.slice(PREFIX.length) : secret);
  if (raw === null) {
    throw new TypeError("A webhook secret is 'whsec_' followed by base64.");
  }
  return globalThis.crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

function signedContent(messageId: string, timestamp: number, body: string | Uint8Array): Uint8Array {
  const head = utf8(`${messageId}.${timestamp}.`);
  const payload = utf8(body);
  const content = new Uint8Array(head.length + payload.length);
  content.set(head);
  content.set(payload, head.length);
  return content;
}

/** The `v1` signature of a message (what the service sends; useful in the receiver's tests). */
export async function sign(
  secret: string,
  messageId: string,
  timestamp: number,
  body: string | Uint8Array,
): Promise<string> {
  const key = await hmacKey(secret);
  const signature = await globalThis.crypto.subtle.sign("HMAC", key, signedContent(messageId, timestamp, body));
  return `v1,${toBase64(new Uint8Array(signature))}`;
}

function header(headers: WebhookHeaders, name: string): string {
  let value: string | readonly string[] | null | undefined;
  if (headers instanceof Headers) {
    value = headers.get(name);
  } else {
    const key = Object.keys(headers).find((candidate) => candidate.toLowerCase() === name);
    value = key === undefined ? undefined : headers[key];
  }
  if (value === null || value === undefined) {
    throw new WebhookVerificationError(`Missing header ${name}.`);
  }
  return typeof value === "string" ? value : value.join(" ");
}

/**
 * Check the signature and the timestamp, and return the event (`Sobre`).
 *
 * `secrets`: the subscription's secret, or several (the current and the previous one while you rotate it on your
 * side). `headers`: the request's headers, any case. `body`: the **raw** body, as it arrived (bytes, or the exact
 * text). Rejects with `WebhookVerificationError`; answer 400 then.
 */
export async function verifyWebhook(
  secrets: string | readonly string[],
  headers: WebhookHeaders,
  body: string | Uint8Array,
  options: VerifyOptions = {},
): Promise<Sobre> {
  const messageId = header(headers, "webhook-id");
  const rawTimestamp = header(headers, "webhook-timestamp");
  const signatures = header(headers, "webhook-signature").split(/\s+/);
  if (!/^\d+$/.test(rawTimestamp.trim())) {
    throw new WebhookVerificationError("Invalid webhook-timestamp.");
  }
  const timestamp = Number(rawTimestamp.trim());
  const now = options.now ?? Date.now() / 1000;
  if (Math.abs(now - timestamp) > (options.toleranceSeconds ?? TOLERANCE_SECONDS)) {
    throw new WebhookVerificationError("The webhook timestamp is too old or in the future.");
  }
  const received = signatures
    .filter((item) => item.startsWith("v1,"))
    .map((item) => fromBase64(item.slice(3)))
    .filter((item): item is Uint8Array => item !== null);
  const content = signedContent(messageId, timestamp, body);
  let verified = false;
  for (const secret of typeof secrets === "string" ? [secrets] : secrets) {
    const key = await hmacKey(secret);
    for (const signature of received) {
      // subtle.verify compares in constant time.
      if (await globalThis.crypto.subtle.verify("HMAC", key, signature, content)) {
        verified = true;
      }
    }
  }
  if (!verified) {
    throw new WebhookVerificationError("The webhook signature does not match.");
  }
  let event: unknown;
  try {
    event = JSON.parse(new TextDecoder().decode(utf8(body)));
  } catch {
    throw new WebhookVerificationError("The webhook body is not JSON.");
  }
  if (event === null || typeof event !== "object" || (event as { id?: unknown }).id !== messageId) {
    throw new WebhookVerificationError("The body is not the event the headers announce.");
  }
  return event as Sobre;
}
