const db = require('../db/knex');

// Contadores de metricas_partido: columna en la base → campo de la API.
const CONTADORES = {
  minutos_jugados: 'minutosJugados',
  tackles_positivos: 'tacklesPositivos',
  tackles_negativos: 'tacklesNegativos',
  tackles_neutros: 'tacklesNeutros',
  duelos_ganados: 'duelosGanados',
  duelos_perdidos: 'duelosPerdidos',
  duelos_neutros: 'duelosNeutros',
  obtenciones_scrum: 'obtencionesScrum',
  obtenciones_lineout: 'obtencionesLineout',
  obtenciones_ruck: 'obtencionesRuck',
  obtenciones_maul: 'obtencionesMaul',
  obtenciones_kickoff: 'obtencionesKickoff',
};
const COLUMNAS = Object.keys(CONTADORES);

// Sin fila, todos los contadores en 0 (el formulario de carga arranca igual).
const contadoresApi = (fila) =>
  Object.fromEntries(COLUMNAS.map((c) => [CONTADORES[c], fila ? fila[c] : 0]));
const contadoresDb = (body) => Object.fromEntries(COLUMNAS.map((c) => [c, body[CONTADORES[c]]]));

// Los neutros no cuentan. Sin intentos no hay porcentaje: null y el frontend muestra "—".
const efectividad = (a, b) => (a + b === 0 ? null : Math.round((a / (a + b)) * 1000) / 10);

const tackles = (f) => ({
  positivos: f.tackles_positivos,
  negativos: f.tackles_negativos,
  neutros: f.tackles_neutros,
});
const duelos = (f) => ({
  ganados: f.duelos_ganados,
  perdidos: f.duelos_perdidos,
  neutros: f.duelos_neutros,
});

async function resumenJugador(jugadorId) {
  const sumas = COLUMNAS.map((c) => `coalesce(sum(${c}), 0)::int as ${c}`).join(', ');
  const [t] = await db('metricas_partido')
    .where({ jugador_id: jugadorId })
    .select(db.raw(`count(*)::int as partidos, ${sumas}`));

  const partidos = await db('metricas_partido as m')
    .join('partidos as p', 'p.id', 'm.partido_id')
    .where('m.jugador_id', jugadorId)
    .orderBy('p.fecha')
    .select('p.id as partidoId', 'p.fecha', 'p.rival', 'm.*');

  return {
    jugadorId,
    totales: {
      partidosCargados: t.partidos,
      minutos: t.minutos_jugados,
      tackles: {
        ...tackles(t),
        efectividad: efectividad(t.tackles_positivos, t.tackles_negativos),
      },
      duelos: { ...duelos(t), efectividad: efectividad(t.duelos_ganados, t.duelos_perdidos) },
      obtenciones: {
        scrum: t.obtenciones_scrum,
        lineout: t.obtenciones_lineout,
        ruck: t.obtenciones_ruck,
        maul: t.obtenciones_maul,
        kickoff: t.obtenciones_kickoff,
      },
    },
    partidos: partidos.map((p) => ({
      partidoId: p.partidoId,
      fecha: p.fecha,
      rival: p.rival,
      minutos: p.minutos_jugados,
      tackles: tackles(p),
      duelos: duelos(p),
    })),
  };
}

module.exports = { CONTADORES, contadoresApi, contadoresDb, efectividad, resumenJugador };
