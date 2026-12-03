/** Verifying the service's webhooks (Standard Webhooks). */

import assert from "node:assert/strict";
import { test } from "node:test";

import { signWebhook, verifyWebhook, type WebhookHeaders, WebhookVerificationError } from "../src/index.js";

const SECRET = `whsec_${btoa("k".repeat(24))}`;
const PREVIOUS = `whsec_${btoa("p".repeat(24))}`;
const NOW = 1_800_000_000;
const EVENT = { id: "evt-1", tipo: "documento.registrado", secuencia: 7, datos: { id: "d-1" } };
const BODY = JSON.stringify(EVENT);

function headers(signature: string, messageId = "evt-1", timestamp: number | string = NOW): Record<string, string> {
  return { "Webhook-Id": messageId, "Webhook-Timestamp": String(timestamp), "Webhook-Signature": signature };
}

test("a signed webhook returns its event, from text or bytes and any kind of headers", async () => {
  const signature = await signWebhook(SECRET, "evt-1", NOW, BODY);

  const fromText = await verifyWebhook(SECRET, headers(signature), BODY, { now: NOW + 30 });
  const fromBytes = await verifyWebhook(SECRET, new Headers(headers(signature)), new TextEncoder().encode(BODY), {
    now: NOW,
  });

  assert.deepEqual([fromText.tipo, fromText.secuencia], ["documento.registrado", 7]);
  assert.equal(fromBytes.id, "evt-1");
});

test("the signature is the one the service computes (Python SDK reference)", async () => {
  // What deepzide_contable.webhooks.sign gives for the same secret, id, timestamp and body.
  const expected = "v1,ElzibodrFkrcBqROsVwKdoAJCK4X/vI6sWRM7gFMkpk=";

  assert.equal(await signWebhook(SECRET, "evt-1", NOW, BODY), expected);
  assert.equal(await signWebhook(SECRET.slice("whsec_".length), "evt-1", NOW, BODY), expected);
});

test("during a rotation either secret verifies", async () => {
  const both = `${await signWebhook(SECRET, "evt-1", NOW, BODY)} ${await signWebhook(PREVIOUS, "evt-1", NOW, BODY)}`;

  assert.equal((await verifyWebhook(PREVIOUS, headers(both), BODY, { now: NOW })).id, "evt-1");
  const signed = headers(await signWebhook(SECRET, "evt-1", NOW, BODY));
  assert.equal((await verifyWebhook([PREVIOUS, SECRET], signed, BODY, { now: NOW })).id, "evt-1");
});

test("anything else is refused", async () => {
  const cases: [WebhookHeaders, string, RegExp][] = [
    [headers(await signWebhook(SECRET, "evt-1", NOW, BODY)), `${BODY} `, /signature/],
    [headers(await signWebhook(PREVIOUS, "evt-1", NOW, BODY)), BODY, /signature/],
    [headers("v2,abc"), BODY, /signature/],
    [headers("v1,not base64!"), BODY, /signature/],
    [headers(await signWebhook(SECRET, "evt-1", NOW - 600, BODY), "evt-1", NOW - 600), BODY, /too old/],
    [headers(await signWebhook(SECRET, "evt-1", NOW, BODY), "evt-1", "ayer"), BODY, /timestamp/],
    [{ "webhook-id": "evt-1" }, BODY, /Missing header webhook-timestamp/],
    [headers(await signWebhook(SECRET, "evt-2", NOW, BODY), "evt-2"), BODY, /not the event/],
    [headers(await signWebhook(SECRET, "evt-1", NOW, "nope")), "nope", /not JSON/],
  ];
  for (const [given, body, message] of cases) {
    await assert.rejects(verifyWebhook(SECRET, given, body, { now: NOW }), (error: unknown) => {
      assert.ok(error instanceof WebhookVerificationError);
      assert.match(error.message, message);
      return true;
    });
  }
});

test("a malformed secret is a configuration error", async () => {
  await assert.rejects(signWebhook("whsec_not base64!", "evt-1", NOW, BODY), TypeError);
});
