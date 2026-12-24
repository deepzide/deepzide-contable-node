/**
 * The contract's shapes (`contable-conector-v1`): plain objects, typed for editors and the compiler.
 *
 * Keys keep the contract's Spanish names. Amounts go as decimal text (`"1234.50"`), a safe integer, a `bigint`
 * or a decimal library's value (decimal.js, big.js…); dates as `"YYYY-MM-DD"`. Responses come back as the
 * service sends them (amounts and dates as text). A response may carry fields added later within v1: code must
 * ignore the ones it does not know.
 *
 * @module
 */

/** A decimal library's value (decimal.js, big.js…): its `toJSON` writes decimal text. */
export interface DecimalLike {
  toJSON(): string;
}

/** An amount: decimal text, a safe integer, a `bigint` or a decimal library's value. Never a fraction in a `number`. */
export type Monto = string | number | bigint | DecimalLike;

/** A date: `"YYYY-MM-DD"`. */
export type Fecha = string;

/** A moment: ISO 8601 text or a `Date`. */
export type Momento = string | Date;

export type TipoDocumento =
  | "factura"
  | "nota_credito"
  | "nota_debito"
  | "ticket"
  | "remito"
  | "recibo"
  | "resguardo"
  | "liquidacion"
  | "movimiento_bancario"
  | "otro";

export type Direccion = "venta" | "compra";

/** Cash or credit sale; each country's tax package translates it (PUE and PPD in Mexico). */
export type CondicionPago = "contado" | "credito";

/** Where an issued voucher stands with the tax authority. */
export type EstadoFiscal = "borrador" | "enviado" | "aceptado" | "rechazado" | "anulado";

export type EstadoContable =
  | "capturado"
  | "validado"
  | "en_aprobacion"
  | "registrado"
  | "observado"
  | "duplicado"
  | "rechazado";

/** An entity of a connected system: its `sistema` and the id it gave the entity. */
export interface Referencia {
  sistema: string;
  id_externo: string;
}

/** A document's counterparty by tax id (it is created when it does not exist yet). */
export interface TerceroPorIdFiscal {
  id_fiscal: string;
  nombre?: string;
  pais?: string;
  tipo_id_fiscal?: string;
}

export interface DatosFiscales {
  pais: string;
  fecha_emision: Fecha;
  tipo_comprobante?: string;
  serie?: string;
  numero?: string;
  emisor_id_fiscal?: string;
  receptor_id_fiscal?: string;
  cae?: string;
  /** The voucher's own id where the country assigns one (a CFDI's UUID): with the issuer, its uniqueness key. */
  identificador_unico?: string;
}

export interface Totales {
  neto: Monto;
  impuestos: Monto;
  total: Monto;
  no_gravado?: Monto;
}

export interface LineaDocumento {
  descripcion: string;
  cantidad: Monto;
  precio_unitario: Monto;
  importe_neto: Monto;
  numero?: number;
  articulo?: Referencia;
  unidad?: string;
  descuento?: Monto;
  impuesto_codigo?: string;
  centro_costo_id?: string | null;
  /** An active cost center by its code, instead of `centro_costo_id` (an ERP that keeps its centers). */
  centro_costo_codigo?: string;
  unidad_externa?: string;
  cuenta_sugerida?: string;
}

export interface ImpuestoDocumento {
  codigo: string;
  base: Monto;
  importe: Monto;
  tasa?: Monto;
}

export interface Vencimiento {
  fecha: Fecha;
  importe: Monto;
}

/** Where the document came from: the credential's `sistema` and the id it has there. */
export interface Origen {
  sistema: string;
  id_externo: string;
  canal?: "erp" | "ecommerce" | "pos" | "api";
}

