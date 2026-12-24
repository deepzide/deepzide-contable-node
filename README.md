# @deepzide/contable

[![npm](https://img.shields.io/npm/v/@deepzide/contable)](https://www.npmjs.com/package/@deepzide/contable)
[![Licencia](https://img.shields.io/badge/licencia-Apache--2.0-blue)](https://github.com/deepzide/deepzide-contable-node/blob/main/LICENSE)

Cliente de TypeScript y JavaScript del conector del **Servicio de Contabilidad DeepZide**: con él, un ERP o cualquier sistema envía sus comprobantes, terceros y emisiones de CFE al servicio contable, y recibe lo que pasa allí.

- **Contrato:** [`contable-conector-v1`](https://github.com/deepzide/deepzide-contable-node/blob/main/contract/contable-conector-v1.openapi.yaml) (OpenAPI 3.1). Cualquier sistema puede integrarse también llamando a la API directamente; el SDK lo resuelve por usted.
- **Sin dependencias:** usa `fetch` y Web Crypto.
- **Requisitos:** Node.js 20.19 o superior, Bun o Deno. Es para el **servidor**: lleva el `client_secret` de la credencial, que nunca debe llegar a un navegador.
- **Módulos:** ESM, que también se carga con `require` en Node 20.19+.
- **Tipado:** incluye los tipos del contrato, con sus nombres en español.
- **Credenciales:** las da un administrador de la organización en el servicio contable (`client_id` y `client_secret` del conector).
- **Otros lenguajes:** hay un SDK de Python equivalente, [`deepzide-contable`](https://pypi.org/project/deepzide-contable/), que arma las mismas claves de idempotencia y verifica las mismas firmas.

Cubre las operaciones de la **fase 1** (documentos, terceros, plan de cuentas, centros de costo, mapeo de locales, eventos y suscripciones), la **emisión de CFE**, la lectura para tableros, los cobros y devoluciones, y las **órdenes de compra y remitos** (fase 2).

## Instalación

```bash
npm install @deepzide/contable
```

o con `pnpm add`, `yarn add` o `bun add`.

## Qué resuelve el SDK y qué queda del lado del sistema

| El SDK | El sistema conectado |
|---|---|
| Pide el token OAuth2 y lo renueva antes de que venza, o una vez si el servicio responde 401 | Guarda el `client_id` y el `client_secret` de su credencial |
| Pone `DZ-Razon-Social`, `Idempotency-Key` y el JSON con montos como texto decimal | Arma el documento con sus datos (el mapeo) |
| Reintenta lo pasajero (red, 408, 429 con `Retry-After`, 5xx), siempre con la misma clave | Decide **cuándo** enviar: al emitir, en una tarea periódica o desde una outbox |
| Convierte cada rechazo en un error con el `codigo` del contrato | Decide qué hacer con un rechazo (corregir el dato, avisar a una persona) |
| Recorre las páginas por cursor | Guarda la última `secuencia` de eventos que procesó |
| Verifica la firma de los webhooks | Aplica el evento (el asiento registrado, un tercero nuevo) y responde |

## Uso

### Cliente

```ts
import { ConnectorClient } from "@deepzide/contable";

const client = new ConnectorClient({
  baseUrl: "https://contable.deepzide.com/api/connector",
  clientId: process.env.CONTABLE_CLIENT_ID!,
  clientSecret: process.env.CONTABLE_CLIENT_SECRET!,
  legalEntityId: "9b2f...", // la razón social por defecto (DZ-Razon-Social)
  userAgent: "mi-erp/7.6", // opcional
});
```

- **Un cliente por credencial.** Se reutiliza en todo el proceso: las llamadas simultáneas comparten un único pedido de token.
- **Otra razón social:** `client.forLegalEntity(otraId)` devuelve el mismo cliente, con el mismo token, apuntando a otra razón social.
- **Por llamada:** cada operación acepta `{ legalEntityId }`.
- **Opciones:** `timeoutMs` (30 000 por intento), `maxRetries` (3), `scope` y `fetch` (por ejemplo, uno con un agente de proxy).

### Montos y fechas

En JavaScript, `0.1 + 0.2` da `0.30000000000000004`, y un importe así no puede llegar a la contabilidad. Por eso:

- **Montos:** como texto decimal (`"1234.50"`), un entero (`3`), un `bigint`, o el valor de una biblioteca decimal (decimal.js, big.js…), que se escribe como texto solo. Un `number` con decimales se rechaza con `TypeError` antes de enviarse.
- **Fechas:** como texto `"2026-11-30"`. Los filtros de momento (`modificadoDesde`) aceptan también un `Date`.
- **Respuestas:** traen los montos y las fechas como texto, tal como los manda el servicio.

### Maestros

```ts
await client.masters.mapUnits([
  { sistema: "mi-erp", unidad_externa: "casa-central", razon_social_id: "9b2f..." },
]);
await client.counterparties.replicate("mi-erp", "CLI-0042", {
  id_fiscal: "214000000016",
  nombre: "UTE",
  roles: ["proveedor"],
  pais: "UY",
  version_externa: 7,
});
const cuentas = await client.masters.chartOfAccounts();
// Solo si la organización eligió que el ERP mantiene sus centros de costo:
await client.masters.replicateCostCenter("LOC-CENTRO", {
  nombre: "Local Centro",
  padre_codigo: "MVD",
  vigente_desde: "2026-12-01",
});
```

Para `version_externa` se usa un número que crezca con cada cambio del registro en el ERP, por ejemplo el timestamp de `updatedAt` en segundos o la cantidad de versiones de su historial. Una versión igual o menor a la ya aplicada se ignora: reenviar es seguro.

### Documentos

```ts
const result = await client.documents.create({
  tipo: "factura",
  direccion: "venta",
  fiscal: { pais: "UY", tipo_comprobante: "111", serie: "A", numero: "1234", fecha_emision: "2026-11-30" },
  tercero: { sistema: "mi-erp", id_externo: "CLI-0042" },
  moneda: "UYU",
  totales: { neto: "1000.00", impuestos: "220.00", total: "1220.00" },
  lineas: [
    {
      descripcion: "Ventanas de aluminio",
      cantidad: 1,
      precio_unitario: "1000.00",
      importe_neto: "1000.00",
      impuesto_codigo: "IVA_BASICO",
    },
  ],
  impuestos: [{ codigo: "IVA_BASICO", tasa: "22", base: "1000.00", importe: "220.00" }],
  origen: { sistema: "mi-erp", id_externo: String(invoice.id) },
  version_externa: 1,
});
result.created; // true: documento nuevo (202); false: ya estaba (200)
result.documento.estado_contable;
```

- **Idempotencia:** sin `idempotencyKey`, la clave es `documento:<sistema>:<id_externo>:v<version>`. Si el proceso se cae a mitad de camino y el documento se reenvía, el servicio devuelve la misma respuesta y no crea otro.
- **Una versión nueva:** con `version_externa` mayor, reemplaza a la anterior mientras no esté registrada. Si ya está registrada, responde `ConflictError` con código `DOCUMENTO_REGISTRADO`: un cambio de importes va como nota de crédito o débito.
- **Reclasificar:** `client.documents.correct(id, { version_externa: 2, motivo: "...", lineas: [...] })` cambia centro de costo, local o cuenta sugerida.
- **Consultar:** `client.documents.findByExternalId("mi-erp", String(invoice.id))` devuelve el documento, o `null` si no está. `client.documents.list({ estadoContable: "registrado", modificadoDesde })` recorre todas las páginas:

  ```ts
  for await (const documento of client.documents.list({ estadoContable: "registrado" })) {
    // ...
  }
  ```

- **Confirmar:** `client.documents.acknowledge(id, { destino: "mi-erp", referencia_externa: "ASI-77" })` confirma que el ERP aplicó un documento registrado.

### Emitir un CFE

```ts
const result = await client.emissions.create({
  tipo_comprobante: "111",
  fecha_emision: "2026-12-02",
  moneda: "UYU",
  receptor: {
    tipo_documento: "RUT",
    documento: "207361370040",
    nombre: "Cliente S.A.",
    direccion: "Av. Italia 1234", // una empresa (RUT): dirección y ciudad obligatorias
    ciudad: "Montevideo",
    email: "pagos@cliente.com.uy", // opcional: el proveedor le envía el PDF
  },
  lineas: [{ descripcion: "Ventanas", cantidad: 1, precio_unitario: "1000.00", impuesto_codigo: "IVA_BASICO" }],
  origen: { sistema: "mi-erp", id_externo: String(invoice.id) },
});
result.emision.estado; // "solicitada": se emite en segundo plano
(await client.emissions.get(result.emision.id)).estado; // luego "enviada" y "aceptada"
```

- **Quién emite:** el servicio, con el proveedor de facturación de la razón social, que el ERP nunca ve.
- **Sin duplicados:** la clave por defecto es `emision:<sistema>:<id_externo>`, y el mismo origen siempre devuelve la primera emisión.
- **Avisos:** los eventos `cfe.emitido`, `cfe.aceptado`, `cfe.rechazado` y `cfe.fallido` informan cada cambio.
- **Contabilidad:** una emisión aceptada entra sola a la contabilidad como venta. El ERP no necesita mandar esa factura aparte.
- **Centro de costo:** `centro_costo_codigo` en la emisión o en cada línea (por ejemplo, el código de la obra). Cuando la DGI acepta el comprobante, cada línea de la venta queda en ese centro. Gana el de la línea, después el de la emisión y por último el del mapeo de `unidad_externa`. Un código desconocido o inactivo responde `ValidationError`. `DocumentoEntrada` y sus líneas aceptan el mismo campo.

**Notas de crédito y débito:** `referencias` nombra el comprobante que corrigen. Si ese comprobante no lo emitió el servicio, conviene mandar también su `fecha` de emisión: algunos proveedores la exigen y, sin ella, la emisión responde `ValidationError`.

```ts
referencias: [{ tipo_comprobante: "111", serie: "A", numero: "626", fecha: "2026-06-08" }],
```

**e-Remito** (CFE 181), en cada entrega de mercadería. No lleva montos ni entra a la contabilidad:

```ts
await client.emissions.create({
  tipo_comprobante: "181",
  fecha_emision: "2026-12-02",
  tipo_traslado: "venta", // o "interno": entre locales propios, sin receptor
  receptor: {
    tipo_documento: "RUT",
    documento: "207361370040",
    nombre: "Cliente S.A.",
    direccion: "Av. Italia 1234",
    ciudad: "Montevideo",
  },
  lineas: [{ descripcion: "Perfil PGC 90 x 6 m", cantidad: 40, unidad: "un" }],
  origen: { sistema: "mi-erp", id_externo: `REM-${delivery.id}` },
});
```

**PDF** de lo emitido, para mandárselo al cliente o imprimirlo:

```ts
const pdf = await client.emissions.pdf(emisionId); // Uint8Array; { formato: "ticket" } para la impresora de mostrador
```

Mientras el proveedor no lo emitió, responde `ConflictError` con `codigo` `EMISION_NO_EMITIDA`. Si el proveedor no responde, `ServerError` (503); en ese caso hay que reintentar más tarde.

### Leer el resultado y los gastos

Para los tableros del sistema. Necesita el scope `contable.lectura.leer` y responde con asientos registrados, en la moneda funcional de la razón social. Las fechas van como `AAAA-MM-DD`.

```ts
const resultado = await client.reading.result("2026-11-01", "2026-11-30", { compararCon: "periodo_anterior" });
resultado.ventas, resultado.costo_ventas, resultado.gastos, resultado.resultado;
resultado.comparacion; // { base, resultado, variacion_pct } o null
resultado.periodo_cerrado; // false mientras algún mes del rango pueda cambiar

const gastos = await client.reading.expenses("2026-11-01", "2026-11-30", { centroCostoId: localId });
gastos.desvios; // compras del rango fuera del rango habitual del proveedor
gastos.lineas; // [{ rubro, cuenta_codigo, cuenta_nombre, centro_costo_id, importe }]
```

El estado de un mes y lo cobrado y pagado en cada mes, para la tarjeta del tablero:

```ts
const mes = await client.reading.month(2026, 11);
mes.periodo_cerrado, mes.comprobantes.por_registrar, mes.comprobantes.observados;
mes.retenciones; // [{ impuesto, estado: "pendiente" | "declarada" | "pagada", importe }]
mes.iva; // { estado, neto, a_pagar, saldo_a_favor }: pendiente muestra lo que tomaría declararla hoy

const caja = await client.reading.cash("2026-01-01", "2026-12-31"); // como máximo 24 meses
caja.meses; // [{ anio, mes, cobrado, pagado }], los meses sin movimientos en cero
```

`compararCon` acepta `periodo_anterior`, `anio_anterior` o `presupuesto` (este último devuelve `comparacion` en `null` mientras el servicio no guarde presupuestos).

### Partidas abiertas

Lo que los clientes todavía deben y lo que se les debe a los proveedores, según el contable. Necesita el scope `contable.tesoreria.leer`.

```ts
for await (const partida of client.treasury.openItems({ lado: "cobrar", terceroIdExterno: customer.id })) {
  partida.documento_id, partida.saldo, partida.vencimiento;
  partida.documento; // { sistema, id_externo } si el documento vino de este sistema
}
```

- **Filtros:** `lado` (`cobrar` o `pagar`), `terceroIdExterno` (el id del tercero en este sistema, replicado con `counterparties.replicate`) e `idFiscal`. Un `terceroIdExterno` que el servicio no conoce no trae nada.
- **Qué lista:** los cargos con saldo: facturas y notas sin cobrar o pagar del todo, y saldos iniciales. El dinero a cuenta no aparece.
- **Vencido y antigüedad:** se calculan con `vencimiento`.

### Cobros y devoluciones

Los cobros que hizo el ERP entran al contable sin copiarlos a mano. Necesita el scope `contable.tesoreria.escribir` (y `contable.tesoreria.leer` para consultarlos). Antes, mapee cada caja o banco del ERP a una cuenta de tesorería del contable:

```ts
await client.masters.mapTreasury([
  { sistema: "uruframe", cuenta_tesoreria: "caja-planta", razon_social_id: legalEntityId, cuenta_tesoreria_id: treasuryId },
]);

const { resultado, created } = await client.treasury.collect({
  fecha: "2026-11-20",
  tercero: { sistema: "uruframe", id_externo: customerId },
  medio: "transferencia",
  cuenta_tesoreria: "caja-planta",
  moneda: "UYU",
  importe: "1100.00", // lo que entró
  origen: { sistema: "uruframe", id_externo: "CP-1" },
  aplicaciones: [{ documento: { sistema: "uruframe", id_externo: "FV-981" }, importe: "1220.00" }],
  retenciones_aplicadas: [{ impuesto: "IVA", importe: "120.00" }], // lo que retuvo el cliente
});
// created es false si el contable ya lo tenía desde el banco: resultado.resultado === "conciliado"
// resultado.pendientes: aplicaciones a comprobantes que el contable todavía no registró

await client.treasury.refund({ ... }); // devolución a un cliente: notas de crédito, luego su dinero a cuenta
await client.treasury.collection("uruframe", "CP-1"); // cómo está ahora
await client.treasury.cancelCollection("uruframe", "CP-1"); // asiento de reverso
```

- **Clave de idempotencia:** `cobro:<sistema>:<id_externo>` (`pago:` en devoluciones). Enviar el mismo origen otra vez devuelve el primer resultado.
- **El primero que registra:** si el contador ya lo registró desde el extracto (mismo tercero, importe, moneda y cuenta, a ±3 días hábiles), se vincula en vez de duplicarse.
- **Una seña antes de su factura** queda en `pendientes` y se aplica sola cuando la factura se registra.
- **Errores:** `ValidationError` con `CUENTA_TESORERIA_NO_MAPEADA` o `TERCERO_NO_REPLICADO`; `ConflictError` con `COBRO_CONCILIADO` al anular algo que el banco ya concilió.
- Los pagos a proveedores se hacen en el contable: `POST /v1/pagos` solo acepta devoluciones.

### Órdenes de compra y remitos

El servicio cruza la orden, lo recibido y las facturas del proveedor (tres vías). Necesita `contable.maestros.escribir`, y el proveedor replicado antes con `client.counterparties.replicate`. Una versión externa menor o igual a la aplicada se ignora.

```ts
const proveedor = { sistema: "uruframe", id_externo: "PROV-7" };
const orden = await client.purchases.replicateOrder("uruframe", "OC-0587", {
  numero: "OC-0587",
  fecha: "2026-11-02",
  proveedor,
  moneda: "UYU",
  estado: "abierta",
  lineas: [{ numero: 1, descripcion: "Harina 25 kg", cantidad: "10", precio_unitario: "800.00" }],
  version_externa: 3,
});
orden.conciliacion.resultado; // pendiente | parcial | cerrada | diferencia (con su motivo)

const remito = await client.purchases.replicateReceipt("uruframe", "R-1", {
  numero: "R-1",
  fecha: "2026-11-05",
  proveedor,
  orden_compra: { sistema: "uruframe", id_externo: "OC-0587" },
  lineas: [{ linea_oc: 1, cantidad_recibida: "10" }],
  version_externa: 1,
});
remito.remito.orden_compra; // el cruce de su orden, o null si la orden todavía no llegó
```

La factura del proveedor se vincula a la orden si la nombra en `referencias.orden_compra` al enviarla con `client.documents.create`, si una persona la vincula en el servicio, o si es la única orden abierta del proveedor en su moneda cuyo pendiente coincide con su neto. Cada vez que el cruce cambia, llega el evento `orden_compra.conciliada` con `ConciliacionOrdenCompra` en `datos`.

### Abrir la interfaz web del contable

Para una persona que ya inició sesión en el ERP (scope `contable.acceso_web`). El SDK pide una URL de un solo uso, y el ERP la abre enseguida en el navegador de la persona:

```ts
const acceso = await client.webAccess.create({
  correo: usuario.email, // una cuenta activa del contable con acceso a la organización
  destino: documento.enlace ?? undefined, // opcional: una ruta de la interfaz, por ejemplo un `enlace`
});
response.redirect(acceso.url); // desde el backend del ERP: el navegador la abre; dura `acceso.expira_en` segundos
```

- **Embebida:** con `modo: "embebido"` la interfaz va dentro de un iframe de la página del ERP, sin su barra lateral. Con `tema` toma el aspecto del ERP: colores `#rrggbb`, `fuente`, `radio`, `esquema` (`claro` u `oscuro`) y `densidad`. Un administrador del contable tiene que cargar los orígenes del ERP en la credencial; si no, responde `ConflictError` con `EMBEBIDO_NO_HABILITADO`.
- **Cada llamada da un ticket nuevo:** no se guarda ni se reusa.
- **Errores:** sin cuenta con ese correo, `NotFoundError` con `CUENTA_NO_ENCONTRADA`; sin la dirección de la interfaz configurada, `ConflictError` con `SIN_INTERFAZ_WEB`.
- **Permisos:** lo que la persona puede hacer adentro lo deciden sus roles en el contable.

### Informar hechos del ERP

Lo que no tiene endpoint propio (inventario, cajas, socios, sueldos, importaciones, unidades y estado fiscal) va por `client.erpEvents.send`. El `id` del evento es la clave de idempotencia: reenviarlo es seguro.

```ts
const recibido = await client.erpEvents.send({
  id: crypto.randomUUID(), // guárdelo con el hecho: si reintenta, use el mismo
  tipo: "comprobante.estado_fiscal",
  ocurrido: new Date(),
  origen: { sistema: "uruframe", id_externo: "FV-981" }, // el comprobante enviado con ese id
  datos: { estado_fiscal: "aceptado" },
});
recibido.created; // false si ese id ya había llegado con el mismo contenido
```

Un local del ERP se informa igual, con `origen.id_externo` igual a la `unidad_externa` de sus documentos:

```ts
import type { UnidadErp } from "@deepzide/contable";

const datos: UnidadErp = { nombre: "Local Centro", centro_costo_codigo: "CEN" };
await client.erpEvents.send({
  id: crypto.randomUUID(),
  tipo: "unidad.creada", // o unidad.modificada: hacen lo mismo
  ocurrido: new Date(),
  origen: { sistema: "uruframe", id_externo: "local-centro" },
  datos: { ...datos },
});
```

Con `centro_costo_codigo` el local queda mapeado a ese centro activo; sin él, uno nuevo espera a que el contador lo mapee en el servicio, y uno ya mapeado solo toma el nombre.

El cierre de inventario del mes (`InventarioCerrado`, scope `contable.inventario.escribir`) va valorizado por el ERP; otro con el mismo `origen` lo reemplaza:

```ts
import type { InventarioCerrado } from "@deepzide/contable";

const cierre: InventarioCerrado = {
  periodo_desde: "2026-11-01",
  periodo_hasta: "2026-11-30",
  costo_vendido: "125000.00",
  mermas: [{ tipo: "vencimiento", importe: "800.00" }],
  varianza: "-150.00", // positiva si el conteo encontró más que los libros
  stock_valorizado: "410000.00",
};
await client.erpEvents.send({
  id: crypto.randomUUID(),
  tipo: "inventario.cerrado",
  ocurrido: new Date(),
  origen: { sistema: "uruframe", id_externo: "INV-2026-11" },
  datos: { ...cierre },
});
```

Cada paso de una carpeta de importación (`EventoImportacion`, scope `contable.importaciones.escribir`) es un `importacion.anticipo`, `.embarque`, `.despacho`, `.gasto` o `.cierre`, con `carpeta`, `fecha`, `moneda`, `tipo_cambio`, `importe` y `concepto`; el cierre lleva `costo_final`.

Cada tipo exige el scope de su familia (`contable.documentos.escribir` para `comprobante.estado_fiscal`, `contable.maestros.escribir` para `unidad.*`). Hoy el servicio procesa `comprobante.estado_fiscal`, `unidad.creada`, `unidad.modificada`, `inventario.cerrado` e `importacion.*`; los demás tipos rechazan con `ValidationError` y `codigo` `TIPO_NO_SOPORTADO` hasta su fase. El servicio lo procesa en segundo plano: si el comprobante todavía no llegó, el evento queda fallido y la organización lo reintenta desde el servicio.

### Errores

```ts
import { ConflictError, ConnectorError, ValidationError } from "@deepzide/contable";

try {
  await client.documents.create(documento);
} catch (error) {
  if (error instanceof ValidationError) {
    // 422
    console.warn(error.codigo, error.errores); // p. ej. TERCERO_NO_REPLICADO, [{ campo, mensaje }]
  } else if (error instanceof ConflictError) {
    // 409
  } else if (error instanceof ConnectorError) {
    // cualquier otro rechazo, o TransportError sin red
  } else {
    throw error;
  }
}
```

| Error | Cuándo |
|---|---|
| `AuthenticationError` | 401: credencial inválida o revocada |
| `PermissionDeniedError` | 403 |
| `NotFoundError` | 404 |
| `ConflictError` | 409 |
| `ValidationError` | 422 (incluye `errores`) |
| `LockedError` | 423: período cerrado |
| `RateLimitedError` | 429 tras agotar los reintentos (incluye `retryAfter`, en segundos) |
| `ServerError` | 5xx tras agotar los reintentos |
| `TransportError` | Sin conexión tras agotar los reintentos (la causa queda en `cause`) |

Todos heredan de `ConnectorError`, que tiene `status`, `codigo`, `errores`, `detail` y `body`.

### Recibir lo que pasa en el servicio

Hay dos formas, y se pueden combinar.

**1. Consultar eventos.** Es la más simple: no hay que exponer nada a Internet.

```ts
const ultima = await cargarUltimaSecuencia(); // la guarda el ERP (0 la primera vez)
for await (const evento of client.events.iterate(ultima)) {
  await aplicar(evento); // idempotente por evento.id
  await guardarUltimaSecuencia(evento.secuencia);
}
```

**2. Webhooks.** El aviso es inmediato. Hay que exponer una URL HTTPS pública.

```ts
const suscripcion = await client.subscriptions.create("https://erp.example.com/conector/webhooks", [
  "documento.registrado",
  "tercero.creado",
]);
await guardarSecreto(suscripcion.secreto); // se muestra una sola vez
```

En la ruta que recibe el webhook hace falta el **cuerpo crudo**, sin parsear. Con Express:

```ts
import express from "express";
import { verifyWebhook, WebhookVerificationError } from "@deepzide/contable";

app.post("/conector/webhooks", express.raw({ type: "application/json" }), async (req, res) => {
  let evento;
  try {
    evento = await verifyWebhook(secreto, req.headers, req.body); // req.body es un Buffer
  } catch (error) {
    if (error instanceof WebhookVerificationError) return res.sendStatus(400);
    throw error;
  }
  if (await yaProcesado(evento.id)) return res.sendStatus(200);
  await aplicar(evento); // o encolarlo y responder enseguida: el servicio espera 10 s
  res.sendStatus(200);
});
```

Con `fetch` (Next.js, Hono, Bun, Deno): `await verifyWebhook(secreto, request.headers, await request.text())`.

Reglas para el receptor:

- Responder **409** si falta una dependencia (por ejemplo, un tercero que todavía no conoce): el servicio reintenta.
- Ignorar los eventos cuyo `origen.sistema` sea el propio sistema, porque son su propio eco.
- Usar los dos secretos mientras se rota (`verifyWebhook([actual, anterior], ...)`).

## Pruebas del sistema conectado

La opción `fetch` reemplaza el HTTP por una función propia, sin red. `signWebhook` firma un webhook de prueba igual que el servicio.

```ts
import { ConnectorClient } from "@deepzide/contable";

const client = new ConnectorClient({
  baseUrl: "https://x/api/connector",
  clientId: "dzc_x",
  clientSecret: "dzs_x",
  legalEntityId: "...",
  fetch: async (url) =>
    url.endsWith("/oauth/token")
      ? Response.json({ access_token: "t", expires_in: 900 })
      : Response.json({ id: "...", estado_contable: "en_aprobacion" }, { status: 202 }),
});
```

## Desarrollo

```bash
npm ci
npm test            # pruebas, incluida la de compatibilidad con el contrato
npm run lint        # Biome
npm run typecheck
npm run build
```

- `contract/` tiene una copia del contrato del servicio. Si el contrato cambia, `test/contract.test.ts` falla hasta que el SDK lo siga.
- Cómo se publica una versión: [`RELEASING.md`](https://github.com/deepzide/deepzide-contable-node/blob/main/RELEASING.md). Los cambios de cada versión: [`CHANGELOG.md`](https://github.com/deepzide/deepzide-contable-node/blob/main/CHANGELOG.md).

## Licencia y autoría

Apache-2.0 (ver [`LICENSE`](https://github.com/deepzide/deepzide-contable-node/blob/main/LICENSE) y [`NOTICE`](https://github.com/deepzide/deepzide-contable-node/blob/main/NOTICE)).

- **Autor principal:** Roger Díaz Viamonte ([@rogerdv0008](https://github.com/rogerdv0008)).
- **Mantenido por:** [DeepZide](https://github.com/deepzide).
