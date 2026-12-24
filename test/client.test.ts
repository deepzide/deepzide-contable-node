/** The client: token, headers, idempotency, JSON, retries, errors and cursor pages. */

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  AuthenticationError,
  ConflictError,
  ConnectorClient,
  type ConnectorError,
  type DocumentoEntrada,
  encode,
  LockedError,
  NotFoundError,
  PermissionDeniedError,
  RateLimitedError,
  ServerError,
  stableKey,
  TransportError,
  ValidationError,
} from "../src/index.js";
import { BASE, bytes, collect, ENTITY, FakeFetch, harness, json, reply, TOKEN } from "./helpers.js";

const DOCUMENT: DocumentoEntrada = {
  tipo: "factura",
  direccion: "venta",
  fiscal: { pais: "UY", tipo_comprobante: "111", serie: "A", numero: "1", fecha_emision: "2026-11-30" },
  tercero: { sistema: "uruframe", id_externo: "CLI-1" },
  moneda: "UYU",
  totales: { neto: "1000.00", impuestos: "220.00", total: "1220.00" },
  lineas: [{ descripcion: "Ventana", cantidad: 1, precio_unitario: "1000.00", importe_neto: "1000.00" }],
  origen: { sistema: "uruframe", id_externo: "INV-9" },
  version_externa: 3,
};

async function rejection<T extends Error>(
  promise: Promise<unknown>,
  kind: abstract new (...args: never[]) => T,
): Promise<T> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof kind, `expected ${kind.name}, got ${error}`);
    return error;
  }
  assert.fail(`expected ${kind.name}`);
}

describe("token", () => {
  test("is requested once with basic auth and renewed before it expires", async () => {
    const { client, fake, clock } = harness();
    fake.answers.push(reply(200, []), reply(200, []), TOKEN, reply(200, []));

    await client.masters.chartOfAccounts();
    await client.masters.chartOfAccounts();
    clock.now += (900 - 59) * 1000; // inside the renewal margin
    await client.masters.chartOfAccounts();

    assert.equal(fake.tokens.length, 2);
    const first = fake.tokens[0];
    assert.equal(first?.headers.Authorization, `Basic ${btoa("dzc_org_abc:dzs_secret")}`);
    assert.equal(first?.body, "grant_type=client_credentials");
    assert.equal(fake.api[0]?.headers.Authorization, "Bearer tok-1");
  });

  test("calls at the same time share one token request", async () => {
    const { client, fake } = harness();
    fake.answers.push(reply(200, []), reply(200, []));

    await Promise.all([client.masters.costCenters(), client.masters.costCenters()]);

    assert.equal(fake.tokens.length, 1);
  });

  test("a 401 renews the token once", async () => {
    const { client, fake } = harness();
    fake.answers.push(reply(401, { codigo: "NO_AUTENTICADO" }), TOKEN, reply(200, []));

    assert.deepEqual(await client.masters.costCenters(), []);

    fake.answers.push(reply(401, { codigo: "NO_AUTENTICADO" }), TOKEN, reply(401, { codigo: "NO_AUTENTICADO" }));
    await rejection(client.masters.costCenters(), AuthenticationError);
  });

  test("a wrong secret is an authentication error", async () => {
    const fake = new FakeFetch([reply(401, { error: "invalid_client", error_description: "Unknown client." })]);
    const client = new ConnectorClient({
      baseUrl: BASE,
      clientId: "dzc_x",
      clientSecret: "wrong",
      legalEntityId: ENTITY,
      fetch: fake.fetch,
    });

    const error = await rejection(client.masters.costCenters(), AuthenticationError);

    assert.equal(error.codigo, "invalid_client");
    assert.equal(error.message, "401 invalid_client: Unknown client.");
    assert.equal(error.detail, "Unknown client.");
    assert.equal(error.name, "AuthenticationError");
  });

  test("a token answer without a token is refused", async () => {
    const fake = new FakeFetch([reply(200, { token_type: "Bearer" })]);
    const client = new ConnectorClient({
      baseUrl: BASE,
      clientId: "x",
      clientSecret: "y",
      legalEntityId: ENTITY,
      fetch: fake.fetch,
    });

    const error = await rejection(client.masters.costCenters(), Error);

    assert.match(error.message, /without an access token/);
  });
});

