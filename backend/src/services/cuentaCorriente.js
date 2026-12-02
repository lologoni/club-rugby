// Cuenta corriente de los socios: cuotas, pagos, excepciones y estado financiero.
// Contrato de obtenerEstadoFinanciero y registrarPago en docs/servicios-cuenta-corriente.md.

const db = require('../db/knex');
const { HttpError } = require('../middlewares/errorHandler');

const ETIQUETAS = { AL_DIA: 'Al día', MOROSO: 'Moroso', EXCEPTUADO: 'Exceptuado' };
const METODOS = ['MERCADO_PAGO', 'EFECTIVO', 'TRANSFERENCIA'];
const ESTADOS_TRANSACCION = ['APROBADO', 'RECHAZADO', 'PENDIENTE'];

// to_char evita que pg convierta las fechas a Date y las corra por zona horaria.
const fecha = (columna, alias) => db.raw(`to_char(${columna}, 'YYYY-MM-DD') as "${alias}"`);

/**
 * Estado financiero de un socio para la interfaz y las citaciones.
 *
 * @param {number} socioId  id del jugador (es el mismo que su id de usuario)
 * @returns {Promise<{
 *   socioId: number,
 *   estado: 'AL_DIA' | 'MOROSO' | 'EXCEPTUADO',
 *   etiqueta: 'Al día' | 'Moroso' | 'Exceptuado',
 *   deuda: number,
 *   cuotasVencidas: number,
 *   excepcionVigente: null | {
 *     id: number,
 *     tipo: 'BECA' | 'RETRASO_CONTEMPLADO' | 'COLABORACION',
 *     fechaFin: string | null,
 *   },
 * }>}
 * @throws {HttpError} 404 si el socio no existe
 */
async function obtenerEstadoFinanciero(socioId) {
  const id = Number(socioId);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'Socio no encontrado');

  const fila = await db('v_estado_financiero')
    .select(
      'estado',
      'deuda',
      'cuotas_vencidas',
      'excepcion_id',
      'excepcion_tipo',
      fecha('excepcion_fecha_fin', 'excepcionFechaFin'),
    )
    .where({ jugador_id: id })
    .first();
  if (!fila) throw new HttpError(404, 'Socio no encontrado');

  return {
    socioId: id,
    estado: fila.estado,
    etiqueta: ETIQUETAS[fila.estado],
    deuda: Number(fila.deuda),
    cuotasVencidas: fila.cuotas_vencidas,
    excepcionVigente: fila.excepcion_id
      ? { id: fila.excepcion_id, tipo: fila.excepcion_tipo, fechaFin: fila.excepcionFechaFin }
      : null,
  };
}

function aPago(p) {
  return {
    id: p.id,
    cuotaId: p.cuota_id,
    monto: Number(p.monto),
    metodoPago: p.metodo_pago,
    estadoTransaccion: p.estado_transaccion,
    idTransaccionMp: p.id_transaccion_mp,
    fecha: new Date(p.fecha).toISOString(),
  };
}

/**
 * Registra un pago sobre una cuota, en una transacción.
 * Si es APROBADO marca la cuota como PAGADA.
 *
 * Idempotente por (idTransaccionMp, cuotaId):
 *  - misma notificación repetida: no cambia nada y devuelve duplicado = true;
 *  - un pago de Mercado Pago que pasa de PENDIENTE a APROBADO o RECHAZADO se actualiza
 *    sobre la misma fila (Mercado Pago avisa cada cambio con el mismo id de pago);
 *  - un pago ya APROBADO no se modifica más.
 *
 * @param {number} cuotaId
 * @param {{
 *   monto: number,
 *   metodoPago: 'MERCADO_PAGO' | 'EFECTIVO' | 'TRANSFERENCIA',
 *   estadoTransaccion: 'APROBADO' | 'RECHAZADO' | 'PENDIENTE',
 *   idTransaccionMp?: string,
 *   fecha?: string | Date,
 *   registradoPor?: number,
 * }} datosPago  idTransaccionMp es obligatorio si metodoPago es MERCADO_PAGO;
 *               registradoPor es el id del tesorero en los pagos manuales.
 * @returns {Promise<{
 *   pago: {
 *     id: number,
 *     cuotaId: number,
 *     monto: number,
 *     metodoPago: string,
 *     estadoTransaccion: string,
 *     idTransaccionMp: string | null,
 *     fecha: string,
 *   },
 *   cuota: { id: number, estado: 'PENDIENTE' | 'PAGADA' },
 *   duplicado: boolean,
 * }>}
 * @throws {HttpError} 400 datos inválidos · 404 cuota inexistente ·
 *                     409 la cuota ya tiene otro pago aprobado · 422 el monto no coincide
 */
