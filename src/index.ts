/**
 * TypeScript and JavaScript client of the DeepZide accounting service's Connector SDK (contract
 * `contable-conector-v1`).
 *
 * ```ts
 * import { ConnectorClient } from "@deepzide/contable";
 *
 * const client = new ConnectorClient({ baseUrl, clientId, clientSecret, legalEntityId });
 * const result = await client.documents.create(documento);
 * ```
 *
 * No dependencies: `fetch` and Web Crypto (Node 20.19+, Bun, Deno). See the README for the full guide.
 *
 * @module
 */

export type {
  ApiResponse,
  CallOptions,
  ClientOptions,
  CostCenterResult,
  DocumentResult,
  EmissionResult,
  ErpEventResult,
  EventPage,
  Fetch,
  GoodsReceiptResult,
  OpenItemFilters,
  PurchaseOrderResult,
  ReadingFilters,
  ReplicaResult,
  RequestOptions,
  TreasuryResult,
  WriteOptions,
} from "./client.js";
export {
  ConnectorClient,
  Counterparties,
  Documents,
  Emissions,
  ErpEvents,
  Events,
  Masters,
  Purchases,
  Reading,
  Subscriptions,
  Treasury,
  WebAccess,
} from "./client.js";
export { encode, stableKey } from "./encoding.js";
export type { ConnectorErrorOptions, ErrorDeCampo } from "./errors.js";
export {
  AuthenticationError,
  ConflictError,
  ConnectorError,
  LockedError,
  NotFoundError,
  PermissionDeniedError,
  RateLimitedError,
  ServerError,
  TransportError,
  ValidationError,
  WebhookVerificationError,
} from "./errors.js";
export type * from "./types.js";
export { VERSION } from "./version.js";
export type { VerifyOptions, WebhookHeaders } from "./webhooks.js";
export { sign as signWebhook, TOLERANCE_SECONDS, verifyWebhook } from "./webhooks.js";