describe("documents", () => {
  test("go with their stable key and the contract's JSON", async () => {
    const { client, fake } = harness();
    fake.answers.push(reply(202, { id: "d-1", estado_contable: "en_aprobacion" }));

    const result = await client.documents.create(DOCUMENT);

    const request = fake.api[0];
    assert.deepEqual([request?.method, request?.url], ["POST", `${BASE}/v1/documentos`]);
    assert.equal(request?.headers["Idempotency-Key"], "documento:uruframe:INV-9:v3");
    assert.equal(request?.headers["DZ-Razon-Social"], ENTITY);
    assert.equal(request?.headers["Content-Type"], "application/json");
    assert.match(request?.headers["User-Agent"] ?? "", /^uruframe\/7\.6 deepzide-contable-node\//);
    const body = json(request);
    assert.deepEqual(body.totales, { neto: "1000.00", impuestos: "220.00", total: "1220.00" });
    assert.deepEqual([result.created, result.status, result.documento.id], [true, 202, "d-1"]);
  });

  test("lists walk every cursor page", async () => {
    const { client, fake } = harness();
    fake.answers.push(
      reply(200, { datos: [{ id: "1" }, { id: "2" }], siguiente: "cD0yMDI2%3D" }),
      reply(200, { datos: [{ id: "3" }], siguiente: null }),
    );

    const found = await collect(client.documents.list({ estadoContable: "registrado", pageSize: 2 }));

    const [first, second] = fake.api;
    assert.deepEqual(
      found.map((item) => item.id),
      ["1", "2", "3"],
    );
    assert.deepEqual(Object.fromEntries(new URL(first?.url ?? "").searchParams), {
      estado_contable: "registrado",
      limite: "2",
    });
    assert.equal(new URL(second?.url ?? "").searchParams.get("cursor"), "cD0yMDI2=");
  });

  test("a date filter goes in ISO 8601", async () => {
    const { client, fake } = harness();
    fake.answers.push(reply(200, { datos: [], siguiente: null }));

    await collect(client.documents.list({ modificadoDesde: new Date("2026-12-01T10:00:00Z") }));

    assert.equal(new URL(fake.api[0]?.url ?? "").searchParams.get("modificado_desde"), "2026-12-01T10:00:00.000Z");
  });

  test("open items filter by side and counterparty", async () => {
    const { client, fake } = harness();
    fake.answers.push(reply(200, { datos: [{ id: "p-1", saldo: "1220.00", documento_id: "d-1" }], siguiente: null }));

    const found = await collect(client.treasury.openItems({ lado: "cobrar", terceroIdExterno: "CLI-5" }));

    const url = new URL(fake.api[0]?.url ?? "");
    assert.deepEqual(
      found.map((item) => item.saldo),
      ["1220.00"],
    );
    assert.ok(url.pathname.endsWith("/v1/partidas-abiertas"));
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      lado: "cobrar",
      tercero_id_externo: "CLI-5",
      limite: "100",
    });
  });

  test("collections and refunds go with their origin as key", async () => {
    const { client, fake } = harness();
    const result = { id: "r-1", resultado: "creado", saldo_a_cuenta: "0.00", pendientes: [] };
    fake.answers.push(
      reply(201, result),
      reply(200, { ...result, resultado: "conciliado" }),
      reply(201, { ...result, id: "r-2" }),
      reply(200, result),
      reply(200, { ...result, anulado: true }),
      reply(200, [{ cuenta_tesoreria: "caja-planta" }]),
    );
    const movement = {
      fecha: "2026-11-20",
      tercero: { sistema: "uruframe", id_externo: "CLI-5" },
      medio: "efectivo" as const,
      cuenta_tesoreria: "caja-planta",
      moneda: "UYU",
      importe: "1100.00",
      origen: { sistema: "uruframe", id_externo: "CP/1" },
      retenciones_aplicadas: [{ impuesto: "IVA", importe: "120.00" }],
    };

    const created = await client.treasury.collect(movement);
    const linked = await client.treasury.collect(movement, { idempotencyKey: "other" });
    const refunded = await client.treasury.refund({
      ...movement,
      origen: { sistema: "uruframe", id_externo: "DEV-1" },
    });
    const found = await client.treasury.collection("uruframe", "CP/1");
    const cancelled = await client.treasury.cancelCollection("uruframe", "CP/1", { fecha: "2026-11-25" });
    await client.masters.mapTreasury([
      { sistema: "uruframe", cuenta_tesoreria: "caja-planta", razon_social_id: ENTITY, cuenta_tesoreria_id: "t-1" },
    ]);

    const [collect, link, refund, read, cancel, mapping] = fake.api;
    assert.deepEqual([collect?.method, collect?.url], ["POST", `${BASE}/v1/cobros`]);
    assert.equal(collect?.headers["Idempotency-Key"], "cobro:uruframe:CP/1");
    assert.deepEqual([created.created, linked.created, linked.resultado.resultado], [true, false, "conciliado"]);
    assert.equal(link?.headers["Idempotency-Key"], "other");
    assert.deepEqual([refund?.url, JSON.parse(refund?.body ?? "{}").devolucion], [`${BASE}/v1/pagos`, true]);
    assert.equal(refund?.headers["Idempotency-Key"], "pago:uruframe:DEV-1");
    assert.equal(refunded.resultado.id, "r-2");
    assert.deepEqual([read?.method, read?.url], ["GET", `${BASE}/v1/cobros/uruframe/CP%2F1`]);
    assert.equal(found.saldo_a_cuenta, "0.00");
    assert.equal(cancel?.url, `${BASE}/v1/cobros/uruframe/CP%2F1/anular`);
    assert.deepEqual(JSON.parse(cancel?.body ?? "{}"), { fecha: "2026-11-25" });
    assert.equal(cancelled.anulado, true);
    assert.deepEqual([mapping?.method, mapping?.url], ["PUT", `${BASE}/v1/mapeos/tesoreria`]);
    assert.equal(mapping?.headers["DZ-Razon-Social"], undefined);
  });

  test("findByExternalId answers null when absent", async () => {
    const { client, fake } = harness({ maxRetries: 0 });
    fake.answers.push(reply(404, { codigo: "NO_ENCONTRADO" }), reply(200, { id: "d-1" }), reply(500));

    assert.equal(await client.documents.findByExternalId("uruframe", "INV/9"), null);
    assert.deepEqual(await client.documents.findByExternalId("uruframe", "INV-9"), { id: "d-1" });
    await rejection(client.documents.findByExternalId("uruframe", "INV-9"), ServerError);
    assert.equal(fake.api[0]?.url, `${BASE}/v1/documentos/externo/uruframe/INV%2F9`);
  });

  test("correction, acknowledgement and counterparty replica", async () => {
    const { client, fake } = harness();
    fake.answers.push(
      reply(202, { id: "d-1", ajustado: true }),
      reply(200, { destino: "uruframe", estado: "distribuido" }),
      reply(201, { id: "t-1", version_externa: 4 }),
    );
    const other = client.forLegalEntity("00000000-0000-0000-0000-000000000002");

    await client.documents.correct("d-1", {
      version_externa: 4,
      motivo: "Otro local",
      lineas: [{ numero: 1, unidad_externa: "salto" }],
    });
    await client.documents.acknowledge("d-1", { destino: "uruframe", referencia_externa: "ASI-77" });
    const replica = await other.counterparties.replicate("uruframe", "CLI 1", {
      id_fiscal: "214000000016",
      nombre: "UTE",
      roles: ["cliente"],
      version_externa: 4,
    });

    const [correction, acknowledgement, put] = fake.api;
    assert.equal(correction?.headers["Idempotency-Key"], "correccion:d-1:v4");
    assert.equal(acknowledgement?.headers["Idempotency-Key"], "acuse:d-1:uruframe");
    assert.deepEqual(
      [put?.method, put?.url, "Idempotency-Key" in (put?.headers ?? {})],
      ["PUT", `${BASE}/v1/terceros/uruframe/CLI%201`, false],
    );
    assert.equal(put?.headers["DZ-Razon-Social"], "00000000-0000-0000-0000-000000000002");
    assert.deepEqual([replica.created, replica.tercero.id], [true, "t-1"]);
    assert.equal(fake.tokens.length, 1); // the token is shared
  });
});

