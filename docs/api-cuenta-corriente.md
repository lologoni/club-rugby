# API de cuenta corriente

Base: `http://localhost:3000/api/cuenta-corriente`. Todas las rutas necesitan `Authorization: Bearer <token>` (ver `docs/api-auth.md`). Los errores tienen la forma `{ "error": "mensaje" }` y, en los 400 de validación, `details` por campo.

| Método | Ruta                       | Rol                        | Pantalla                                   |
| ------ | -------------------------- | -------------------------- | ------------------------------------------ |
| GET    | `/resumen?periodo=AAAA-MM` | TESORERO                   | Dashboard                                  |
| POST   | `/cuotas/generar`          | TESORERO                   | Dashboard › "Generar cuotas del mes"       |
| POST   | `/cuotas/:cuotaId/pagos`   | TESORERO                   | Historial › pago en efectivo/transferencia |
| GET    | `/:socioId`                | TESORERO o el propio socio | Padrón › Historial · Cuenta y Pagos        |
| POST   | `/:socioId/excepciones`    | TESORERO                   | Padrón › Excepción                         |
| PATCH  | `/excepciones/:id/anular`  | TESORERO                   | Historial › anular excepción               |

El estado de cada socio en el listado del Padrón ya viene en `GET /api/socios` (`estadoFinanciero`). Para el pago con Mercado Pago, el webhook usa `registrarPago` (ver `docs/servicios-cuenta-corriente.md`).

## `GET /resumen`

`periodo` es opcional; por defecto, el mes actual.

**200**

```json
{
  "periodo": "2026-11",
  "sociosActivos": 39,
  "alDia": 31,
  "morosos": 5,
  "exceptuados": 3,
  "porcentajeAlDia": 79,
  "cobranza": {
    "pagadas": 14,
    "pendientes": 25,
    "vencidas": 0,
    "recaudado": 210000,
    "porCobrar": 375000,
    "total": 39,
    "porcentajeCobrado": 36
  },
  "recaudacionMensual": [
    { "mes": "2026-06", "monto": 0 },
    { "mes": "2026-07", "monto": 0 },
    { "mes": "2026-08", "monto": 375000 },
    { "mes": "2026-09", "monto": 525000 },
    { "mes": "2026-10", "monto": 570000 },
    { "mes": "2026-11", "monto": 285000 }
  ],
  "sociosPorDivision": [
    { "division": "M15", "socios": 5 },
    { "division": "Plantel Superior", "socios": 21 }
  ]
}
```

- Los contadores de socios (`sociosActivos`, `alDia`, `morosos`, `exceptuados`, `porcentajeAlDia`) son del momento actual, no del período.
- `cobranza` habla de las cuotas **del período**: `pendientes` todavía no vencieron, `vencidas` sí. `recaudado` es lo cobrado de esas cuotas y `porCobrar` lo que falta.
- `recaudacionMensual` suma los pagos aprobados **por la fecha en que se pagaron**, en los 6 meses que terminan en el período. Es el gráfico de barras. Por eso el último mes puede no coincidir con `cobranza.recaudado`: incluye pagos de cuotas atrasadas.

| Código | Cuándo                             |
| ------ | ---------------------------------- |
| 400    | `periodo` no tiene formato AAAA-MM |

## `POST /cuotas/generar`

Genera la cuota del período para todos los socios activos. Si se repite, solo crea la de los socios que todavía no la tenían (por ejemplo, altas nuevas).

```json
{ "periodo": "2026-12", "monto": 15000, "fechaVencimiento": "2027-01-10" }
```

`fechaVencimiento` es opcional; por defecto, el día 10 del mes siguiente.

**201**

```json
{
  "periodo": "2026-12",
  "monto": 15000,
  "fechaVencimiento": "2027-01-10",
  "generadas": 39,
  "yaExistian": 0
}
```

| Código | Cuándo                                                                  |
| ------ | ----------------------------------------------------------------------- |
| 400    | Período, monto o fecha inválidos                                        |
| 409    | "Las cuotas para este período ya han sido creadas" (todos ya la tenían) |

