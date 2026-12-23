/**
 * The Connector SDK client: one per connected system (one OAuth2 credential).
 *
 * What it does so the connected system does not have to:
 *
 * - gets the access token (OAuth2 client credentials) and renews it before it expires, or once when the service
 *   answers 401;
 * - sends `DZ-Razon-Social`, `Idempotency-Key` (a stable key derived from the document's origin and version when
 *   none is given, so a retry after a crash is never a second document) and JSON with amounts and dates as the
 *   contract's text;
 * - retries what may pass (network errors, 408, 429 with `Retry-After`, 5xx) with exponential backoff, always
 *   with the same idempotency key;
 * - turns every refusal into a `ConnectorError` with the contract's `codigo`;
 * - walks the cursor pages of the lists.
 *
 * @module
 */

import { encode, queryValue, segment, stableKey, toBase64, utf8 } from "./encoding.js";
import { ConnectorError, errorFor, TransportError } from "./errors.js";
import type {
  AccesoWeb,
  AccesoWebEntrada,
  Acuse,
  BaseComparacion,
  CentroCosto,
  CentroCostoReplica,
  ConciliacionOrdenCompra,
  Correccion,
  Cuenta,
  Documento,
  DocumentoEntrada,
  Emision,
  EmisionEntrada,
  EstadoContable,
  EventoEntrada,
  EventoRecibido,
  Fecha,
  LecturaGastos,
  LecturaMes,
  LecturaResultado,
  LecturaTesoreria,
  MapeoTesoreria,
  MapeoUnidad,
  Momento,
  MovimientoTesoreriaEntrada,
  OrdenCompra,
  PartidaAbierta,
  Remito,
  ResultadoRemito,
  ResultadoTesoreria,
  Sobre,
  Suscripcion,
  Tercero,
  TipoDocumento,
} from "./types.js";
import { VERSION } from "./version.js";

/** Answers that may pass by trying again (the same idempotency key makes a retried POST safe). */
const RETRYABLE = new Set([408, 429, 500, 502, 503, 504]);
/** Renew the token this long before it expires. */
const TOKEN_MARGIN_MS = 60_000;
const MAX_BACKOFF_MS = 30_000;
const DEFAULT_TOKEN_SECONDS = 900;

/** The `fetch` the client uses: the global one by default, or your own (a proxy agent, a test double). */
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export interface ClientOptions {
  /** The connector's root, e.g. `https://contable.example.com/api/connector`. */
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  /** The default `DZ-Razon-Social`; every call may override it. */
  legalEntityId?: string;
  /** OAuth2 scopes to ask for (all the credential has, by default). */
  scope?: readonly string[];
  /** Milliseconds each attempt may take (default 30 000). */
  timeoutMs?: number;
  /** Retries of what may pass (default 3). */
  maxRetries?: number;
  /** Prepended to the `User-Agent`, e.g. `mi-erp/7.6`. */
  userAgent?: string;
  fetch?: Fetch;
  /** Waits between retries (for tests). */
  sleep?: (ms: number) => Promise<void>;
  /** A monotonic clock in milliseconds (for tests). */
  clock?: () => number;
}

/** Where a call goes: the legal entity of this call, when not the client's. */
export interface CallOptions {
  legalEntityId?: string;
}

export interface WriteOptions extends CallOptions {
  /** By default, a stable key from the document's origin (see each method). */
  idempotencyKey?: string;
}

export interface RequestOptions {
  params?: Record<string, unknown>;
  json?: unknown;
  idempotencyKey?: string;
  legalEntityId?: string | undefined;
  /** `false` for the calls of the whole credential (mappings, subscriptions). */
  withLegalEntity?: boolean;
  /** Another media type than JSON (`application/pdf`) makes `data` the body's bytes. */
  accept?: string;
}

export interface ApiResponse<T = unknown> {
  status: number;
  data: T;
  headers: Headers;
}

/** `POST /v1/documentos`: the document and how the service took it. */
export interface DocumentResult {
  documento: Documento;
  /**
   * 202: a new document. 200: the same origin again (unchanged or a newer version), or the same voucher from
   * another source (kept as an origin pending merge).
   */
  status: number;
  created: boolean;
}

/** `POST /v1/emisiones`: the emission and how the service took it. */
export interface EmissionResult {
  emision: Emision;
  /** 202: accepted now, issued in the background. 200: the same origin again (the first emission). */
  status: number;
  created: boolean;
}