async function registrarPago(cuotaId, datosPago = {}) {
  const id = Number(cuotaId);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'Cuota no encontrada');

  const { monto, metodoPago, estadoTransaccion, fecha: fechaPago, registradoPor } = datosPago;
  const idTransaccionMp = datosPago.idTransaccionMp ? String(datosPago.idTransaccionMp) : null;
  if (!(Number(monto) > 0)) throw new HttpError(400, 'El monto debe ser mayor a 0');
  if (!METODOS.includes(metodoPago)) throw new HttpError(400, 'Método de pago inválido');
  if (!ESTADOS_TRANSACCION.includes(estadoTransaccion)) {
    throw new HttpError(400, 'Estado de transacción inválido');
  }
  if (metodoPago === 'MERCADO_PAGO' && !idTransaccionMp) {
    throw new HttpError(400, 'Falta idTransaccionMp');
  }
  const cuando = fechaPago ? new Date(fechaPago) : new Date();
  if (Number.isNaN(cuando.getTime())) throw new HttpError(400, 'Fecha de pago inválida');

  return db.transaction(async (trx) => {
    // El bloqueo de la cuota ordena las notificaciones que llegan al mismo tiempo.
    const cuota = await trx('cuotas').where({ id }).forUpdate().first();
    if (!cuota) throw new HttpError(404, 'Cuota no encontrada');

    const aprobado = estadoTransaccion === 'APROBADO';
    if (aprobado && Number(monto) !== Number(cuota.monto)) {
      throw new HttpError(422, `El monto no coincide con el de la cuota ($${Number(cuota.monto)})`);
    }

    let pago = idTransaccionMp
      ? await trx('pagos').where({ cuota_id: id, id_transaccion_mp: idTransaccionMp }).first()
      : null;

    if (
      pago &&
      (pago.estado_transaccion === estadoTransaccion || pago.estado_transaccion === 'APROBADO')
    ) {
      return { pago: aPago(pago), cuota: { id, estado: cuota.estado }, duplicado: true };
    }
    if (aprobado && cuota.estado === 'PAGADA') {
      throw new HttpError(409, 'La cuota ya tiene un pago aprobado');
    }

    if (pago) {
      [pago] = await trx('pagos')
        .where({ id: pago.id })
        .update({ estado_transaccion: estadoTransaccion, fecha: cuando })
        .returning('*');
    } else {
      [pago] = await trx('pagos')
        .insert({
          cuota_id: id,
          fecha: cuando,
          monto: Number(monto),
          metodo_pago: metodoPago,
          estado_transaccion: estadoTransaccion,
          id_transaccion_mp: idTransaccionMp,
          registrado_por: registradoPor ?? null,
        })
        .returning('*');
    }

    let estadoCuota = cuota.estado;
    if (aprobado) {
      await trx('cuotas').where({ id }).update({ estado: 'PAGADA', fecha_pago: cuando });
      estadoCuota = 'PAGADA';
    }
    return { pago: aPago(pago), cuota: { id, estado: estadoCuota }, duplicado: false };
  });
}

// La cuota del período YYYY-MM vence, si no se indica otra fecha, el día 10 del mes siguiente.
function vencimientoPorDefecto(periodo) {
  const [anio, mes] = periodo.split('-').map(Number);
  return mes === 12 ? `${anio + 1}-01-10` : `${anio}-${String(mes + 1).padStart(2, '0')}-10`;
}

/**
 * Genera la cuota del período para todos los socios activos (CU "Generar cuotas mensuales").
 * Si se corre de nuevo para el mismo período, solo crea las de los socios que no la tenían.
 *
 * @throws {HttpError} 409 si todos los socios activos ya tenían la cuota del período
 */
