# Migración de las planillas Excel

Script que pasa a la base las planillas que hoy lleva el club: el padrón del tesorero (con la columna Observaciones) y las estadísticas de partidos del analista. Está en `scripts/migracion-excel/` y se corre desde `backend/`.

## Cómo correrla

```bash
cd backend
npm install
npm run migrate

# 1. Simulacro: hace todo y lo deshace al final. Sirve para revisar el reporte.
npm run migrar-excel -- --padron ruta/padron.xlsx --estadisticas ruta/estadisticas.xlsx --simulacro

# 2. Migración real (los mismos archivos, sin --simulacro)
npm run migrar-excel -- --padron ruta/padron.xlsx --estadisticas ruta/estadisticas.xlsx
```

- Se puede pasar solo `--padron` o solo `--estadisticas`. Si van los dos, el padrón se carga primero, así las estadísticas encuentran a los jugadores nuevos.
- Las rutas son relativas a la carpeta desde donde se corre el comando.
- Al terminar muestra un resumen y guarda el detalle fila por fila en `scripts/migracion-excel/reportes/reporte-<fecha>.csv` (separado por `;`, abre directo en Excel). Esa carpeta no se sube al repositorio porque tiene datos personales.
- Se puede correr más de una vez: lo que ya está en la base se informa como `OMITIDA` y no se modifica.

Mientras no tengamos las planillas reales hay dos de ejemplo en `scripts/migracion-excel/ejemplos/`, con los errores típicos de la carga a mano. Se regeneran con `npm run migrar-excel:ejemplos`.

## Formato esperado

El script busca la fila de encabezados en las primeras 10 filas de cada hoja (puede haber un título arriba), acepta las columnas en cualquier orden y no distingue mayúsculas ni tildes. Las hojas sin los encabezados obligatorios se ignoran.

**Padrón** (obligatorias: DNI y División)

| Columna           | También acepta             | Notas                                                                      |
| ----------------- | -------------------------- | -------------------------------------------------------------------------- |
| Apellido y Nombre | Jugador, Nombre completo   | Formato `Apellido, Nombre`. También sirven dos columnas, Apellido y Nombre |
| DNI               | Documento, DNI / Pasaporte | Con o sin puntos                                                           |
| Fecha Nac.        | Fecha de nacimiento        | Celda de fecha, `dd/mm/aaaa`, `d-m-aa` o `aaaa-mm-dd`                      |
| Teléfono          | Celular, Contacto          |                                                                            |
| Mail              | Email, Correo              |                                                                            |
| Categoría         | División, Plantel          | `Primera`, `PS`, `Plantel Superior`, `M19`, `M-17`, `Sub 15`...            |
| Puesto            | Posición                   | Nombre o número de camiseta (`2da linea`, `9`, `full back`...)             |
| N° Socio          | Nro socio                  | Opcional                                                                   |
| Observaciones     | Obs, Notas                 | Ver abajo                                                                  |

**Estadísticas** (obligatorias: Fecha, Rival y Jugador). Una fila por jugador y partido:

`Fecha · Rival · L/V · Categoría · Jugador (o DNI) · Minutos · Tackles positivos · Tackles negativos · Tackles neutros · Duelos ganados · Duelos perdidos · Duelos neutros · Scrum · Lineout · Ruck · Maul · Kick-off`

- El jugador se busca por DNI si está la columna; si no, por nombre (`Apellido, Nombre` o `Nombre Apellido`, sin importar tildes). Si hay dos con el mismo nombre, se desempata por división; si sigue habiendo dos, la fila se rechaza y hay que agregar el DNI.
- Si el partido (misma división, día y rival) ya existe, las métricas se cargan ahí; si no, se crea como `JUGADO`.
- Los contadores vacíos cuentan como 0.

## Qué limpia y qué hace con cada problema

| Caso                                                                                                    | Resultado                                                                                |
| ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Sin DNI, DNI inválido o repetido en la planilla                                                         | Fila **rechazada**                                                                       |
| Nombre sin coma (no se sabe cuál es el apellido)                                                        | Fila **rechazada**                                                                       |
| División desconocida o vacía                                                                            | Fila **rechazada**                                                                       |
| DNI que ya está en la base                                                                              | **Omitida** (no se pisa nada)                                                            |
| Fecha de nacimiento inválida (ej. 31/02)                                                                | Se importa sin fecha, con advertencia                                                    |
| Correo vacío, inválido o usado por otra persona                                                         | Se importa con `<dni>@sin-correo.club`, con advertencia, para que el tesorero lo corrija |
| N° de socio vacío o repetido                                                                            | Se asigna el siguiente libre, con advertencia                                            |
| Puesto desconocido                                                                                      | Se importa sin puesto, con advertencia                                                   |
| Mismo nombre que otra persona con distinto DNI                                                          | Se importa, con advertencia para revisar si es un duplicado                              |
| Estadísticas: jugador inexistente o ambiguo, contador negativo o con decimales, L/V inválido, sin fecha | Fila **rechazada**                                                                       |
| Estadísticas: jugador repetido en el mismo partido                                                      | Fila **rechazada**                                                                       |

Cada fila del padrón se guarda por separado: si una falla, las demás se importan igual.

## Observaciones → excepciones

La columna Observaciones era texto libre. El script la interpreta con estas reglas, en este orden:

| Si el texto dice...                                             | Se carga                                          |
| --------------------------------------------------------------- | ------------------------------------------------- |
| baja, dejó, no juega más, se fue                                | El jugador como dado de baja (`INACTIVO`)         |
| beca, becado/a                                                  | Excepción `BECA`, sin vencimiento                 |
| buffet, cancha, colabora, ayuda, trabaja                        | Excepción `COLABORACION`                          |
| retraso, atrasado, paga, avisó, demora, después, próxima semana | Excepción `RETRASO_CONTEMPLADO`                   |
| Cualquier otra cosa                                             | Nada; queda una advertencia para revisarla a mano |

- Si dice `hasta dd/mm` o `hasta dd/mm/aaaa`, esa es la fecha de fin. Sin año, se toma el próximo dd/mm a partir de hoy.
- Sin fecha, las colaboraciones y los retrasos vencen a los 30 días de la migración.
- El texto original queda en la observación de la excepción (`Importado del Excel: ...`), así el tesorero ve de dónde salió.

## Antes de correrla en producción

1. Pedir las planillas reales y correr primero el **simulacro**.
2. Revisar con el tesorero las filas `RECHAZADA` y las advertencias del reporte, corregir la planilla y repetir hasta que el reporte esté limpio.
3. Correr la migración real una sola vez sobre la base de producción.