/** `POST /v1/cobros` or `/v1/pagos`: the movement as the books have it. */
export interface TreasuryResult {
  resultado: ResultadoTesoreria;
  /**
   * 201: registered now. 200: the same origin again, or (collections) the books already had it from the bank
   * (`resultado.resultado === "conciliado"`).
   */
  status: number;
  created: boolean;
}

export interface ReplicaResult {
  tercero: Record<string, unknown>;
  /** 201 when the counterparty was created, 200 when updated (or an older version was ignored). */
  status: number;
  created: boolean;
}

/** `PUT /v1/ordenes-compra`: the order's three-way match as the books have it after the replica. */
export interface PurchaseOrderResult {
  conciliacion: ConciliacionOrdenCompra;
  /** 201 when the order was created, 200 when updated (or an older version was ignored). */
  status: number;
  created: boolean;
}

/** `PUT /v1/remitos`: the receipt's `id` and the match of its order (`null` while the order has not arrived). */
export interface GoodsReceiptResult {
  remito: ResultadoRemito;
  status: number;
  created: boolean;
}

export interface CostCenterResult {
  centro: CentroCosto;
  /** 201 when the cost center was created, 200 when updated. */
  status: number;
  created: boolean;
}

/** `POST /v1/eventos-erp`: the receipt and whether the event is new. */
export interface ErpEventResult {
  evento: EventoRecibido;
  /** 202: received now, processed in the background. 200: the same event had already arrived. */
  status: number;
  created: boolean;
}

export interface EventPage {
  eventos: Sobre[];
  /** Pass it as `desdeSecuencia` next time (it is exclusive). */
  ultimaSecuencia: number;
}

interface RawResponse {
  status: number;
  headers: Headers;
  body: Uint8Array;
}

/** The access token, shared by the clients of one credential (`forLegalEntity`). */
class TokenState {
  value = "";
  expiresAt = 0;
  pending: Promise<string> | null = null;
}

interface Settings {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  scope: string;
  timeoutMs: number;
  maxRetries: number;
  userAgent: string;
  fetch: Fetch;
  sleep: (ms: number) => Promise<void>;
  clock: () => number;
  token: TokenState;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Client of `/api/connector` for one connected system. */
export class ConnectorClient {
  readonly legalEntityId: string | undefined;
  readonly documents: Documents;
  readonly emissions: Emissions;
  readonly counterparties: Counterparties;
  readonly masters: Masters;
  readonly purchases: Purchases;
  readonly events: Events;
  readonly erpEvents: ErpEvents;
  readonly subscriptions: Subscriptions;
  readonly reading: Reading;
  readonly treasury: Treasury;
  readonly webAccess: WebAccess;
  readonly #settings: Settings;

  /** @param shared internal: the settings and token of the client this one comes from (`forLegalEntity`). */
  constructor(options: ClientOptions, shared?: unknown) {
    this.#settings = (shared as Settings | undefined) ?? {
      baseUrl: options.baseUrl.replace(/\/+$/, ""),
      clientId: options.clientId,
      clientSecret: options.clientSecret,
      scope: (options.scope ?? []).join(" "),
      timeoutMs: options.timeoutMs ?? 30_000,
      maxRetries: options.maxRetries ?? 3,
      userAgent: `${options.userAgent ?? ""} deepzide-contable-node/${VERSION}`.trim(),
      fetch: options.fetch ?? ((url, init) => globalThis.fetch(url, init)),
      sleep: options.sleep ?? wait,
      clock: options.clock ?? (() => performance.now()),
      token: new TokenState(),
    };
    this.legalEntityId = options.legalEntityId || undefined;
    this.documents = new Documents(this);
    this.emissions = new Emissions(this);
    this.counterparties = new Counterparties(this);
    this.masters = new Masters(this);
    this.purchases = new Purchases(this);
    this.events = new Events(this);
    this.erpEvents = new ErpEvents(this);
    this.subscriptions = new Subscriptions(this);
    this.reading = new Reading(this);
    this.treasury = new Treasury(this);
    this.webAccess = new WebAccess(this);
  }

  /** The same client (and token) with another default legal entity. */
  forLegalEntity(legalEntityId: string): ConnectorClient {
    const { baseUrl, clientId } = this.#settings;
    return new ConnectorClient({ baseUrl, clientId, clientSecret: "", legalEntityId }, this.#settings);
  }

  // --- Transport, retries and errors ---------------------------------------------------------------------------

  #backoff(attempt: number, retryAfter: number | null): number {
    if (retryAfter !== null) {
      return Math.min(retryAfter * 1000, MAX_BACKOFF_MS * 4);
    }
    return Math.min(MAX_BACKOFF_MS, 500 * 2 ** attempt) + Math.random() * 250; // spreads retries, not security
  }