describe("purchases", () => {
  test("purchase orders and receipts are replicated by their origin", async () => {
    const { client, fake } = harness();
    const match = {
      orden_compra: { sistema: "uruframe", id_externo: "OC 587" },
      numero: "OC-0587",
      resultado: "pendiente",
      motivo: null,
      moneda: "UYU",
      pedido: "8000.00",
      recibido: "0.00",
      facturado: "0.00",
      documentos: [],
    };
    fake.answers.push(
      reply(201, match),
      reply(200, { id: "r-1", orden_compra: { ...match, resultado: "parcial", recibido: "4000.00" } }),
    );
    const supplier = { sistema: "uruframe", id_externo: "PROV-7" };

    const order = await client.purchases.replicateOrder("uruframe", "OC 587", {
      numero: "OC-0587",
      fecha: "2026-11-02",
      proveedor: supplier,
      moneda: "UYU",
      estado: "abierta",
      lineas: [{ numero: 1, descripcion: "Harina", cantidad: "10", precio_unitario: "800.00" }],
      version_externa: 1,
    });
    const receipt = await client.purchases.replicateReceipt("uruframe", "R-1", {
      numero: "R-1",
      fecha: "2026-11-05",
      proveedor: supplier,
      orden_compra: { sistema: "uruframe", id_externo: "OC 587" },
      lineas: [{ linea_oc: 1, cantidad_recibida: "5" }],
      version_externa: 1,
    });

    const [first, second] = fake.api;
    assert.deepEqual(
      [first?.method, first?.url, second?.method, second?.url],
      ["PUT", `${BASE}/v1/ordenes-compra/uruframe/OC%20587`, "PUT", `${BASE}/v1/remitos/uruframe/R-1`],
    );
    assert.deepEqual(JSON.parse(second?.body ?? "{}").lineas, [{ linea_oc: 1, cantidad_recibida: "5" }]);
    assert.deepEqual([order.created, order.conciliacion.resultado], [true, "pendiente"]);
    assert.equal(receipt.created, false);
    assert.equal(receipt.remito.orden_compra?.recibido, "4000.00");
  });
});

