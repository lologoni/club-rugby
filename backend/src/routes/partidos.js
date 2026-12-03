const { Router } = require('express');
const { z } = require('zod');
const db = require('../db/knex');
const { HttpError } = require('../middlewares/errorHandler');
const { validate, opcional } = require('../middlewares/validate');
const { requireAuth, requireRole } = require('../middlewares/auth');
const { CONTADORES, contadoresApi, contadoresDb } = require('../services/metricas');

const router = Router();
const STAFF = ['TESORERO', 'ANALISTA', 'ENTRENADOR'];

const filtrosSchema = z.object({
  divisionId: opcional(z.coerce.number().int().positive()),
  estado: opcional(z.enum(['AGENDADO', 'JUGADO'], 'Estado inválido')),
});

const contador = z
  .number('Debe ser un número')
  .int('Debe ser entero')
  .min(0, 'No puede ser negativo');
const metricasSchema = z.object(
  Object.fromEntries(Object.values(CONTADORES).map((campo) => [campo, contador])),
);

// Hasta 9 dígitos para no pasarse del integer de Postgres.
const entero = (v) => (/^\d{1,9}$/.test(v) ? Number(v) : null);

// Valida que existan el partido y el jugador de la URL; 404 si falta alguno.
async function partidoYJugador(req) {
  const partidoId = entero(req.params.id);
  const jugadorId = entero(req.params.jugadorId);
  const partido = partidoId && (await db('partidos').where({ id: partidoId }).first());
  if (!partido) throw new HttpError(404, 'Partido no encontrado');
  const jugador = jugadorId && (await db('jugadores').where({ usuario_id: jugadorId }).first());
  if (!jugador) throw new HttpError(404, 'Jugador no encontrado');
  return { partido, jugadorId };
}

const respuesta = (partidoId, jugadorId, fila) => ({
  metricas: { partidoId, jugadorId, cargada: Boolean(fila), ...contadoresApi(fila) },
});

router.use(requireAuth);

router.get('/', requireRole(...STAFF), async (req, res) => {
  const filtros = filtrosSchema.safeParse(req.query);
  if (!filtros.success) {
    throw new HttpError(400, 'Filtros inválidos', z.flattenError(filtros.error).fieldErrors);
  }
  const { divisionId, estado } = filtros.data;

  const q = db('partidos as p')
    .join('divisiones as d', 'd.id', 'p.division_id')
    .select(
      'p.id',
      'p.fecha',
      'p.rival',
      'p.condicion',
      'p.lugar',
      'p.estado',
      'p.puntos_propios as puntosPropios',
      'p.puntos_rival as puntosRival',
      'p.division_id as divisionId',
      'd.nombre as division',
    )
    .orderBy('p.fecha', 'desc');
  if (divisionId) q.where('p.division_id', divisionId);
  if (estado) q.where('p.estado', estado);
  res.json({ partidos: await q });
});

router.get('/:id/metricas/:jugadorId', requireRole(...STAFF), async (req, res) => {
  const { partido, jugadorId } = await partidoYJugador(req);
  const fila = await db('metricas_partido')
    .where({ partido_id: partido.id, jugador_id: jugadorId })
    .first();
  res.json(respuesta(partido.id, jugadorId, fila));
});

// Upsert: cargar de nuevo el mismo partido y jugador reemplaza los contadores.
// No se exige que el jugador sea de la división del partido: puede jugar en otra.
router.put(
  '/:id/metricas/:jugadorId',
  requireRole('ANALISTA'),
  validate(metricasSchema),
  async (req, res) => {
    const { partido, jugadorId } = await partidoYJugador(req);
    if (partido.estado !== 'JUGADO') {
      throw new HttpError(409, 'Solo se cargan métricas de partidos jugados');
    }
    const [fila] = await db('metricas_partido')
      .insert({
        partido_id: partido.id,
        jugador_id: jugadorId,
        cargado_por: req.usuario.id,
        ...contadoresDb(req.body),
        updated_at: db.fn.now(),
      })
      .onConflict(['partido_id', 'jugador_id'])
      .merge()
      .returning('*');
    res.json(respuesta(partido.id, jugadorId, fila));
  },
);

module.exports = router;