/** `POST /v1/documentos`: a voucher of any source. */
export interface DocumentoEntrada {
  tipo: TipoDocumento;
  direccion: Direccion;
  fiscal: DatosFiscales;
  moneda: string;
  totales: Totales;
  origen: Origen;
  version_externa: number;
  tercero?: Referencia | TerceroPorIdFiscal;
  tipo_cambio?: Monto | null;
  lineas?: LineaDocumento[];
  impuestos?: ImpuestoDocumento[];
  vencimientos?: Vencimiento[];
  referencias?: Record<string, unknown>;
  unidad_externa?: string;
  /** The cost center of the lines that bring none; it wins over `unidad_externa`. */
  centro_costo_codigo?: string;
  lote?: Record<string, unknown>;
  liquidacion?: Record<string, unknown>;
  condicion_pago?: CondicionPago;
  estado_fiscal?: EstadoFiscal;
}

/** A document as the service returns it: the input plus its accounting state. */
export interface Documento {
  id: string;
  razon_social_id: string;
  clave_unicidad: string;
  tipo: TipoDocumento;
  direccion: Direccion;
  fiscal: Record<string, unknown>;
  tercero: Record<string, unknown> | null;
  moneda: string;
  tipo_cambio: string | null;
  totales: Record<string, string>;
  lineas: Record<string, unknown>[];
  impuestos: Record<string, unknown>[];
  vencimientos: Record<string, unknown>[];
  origen: Record<string, unknown>;
  version_externa: number;
  /** Absent when the source did not send them. */
  condicion_pago?: CondicionPago;
  estado_fiscal?: EstadoFiscal;
  origenes: Record<string, unknown>[];
  adjuntos: Record<string, unknown>[];
  asientos: Record<string, unknown>[];
  distribucion: Record<string, unknown>[];
  estado_contable: EstadoContable;
  estado_conciliacion: string;
  ajustado: boolean;
  creado: string;
  modificado: string;
  /** A stable link to the document in the accountant's web app (contract 1.1.0-rc.10); `null` without one. */
  enlace?: string | null;
}

/** A reclassification of one line, identified by its `numero`. */
export interface LineaCorreccion {
  numero: number;
  centro_costo_id?: string | null;
  unidad_externa?: string;
  cuenta_sugerida?: string;
}

/** `POST /v1/documentos/{id}/correcciones`: only reclassifies; amounts go in a credit or debit note. */
export interface Correccion {
  version_externa: number;
  motivo: string;
  lineas: LineaCorreccion[];
}

export interface Acuse {
  destino: string;
  referencia_externa?: string;
  aplicado_en?: Momento;
}

/** `PUT /v1/terceros/{sistema}/{id_externo}`: a client or supplier of the connected system. */
export interface Tercero {
  id_fiscal: string;
  nombre: string;
  roles: ("cliente" | "proveedor")[];
  version_externa: number;
  tipo_id_fiscal?: string;
  pais?: string;
  condicion_fiscal?: string;
  moneda_habitual?: string;
  email?: string;
}

export interface Cuenta {
  codigo: string;
  nombre: string;
  tipo: "activo" | "pasivo" | "patrimonio" | "ingreso" | "gasto" | "orden";
  imputable: boolean;
  exige_centro_costo: boolean;
  moneda: string | null;
}

export interface CentroCosto {
  id: string;
  codigo: string;
  nombre: string;
  padre_id?: string | null;
  tipo?: "operativo" | "apoyo";
  activo?: boolean;
}

/**
 * `PUT /v1/centros-costo/{codigo}`: a cost center the connected system keeps (when the organization chose the ERP
 * as keeper of its cost centers).
 */
export interface CentroCostoReplica {
  nombre: string;
  padre_codigo?: string | null;
  activo?: boolean;
  tipo?: "operativo" | "apoyo" | null;
  vigente_desde?: string | null;
}

/** A location of the connected system assigned to a legal entity (and optionally a cost center). */
export interface MapeoUnidad {
  sistema: string;
  unidad_externa: string;
  razon_social_id: string;
  centro_costo_id?: string | null;
}

export interface Suscripcion {
  id: string;
  url: string;
  eventos: string[];
  razones_sociales: string[];
  activa: boolean;
  /** Only in the answer that creates it: shown once. */
  secreto?: string;
}