async function generarCuotas({ periodo, monto, fechaVencimiento }) {
  const vencimiento = fechaVencimiento || vencimientoPorDefecto(periodo);

  return db.transaction(async (trx) => {
    const { rows } = await trx.raw(
      `INSERT INTO cuotas (jugador_id, periodo, monto, fecha_vencimiento)
       SELECT j.usuario_id, ?, ?, ?
       FROM jugadores j
       JOIN usuarios u ON u.id = j.usuario_id
       WHERE u.estado = 'ACTIVO'
       ON CONFLICT (jugador_id, periodo) DO NOTHING
       RETURNING id`,
      [periodo, monto, vencimiento],
    );
    const [{ activos }] = await trx('jugadores as j')
      .join('usuarios as u', 'u.id', 'j.usuario_id')
      .where('u.estado', 'ACTIVO')
      .count({ activos: '*' });

    if (rows.length === 0 && Number(activos) > 0) {
      throw new HttpError(409, 'Las cuotas para este período ya han sido creadas');
    }
    return {
      periodo,
      monto: Number(monto),
      fechaVencimiento: vencimiento,
      generadas: rows.length,
      yaExistian: Number(activos) - rows.length,
    };
  });
}

/** Cuotas con sus pagos y excepciones de un socio, más su estado (pantalla Historial). */
async function obtenerCuentaCorriente(socioId) {
  const estado = await obtenerEstadoFinanciero(socioId);
  const id = estado.socioId;

  const cuotas = await db('cuotas')
    .select(
      'id',
      'periodo',
      'monto',
      'estado',
      'fecha_pago',
      fecha('fecha_vencimiento', 'fechaVencimiento'),
      db.raw(`(estado = 'PENDIENTE' AND fecha_vencimiento < CURRENT_DATE) as vencida`),
    )
    .where({ jugador_id: id })
    .orderBy('periodo', 'desc');

  const pagos = await db('pagos')
    .whereIn(
      'cuota_id',
      cuotas.map((c) => c.id),
    )
    .orderBy('fecha');

  const excepciones = await db('excepciones as e')
    .leftJoin('usuarios as t', 't.id', 'e.autorizada_por')
    .select(
      'e.id',
      'e.tipo',
      'e.observacion',
      'e.anulada_en as anuladaEn',
      fecha('e.fecha_inicio', 'fechaInicio'),
      fecha('e.fecha_fin', 'fechaFin'),
      db.raw(`nullif(concat_ws(' ', t.nombre, t.apellido), '') as "autorizadaPor"`),
      db.raw(`(e.anulada_en IS NULL AND e.fecha_inicio <= CURRENT_DATE
               AND (e.fecha_fin IS NULL OR e.fecha_fin >= CURRENT_DATE)) as vigente`),
    )
    .where('e.jugador_id', id)
    .orderBy('e.fecha_inicio', 'desc');

  return {
    estado,
    cuotas: cuotas.map((c) => ({
      id: c.id,
      periodo: c.periodo,
      monto: Number(c.monto),
      fechaVencimiento: c.fechaVencimiento,
      // PAGADA, PENDIENTE (todavía no venció) o VENCIDA, para la columna Estado del Historial.
      estado: c.vencida ? 'VENCIDA' : c.estado,
      fechaPago: c.fecha_pago ? new Date(c.fecha_pago).toISOString() : null,
      pagos: pagos.filter((p) => p.cuota_id === c.id).map(aPago),
    })),
    excepciones,
  };
}

/** Excepción de deuda cargada por el tesorero (RF-04). */
async function registrarExcepcion(
  socioId,
  { tipo, fechaInicio, fechaFin, observacion },
  tesoreroId,
) {
  await obtenerEstadoFinanciero(socioId);
  const [excepcion] = await db('excepciones')
    .insert({
      jugador_id: Number(socioId),
      tipo,
      fecha_inicio: fechaInicio || db.raw('CURRENT_DATE'),
      fecha_fin: fechaFin ?? null,
      observacion: observacion ?? null,
      autorizada_por: tesoreroId,
    })
    .returning('id')
    .catch((err) => {
      // Check excepciones_fechas: fecha hasta anterior a la de inicio (hoy si no se indicó).
      if (err.code === '23514') {
        throw new HttpError(400, 'La fecha hasta no puede ser anterior a la fecha desde');
      }
      throw err;
    });
  const cuenta = await obtenerCuentaCorriente(socioId);
  return {
    excepcion: cuenta.excepciones.find((e) => e.id === excepcion.id),
    estado: cuenta.estado,
  };
}