  static #retryAfter(headers: Headers): number | null {
    const value = headers.get("Retry-After");
    if (value === null || value.trim() === "") {
      return null;
    }
    const seconds = Number(value);
    return Number.isFinite(seconds) ? Math.max(0, seconds) : null;
  }

  static #decode(response: RawResponse): unknown {
    if (response.body.length === 0) {
      return null;
    }
    const text = new TextDecoder().decode(response.body);
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  async #send(
    method: string,
    url: string,
    headers: Record<string, string>,
    body: string | undefined,
    authorize: boolean,
  ): Promise<RawResponse> {
    const settings = this.#settings;
    let renewed = false;
    let attempt = 0;
    while (true) {
      if (authorize) {
        headers.Authorization = `Bearer ${await this.#accessToken(false)}`;
      }
      let response: RawResponse;
      try {
        const answer = await settings.fetch(url, {
          method,
          headers,
          ...(body === undefined ? {} : { body }),
          // A redirect comes back as it came: a credential never travels to a host it was not meant for.
          redirect: "manual",
          signal: AbortSignal.timeout(settings.timeoutMs),
        });
        response = { status: answer.status, headers: answer.headers, body: new Uint8Array(await answer.arrayBuffer()) };
      } catch (error) {
        if (attempt >= settings.maxRetries) {
          throw new TransportError(`Could not reach ${url}: ${error instanceof Error ? error.message : error}`, {
            cause: error,
          });
        }
        await settings.sleep(this.#backoff(attempt, null));
        attempt += 1;
        continue;
      }
      if (response.status === 401 && authorize && !renewed) {
        await this.#accessToken(true); // revoked or expired early: one fresh token
        renewed = true;
        continue;
      }
      if (RETRYABLE.has(response.status) && attempt < settings.maxRetries) {
        await settings.sleep(this.#backoff(attempt, ConnectorClient.#retryAfter(response.headers)));
        attempt += 1;
        continue;
      }
      return response;
    }
  }

  static #raiseFor(response: RawResponse): void {
    if (response.status >= 300) {
      throw errorFor(response.status, ConnectorClient.#decode(response), ConnectorClient.#retryAfter(response.headers));
    }
  }

  #accessToken(force: boolean): Promise<string> {
    const token = this.#settings.token;
    if (token.pending) {
      return token.pending; // one request for the token at a time, shared by every call waiting for it
    }
    if (!force && token.value && this.#settings.clock() < token.expiresAt - TOKEN_MARGIN_MS) {
      return Promise.resolve(token.value);
    }
    token.pending = this.#requestToken().finally(() => {
      token.pending = null;
    });
    return token.pending;
  }

  async #requestToken(): Promise<string> {
    const settings = this.#settings;
    const basic = toBase64(utf8(`${settings.clientId}:${settings.clientSecret}`));
    const form = new URLSearchParams({ grant_type: "client_credentials" });
    if (settings.scope) {
      form.set("scope", settings.scope);
    }
    const headers = {
      Authorization: `Basic ${basic}`,
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
      "User-Agent": settings.userAgent,
    };
    const response = await this.#send("POST", `${settings.baseUrl}/oauth/token`, headers, form.toString(), false);
    ConnectorClient.#raiseFor(response);
    const granted = ConnectorClient.#decode(response) as { access_token?: unknown; expires_in?: unknown } | null;
    if (granted === null || typeof granted !== "object" || typeof granted.access_token !== "string") {
      throw new ConnectorError("The token endpoint answered without an access token.", { status: response.status });
    }
    const seconds = Number(granted.expires_in) || DEFAULT_TOKEN_SECONDS;
    settings.token.value = granted.access_token;
    settings.token.expiresAt = settings.clock() + seconds * 1000;
    return granted.access_token;
  }

  /**
   * One call to `/api/connector/<path>`; rejects with a `ConnectorError` when refused. With another `accept` than
   * JSON, `data` is the body's bytes (a PDF, for example).
   */
  async request<T = unknown>(method: string, path: string, options: RequestOptions = {}): Promise<ApiResponse<T>> {
    const settings = this.#settings;
    const accept = options.accept ?? "application/json";
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(options.params ?? {})) {
      if (value !== undefined && value !== null) {
        query.set(key, queryValue(value));
      }
    }
    const search = query.toString();
    const url = `${settings.baseUrl}/${path.replace(/^\/+/, "")}${search ? `?${search}` : ""}`;
    const headers: Record<string, string> = { Accept: accept, "User-Agent": settings.userAgent };
    if (options.withLegalEntity ?? true) {
      const entity = options.legalEntityId || this.legalEntityId;
      if (!entity) {
        throw new TypeError("This operation needs a legal entity: pass legalEntityId.");
      }
      headers["DZ-Razon-Social"] = entity;
    }
    let body: string | undefined;
    if (options.json !== undefined) {
      body = encode(options.json);
      headers["Content-Type"] = "application/json";
    }
    if (method === "POST") {
      headers["Idempotency-Key"] = options.idempotencyKey || globalThis.crypto.randomUUID().replaceAll("-", "");
    }
    const response = await this.#send(method, url, headers, body, true);
    ConnectorClient.#raiseFor(response);
    const data = accept === "application/json" ? ConnectorClient.#decode(response) : response.body;
    return { status: response.status, data: data as T, headers: response.headers };
  }

  /** Every item of a cursor list (`{datos, siguiente}`), page after page. */
  async *paginate<T>(path: string, params: Record<string, unknown>, options: CallOptions = {}): AsyncGenerator<T> {
    const query = { ...params };
    while (true) {
      const page = (
        await this.request<{ datos: T[]; siguiente?: string | null }>("GET", path, { ...options, params: query })
      ).data;
      yield* page.datos;
      if (!page.siguiente) {
        return;
      }
      query.cursor = decodeURIComponent(page.siguiente);
    }
  }
}