describe("cost centers kept by the ERP", () => {
  test("are replicated by their code", async () => {
    const { client, fake } = harness();
    fake.answers.push(reply(201, { id: "c-1", codigo: "LOC 1", nombre: "Local", tipo: "operativo" }));

    const result = await client.masters.replicateCostCenter("LOC 1", {
      nombre: "Local",
      padre_codigo: "MVD",
      vigente_desde: "2026-12-01",
    });

    const [put] = fake.api;
    assert.deepEqual(
      [put?.method, put?.url, "Idempotency-Key" in (put?.headers ?? {})],
      ["PUT", `${BASE}/v1/centros-costo/LOC%201`, false],
    );
    assert.deepEqual(result.centro.id, "c-1");
    assert.equal(result.created, true);
  });
});

describe("erp events", () => {
  test("go with their id as the idempotency key", async () => {
    const { client, fake } = harness();
    const receipt = { id: "9b1c", tipo: "comprobante.estado_fiscal", recibido: "2026-12-08T12:00:00Z" };
    fake.answers.push(reply(202, receipt), reply(200, receipt));
    const evento = {
      id: "9b1c",
      tipo: "comprobante.estado_fiscal",
      ocurrido: new Date("2026-12-08T12:00:00Z"),
      origen: { sistema: "uruframe", id_externo: "FV-981" },
      datos: { estado_fiscal: "aceptado" },
    } as const;

    const first = await client.erpEvents.send(evento);
    const again = await client.erpEvents.send(evento);

    const [post] = fake.api;
    assert.deepEqual(
      [post?.method, post?.url, post?.headers["Idempotency-Key"]],
      ["POST", `${BASE}/v1/eventos-erp`, "9b1c"],
    );
    assert.deepEqual([first.created, again.created, again.evento.id], [true, false, "9b1c"]);
  });
});