/** The envelope of every event, by webhook or `GET /v1/eventos`. */
export interface Sobre {
  id: string;
  tipo: string;
  version: number;
  ocurrido: string;
  tenant_id: string;
  razon_social_id: string;
  secuencia: number;
  datos: Record<string, unknown>;
  origen: Record<string, string>;
  entidad?: Record<string, unknown>;
  correlacion?: string;
}

export type TipoEventoEntrada =
  | "inventario.cerrado"
  | "transferencia.recibida"
  | "unidad.creada"
  | "unidad.modificada"
  | "caja.arqueada"
  | "gasto_efectivo.registrado"
  | "retiro_socio.registrado"
  | "sueldos.recibos_importados"
  | "comprobante.estado_fiscal"
  | "importacion.anticipo"
  | "importacion.embarque"
  | "importacion.despacho"
  | "importacion.gasto"
  | "importacion.cierre";

/** A fact of the ERP for `POST /v1/eventos-erp`. `id` is also the idempotency key. */
export interface EventoEntrada {
  id: string;
  tipo: TipoEventoEntrada;
  ocurrido: Date | string;
  origen: Referencia;
  datos: Record<string, unknown>;
  version?: number;
  correlacion?: string;
}

export interface EventoRecibido {
  id: string;
  tipo: TipoEventoEntrada;
  recibido: string;
}

/** `datos` of `comprobante.estado_fiscal`: the document is the one the event's `origen` names. */
export interface ComprobanteEstadoFiscal {
  estado_fiscal: EstadoFiscal;
}

/**
 * `datos` of `unidad.creada` and `unidad.modificada`: the location is the event's `origen.id_externo`. With
 * `centro_costo_codigo` the location is mapped to that active center; without it, a mapped location only takes the
 * name and a new one waits for the accountant in the service's pending units.
 */
export interface UnidadErp {
  nombre?: string;
  centro_costo_codigo?: string | null;
}

export interface Merma {
  /** How the system names it: `vencimiento`, `rotura`… */
  tipo: string;
  importe: Monto;
}

/**
 * `datos` of `inventario.cerrado` (processed since contract 1.1.0-rc.12): the period's periodic inventory. The close
 * is the event's `origen.id_externo`: another with the same origin replaces it. With `unidad_externa` the location
 * must be mapped; without it the books compare `stock_valorizado` with the inventory account.
 */
export interface InventarioCerrado {
  periodo_desde: Fecha;
  periodo_hasta: Fecha;
  costo_vendido: Monto;
  stock_valorizado: Monto;
  unidad_externa?: string;
  mermas?: Merma[];
  /** Positive when the count found more than the books. */
  varianza?: Monto;
}

export type ConceptoImportacion =
  | "anticipo"
  | "mercaderia"
  | "flete"
  | "seguro"
  | "despachante"
  | "impuesto_credito"
  | "impuesto_costo"
  | "otro";

export interface CostoFinal {
  articulo?: Referencia;
  cantidad?: Monto;
  costo_total?: Monto;
  costo_unitario?: Monto;
}

/**
 * `datos` of `importacion.*` (processed since contract 1.1.0-rc.12): one step of an import folder. Outside
 * `importacion.anticipo` and `importacion.cierre`, an `importe` needs its `concepto`. `costo_final` goes only in
 * `importacion.cierre`.
 */
export interface EventoImportacion {
  carpeta: Referencia;
  fecha: Fecha;
  moneda: string;
  incoterm?: string;
  tipo_cambio?: Monto | null;
  importe?: Monto;
  concepto?: ConceptoImportacion;
  documento?: Referencia;
  costo_final?: CostoFinal[];
}

export interface LineaOrdenCompra {
  numero: number;
  descripcion: string;
  cantidad: Monto;
  precio_unitario: Monto;
  articulo?: Referencia;
  /** The delivery location. */
  unidad_externa?: string;
}

/** A purchase order for `PUT /v1/ordenes-compra` (contract 1.1.0-rc.11). The supplier must be replicated first. */
export interface OrdenCompra {
  numero: string;
  fecha: Fecha;
  proveedor: Referencia;
  moneda: string;
  lineas: LineaOrdenCompra[];
  estado: "abierta" | "parcial" | "cerrada" | "anulada";
  version_externa: number;
}