abstract class Resource {
  constructor(protected readonly client: ConnectorClient) {}
}

/** `/v1/documentos`: vouchers into the service, and their accounting state back. */
export class Documents extends Resource {
  /**
   * Send a voucher. Without a key, the key is `documento:<sistema>:<id_externo>:v<version>`: sending the same
   * version again (after a crash, from a retry job) returns the same answer.
   */
  async create(documento: DocumentoEntrada, options: WriteOptions = {}): Promise<DocumentResult> {
    const origin = documento.origen;
    const key =
      options.idempotencyKey ||
      (await stableKey("documento", origin.sistema, origin.id_externo, `v${documento.version_externa}`));
    const response = await this.client.request<Documento>("POST", "v1/documentos", {
      json: documento,
      idempotencyKey: key,
      legalEntityId: options.legalEntityId,
    });
    return { documento: response.data, status: response.status, created: response.status === 202 };
  }

  async get(documentoId: string, options: CallOptions = {}): Promise<Documento> {
    return (await this.client.request<Documento>("GET", `v1/documentos/${segment(documentoId)}`, options)).data;
  }

  /** The document a system sent with that id, or `null` when it is not in the legal entity. */
  async findByExternalId(sistema: string, idExterno: string, options: CallOptions = {}): Promise<Documento | null> {
    try {
      const path = `v1/documentos/externo/${segment(sistema)}/${segment(idExterno)}`;
      return (await this.client.request<Documento>("GET", path, options)).data;
    } catch (error) {
      if (error instanceof ConnectorError && error.status === 404) {
        return null;
      }
      throw error;
    }
  }

  list(
    filters: {
      estadoContable?: EstadoContable;
      tipo?: TipoDocumento;
      modificadoDesde?: Momento;
      pageSize?: number;
    } & CallOptions = {},
  ): AsyncGenerator<Documento> {
    const params = {
      estado_contable: filters.estadoContable,
      tipo: filters.tipo,
      modificado_desde: filters.modificadoDesde,
      limite: filters.pageSize ?? 100,
    };
    return this.client.paginate<Documento>("v1/documentos", params, filters);
  }

  /** Reclassify lines (cost center, location, suggested account). Amounts go in a credit or debit note. */
  async correct(documentoId: string, correccion: Correccion, options: WriteOptions = {}): Promise<Documento> {
    const key =
      options.idempotencyKey || (await stableKey("correccion", documentoId, `v${correccion.version_externa}`));
    const response = await this.client.request<Documento>(
      "POST",
      `v1/documentos/${segment(documentoId)}/correcciones`,
      {
        json: correccion,
        idempotencyKey: key,
        legalEntityId: options.legalEntityId,
      },
    );
    return response.data;
  }

  /** Confirm the system applied a posted document (its distribution becomes `distribuido`). */
  async acknowledge(documentoId: string, acuse: Acuse, options: WriteOptions = {}): Promise<Record<string, unknown>> {
    const key = options.idempotencyKey || (await stableKey("acuse", documentoId, acuse.destino));
    const response = await this.client.request<Record<string, unknown>>(
      "POST",
      `v1/documentos/${segment(documentoId)}/acuse`,
      { json: acuse, idempotencyKey: key, legalEntityId: options.legalEntityId },
    );
    return response.data;
  }
}

