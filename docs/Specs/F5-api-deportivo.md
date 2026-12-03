# F5 — API deportiva: partidos, métricas por jugador y reportes

Rama `feature/3.6-api-deportivo` (sale de `develop`).
Base: `http://localhost:3000/api`. Todas las rutas piden `Authorization: Bearer <token>`; el formato de errores y el manejo de 401/403 es el mismo que en [api-auth.md](../api-auth.md). STAFF son TESORERO, ANALISTA y ENTRENADOR, como en [F4](F4-abm-socios.md).

No incluye testeos físicos (L7) ni alta de partidos: los partidos salen del seed y de la migración del Excel.

## Endpoints

| Método y ruta                           | Roles                      | Para qué                                    |
| --------------------------------------- | -------------------------- | ------------------------------------------- |
| `GET /partidos`                         | STAFF                      | Select "PARTIDO FINALIZADO"                 |
| `GET /partidos/:id/metricas/:jugadorId` | STAFF                      | Precargar el formulario de carga            |
| `PUT /partidos/:id/metricas/:jugadorId` | ANALISTA                   | Guardar la carga post-partido               |
| `GET /socios/:id/metricas`              | STAFF, o el propio jugador | Reportes Estadísticos y Mi Rendimiento (L7) |
| `GET /socios?divisionId=` (F4)          | STAFF                      | Select "JUGADOR EVALUADO"                   |

### `GET /partidos`

Query (opcionales): `divisionId` (entero) y `estado` (`AGENDADO` | `JUGADO`). La pantalla de carga pide `estado=JUGADO`.

**200**, ordenados por fecha descendente:

```json
{
  "partidos": [
    {
      "id": 40,
      "fecha": "2026-08-29T15:30:00.000Z",
      "rival": "Hindú",
      "condicion": "LOCAL",
      "lugar": "Cancha 1",
      "estado": "JUGADO",
      "puntosPropios": 24,
      "puntosRival": 17,
      "divisionId": 4,
      "division": "Plantel Superior"
    }
  ]
}
```

La etiqueta del select ("29-ago · Hindú · Plantel Superior") la arma el frontend. **400** si un filtro es inválido.

### Contadores

Los 12 contadores que usan el GET y el PUT por partido, todos enteros ≥ 0:

`minutosJugados`, `tacklesPositivos`, `tacklesNegativos`, `tacklesNeutros`, `duelosGanados`, `duelosPerdidos`, `duelosNeutros`, `obtencionesScrum`, `obtencionesLineout`, `obtencionesRuck`, `obtencionesMaul`, `obtencionesKickoff`.

### `GET /partidos/:id/metricas/:jugadorId`

**200** con la carga guardada, o con todos los contadores en 0 y `cargada: false` si todavía no se cargó (no es 404, así el formulario arranca igual):

```json
{
  "metricas": {
    "partidoId": 40,
    "jugadorId": 12,
    "cargada": true,
    "minutosJugados": 80,
    "tacklesPositivos": 3,
    "...": "los 12 contadores"
  }
}
```

**404** si no existe el partido o el jugador.

### `PUT /partidos/:id/metricas/:jugadorId`

Body: los 12 contadores, todos obligatorios. Guardar de nuevo el mismo partido y jugador reemplaza la carga anterior (no se duplica). Se registra quién cargó.

- **200** con la misma forma que el GET (`cargada: true`).
- **400** si falta un contador o alguno es negativo o no entero (`details` dice cuál).
- **403** si no es ANALISTA.
- **404** si no existe el partido o el jugador.
- **409** si el partido no está `JUGADO`.

No se exige que el jugador sea de la división del partido, porque puede jugar en otra.

### `GET /socios/:id/metricas`

Un jugador solo puede pedir su propio id (**403** si pide otro). **404** si el id no es un jugador.

**200**:

```json
{
  "jugadorId": 12,
  "totales": {
    "partidosCargados": 6,
    "minutos": 412,
    "tackles": { "positivos": 9, "negativos": 2, "neutros": 1, "efectividad": 81.8 },
    "duelos": { "ganados": 8, "perdidos": 6, "neutros": 2, "efectividad": 57.1 },
    "obtenciones": { "scrum": 3, "lineout": 0, "ruck": 7, "maul": 1, "kickoff": 2 }
  },
  "partidos": [
    {
      "partidoId": 40,
      "fecha": "2026-08-29T15:30:00.000Z",
      "rival": "Hindú",
      "minutos": 80,
      "tackles": { "positivos": 3, "negativos": 0, "neutros": 1 },
      "duelos": { "ganados": 2, "perdidos": 1, "neutros": 0 }
    }
  ]
}
```

- `efectividad` = `positivos / (positivos + negativos) * 100` con 1 decimal; los neutros no cuentan. Duelos igual, con ganados y perdidos.
- Si el denominador es 0, `efectividad` es `null`: mostrar "—".
- `partidos` va por fecha ascendente. Sin métricas: `partidosCargados: 0` y `partidos: []`.

## Cómo lo usa cada pantalla

- **Carga Cuantitativa Post-Partido** (F6): `GET /partidos?estado=JUGADO` → select de partido; `GET /socios?divisionId=` → select de jugador; al elegir ambos, `GET /partidos/:id/metricas/:jugadorId` precarga los steppers; Guardar hace el `PUT`.
- **Reportes Estadísticos** (F6): StatCards con `totales.tackles.efectividad`, `totales.duelos.efectividad`, `totales.partidosCargados` y `totales.minutos`. Barras "Rendimiento por partido": un grupo por `partidos[].rival`, series Tackles = `tackles.positivos`, Duelos = `duelos.ganados`, Minutos = `minutos`.
- **Mi Rendimiento** (L7): el jugador pide su propio id (el de `/auth/me`). "9 positivos · 2 negativos" sale de `totales.tackles`; "8 ganados · 6 perdidos" de `totales.duelos`.

## Tests

`backend/tests/deportivo.test.js` (dominio `@test-deportivo.local`, división `TEST-DEPORTIVO`): carga y re-carga sin duplicar, 403 para entrenador y jugador al cargar, 400 por negativos, 409 en partido agendado, 404 por inexistentes, totales y efectividad (incluido `null`), 403 al pedir métricas ajenas, y filtro `estado=JUGADO`.
