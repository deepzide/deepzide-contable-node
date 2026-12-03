/**
 * The contract's conventions on the wire: JSON with amounts as decimal text, idempotency keys, base64.
 *
 * @module
 */

/**
 * JSON with the contract's conventions.
 *
 * - `bigint` goes as text.
 * - A `number` must be a safe integer (quantities, versions); a fraction would arrive rounded by binary floating
 *   point, so it is refused: send amounts as decimal text (`"1234.50"`) or with a decimal library (decimal.js,
 *   big.js…), whose `toJSON` already writes text.
 * - `Date` goes in ISO 8601 (its own `toJSON`).
 */
export function encode(payload: unknown): string {
  return JSON.stringify(payload, (key, value: unknown) => {
    if (typeof value === "bigint") {
      return value.toString();
    }
    if (typeof value === "number" && !Number.isSafeInteger(value)) {
      throw new TypeError(
        `${key || "value"}: ${value} is not an integer. Send amounts as decimal text ("1234.50") or with a decimal library.`,
      );
    }
    return value;
  });
}

/** A query value: `Date` in ISO 8601, anything else as text. */
export function queryValue(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

/** A path segment, encoded like the other SDKs do (everything but letters, digits and `-._~`). */
export function segment(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

const NAMESPACE_URL = "6ba7b8119dad11d180b400c04fd430c8";
const KEY_LIMIT = 128;
const KEY_HEAD = 63;

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function uuid5(name: string): Promise<string> {
  const namespace = Uint8Array.from(NAMESPACE_URL.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
  const content = new Uint8Array([...namespace, ...new TextEncoder().encode(name)]);
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-1", content)).slice(0, 16);
  digest[6] = ((digest[6] ?? 0) & 0x0f) | 0x50;
  digest[8] = ((digest[8] ?? 0) & 0x3f) | 0x80;
  return hex(digest);
}

/**
 * An idempotency key from stable parts (at most 128 characters, as the contract allows). A longer key keeps its
 * first 63 characters and a UUIDv5 of the whole: the same key the Python SDK builds from the same parts.
 */
export async function stableKey(...parts: unknown[]): Promise<string> {
  const key = parts.map(String).join(":");
  const characters = Array.from(key);
  if (characters.length <= KEY_LIMIT) {
    return key;
  }
  return `${characters.slice(0, KEY_HEAD).join("")}:${await uuid5(key)}`;
}

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/** Decode strict base64, or `null` when it is not. */
export function fromBase64(value: string): Uint8Array | null {
  if (value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
    return null;
  }
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

export function utf8(value: string | Uint8Array): Uint8Array {
  return typeof value === "string" ? new TextEncoder().encode(value) : value;
}