describe("retries", () => {
  test("keep the idempotency key and honor Retry-After", async () => {
    const { client, fake, sleeps } = harness();
    fake.answers.push(
      new TypeError("fetch failed"),
      reply(429, { codigo: "LIMITE" }, { "Retry-After": "7" }),
      reply(503, { codigo: "NO_DISPONIBLE" }),
      reply(200, { id: "d-1" }),
    );

    const result = await client.documents.create(DOCUMENT);

    const keys = new Set(fake.api.map((request) => request.headers["Idempotency-Key"]));
    assert.deepEqual([fake.api.length, [...keys], result.created], [4, ["documento:uruframe:INV-9:v3"], false]);
    assert.equal(sleeps[1], 7000);
    assert.ok((sleeps[0] ?? 0) >= 500 && (sleeps[0] ?? 0) <= 750);
    assert.ok((sleeps[2] ?? 0) >= 2000 && (sleeps[2] ?? 0) <= 2250);
  });

  test("end in the error of the last answer", async () => {
    const { client, fake } = harness();
    fake.answers.push(...Array.from({ length: 4 }, () => reply(502)));
    assert.equal((await rejection(client.documents.create(DOCUMENT), ServerError)).status, 502);

    fake.answers.push(...Array.from({ length: 4 }, () => reply(429, { codigo: "LIMITE" }, { "Retry-After": "30" })));
    assert.equal((await rejection(client.documents.create(DOCUMENT), RateLimitedError)).retryAfter, 30);

    fake.answers.push(...Array.from({ length: 4 }, () => new TypeError("fetch failed")));
    const unreachable = await rejection(client.documents.create(DOCUMENT), TransportError);
    assert.ok(unreachable.cause instanceof TypeError);
  });

  test("a redirect is never followed: it is an error", async () => {
    const { client, fake } = harness();
    fake.answers.push(reply(302, undefined, { Location: "https://elsewhere.test/" }));

    const error = await rejection(client.masters.costCenters(), Error);

    assert.equal((error as ConnectorError).status, 302);
    assert.equal(fake.api.length, 1);
  });
});

describe("refusals", () => {
  for (const [status, kind] of [
    [403, PermissionDeniedError],
    [404, NotFoundError],
    [409, ConflictError],
    [422, ValidationError],
    [423, LockedError],
  ] as const) {
    test(`a ${status} carries the contract's code and is never retried`, async () => {
      const { client, fake } = harness();
      fake.answers.push(
        reply(status, {
          type: "about:blank",
          title: "Rechazado",
          status,
          codigo: "TERCERO_NO_REPLICADO",
          detail: "El tercero no fue replicado.",
          errores: [{ campo: "tercero", mensaje: "No existe." }],
        }),
      );

      const error = await rejection(client.documents.create(DOCUMENT), kind);

      assert.equal(fake.api.length, 1);
      assert.deepEqual(
        [error.status, error.codigo, error.errores],
        [status, "TERCERO_NO_REPLICADO", [{ campo: "tercero", mensaje: "No existe." }]],
      );
    });
  }

  test("an operation on a legal entity needs one", async () => {
    const client = new ConnectorClient({
      baseUrl: BASE,
      clientId: "x",
      clientSecret: "y",
      fetch: new FakeFetch().fetch,
    });

    await assert.rejects(client.masters.chartOfAccounts(), /legal entity/);
  });
});

describe("masters, events and subscriptions", () => {
  test("go to their routes, without a legal entity where the call is of the whole credential", async () => {
    const { client, fake } = harness();
    const event = { id: "e-1", tipo: "documento.registrado", secuencia: 41 };
    fake.answers.push(
      reply(200, [{ sistema: "uruframe", unidad_externa: "centro" }]),
      reply(200, { datos: [event], ultima_secuencia: 41 }),
      reply(200, { datos: [], ultima_secuencia: 41 }),
      reply(201, { id: "s-1", secreto: "whsec_abc" }),
      reply(200, [{ id: "s-1" }]),
      reply(200, { entregado: true, estado_http: 200, error: null }),
      reply(200, { secreto: "whsec_new", anterior_valido_hasta: "2026-12-03T00:00:00Z" }),
    );

    await client.masters.mapUnits([{ sistema: "uruframe", unidad_externa: "centro", razon_social_id: ENTITY }]);
    const events = await collect(client.events.iterate(40));
    const created = await client.subscriptions.create("https://erp.test/hooks", ["documento.registrado"], {
      razonesSociales: [ENTITY],
    });
    await client.subscriptions.list();
    await client.subscriptions.test("s-1");
    await client.subscriptions.rotateSecret("s-1");

    const [mapping, firstPage, secondPage, subscribe, , probe, rotate] = fake.api;
    assert.equal(mapping?.headers["DZ-Razon-Social"], undefined);
    assert.equal(subscribe?.headers["DZ-Razon-Social"], undefined);
    assert.deepEqual(events, [event]);
    assert.match(firstPage?.url ?? "", /desde_secuencia=40/);
    assert.match(secondPage?.url ?? "", /desde_secuencia=41/);
    assert.deepEqual(json(subscribe), {
      url: "https://erp.test/hooks",
      eventos: ["documento.registrado"],
      razones_sociales: [ENTITY],
    });
    assert.equal(created.secreto, "whsec_abc");
    assert.ok(probe?.headers["Idempotency-Key"]);
    assert.match(rotate?.url ?? "", /\/v1\/suscripciones\/s-1\/rotar-secreto$/);
  });
});