/** `/v1/emisiones`: issue CFE through the legal entity's e-invoicing provider (never named). */
export class Emissions extends Resource {
  /**
   * Ask for a CFE. Without a key, the key is `emision:<sistema>:<id_externo>`; the service also answers the first
   * emission for the same origin, so a voucher is never issued twice.
   */
  async create(emision: EmisionEntrada, options: WriteOptions = {}): Promise<EmissionResult> {
    const origin = emision.origen;
    const key = options.idempotencyKey || (await stableKey("emision", origin.sistema, origin.id_externo));
    const response = await this.client.request<Emision>("POST", "v1/emisiones", {
      json: emision,
      idempotencyKey: key,
      legalEntityId: options.legalEntityId,
    });
    return { emision: response.data, status: response.status, created: response.status === 202 };
  }

  /** The emission and its status (`enviada` until the tax authority decides). */
  async get(emisionId: string, options: CallOptions = {}): Promise<Emision> {
    return (await this.client.request<Emision>("GET", `v1/emisiones/${segment(emisionId)}`, options)).data;
  }

  /**
   * The printed form of an issued CFE (asked to the provider each time). `ConflictError` with `EMISION_NO_EMITIDA`
   * while it is not issued yet, `ServerError` with `PROVEEDOR_NO_DISPONIBLE` (503) to retry later.
   */
  async pdf(emisionId: string, options: { formato?: "a4" | "ticket" } & CallOptions = {}): Promise<Uint8Array> {
    const response = await this.client.request<Uint8Array>("GET", `v1/emisiones/${segment(emisionId)}/pdf`, {
      params: { formato: options.formato ?? "a4" },
      legalEntityId: options.legalEntityId,
      accept: "application/pdf",
    });
    return response.data;
  }
}

/** `/v1/terceros`: clients and suppliers replicated from the connected system. */
export class Counterparties extends Resource {
  /** Create or update the replica (an older `version_externa` is ignored by the service). */
  async replicate(
    sistema: string,
    idExterno: string,
    tercero: Tercero,
    options: CallOptions = {},
  ): Promise<ReplicaResult> {
    const path = `v1/terceros/${segment(sistema)}/${segment(idExterno)}`;
    const response = await this.client.request<Record<string, unknown>>("PUT", path, {
      json: tercero,
      legalEntityId: options.legalEntityId,
    });
    return { tercero: response.data, status: response.status, created: response.status === 201 };
  }

  list(filters: { idFiscal?: string; pageSize?: number } & CallOptions = {}): AsyncGenerator<Record<string, unknown>> {
    const params = { id_fiscal: filters.idFiscal, limite: filters.pageSize ?? 100 };
    return this.client.paginate<Record<string, unknown>>("v1/terceros", params, filters);
  }
}

/**
 * `/v1/ordenes-compra` and `/v1/remitos`: purchase orders and goods receipts for the three-way match. The supplier
 * must be replicated first (`client.counterparties.replicate`). The result of the match also arrives as
 * `orden_compra.conciliada` each time it changes.
 */
export class Purchases extends Resource {
  /** Create or update the order (an older `version_externa` is ignored by the service). */
  async replicateOrder(
    sistema: string,
    idExterno: string,
    orden: OrdenCompra,
    options: CallOptions = {},
  ): Promise<PurchaseOrderResult> {
    const path = `v1/ordenes-compra/${segment(sistema)}/${segment(idExterno)}`;
    const response = await this.client.request<ConciliacionOrdenCompra>("PUT", path, {
      json: orden,
      legalEntityId: options.legalEntityId,
    });
    return { conciliacion: response.data, status: response.status, created: response.status === 201 };
  }

  /** Create or update the receipt; one that names an order that has not arrived waits for it. */
  async replicateReceipt(
    sistema: string,
    idExterno: string,
    remito: Remito,
    options: CallOptions = {},
  ): Promise<GoodsReceiptResult> {
    const path = `v1/remitos/${segment(sistema)}/${segment(idExterno)}`;
    const response = await this.client.request<ResultadoRemito>("PUT", path, {
      json: remito,
      legalEntityId: options.legalEntityId,
    });
    return { remito: response.data, status: response.status, created: response.status === 201 };
  }
}

/** Chart of accounts, cost centers and the mapping of the system's locations. */
export class Masters extends Resource {
  async chartOfAccounts(options: CallOptions = {}): Promise<Cuenta[]> {
    return (await this.client.request<Cuenta[]>("GET", "v1/plan-cuentas", options)).data;
  }

