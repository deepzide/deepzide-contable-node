/**
 * The SDK's types and routes follow the contract (`contract/contable-conector-v1.openapi.yaml`).
 *
 * If the contract changes, these fail until the SDK follows: a required field is required in both, and the SDK
 * sends no field the contract does not define. The types are read from `src/types.ts` as text (one property per
 * line, two spaces in), the same way the routes are read from `src/client.ts`.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { parse } from "yaml";

const ROOT = new URL("../../", import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, ROOT), "utf8");

interface Schema {
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
}

const contract = parse(read("contract/contable-conector-v1.openapi.yaml")) as {
  paths: Record<string, unknown>;
  components: { schemas: Record<string, Schema> };
};

/** Each exported interface of `src/types.ts`: its properties and whether each is required. */
function interfaces(): Map<string, Map<string, boolean>> {
  const found = new Map<string, Map<string, boolean>>();
  for (const match of read("src/types.ts").matchAll(/^export interface (\w+) \{\n([\s\S]*?)^\}/gm)) {
    const fields = new Map<string, boolean>();
    for (const property of (match[2] ?? "").matchAll(/^ {2}(\w+)(\?)?:/gm)) {
      fields.set(property[1] ?? "", property[2] === undefined);
    }
    found.set(match[1] ?? "", fields);
  }
  return found;
}

const TYPES = interfaces();

function check(typed: string, schema: Schema, name: string): void {
  const fields = TYPES.get(typed);
  assert.ok(fields, `${typed} is not in src/types.ts`);
  const properties = new Set(Object.keys(schema.properties ?? {}));
  const extra = [...fields.keys()].filter((field) => !properties.has(field));
  const optional = (schema.required ?? []).filter((field) => fields.get(field) !== true);
  assert.deepEqual(extra, [], `${name}: fields the contract does not define`);
  assert.deepEqual(optional, [], `${name}: required in the contract, optional in the SDK`);
}

for (const name of [
  "DocumentoEntrada",
  "DatosFiscales",
  "LineaDocumento",
  "ImpuestoDocumento",
  "Vencimiento",
  "Acuse",
  "Tercero",
  "Cuenta",
  "CentroCosto",
  "CentroCostoReplica",
  "Sobre",
  "EventoEntrada",
  "EventoRecibido",
  "ComprobanteEstadoFiscal",
  "UnidadErp",
  "Referencia",
  "EmisionEntrada",
  "Emision",
  "Receptor",
  "LineaEmision",
  "LecturaResultado",
  "LecturaGastos",
  "PartidaAbierta",
  "LecturaMes",
  "LecturaTesoreria",
  "MovimientoTesoreriaEntrada",
  "ResultadoTesoreria",
  "Aplicacion",
  "OrdenCompra",
  "Remito",
  "ConciliacionOrdenCompra",
  "ResultadoRemito",
  "InventarioCerrado",
  "EventoImportacion",
  "AccesoWebEntrada",
  "AccesoWeb",
  "TemaErp",
]) {
  test(`${name} matches its schema`, () => {
    const schema = contract.components.schemas[name];
    assert.ok(schema, `${name} is not in the contract`);
    check(name, schema, name);
  });
}

for (const [typed, name, field] of [
  ["IvaMes", "LecturaMes", "iva"],
  ["LineaOrdenCompra", "OrdenCompra", "lineas"],
  ["LineaRemito", "Remito", "lineas"],
  ["DocumentoConciliado", "ConciliacionOrdenCompra", "documentos"],
  ["Merma", "InventarioCerrado", "mermas"],
  ["CostoFinal", "EventoImportacion", "costo_final"],
  ["ReferenciaComprobante", "EmisionEntrada", "referencias"],
] as const) {
  test(`${typed} matches ${name}.${field}`, () => {
    const definition = contract.components.schemas[name]?.properties?.[field];
    assert.ok(definition, `${name}.${field} is not in the contract`);
    check(typed, definition.items ?? definition, `${name}.${field}`);
  });
}

test("the document totals follow the contract", () => {
  const totals = contract.components.schemas.DocumentoEntrada?.properties?.totales;
  assert.ok(totals);
  check("Totales", totals, "DocumentoEntrada.totales");
  assert.deepEqual([...(TYPES.get("Totales")?.keys() ?? [])].sort(), Object.keys(totals.properties ?? {}).sort());
});

test("every route the SDK calls is in the contract", () => {
  const normal = (path: string): string => path.replace(/\{[^}]+\}|\$\{[^}]+\}/g, "{}");
  const routes = new Set(Object.keys(contract.paths).map(normal));
  const called = [...read("src/client.ts").matchAll(/["`](v1\/[^"`?]*)["`]/g)].map(
    (match) => `/${normal(match[1] ?? "")}`,
  );

  assert.ok(called.length > 0, "the SDK calls no route?");
  assert.deepEqual(
    called.filter((path) => !routes.has(path)),
    [],
  );
});