describe("reading", () => {
  test("sends the range and its filters as query text", async () => {
    const { client, fake } = harness();
    fake.answers.push(
      reply(200, { moneda: "UYU", resultado: "450.00", comparacion: null, periodo_cerrado: false }),
      reply(200, { moneda: "UYU", desvios: 0, lineas: [] }),
    );

    const found = await client.reading.result("2026-11-01", "2026-11-30", { compararCon: "periodo_anterior" });
    const expenses = await client.reading.expenses("2026-11-01", "2026-11-30", { centroCostoId: "c-7" });

    const [first, second] = fake.api;
    const query = (url: string | undefined) => Object.fromEntries(new URL(url ?? "").searchParams);
    assert.equal(new URL(first?.url ?? "").pathname, "/api/connector/v1/lectura/resultado");
    assert.deepEqual(query(first?.url), { desde: "2026-11-01", hasta: "2026-11-30", comparar_con: "periodo_anterior" });
    assert.equal(first?.headers["DZ-Razon-Social"], ENTITY);
    assert.deepEqual(query(second?.url), { desde: "2026-11-01", hasta: "2026-11-30", centro_costo_id: "c-7" });
    assert.deepEqual([found.resultado, expenses.desvios], ["450.00", 0]);
  });

  test("the month and the cash per month", async () => {
    const { client, fake } = harness();
    fake.answers.push(
      reply(200, { anio: 2026, mes: 11, periodo_cerrado: false, retenciones: [] }),
      reply(200, { moneda: "UYU", meses: [{ anio: 2026, mes: 11, cobrado: "300.00", pagado: "0.00" }] }),
    );

    const month = await client.reading.month(2026, 11);
    const cash = await client.reading.cash("2026-11-01", "2026-11-30");

    const [first, second] = fake.api;
    assert.equal(first?.url, `${BASE}/v1/lectura/mes?anio=2026&mes=11`);
    assert.equal(second?.url, `${BASE}/v1/lectura/tesoreria?desde=2026-11-01&hasta=2026-11-30`);
    assert.deepEqual([month.periodo_cerrado, cash.meses[0]?.cobrado], [false, "300.00"]);
  });
});

