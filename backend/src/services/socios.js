const db = require('../db/knex');

// Un socio es un usuario con fila en `jugadores` (mismo id). La API responde en camelCase.
const COLUMNAS = [
  'u.id',
  'j.nro_socio as nroSocio',
  'u.nombre',
  'u.apellido',
  'u.dni',
  'u.email',
  'u.telefono',
  // to_char evita que pg convierta la fecha a Date y la corra por zona horaria.
  db.raw(`to_char(u.fecha_nacimiento, 'YYYY-MM-DD') as "fechaNacimiento"`),
  'j.division_id as divisionId',
  'd.nombre as division',
  'j.puesto',
  'u.estado',
  'ef.estado as estadoFinanciero',
  db.raw('ef.deuda::float as deuda'),
];

function consultaSocios() {
  return db('usuarios as u')
    .join('jugadores as j', 'j.usuario_id', 'u.id')
    .join('divisiones as d', 'd.id', 'j.division_id')
    .join('v_estado_financiero as ef', 'ef.jugador_id', 'u.id')
    .select(COLUMNAS);
}

// shortcut: sin paginación (el club tiene ~40 socios); agregar limit/offset si pasa de unos cientos.
function listarSocios({ busqueda, divisionId, estado, incluirBajas } = {}) {
  const q = consultaSocios().orderBy(['u.apellido', 'u.nombre']);
  if (!incluirBajas) q.where('u.estado', 'ACTIVO');
  if (divisionId) q.where('j.division_id', divisionId);
  if (estado) q.where('ef.estado', estado);
  if (busqueda) {
    const patron = `%${busqueda.replace(/[\\%_]/g, '\\$&')}%`;
    q.where((w) =>
      w.whereRaw(`u.nombre || ' ' || u.apellido ILIKE ?`, [patron]).orWhereILike('u.dni', patron),
    );
  }
  return q;
}

const obtenerSocio = (id) => consultaSocios().where('u.id', id).first();

module.exports = { listarSocios, obtenerSocio };