  async costCenters(options: CallOptions = {}): Promise<CentroCosto[]> {
    return (await this.client.request<CentroCosto[]>("GET", "v1/centros-costo", options)).data;
  }

  /**
   * Create or update a cost center by its code: rename, move (from `vigente_desde`) or (in)activate it. Only when
   * the organization chose the ERP as keeper of its cost centers; otherwise `ConflictError` with `codigo`
   * `ESTRUCTURA_DEL_SERVICIO`.
   */
  async replicateCostCenter(
    codigo: string,
    centro: CentroCostoReplica,
    options: CallOptions = {},
  ): Promise<CostCenterResult> {
    const response = await this.client.request<CentroCosto>("PUT", `v1/centros-costo/${segment(codigo)}`, {
      json: centro,
      legalEntityId: options.legalEntityId,
    });
    return { centro: response.data, status: response.status, created: response.status === 201 };
  }

  /**
   * Assign each cash desk or bank account (`cuenta_tesoreria`) to a treasury account of the books; repeating it
   * replaces the mapping. Collections and refunds need it.
   */
  async mapTreasury(mapeos: readonly MapeoTesoreria[]): Promise<Record<string, unknown>[]> {
    const response = await this.client.request<Record<string, unknown>[]>("PUT", "v1/mapeos/tesoreria", {
      json: mapeos,
      withLegalEntity: false,
    });
    return response.data;
  }

  /** Assign each location (`unidad_externa`) to a legal entity; repeating it replaces the mapping. */
  async mapUnits(mapeos: readonly MapeoUnidad[]): Promise<Record<string, unknown>[]> {
    const response = await this.client.request<Record<string, unknown>[]>("PUT", "v1/mapeos/unidades", {
      json: mapeos,
      withLegalEntity: false,
    });
    return response.data;
  }
}

/**
 * `/v1/accesos-web` (scope `contable.acceso_web`): single sign-on into the accountant's web interface for a person
 * already signed in to the ERP.
 */
export class WebAccess extends Resource {
  /**
   * A one-time URL that opens the web interface with the person's session (`url`, valid `expira_en` seconds). Every
   * call gives a new ticket, so open it right away and never cache it. `NotFoundError` with `CUENTA_NO_ENCONTRADA`
   * when no account of the organization has that email; `ConflictError` with `SIN_INTERFAZ_WEB` (the organization
   * has no web address configured) or `EMBEBIDO_NO_HABILITADO` (`modo: "embebido"` and the credential has no
   * origins to embed).
   */
  async create(acceso: AccesoWebEntrada): Promise<AccesoWeb> {
    const response = await this.client.request<AccesoWeb>("POST", "v1/accesos-web", {
      json: acceso,
      withLegalEntity: false,
    });
    return response.data;
  }
}

/** Filters of the reading API: dates as `YYYY-MM-DD`. */
export interface ReadingFilters extends CallOptions {
  centroCostoId?: string;
}

/**
 * `/v1/lectura`: what the system's dashboards show of the books (posted entries, functional currency). Needs the
 * `contable.lectura.leer` scope.
 */
export class Reading extends Resource {
  /** Sales, cost of sales, expenses and result of the range, compared with `compararCon`. */
  async result(
    desde: Fecha,
    hasta: Fecha,
    options: ReadingFilters & { compararCon?: BaseComparacion } = {},
  ): Promise<LecturaResultado> {
    const params = { desde, hasta, centro_costo_id: options.centroCostoId, comparar_con: options.compararCon };
    return (await this.client.request<LecturaResultado>("GET", "v1/lectura/resultado", { ...options, params })).data;
  }

  /** The expenses of the range per account and cost center, and the count of unusual purchases. */
  async expenses(desde: Fecha, hasta: Fecha, options: ReadingFilters = {}): Promise<LecturaGastos> {
    const params = { desde, hasta, centro_costo_id: options.centroCostoId };
    return (await this.client.request<LecturaGastos>("GET", "v1/lectura/gastos", { ...options, params })).data;
  }

  /** Where the books of a month stand: its period, its documents and its withholding returns. */
  async month(anio: number, mes: number, options: CallOptions = {}): Promise<LecturaMes> {
    const params = { anio, mes };
    return (await this.client.request<LecturaMes>("GET", "v1/lectura/mes", { ...options, params })).data;
  }

  /** Collected and paid each month of the range (at most 24 months), in the functional currency. */
  async cash(desde: Fecha, hasta: Fecha, options: CallOptions = {}): Promise<LecturaTesoreria> {
    const params = { desde, hasta };
    return (await this.client.request<LecturaTesoreria>("GET", "v1/lectura/tesoreria", { ...options, params })).data;
  }
}