/** Deja sin efecto una excepción (baja lógica: queda en el historial). */
async function anularExcepcion(excepcionId) {
  const [excepcion] = await db('excepciones')
    .where({ id: excepcionId })
    .whereNull('anulada_en')
    .update({ anulada_en: db.fn.now() })
    .returning('jugador_id');
  if (!excepcion) {
    const existe = await db('excepciones').where({ id: excepcionId }).first();
    throw existe
      ? new HttpError(409, 'La excepción ya estaba anulada')
      : new HttpError(404, 'Excepción no encontrada');
  }
  return { estado: await obtenerEstadoFinanciero(excepcion.jugador_id) };
}

/** Datos del Dashboard del tesorero para un período (por defecto, el mes actual). */
async function resumenFinanciero(periodoPedido) {
  const periodo =
    periodoPedido || (await db.raw(`SELECT to_char(CURRENT_DATE, 'YYYY-MM') AS p`)).rows[0].p;

  const estados = await db('v_estado_financiero as ef')
    .join('usuarios as u', 'u.id', 'ef.jugador_id')
    .where('u.estado', 'ACTIVO')
    .select('ef.estado')
    .count({ cantidad: '*' })
    .groupBy('ef.estado');
  const porEstado = Object.fromEntries(estados.map((e) => [e.estado, Number(e.cantidad)]));
  const sociosActivos = estados.reduce((total, e) => total + Number(e.cantidad), 0);

  const [cobranza] = await db('cuotas')
    .where({ periodo })
    .select(
      db.raw(`count(*) filter (where estado = 'PAGADA')::int as pagadas`),
      db.raw(
        `count(*) filter (where estado = 'PENDIENTE' and fecha_vencimiento >= CURRENT_DATE)::int as pendientes`,
      ),
      db.raw(
        `count(*) filter (where estado = 'PENDIENTE' and fecha_vencimiento < CURRENT_DATE)::int as vencidas`,
      ),
      db.raw(`coalesce(sum(monto) filter (where estado = 'PAGADA'), 0)::float as recaudado`),
      db.raw(`coalesce(sum(monto) filter (where estado = 'PENDIENTE'), 0)::float as "porCobrar"`),
    );

  // Lo cobrado por mes según la fecha del pago, últimos 6 meses.
  const { rows: recaudacionMensual } = await db.raw(
    `SELECT to_char(m.mes, 'YYYY-MM') AS mes, coalesce(sum(p.monto), 0)::float AS monto
     FROM generate_series(
            date_trunc('month', to_date(?, 'YYYY-MM')) - interval '5 months',
            date_trunc('month', to_date(?, 'YYYY-MM')),
            interval '1 month') AS m(mes)
     LEFT JOIN pagos p
       ON p.estado_transaccion = 'APROBADO'
      AND date_trunc('month', p.fecha) = m.mes
     GROUP BY m.mes
     ORDER BY m.mes`,
    [periodo, periodo],
  );

  const sociosPorDivision = await db('jugadores as j')
    .join('usuarios as u', 'u.id', 'j.usuario_id')
    .join('divisiones as d', 'd.id', 'j.division_id')
    .where('u.estado', 'ACTIVO')
    .select('d.nombre as division')
    .count({ socios: '*' })
    .groupBy('d.id', 'd.nombre')
    .orderBy('d.id')
    .then((filas) => filas.map((f) => ({ division: f.division, socios: Number(f.socios) })));

  const totalCuotas = cobranza.pagadas + cobranza.pendientes + cobranza.vencidas;
  return {
    periodo,
    sociosActivos,
    alDia: porEstado.AL_DIA || 0,
    morosos: porEstado.MOROSO || 0,
    exceptuados: porEstado.EXCEPTUADO || 0,
    porcentajeAlDia: sociosActivos
      ? Math.round(((porEstado.AL_DIA || 0) * 100) / sociosActivos)
      : 0,
    cobranza: {
      ...cobranza,
      total: totalCuotas,
      porcentajeCobrado: totalCuotas ? Math.round((cobranza.pagadas * 100) / totalCuotas) : 0,
    },
    recaudacionMensual,
    sociosPorDivision,
  };
}

module.exports = {
  obtenerEstadoFinanciero,
  registrarPago,
  generarCuotas,
  obtenerCuentaCorriente,
  registrarExcepcion,
  anularExcepcion,
  resumenFinanciero,
  vencimientoPorDefecto,
};