export interface LineaRemito {
  /** The order line it receives; without it, `costo_unitario` values it. */
  linea_oc?: number;
  articulo?: Referencia;
  cantidad_recibida?: Monto;
  costo_unitario?: Monto;
}

/** A goods receipt for `PUT /v1/remitos` (contract 1.1.0-rc.11). One that arrives before its order waits. */
export interface Remito {
  numero: string;
  fecha: Fecha;
  proveedor: Referencia;
  lineas: LineaRemito[];
  version_externa: number;
  orden_compra?: Referencia;
  unidad_externa?: string;
}

export interface DocumentoConciliado {
  documento_id?: string;
  tipo_comprobante?: string;
  serie?: string;
  numero?: string;
  neto?: string;
  rechazado?: boolean;
}

/**
 * The three-way match of an order (contract 1.1.0-rc.11), also the `datos` of `orden_compra.conciliada`.
 * `pendiente`: no invoice linked. `cerrada`: everything ordered was received and invoiced within the tolerance.
 * `diferencia`: invoiced more than received, or an invoice in another currency. `parcial`: the rest.
 */
export interface ConciliacionOrdenCompra {
  orden_compra: Referencia;
  numero: string;
  resultado: "pendiente" | "parcial" | "cerrada" | "diferencia";
  moneda: string;
  pedido: string;
  recibido: string;
  facturado: string;
  documentos: DocumentoConciliado[];
  /** Why there is a difference, for a person. */
  motivo?: string | null;
}

export interface ResultadoRemito {
  id?: string;
  /** The match of its order, or `null` while the order has not arrived. */
  orden_compra?: ConciliacionOrdenCompra | null;
}

/** The receiver of an issued CFE (an e-Factura and its notes need a RUT, with its address and city). */
export interface Receptor {
  tipo_documento: "RUT" | "CI" | "PASAPORTE" | "DNI" | "NIFE" | "OTRO";
  documento: string;
  nombre: string;
  direccion?: string;
  ciudad?: string;
  departamento?: string;
  pais?: string;
  /** The provider sends the voucher's PDF there once issued. */
  email?: string;
}

/** `precio_unitario` and `impuesto_codigo` are required except in an e-Remito (`181`). */
export interface LineaEmision {
  descripcion: string;
  cantidad: Monto;
  precio_unitario?: Monto;
  impuesto_codigo?: "IVA_BASICO" | "IVA_MINIMO" | "IVA_EXENTO";
  codigo?: string;
  unidad?: string;
  /** The sale's line goes to this active cost center when the tax authority accepts the CFE. */
  centro_costo_codigo?: string;
}

export interface ReferenciaComprobante {
  tipo_comprobante: string;
  serie: string;
  numero: string;
  /**
   * Issue date of the corrected voucher (contract 1.1.0-rc.14). Some providers need it when the service did not
   * issue that voucher; when it did, the service takes it from the emission.
   */
  fecha?: Fecha;
}

/** `POST /v1/emisiones`: a CFE to issue through the legal entity's e-invoicing provider. */
export interface EmisionEntrada {
  tipo_comprobante: string;
  fecha_emision: Fecha;
  lineas: LineaEmision[];
  origen: Referencia;
  moneda?: string;
  /** Only in an e-Remito (`181`): `venta`, or `interno` between the company's own places. */
  tipo_traslado?: "venta" | "interno" | null;
  forma_pago?: "contado" | "credito";
  fecha_vencimiento?: Fecha | null;
  tipo_cambio?: Monto | null;
  precios_con_iva?: boolean;
  receptor?: Receptor | null;
  referencias?: ReferenciaComprobante[];
  adenda?: string;
  /** Gives the cost center of the lines that bring none (not the e-invoicing account). */
  unidad_externa?: string;
  /** The cost center of the lines that bring none; it wins over `unidad_externa`. */
  centro_costo_codigo?: string;
}

