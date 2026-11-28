# F4 — ABM de socios

Rama `feature/3.3-abm-socios` (sale de `feature/3.3-auth-jwt`, se mergea después de F3).
Base: `http://localhost:3000/api`. Todas las rutas piden `Authorization: Bearer <token>`; el formato de errores y el manejo de 401/403 es el mismo que en [api-auth.md](../api-auth.md).

## Qué es un socio

Un socio es un usuario con rol `JUGADOR` que además tiene fila en `jugadores` (comparten el id). La API responde en camelCase. Cada socio se devuelve con esta forma:

```json
{
  "id": 12,
  "nroSocio": 7,
  "nombre": "Tomás",
  "apellido": "Rodríguez",
  "dni": "40111222",
  "email": "tomas.rodriguez@club.test",
  "telefono": "351 555-0000",
  "fechaNacimiento": "2005-03-14",
  "divisionId": 3,
  "division": "M19",
  "puesto": "Pilar",
  "estado": "ACTIVO",
  "estadoFinanciero": "MOROSO",
  "deuda": 15000
}
```

- `estado`: `ACTIVO` | `INACTIVO` (baja lógica).
- `estadoFinanciero` sale de la vista `v_estado_financiero`. Etiquetas para la interfaz: `AL_DIA` → "Al día", `MOROSO` → "Moroso", `EXCEPTUADO` → "Exceptuado".
- `deuda` es un número y solo suma cuotas **vencidas** e impagas.
- `fechaNacimiento` es `AAAA-MM-DD` o `null`.

## Endpoints

| Método y ruta            | Roles                          | Para qué                          |
| ------------------------ | ------------------------------ | --------------------------------- |
| `GET /divisiones`        | cualquiera logueado            | Opciones del selector de división |
| `GET /socios`            | TESORERO, ANALISTA, ENTRENADOR | Padrón con filtros                |
| `GET /socios/:id`        | staff, o el propio jugador     | Ficha del socio                   |
| `PATCH /socios/:id`      | TESORERO                       | Editar datos                      |
| `PATCH /socios/:id/baja` | TESORERO                       | Baja lógica                       |
| `POST /auth/register`    | TESORERO                       | Alta (ya existía, ver api-auth)   |

### `GET /divisiones`

**200** `{ "divisiones": [{ "id": 1, "nombre": "M15" }, ...] }` ordenadas por id. En los seeds: 1 M15, 2 M17, 3 M19, 4 Plantel Superior.

### `GET /socios`

Query (todos opcionales):

| Parámetro      | Valores                              | Efecto                                                         |
| -------------- | ------------------------------------ | -------------------------------------------------------------- |
| `busqueda`     | texto, máx. 80                       | Busca en "nombre apellido" y en DNI, sin distinguir mayúsculas |
| `divisionId`   | entero                               | Solo esa división                                              |
| `estado`       | `AL_DIA` \| `MOROSO` \| `EXCEPTUADO` | Filtra por estado financiero                                   |
| `incluirBajas` | `true` \| `false`                    | Por defecto `false`: solo socios `ACTIVO`                      |

**200** `{ "socios": [ ...socio ] }` ordenados por apellido y nombre. Sin paginación.

| Código | Cuándo                    |
| ------ | ------------------------- |
| 400    | Filtro con valor inválido |
| 403    | Rol JUGADOR               |

### `GET /socios/:id`

**200** `{ "socio": { ... } }`

| Código | Cuándo                                                 |
| ------ | ------------------------------------------------------ |
| 403    | Un jugador pidiendo la ficha de otro                   |
| 404    | El id no existe o no es un jugador (ej. un entrenador) |

### `PATCH /socios/:id`

Se mandan solo los campos que cambian; mismas reglas que el alta: `nombre`, `apellido`, `dni` (acepta puntos y espacios, se guarda sin ellos), `email`, `telefono`, `fechaNacimiento`, `divisionId`, `puesto`.

```json
{ "telefono": "351 555-0000", "divisionId": 2 }
```

**200** `{ "socio": { ... } }` con los datos ya actualizados. Cambiar el DNI **no** cambia la contraseña.

| Código | Cuándo                                               |
| ------ | ---------------------------------------------------- |
| 400    | Dato inválido (con `details`) o división inexistente |
| 403    | Rol distinto de TESORERO                             |
| 404    | Socio inexistente                                    |
| 409    | "Ya existe un usuario con ese DNI/correo"            |

### `PATCH /socios/:id/baja`

Sin body. Nunca se borra el registro (RNF-04): pasa a `INACTIVO` con `fecha_baja` = hoy, y su token deja de servir en el próximo request.

**200** `{ "socio": { ..., "estado": "INACTIVO" } }`

| Código | Cuándo                                                                             |
| ------ | ---------------------------------------------------------------------------------- |
| 403    | Rol distinto de TESORERO                                                           |
| 404    | Socio inexistente                                                                  |
| 409    | Ya estaba dado de baja                                                             |
| 409    | Tiene deuda: `"El socio tiene una deuda de $15000"`, `details: { "deuda": 15000 }` |
| 409    | Tiene un préstamo de material `ACTIVO` a su nombre                                 |

### Alta

No hay endpoint nuevo: se usa `POST /auth/register` con `rol: "JUGADOR"` y `divisionId` (ver [api-auth.md](../api-auth.md)). La contraseña inicial es el DNI y el número de socio se asigna solo. El Padrón no tiene botón de alta; se hace desde "Crear Cuenta".

## Implementación

| Archivo                            | Contenido                                                                  |
| ---------------------------------- | -------------------------------------------------------------------------- |
| `backend/src/schemas/usuario.js`   | `email`, `camposPersona` y `errorDuplicado`, compartidos con el alta       |
| `backend/src/routes/auth.js`       | Refactor: el alta usa `schemas/usuario.js` (sin cambio de comportamiento)  |
| `backend/src/services/socios.js`   | Query única (usuarios + jugadores + divisiones + vista) para lista y ficha |
| `backend/src/routes/socios.js`     | Los cinco casos de arriba                                                  |
| `backend/src/routes/divisiones.js` | Listado de divisiones                                                      |
| `backend/tests/socios.test.js`     | 15 tests Supertest (dominio `@test-socios.local`, se limpian solos)        |

Los tests cubren filtros, orden, búsqueda, permisos por rol, edición, 409 por DNI repetido, y los tres 409 de la baja con una cuota vencida y un préstamo activo reales. `npm test` sobre `develop`: 32/32 en verde.

## Límites conocidos

- Sin paginación: alcanza para ~40 socios; agregar `limit`/`offset` si el padrón crece a cientos.
- En `PATCH`, mandar `""` o `null` en `telefono`, `fechaNacimiento` o `puesto` no borra el valor (se toma como "sin cambios").
- La búsqueda matchea "nombre apellido" en ese orden ("Tomás Rod" sí, "Rodríguez Tomás" no).
- La baja bloquea por cualquier deuda vencida, aunque el socio esté `EXCEPTUADO`.