describe("emissions", () => {
  test("are requested with a stable key and read", async () => {
    const { client, fake } = harness();
    fake.answers.push(
      reply(202, { id: "em-1", estado: "solicitada" }),
      reply(200, { id: "em-1", estado: "aceptada", serie: "MF", numero: "725224" }),
    );

    const result = await client.emissions.create({
      tipo_comprobante: "111",
      fecha_emision: "2026-12-02",
      moneda: "UYU",
      receptor: {
        tipo_documento: "RUT",
        documento: "207361370040",
        nombre: "Pepito 12",
        direccion: "Rambla 1234",
        ciudad: "Montevideo",
      },
      lineas: [{ descripcion: "Servicio", cantidad: 1, precio_unitario: "1000.00", impuesto_codigo: "IVA_BASICO" }],
      origen: { sistema: "uruframe", id_externo: "FAC-1" },
    });
    const found = await client.emissions.get("em-1");

    const [create, read] = fake.api;
    assert.deepEqual(
      [create?.method, create?.url, create?.headers["Idempotency-Key"]],
      ["POST", `${BASE}/v1/emisiones`, "emision:uruframe:FAC-1"],
    );
    assert.deepEqual([result.created, result.emision.estado], [true, "solicitada"]);
    assert.deepEqual([read?.url, found.estado, found.numero], [`${BASE}/v1/emisiones/em-1`, "aceptada", "725224"]);
  });

  test("an e-Remito goes without prices and a PDF comes as bytes", async () => {
    const { client, fake } = harness();
    const pdf = new TextEncoder().encode("%PDF-1.4 remito");
    fake.answers.push(
      reply(202, { id: "em-2", estado: "solicitada" }),
      bytes(200, pdf, { "Content-Type": "application/pdf" }),
      reply(409, { codigo: "EMISION_NO_EMITIDA", detail: "Todavía no se emitió." }),
    );

    await client.emissions.create({
      tipo_comprobante: "181",
      fecha_emision: "2026-12-02",
      tipo_traslado: "venta",
      receptor: { tipo_documento: "RUT", documento: "207361370040", nombre: "Pepito 12" },
      lineas: [{ descripcion: "Perfil PGC 90", cantidad: 40, unidad: "un" }],
      origen: { sistema: "uruframe", id_externo: "REM-1" },
    });
    const printed = await client.emissions.pdf("em-2", { formato: "ticket" });
    const pending = await rejection(client.emissions.pdf("em-3"), ConflictError);

    const [create, request] = fake.api;
    const lines = json(create).lineas as Record<string, unknown>[];
    assert.deepEqual([json(create).tipo_traslado, "precio_unitario" in (lines[0] ?? {})], ["venta", false]);
    assert.deepEqual(
      [request?.url, request?.headers.Accept],
      [`${BASE}/v1/emisiones/em-2/pdf?formato=ticket`, "application/pdf"],
    );
    assert.deepEqual(printed, pdf);
    assert.equal(pending.codigo, "EMISION_NO_EMITIDA");
  });

  test("a note names the voucher it corrects, with its date", async () => {
    const { client, fake } = harness();
    fake.answers.push(reply(202, { id: "em-4", estado: "solicitada" }));

    await client.emissions.create({
      tipo_comprobante: "112",
      fecha_emision: "2026-12-22",
      moneda: "UYU",
      receptor: { tipo_documento: "RUT", documento: "207361370040", nombre: "Pepito 12" },
      lineas: [{ descripcion: "Devolución", cantidad: 1, precio_unitario: "100.00", impuesto_codigo: "IVA_BASICO" }],
      referencias: [{ tipo_comprobante: "111", serie: "B", numero: "77", fecha: "2026-06-08" }],
      origen: { sistema: "uruframe", id_externo: "NC-1" },
    });

    assert.deepEqual(json(fake.api[0]).referencias, [
      { tipo_comprobante: "111", serie: "B", numero: "77", fecha: "2026-06-08" },
    ]);
  });
});

describe("web access", () => {
  test("asks a one-time URL without a legal entity", async () => {
    const { client, fake } = harness();
    fake.answers.push(reply(201, { url: "https://contable.test/acceso?ticket=t-1", expira_en: 60 }));

    const access = await client.webAccess.create({
      correo: "ana@uruframe.uy",
      destino: "/enlace/documento/d-1",
      modo: "embebido",
      tema: { color_primario: "#0055aa", radio: 8, esquema: "oscuro" },
    });

    const [sent] = fake.api;
    assert.deepEqual([sent?.method, sent?.url], ["POST", `${BASE}/v1/accesos-web`]);
    assert.equal(sent?.headers["DZ-Razon-Social"], undefined);
    assert.deepEqual(json(sent).tema, { color_primario: "#0055aa", radio: 8, esquema: "oscuro" });
    assert.deepEqual(access, { url: "https://contable.test/acceso?ticket=t-1", expira_en: 60 });
  });

  test("an email without an account is a NotFoundError", async () => {
    const { client, fake } = harness();
    fake.answers.push(reply(404, { codigo: "CUENTA_NO_ENCONTRADA", detail: "No hay una cuenta con ese correo." }));

    const missing = await rejection(client.webAccess.create({ correo: "nadie@uruframe.uy" }), NotFoundError);

    assert.equal(missing.codigo, "CUENTA_NO_ENCONTRADA");
  });
});

describe("encoding", () => {
  test("amounts go as text; a fraction in a number is refused", () => {
    const decimalLibrary = { toJSON: () => "0.30" };

    assert.equal(encode({ a: 10n, b: 3, c: "1.50", d: decimalLibrary }), '{"a":"10","b":3,"c":"1.50","d":"0.30"}');
    assert.throws(() => encode({ importe: 0.1 + 0.2 }), /importe: 0.30000000000000004 is not an integer/);
  });

  test("stable keys stay within the contract limit, as the Python SDK builds them", async () => {
    const long = await stableKey("documento", "uruframe", "x".repeat(200), "v1");

    assert.equal(await stableKey("a", 1, "v2"), "a:1:v2");
    assert.equal(long, `documento:uruframe:${"x".repeat(44)}:6c4ddf12b277546cbcb4db7273fb33ac`);
    assert.ok(long.length <= 128);
  });
});