## `GET /:socioId`

Historial del socio. El tesorero puede ver cualquiera; un jugador, solo el suyo (`socioId` = su `usuario.id`).

**200**

```json
{
  "estado": {
    "socioId": 8,
    "estado": "EXCEPTUADO",
    "etiqueta": "Exceptuado",
    "deuda": 15000,
    "cuotasVencidas": 1,
    "excepcionVigente": { "id": 1, "tipo": "BECA", "fechaFin": null }
  },
  "cuotas": [
    {
      "id": 16,
      "periodo": "2026-11",
      "monto": 15000,
      "fechaVencimiento": "2026-12-10",
      "estado": "PENDIENTE",
      "fechaPago": null,
      "pagos": []
    },
    {
      "id": 15,
      "periodo": "2026-10",
      "monto": 15000,
      "fechaVencimiento": "2026-11-10",
      "estado": "VENCIDA",
      "fechaPago": null,
      "pagos": []
    }
  ],
  "excepciones": [
    {
      "id": 1,
      "tipo": "BECA",
      "observacion": "Beca deportiva",
      "anuladaEn": null,
      "fechaInicio": "2026-03-01",
      "fechaFin": null,
      "autorizadaPor": "Carlos Vidal",
      "vigente": true
    }
  ]
}
```

- Las cuotas vienen de la más nueva a la más vieja. `estado` es `PAGADA`, `PENDIENTE` (no venció) o `VENCIDA`.
- Cada pago tiene `id`, `cuotaId`, `monto`, `metodoPago`, `estadoTransaccion` (`APROBADO`, `RECHAZADO`, `PENDIENTE`), `idTransaccionMp` y `fecha`.

| Código | Cuándo                                                                        |
| ------ | ----------------------------------------------------------------------------- |
| 403    | Un jugador pide la cuenta de otro, o el rol no es tesorero ni el propio socio |
| 404    | El socio no existe                                                            |

## `POST /:socioId/excepciones`

Modal "Excepción" del Padrón.

```json
{
  "tipo": "COLABORACION",
  "fechaInicio": "2026-12-01",
  "fechaFin": "2026-12-31",
  "observacion": "Trabajo en buffet"
}
```

- `tipo`: `BECA`, `RETRASO_CONTEMPLADO` o `COLABORACION` (en el select: Beca / Retraso contemplado / Colaboración).
- `fechaInicio` es opcional (por defecto, hoy). `fechaFin` vacía significa sin vencimiento.

**201**: `{ "excepcion": { ...igual que en el historial }, "estado": { ...estado financiero actualizado } }`

| Código | Cuándo                                                           |
| ------ | ---------------------------------------------------------------- |
| 400    | Falta el motivo (`tipo`) o la fecha hasta es anterior a la desde |
| 404    | El socio no existe                                               |

## `PATCH /excepciones/:id/anular`

Deja la excepción sin efecto; sigue apareciendo en el historial con `anuladaEn`.

**200**: `{ "estado": { ...estado financiero actualizado } }`

| Código | Cuándo                         |
| ------ | ------------------------------ |
| 404    | La excepción no existe         |
| 409    | La excepción ya estaba anulada |

## `POST /cuotas/:cuotaId/pagos`

Pago que cobra el tesorero en mano. Los pagos con Mercado Pago no se cargan por acá.

```json
{ "monto": 15000, "metodoPago": "EFECTIVO", "fecha": "2026-12-02" }
```

`metodoPago`: `EFECTIVO` o `TRANSFERENCIA`. `fecha` es opcional (por defecto, ahora).

**201**: misma respuesta que `registrarPago` (`pago`, `cuota`, `duplicado`).

| Código | Cuándo                                  |
| ------ | --------------------------------------- |
| 400    | Monto, método o fecha inválidos         |
| 404    | La cuota no existe                      |
| 409    | La cuota ya estaba pagada               |
| 422    | El monto no coincide con el de la cuota |