export type EstadoEmision = "solicitada" | "enviada" | "aceptada" | "rechazada" | "fallida";

/** An emission and its status: `enviada` until the tax authority decides. */
export interface Emision {
  id: string;
  razon_social_id: string;
  estado: EstadoEmision;
  tipo_comprobante: string;
  serie: string | null;
  numero: string | null;
  codigo_seguridad: string | null;
  cae: Record<string, unknown> | null;
  fecha_emision: string;
  moneda: string;
  totales: Record<string, string>;
  estado_proveedor: string | null;
  error: string | null;
  documento_id: string | null;
  origen: Record<string, string>;
  creado: string;
  modificado: string;
}

// --- Reading (`/v1/lectura`) -------------------------------------------------------------------------------------

export type BaseComparacion = "periodo_anterior" | "anio_anterior" | "presupuesto";

export interface ComparacionResultado {
  base: BaseComparacion;
  resultado: string;
  /** Percent as decimal text; `null` when the base is zero. */
  variacion_pct: string | null;
}

/** Sales, cost of sales, expenses (positive) and the result of a range, in the functional currency. */
export interface LecturaResultado {
  moneda: string;
  desde: Fecha;
  hasta: Fecha;
  ventas: string;
  costo_ventas: string;
  gastos: string;
  resultado: string;
  /** `null` without `comparar_con`, or with `presupuesto` while the service keeps no budgets. */
  comparacion: ComparacionResultado | null;
  /** `false` while some month of the range may still change. */
  periodo_cerrado: boolean;
}

export interface LineaGasto {
  rubro: string;
  cuenta_codigo: string;
  cuenta_nombre: string;
  centro_costo_id: string | null;
  importe: string;
}

/** The month's documents by issue date. */
export interface ComprobantesMes {
  /** Captured or waiting for approval. */
  por_registrar: number;
  observados: number;
  registrados: number;
}

/** A tax withheld in the month and its return: `pendiente` is not declared yet. */
export interface RetencionMes {
  impuesto: string;
  estado: "pendiente" | "declarada" | "pagada";
  importe: string;
}

/** The month's VAT return (contract 1.1.0-rc.9). While `pendiente`, what declaring it today would take. */
export interface IvaMes {
  estado: "pendiente" | "declarada" | "pagada";
  /** VAT on sales minus VAT on purchases minus the VAT withheld; may be negative. */
  neto: string;
  a_pagar: string;
  /** What carries to the next return. */
  saldo_a_favor: string;
}

/** Where the books of a month stand (`GET /v1/lectura/mes`). */
export interface LecturaMes {
  anio: number;
  mes: number;
  moneda: string;
  periodo_cerrado: boolean;
  comprobantes: ComprobantesMes;
  retenciones: RetencionMes[];
  iva: IvaMes;
}

export interface MesTesoreria {
  anio: number;
  mes: number;
  cobrado: string;
  /** What the payments settled of the invoices, the withholdings included. */
  pagado: string;
}

/** Collected and paid each month of a range (`GET /v1/lectura/tesoreria`), the empty months at zero. */
export interface LecturaTesoreria {
  moneda: string;
  meses: MesTesoreria[];
}

/** The expenses of a range per account and cost center, and how many purchases were unusual. */
export interface LecturaGastos {
  moneda: string;
  desvios: number;
  lineas: LineaGasto[];
}

/**
 * A charge with a balance (`GET /v1/partidas-abiertas`): an invoice or note not fully collected or paid, or an
 * opening balance. `documento` and `tercero` come only when the calling system knows them.
 */
/** A cash desk, bank or card account of the connected system assigned to a treasury account of the books. */
export interface MapeoTesoreria {
  sistema: string;
  cuenta_tesoreria: string;
  razon_social_id: string;
  cuenta_tesoreria_id: string;
}

/** Part of a collection or refund for one document: `documento_id` or `documento` (one of the two). */
export interface Aplicacion {
  importe: Monto;
  documento_id?: string;
  documento?: Referencia;
}