/** Filters of `treasury.openItems`. */
export interface OpenItemFilters extends CallOptions {
  lado?: "cobrar" | "pagar";
  /** The counterparty's id in the calling system (replicated with `counterparties.replicate`). */
  terceroIdExterno?: string;
  idFiscal?: string;
  pageSize?: number;
}

/**
 * Open items (`contable.tesoreria.leer`), and the collections and refunds the system made
 * (`contable.tesoreria.escribir`).
 */
export class Treasury extends Resource {
  /**
   * Register a collection (`POST /v1/cobros`). If the books already have it from the bank, it is linked
   * (`conciliado`, 200) instead of posted twice. Without a key, the key is `cobro:<sistema>:<id_externo>`.
   * `ValidationError` with `CUENTA_TESORERIA_NO_MAPEADA` or `TERCERO_NO_REPLICADO` when a mapping or replica is
   * missing.
   */
  async collect(movimiento: MovimientoTesoreriaEntrada, options: WriteOptions = {}): Promise<TreasuryResult> {
    const origin = movimiento.origen;
    const key = options.idempotencyKey || (await stableKey("cobro", origin.sistema, origin.id_externo));
    const response = await this.client.request<ResultadoTesoreria>("POST", "v1/cobros", {
      json: movimiento,
      idempotencyKey: key,
      legalEntityId: options.legalEntityId,
    });
    return { resultado: response.data, status: response.status, created: response.status === 201 };
  }

  /**
   * Register money given back to a customer (`POST /v1/pagos` with `devolucion`): applied to the credit notes it
   * names, then to the customer's money on account.
   */
  async refund(movimiento: MovimientoTesoreriaEntrada, options: WriteOptions = {}): Promise<TreasuryResult> {
    const origin = movimiento.origen;
    const key = options.idempotencyKey || (await stableKey("pago", origin.sistema, origin.id_externo));
    const response = await this.client.request<ResultadoTesoreria>("POST", "v1/pagos", {
      json: { ...movimiento, devolucion: true },
      idempotencyKey: key,
      legalEntityId: options.legalEntityId,
    });
    return { resultado: response.data, status: response.status, created: response.status === 201 };
  }

  /** A collection the system sent, as the books have it now (`pendientes` applied or not yet). */
  async collection(sistema: string, idExterno: string, options: CallOptions = {}): Promise<ResultadoTesoreria> {
    const path = `v1/cobros/${segment(sistema)}/${segment(idExterno)}`;
    return (await this.client.request<ResultadoTesoreria>("GET", path, options)).data;
  }

  async refundStatus(sistema: string, idExterno: string, options: CallOptions = {}): Promise<ResultadoTesoreria> {
    const path = `v1/pagos/${segment(sistema)}/${segment(idExterno)}`;
    return (await this.client.request<ResultadoTesoreria>("GET", path, options)).data;
  }

  /**
   * Cancel a collection with its reversing entry (on `fecha`, default today): the customer owes it again.
   * `ConflictError` with `COBRO_CONCILIADO` when the bank already reconciled it.
   */
  async cancelCollection(
    sistema: string,
    idExterno: string,
    options: { fecha?: Fecha } & CallOptions = {},
  ): Promise<ResultadoTesoreria> {
    const path = `v1/cobros/${segment(sistema)}/${segment(idExterno)}/anular`;
    return this.cancel(path, await stableKey("anular", "cobros", sistema, idExterno), options);
  }

  async cancelRefund(
    sistema: string,
    idExterno: string,
    options: { fecha?: Fecha } & CallOptions = {},
  ): Promise<ResultadoTesoreria> {
    const path = `v1/pagos/${segment(sistema)}/${segment(idExterno)}/anular`;
    return this.cancel(path, await stableKey("anular", "pagos", sistema, idExterno), options);
  }

  private async cancel(
    path: string,
    key: string,
    options: { fecha?: Fecha } & CallOptions,
  ): Promise<ResultadoTesoreria> {
    const response = await this.client.request<ResultadoTesoreria>("POST", path, {
      json: options.fecha === undefined ? {} : { fecha: options.fecha },
      idempotencyKey: key,
      legalEntityId: options.legalEntityId,
    });
    return response.data;
  }

  /** Every charge with a balance, page after page; an unknown `terceroIdExterno` lists nothing. */
  openItems(filters: OpenItemFilters = {}): AsyncGenerator<PartidaAbierta> {
    const params = {
      lado: filters.lado,
      tercero_id_externo: filters.terceroIdExterno,
      id_fiscal: filters.idFiscal,
      limite: filters.pageSize ?? 100,
    };
    return this.client.paginate<PartidaAbierta>("v1/partidas-abiertas", params, filters);
  }
}

