/** A scripted fetch: records every request and answers from a queue (no network). */

import { ConnectorClient, type Fetch } from "../src/index.js";

export const BASE = "https://contable.test/api/connector";
export const ENTITY = "9b2f0000-0000-4000-8000-000000000001";

export interface Sent {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | undefined;
}

type Answer = (() => Response) | Error;

export function reply(status: number, body?: unknown, headers: Record<string, string> = {}): () => Response {
  return () => new Response(body === undefined ? null : JSON.stringify(body), { status, headers });
}

export function bytes(status: number, body: Uint8Array, headers: Record<string, string> = {}): () => Response {
  return () => new Response(body, { status, headers });
}

export const TOKEN = reply(200, { access_token: "tok-1", token_type: "Bearer", expires_in: 900, scope: "" });

export class FakeFetch {
  readonly answers: Answer[];
  readonly sent: Sent[] = [];
  readonly fetch: Fetch;

  constructor(answers: Answer[] = [TOKEN]) {
    this.answers = answers;
    this.fetch = async (url, init) => {
      this.sent.push({
        method: init.method ?? "GET",
        url,
        headers: { ...(init.headers as Record<string, string>) },
        body: init.body === undefined || init.body === null ? undefined : String(init.body),
      });
      const answer = this.answers.shift();
      if (answer === undefined) {
        throw new Error(`No answer scripted for ${url}`);
      }
      if (answer instanceof Error) {
        throw answer;
      }
      return answer();
    };
  }

  /** The requests other than the token's. */
  get api(): Sent[] {
    return this.sent.filter((request) => !request.url.endsWith("/oauth/token"));
  }

  get tokens(): Sent[] {
    return this.sent.filter((request) => request.url.endsWith("/oauth/token"));
  }
}

export function json(request: Sent | undefined): Record<string, unknown> {
  return JSON.parse(request?.body ?? "null") as Record<string, unknown>;
}

export interface Harness {
  client: ConnectorClient;
  fake: FakeFetch;
  sleeps: number[];
  clock: { now: number };
}

export function harness(options: { maxRetries?: number } = {}): Harness {
  const fake = new FakeFetch();
  const sleeps: number[] = [];
  const clock = { now: 1_000_000 };
  const client = new ConnectorClient({
    baseUrl: BASE,
    clientId: "dzc_org_abc",
    clientSecret: "dzs_secret",
    legalEntityId: ENTITY,
    fetch: fake.fetch,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    clock: () => clock.now,
    userAgent: "uruframe/7.6",
    ...options,
  });
  return { client, fake, sleeps, clock };
}

export async function collect<T>(items: AsyncIterable<T>): Promise<T[]> {
  const found: T[] = [];
  for await (const item of items) {
    found.push(item);
  }
  return found;
}