/** What the customer withheld from a collection (for example `IVA`). */
export interface RetencionAplicada {
  impuesto: string;
  importe: Monto;
}

export interface Cheque {
  banco?: string;
  numero?: string;
  fecha_pago?: Fecha;
}

/**
 * `POST /v1/cobros` and `/v1/pagos`: money the connected system collected or gave back. `importe` is the money that
 * moved; the documents are settled for it plus `retenciones_aplicadas`. Map `cuenta_tesoreria` first
 * (`masters.mapTreasury`).
 */
export interface MovimientoTesoreriaEntrada {
  fecha: Fecha;
  tercero: Referencia;
  medio: "efectivo" | "transferencia" | "cheque" | "cheque_diferido" | "tarjeta" | "pasarela" | "otro";
  moneda: string;
  importe: Monto;
  origen: Referencia;
  cuenta_tesoreria?: string;
  tipo_cambio?: string;
  cheque?: Cheque;
  aplicaciones?: Aplicacion[];
  unidad_externa?: string;
  retenciones_aplicadas?: RetencionAplicada[];
  devolucion?: boolean;
}

/** A collection or refund as the books have it: what it applied, what waits for a document, what is left. */
export interface ResultadoTesoreria {
  id: string;
  resultado: "creado" | "conciliado" | "en_aprobacion";
  importe_bruto: string;
  retenciones: { impuesto: string; importe: string; resguardo?: Referencia }[];
  importe_neto: string;
  aplicaciones: Aplicacion[];
  /** Parts waiting for a document the books do not have yet; applied when it is posted. */
  pendientes?: Aplicacion[];
  saldo_a_cuenta: string;
  origenes: Referencia[];
  /** The books had similar movements: a person checks it was not registered twice. */
  revisar?: boolean;
  anulado?: boolean;
  /** A stable link to it in the accountant's web app (contract 1.1.0-rc.10); `null` without one. */
  enlace?: string | null;
}

export interface PartidaAbierta {
  id: string;
  /** `null` in an opening balance; the id to apply collections and payments to. */
  documento_id: string | null;
  documento?: Referencia;
  lado: "cobrar" | "pagar";
  tercero?: Referencia;
  id_fiscal: string;
  moneda: string;
  importe_original: string;
  saldo: string;
  emision: string;
  vencimiento: string;
}

/** A color of the ERP's look: `#rgb` or `#rrggbb`. */
export type ColorTema = string;

/**
 * Only with `modo: "embebido"`: the ERP's look, so the web interface reads as part of it. Every key is optional; a
 * missing one keeps the interface's own value.
 */
export interface TemaErp {
  color_primario?: ColorTema;
  color_texto_primario?: ColorTema;
  color_fondo?: ColorTema;
  color_superficie?: ColorTema;
  color_texto?: ColorTema;
  color_texto_secundario?: ColorTema;
  color_borde?: ColorTema;
  color_exito?: ColorTema;
  color_advertencia?: ColorTema;
  color_error?: ColorTema;
  /** A CSS font list, like `Inter, sans-serif`. */
  fuente?: string;
  /** Border radius in pixels, 0 to 24. */
  radio?: number;
  esquema?: "claro" | "oscuro";
  densidad?: "normal" | "compacta";
}

/** `POST /v1/accesos-web` (contract 1.1.0-rc.13): open the web interface for a person already signed in to the ERP. */
export interface AccesoWebEntrada {
  /** The person's email: an active account with access to the token's organization. */
  correo: string;
  /** A path of the web interface to open after signing in, starting with `/` (an `enlace`, for example). */
  destino?: string;
  /** `completo` (default): its own tab. `embebido`: inside an iframe of the ERP's page, with `tema`. */
  modo?: "completo" | "embebido";
  tema?: TemaErp;
}

/** A one-time URL: open it right away in the person's browser. */
export interface AccesoWeb {
  /** `{interface}/acceso?ticket={ticket}`. */
  url: string;
  /** Seconds the ticket lasts. */
  expira_en: number;
}