/** `GET /v1/eventos`: read the events instead of (or besides) receiving webhooks. */
export class Events extends Resource {
  /** The events after `desdeSecuencia` (exclusive), in order. */
  async page(desdeSecuencia = 0, options: { tipo?: string; limite?: number } & CallOptions = {}): Promise<EventPage> {
    const params = { desde_secuencia: desdeSecuencia, tipo: options.tipo, limite: options.limite ?? 100 };
    const response = await this.client.request<{ datos: Sobre[]; ultima_secuencia: number }>("GET", "v1/eventos", {
      params,
      legalEntityId: options.legalEntityId,
    });
    return { eventos: response.data.datos, ultimaSecuencia: Number(response.data.ultima_secuencia) };
  }

  /**
   * Every event after `desdeSecuencia`, until there are no more. Store each `secuencia` you processed and start
   * from it next time.
   */
  async *iterate(
    desdeSecuencia = 0,
    options: { tipo?: string; pageSize?: number } & CallOptions = {},
  ): AsyncGenerator<Sobre> {
    let sequence = desdeSecuencia;
    while (true) {
      const page = await this.page(sequence, {
        ...(options.tipo === undefined ? {} : { tipo: options.tipo }),
        limite: options.pageSize ?? 100,
        ...(options.legalEntityId === undefined ? {} : { legalEntityId: options.legalEntityId }),
      });
      yield* page.eventos;
      if (page.eventos.length === 0 || page.ultimaSecuencia <= sequence) {
        return;
      }
      sequence = page.ultimaSecuencia;
    }
  }
}

/** `/v1/eventos-erp`: facts of the ERP that have no endpoint of their own. */
export class ErpEvents extends Resource {
  /**
   * Report an event; its `id` is the idempotency key, so sending it again is safe. Each type needs the scope of its
   * family. A type the service does not process yet rejects with `ValidationError` and `codigo` `TIPO_NO_SOPORTADO`;
   * the same `id` with another body, `ConflictError`. `origen.sistema` must be the credential's system.
   */
  async send(evento: EventoEntrada, options: CallOptions = {}): Promise<ErpEventResult> {
    const response = await this.client.request<EventoRecibido>("POST", "v1/eventos-erp", {
      json: evento,
      idempotencyKey: evento.id,
      legalEntityId: options.legalEntityId,
    });
    return { evento: response.data, status: response.status, created: response.status === 202 };
  }
}

/** `/v1/suscripciones`: webhooks from the service to the connected system. */
export class Subscriptions extends Resource {
  /** Subscribe `url`. The answer's `secreto` (`whsec_…`) is shown only once: store it. */
  async create(
    url: string,
    eventos: readonly string[],
    options: { razonesSociales?: readonly string[]; idempotencyKey?: string } = {},
  ): Promise<Suscripcion> {
    const body: Record<string, unknown> = { url, eventos: [...eventos] };
    if (options.razonesSociales?.length) {
      body.razones_sociales = [...options.razonesSociales];
    }
    const response = await this.client.request<Suscripcion>("POST", "v1/suscripciones", {
      json: body,
      withLegalEntity: false,
      ...(options.idempotencyKey === undefined ? {} : { idempotencyKey: options.idempotencyKey }),
    });
    return response.data;
  }

  async list(): Promise<Suscripcion[]> {
    return (await this.client.request<Suscripcion[]>("GET", "v1/suscripciones", { withLegalEntity: false })).data;
  }

  /** Send a signed `conector.prueba`: `{entregado, estado_http, error}`. */
  async test(suscripcionId: string): Promise<{ entregado: boolean; estado_http: number | null; error: string | null }> {
    const path = `v1/suscripciones/${segment(suscripcionId)}/prueba`;
    return (
      await this.client.request<{ entregado: boolean; estado_http: number | null; error: string | null }>(
        "POST",
        path,
        {
          withLegalEntity: false,
        },
      )
    ).data;
  }

  /** A new secret (`{secreto, anterior_valido_hasta}`); the old one still signs for 24 hours. */
  async rotateSecret(suscripcionId: string): Promise<{ secreto: string; anterior_valido_hasta: string }> {
    const path = `v1/suscripciones/${segment(suscripcionId)}/rotar-secreto`;
    return (
      await this.client.request<{ secreto: string; anterior_valido_hasta: string }>("POST", path, {
        withLegalEntity: false,
      })
    ).data;
  }
}
