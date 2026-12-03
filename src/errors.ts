/**
 * Errors of the Connector SDK. Every API refusal is a `ConnectorError` with the contract's `codigo`.
 *
 * The service answers `application/problem+json` (RFC 9457): `{type, title, status, codigo, detail}`, plus
 * `errores: [{campo, mensaje}]` on a validation error (422). The token endpoint answers the OAuth2 errors of
 * RFC 6749 (`invalid_client`…), which also come here as `codigo`.
 *
 * @module
 */

/** One field the service refused, in a 422. */
export interface ErrorDeCampo {
  campo: string;
  mensaje: string;
}

export interface ConnectorErrorOptions {
  status?: number;
  codigo?: string;
  errores?: ErrorDeCampo[];
  body?: unknown;
  /** Seconds to wait, from `Retry-After`. */
  retryAfter?: number | null;
  cause?: unknown;
}

/** The service refused the request (or could not be reached: `TransportError`). */
export class ConnectorError extends Error {
  /** The HTTP status; 0 when no answer arrived. */
  readonly status: number;
  /** The contract's code (`TERCERO_NO_REPLICADO`, `DOCUMENTO_REGISTRADO`, `invalid_client`…). */
  readonly codigo: string;
  /** On a 422: the fields the service refused. */
  readonly errores: ErrorDeCampo[];
  /** The decoded body of the answer, as it came. */
  readonly body: unknown;
  /** Seconds to wait before trying again, when the service said so (`Retry-After`). */
  readonly retryAfter: number | null;
  /** The service's own words (`detail`), without the status and code of `message`. */
  readonly detail: string;

  constructor(detail: string, options: ConnectorErrorOptions = {}) {
    const { status = 0, codigo = "", errores = [], body = null, retryAfter = null, cause } = options;
    const head = status ? `${status} ${codigo}`.trim() : codigo;
    super(head ? `${head}: ${detail}` : detail, cause === undefined ? undefined : { cause });
    this.name = new.target.name;
    this.status = status;
    this.codigo = codigo;
    this.errores = errores;
    this.body = body;
    this.retryAfter = retryAfter;
    this.detail = detail;
  }
}

/** The service could not be reached (network, DNS, timeout) after every retry. */
export class TransportError extends ConnectorError {}

/** 401: wrong client id or secret, a revoked credential, or a token the service no longer accepts. */
export class AuthenticationError extends ConnectorError {}

/** 403: the credential lacks the scope, or may not act on that legal entity (`SIN_PERMISO`…). */
export class PermissionDeniedError extends ConnectorError {}

/** 404 (`NO_ENCONTRADO`): unknown, or of another organization or legal entity. */
export class NotFoundError extends ConnectorError {}

/** 409: `IDEMPOTENCIA_CONFLICTO`, `DOCUMENTO_REGISTRADO`, a tax id held by another counterparty… */
export class ConflictError extends ConnectorError {}

/** 422: the body breaks the contract; `errores` lists `{campo, mensaje}`. */
export class ValidationError extends ConnectorError {}

/** 423 (`PERIODO_CERRADO`): the accounting period of the document is closed. */
export class LockedError extends ConnectorError {}

/** 429 after every retry: wait `retryAfter` seconds. */
export class RateLimitedError extends ConnectorError {}

/** 5xx after every retry. */
export class ServerError extends ConnectorError {}

/** A webhook whose signature, timestamp or headers do not verify: answer 400 and ignore it. */
export class WebhookVerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebhookVerificationError";
  }
}

const BY_STATUS: Record<number, typeof ConnectorError> = {
  401: AuthenticationError,
  403: PermissionDeniedError,
  404: NotFoundError,
  409: ConflictError,
  422: ValidationError,
  423: LockedError,
  429: RateLimitedError,
};

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** The error of a refused answer, from its status and its (problem or OAuth2) body. */
export function errorFor(status: number, body: unknown, retryAfter: number | null = null): ConnectorError {
  const problem =
    body !== null && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const codigo = text(problem.codigo) || text(problem.error);
  const detail = text(problem.detail) || text(problem.error_description) || text(problem.title) || `HTTP ${status}`;
  const errores = Array.isArray(problem.errores) ? (problem.errores as ErrorDeCampo[]) : [];
  const Kind = status >= 500 ? ServerError : (BY_STATUS[status] ?? ConnectorError);
  return new Kind(detail, { status, codigo, errores, body, retryAfter });
}
