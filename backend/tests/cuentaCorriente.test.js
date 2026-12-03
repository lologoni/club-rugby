const request = require('supertest');
const app = require('../src/app');
const db = require('../src/db/knex');
const { firmarToken } = require('../src/middlewares/auth');
const cc = require('../src/services/cuentaCorriente');

// Todo lo que crea este archivo usa este dominio y esta división para poder limpiarlo.
// La generación masiva usa períodos de 2099 para no chocar con las cuotas de los seeds.
const DOMINIO = '@test-cc.local';
const DIVISION = 'TEST-CC';

async function limpiar() {
  const usuarios = db('usuarios').select('id').whereLike('email', `%${DOMINIO}`);
  const cuotas = db('cuotas')
    .select('id')
    .whereIn('jugador_id', usuarios)
    .orWhereLike('periodo', '2099-%');
  await db('pagos').whereIn('cuota_id', cuotas).del();
  await db('cuotas').whereIn('jugador_id', usuarios).orWhereLike('periodo', '2099-%').del();
  await db('excepciones').whereIn('jugador_id', usuarios).del();
  await db('jugadores').whereIn('usuario_id', usuarios).del();
  await db('usuarios').whereLike('email', `%${DOMINIO}`).del();
  await db('divisiones').where({ nombre: DIVISION }).del();
}

let divisionId;
let dni = 0;

async function crearUsuario(rol, datos = {}) {
  dni++;
  const [u] = await db('usuarios')
    .insert({
      nombre: 'Prueba',
      apellido: `${rol} ${dni}`,
      dni: `CC${String(dni).padStart(7, '0')}`,
      email: `${rol.toLowerCase()}${dni}${DOMINIO}`,
      rol,
      ...datos,
    })
    .returning('*');
  if (rol === 'JUGADOR') {
    await db('jugadores').insert({ usuario_id: u.id, division_id: divisionId, puesto: 'Pilar' });
  }
  return u;
}

// Cuotas con vencimiento relativo a hoy: dias < 0 ya venció.
async function crearCuota(jugadorId, periodo, dias, datos = {}) {
  const [c] = await db('cuotas')
    .insert({
      jugador_id: jugadorId,
      periodo,
      monto: 15000,
      fecha_vencimiento: db.raw(`CURRENT_DATE + ?::int`, [dias]),
      ...datos,
    })
    .returning('*');
  return c;
}

const auth = (usuario) => ({ Authorization: `Bearer ${firmarToken(usuario)}` });
const pagoMp = (id, estado = 'APROBADO', monto = 15000) => ({
  monto,
  metodoPago: 'MERCADO_PAGO',
  estadoTransaccion: estado,
  idTransaccionMp: id,
});

let tesorero;
let entrenador;

beforeAll(async () => {
  await limpiar();
  [{ id: divisionId }] = await db('divisiones').insert({ nombre: DIVISION }).returning('id');
  tesorero = await crearUsuario('TESORERO');
  entrenador = await crearUsuario('ENTRENADOR');
});

afterAll(async () => {
  await limpiar();
  await db.destroy();
});

describe('obtenerEstadoFinanciero', () => {
  test('sin cuotas vencidas impagas: AL_DIA aunque tenga una pendiente que no venció', async () => {
    const j = await crearUsuario('JUGADOR');
    await crearCuota(j.id, '2026-01', -40, { estado: 'PAGADA' });
    await crearCuota(j.id, '2026-02', 5);

    expect(await cc.obtenerEstadoFinanciero(j.id)).toEqual({
      socioId: j.id,
      estado: 'AL_DIA',
      etiqueta: 'Al día',
      deuda: 0,
      cuotasVencidas: 0,
      excepcionVigente: null,
    });
  });

  test('cuotas vencidas impagas sin excepción: MOROSO con la deuda sumada', async () => {
    const j = await crearUsuario('JUGADOR');
    await crearCuota(j.id, '2026-01', -40);
    await crearCuota(j.id, '2026-02', -10);
    await crearCuota(j.id, '2026-03', 20);

    const estado = await cc.obtenerEstadoFinanciero(j.id);
    expect(estado).toMatchObject({ estado: 'MOROSO', etiqueta: 'Moroso', deuda: 30000 });
    expect(estado.cuotasVencidas).toBe(2);
  });

  test('la cuota que vence hoy todavía no cuenta como vencida', async () => {
    const j = await crearUsuario('JUGADOR');
    await crearCuota(j.id, '2026-01', 0);
    expect((await cc.obtenerEstadoFinanciero(j.id)).estado).toBe('AL_DIA');
  });

  test('deudor con excepción vigente: EXCEPTUADO; vencida o anulada no cuenta', async () => {
    const vigente = await crearUsuario('JUGADOR');
    const vencida = await crearUsuario('JUGADOR');
    const anulada = await crearUsuario('JUGADOR');
    for (const j of [vigente, vencida, anulada]) await crearCuota(j.id, '2026-01', -10);

    const [{ id: excepcionId }] = await db('excepciones')
      .insert({ jugador_id: vigente.id, tipo: 'BECA' })
      .returning('id');
    await db('excepciones').insert([
      {
        jugador_id: vencida.id,
        tipo: 'RETRASO_CONTEMPLADO',
        fecha_inicio: db.raw('CURRENT_DATE - 30'),
        fecha_fin: db.raw('CURRENT_DATE - 1'),
      },
      { jugador_id: anulada.id, tipo: 'COLABORACION', anulada_en: db.fn.now() },
    ]);

    expect(await cc.obtenerEstadoFinanciero(vigente.id)).toMatchObject({
      estado: 'EXCEPTUADO',
      etiqueta: 'Exceptuado',
      deuda: 15000,
      excepcionVigente: { id: excepcionId, tipo: 'BECA', fechaFin: null },
    });
    expect((await cc.obtenerEstadoFinanciero(vencida.id)).estado).toBe('MOROSO');
    expect((await cc.obtenerEstadoFinanciero(anulada.id)).estado).toBe('MOROSO');
  });

  test('socio inexistente o id inválido: 404', async () => {
    await expect(cc.obtenerEstadoFinanciero(999999)).rejects.toMatchObject({ status: 404 });
    await expect(cc.obtenerEstadoFinanciero('abc')).rejects.toMatchObject({ status: 404 });
    await expect(cc.obtenerEstadoFinanciero(tesorero.id)).rejects.toMatchObject({ status: 404 });
  });
});

describe('registrarPago', () => {
  test('aprobado: marca la cuota PAGADA y el socio pasa a AL_DIA sin intervención (RF-03)', async () => {
    const j = await crearUsuario('JUGADOR');
    const cuota = await crearCuota(j.id, '2026-01', -10);
    expect((await cc.obtenerEstadoFinanciero(j.id)).estado).toBe('MOROSO');

    const res = await cc.registrarPago(cuota.id, pagoMp('mp-1'));
    expect(res).toMatchObject({
      pago: {
        cuotaId: cuota.id,
        monto: 15000,
        metodoPago: 'MERCADO_PAGO',
        estadoTransaccion: 'APROBADO',
        idTransaccionMp: 'mp-1',
      },
      cuota: { id: cuota.id, estado: 'PAGADA' },
      duplicado: false,
    });
    const guardada = await db('cuotas').where({ id: cuota.id }).first();
    expect(guardada.estado).toBe('PAGADA');
    expect(guardada.fecha_pago).not.toBeNull();
    expect((await cc.obtenerEstadoFinanciero(j.id)).estado).toBe('AL_DIA');
  });

  test('la misma notificación dos veces no duplica el pago', async () => {
    const j = await crearUsuario('JUGADOR');
    const cuota = await crearCuota(j.id, '2026-01', -10);

    const primero = await cc.registrarPago(cuota.id, pagoMp('mp-2'));
    const segundo = await cc.registrarPago(cuota.id, pagoMp('mp-2'));

    expect(segundo.duplicado).toBe(true);
    expect(segundo.pago.id).toBe(primero.pago.id);
    expect(segundo.cuota.estado).toBe('PAGADA');
    expect(await db('pagos').where({ cuota_id: cuota.id }).count({ n: '*' })).toEqual([{ n: '1' }]);
  });

  test('PENDIENTE y después APROBADO con el mismo id: actualiza la misma fila', async () => {
    const j = await crearUsuario('JUGADOR');
    const cuota = await crearCuota(j.id, '2026-01', -10);

    const pendiente = await cc.registrarPago(cuota.id, pagoMp('mp-3', 'PENDIENTE'));
    expect(pendiente.cuota.estado).toBe('PENDIENTE');

    const aprobado = await cc.registrarPago(cuota.id, pagoMp('mp-3'));
    expect(aprobado).toMatchObject({ duplicado: false, cuota: { estado: 'PAGADA' } });
    expect(aprobado.pago.id).toBe(pendiente.pago.id);

    // Un aviso viejo que llega tarde no deshace el pago.
    const tardio = await cc.registrarPago(cuota.id, pagoMp('mp-3', 'PENDIENTE'));
    expect(tardio).toMatchObject({ duplicado: true, pago: { estadoTransaccion: 'APROBADO' } });
  });

  test('rechazado: queda en el historial y la cuota sigue PENDIENTE', async () => {
    const j = await crearUsuario('JUGADOR');
    const cuota = await crearCuota(j.id, '2026-01', -10);

    const res = await cc.registrarPago(cuota.id, pagoMp('mp-4', 'RECHAZADO'));
    expect(res.cuota.estado).toBe('PENDIENTE');
    expect((await db('cuotas').where({ id: cuota.id }).first()).estado).toBe('PENDIENTE');
    expect((await cc.obtenerEstadoFinanciero(j.id)).estado).toBe('MOROSO');
  });

  test('otro pago aprobado sobre una cuota ya pagada: 409', async () => {
    const j = await crearUsuario('JUGADOR');
    const cuota = await crearCuota(j.id, '2026-01', -10);
    await cc.registrarPago(cuota.id, pagoMp('mp-5'));

    await expect(cc.registrarPago(cuota.id, pagoMp('mp-6'))).rejects.toMatchObject({
      status: 409,
    });
  });

  test('dos aprobaciones al mismo tiempo: solo una se registra', async () => {
    const j = await crearUsuario('JUGADOR');
    const cuota = await crearCuota(j.id, '2026-01', -10);

    const resultados = await Promise.allSettled([
      cc.registrarPago(cuota.id, pagoMp('mp-7')),
      cc.registrarPago(cuota.id, pagoMp('mp-8')),
    ]);
    expect(resultados.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(resultados.find((r) => r.status === 'rejected').reason.status).toBe(409);
  });

  test('monto distinto al de la cuota: 422 y no se guarda nada', async () => {
    const j = await crearUsuario('JUGADOR');
    const cuota = await crearCuota(j.id, '2026-01', -10);

    await expect(cc.registrarPago(cuota.id, pagoMp('mp-9', 'APROBADO', 100))).rejects.toMatchObject(
      { status: 422 },
    );
    expect(await db('pagos').where({ cuota_id: cuota.id })).toHaveLength(0);
  });

  test('datos inválidos: 400; cuota inexistente: 404', async () => {
    const j = await crearUsuario('JUGADOR');
    const cuota = await crearCuota(j.id, '2026-01', -10);
    const casos = [
      { ...pagoMp('x'), monto: 0 },
      { ...pagoMp('x'), metodoPago: 'CHEQUE' },
      { ...pagoMp('x'), estadoTransaccion: 'OK' },
      { ...pagoMp('x'), idTransaccionMp: undefined },
      { ...pagoMp('x'), fecha: 'ayer' },
    ];
    for (const datos of casos) {
      await expect(cc.registrarPago(cuota.id, datos)).rejects.toMatchObject({ status: 400 });
    }
    await expect(cc.registrarPago(999999, pagoMp('x'))).rejects.toMatchObject({ status: 404 });
  });
});

describe('POST /api/cuenta-corriente/cuotas/generar', () => {
  const generar = (usuario, body) =>
    request(app).post('/api/cuenta-corriente/cuotas/generar').set(auth(usuario)).send(body);

  test('genera la cuota para los socios activos, sin bajas, y no duplica al repetir', async () => {
    const activo = await crearUsuario('JUGADOR');
    const baja = await crearUsuario('JUGADOR', { estado: 'INACTIVO' });

    const res = await generar(tesorero, { periodo: '2099-01', monto: 18000 });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      periodo: '2099-01',
      monto: 18000,
      fechaVencimiento: '2099-02-10',
      yaExistian: 0,
    });
    expect(res.body.generadas).toBeGreaterThan(0);

    const delActivo = await db('cuotas').where({ jugador_id: activo.id, periodo: '2099-01' });
    expect(delActivo).toHaveLength(1);
    expect(Number(delActivo[0].monto)).toBe(18000);
    expect(await db('cuotas').where({ jugador_id: baja.id, periodo: '2099-01' })).toHaveLength(0);

    const repetida = await generar(tesorero, { periodo: '2099-01', monto: 18000 });
    expect(repetida.status).toBe(409);
    expect(repetida.body.error).toBe('Las cuotas para este período ya han sido creadas');

    // Un socio nuevo después de la emisión: solo se le genera a él.
    const nuevo = await crearUsuario('JUGADOR');
    const otraVez = await generar(tesorero, { periodo: '2099-01', monto: 18000 });
    expect(otraVez.status).toBe(201);
    expect(otraVez.body.generadas).toBe(1);
    expect(await db('cuotas').where({ jugador_id: nuevo.id, periodo: '2099-01' })).toHaveLength(1);
  });

  test('respeta la fecha de vencimiento indicada; diciembre vence en enero', async () => {
    const res = await generar(tesorero, {
      periodo: '2099-02',
      monto: '15000',
      fechaVencimiento: '2099-03-15',
    });
    expect(res.status).toBe(201);
    expect(res.body.fechaVencimiento).toBe('2099-03-15');
    expect(cc.vencimientoPorDefecto('2099-12')).toBe('2100-01-10');
  });

  test('datos inválidos: 400; otro rol: 403; sin token: 401', async () => {
    expect((await generar(tesorero, { periodo: '2099-13', monto: 1 })).status).toBe(400);
    expect((await generar(tesorero, { periodo: '2099-03', monto: -5 })).status).toBe(400);
    expect((await generar(entrenador, { periodo: '2099-03', monto: 1 })).status).toBe(403);
    const sinToken = await request(app)
      .post('/api/cuenta-corriente/cuotas/generar')
      .send({ periodo: '2099-03', monto: 1 });
    expect(sinToken.status).toBe(401);
  });
});

describe('GET /api/cuenta-corriente/:socioId', () => {
  test('el tesorero ve cuotas con pagos, excepciones y estado', async () => {
    const j = await crearUsuario('JUGADOR');
    const pagada = await crearCuota(j.id, '2026-01', -40);
    await crearCuota(j.id, '2026-02', -10);
    await crearCuota(j.id, '2026-03', 20);
    await cc.registrarPago(pagada.id, pagoMp('mp-hist'));
    await db('excepciones').insert({ jugador_id: j.id, tipo: 'BECA', autorizada_por: tesorero.id });

    const res = await request(app).get(`/api/cuenta-corriente/${j.id}`).set(auth(tesorero));
    expect(res.status).toBe(200);
    expect(res.body.estado).toMatchObject({ estado: 'EXCEPTUADO', deuda: 15000 });
    expect(res.body.cuotas.map((c) => [c.periodo, c.estado])).toEqual([
      ['2026-03', 'PENDIENTE'],
      ['2026-02', 'VENCIDA'],
      ['2026-01', 'PAGADA'],
    ]);
    expect(res.body.cuotas[2].pagos).toEqual([
      expect.objectContaining({ idTransaccionMp: 'mp-hist', estadoTransaccion: 'APROBADO' }),
    ]);
    expect(res.body.cuotas[0].fechaVencimiento).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(res.body.excepciones).toEqual([
      expect.objectContaining({
        tipo: 'BECA',
        vigente: true,
        autorizadaPor: tesorero.nombre + ' ' + tesorero.apellido,
      }),
    ]);
  });

  test('un jugador ve su cuenta pero no la de otro; el entrenador no ve ninguna', async () => {
    const yo = await crearUsuario('JUGADOR');
    const otro = await crearUsuario('JUGADOR');

    expect((await request(app).get(`/api/cuenta-corriente/${yo.id}`).set(auth(yo))).status).toBe(
      200,
    );
    expect((await request(app).get(`/api/cuenta-corriente/${otro.id}`).set(auth(yo))).status).toBe(
      403,
    );
    expect(
      (await request(app).get(`/api/cuenta-corriente/${yo.id}`).set(auth(entrenador))).status,
    ).toBe(403);
    expect(
      (await request(app).get('/api/cuenta-corriente/999999').set(auth(tesorero))).status,
    ).toBe(404);
  });
});

describe('excepciones', () => {
  const cargar = (socioId, body, usuario = tesorero) =>
    request(app).post(`/api/cuenta-corriente/${socioId}/excepciones`).set(auth(usuario)).send(body);

  test('el tesorero carga una excepción y el moroso pasa a EXCEPTUADO; al anularla vuelve', async () => {
    const j = await crearUsuario('JUGADOR');
    await crearCuota(j.id, '2026-01', -10);

    const res = await cargar(j.id, {
      tipo: 'COLABORACION',
      fechaFin: '2099-12-31',
      observacion: 'Trabajo en buffet',
    });
    expect(res.status).toBe(201);
    expect(res.body.estado.estado).toBe('EXCEPTUADO');
    expect(res.body.excepcion).toMatchObject({
      tipo: 'COLABORACION',
      fechaFin: '2099-12-31',
      observacion: 'Trabajo en buffet',
      vigente: true,
    });

    const anular = () =>
      request(app)
        .patch(`/api/cuenta-corriente/excepciones/${res.body.excepcion.id}/anular`)
        .set(auth(tesorero));
    const anulada = await anular();
    expect(anulada.status).toBe(200);
    expect(anulada.body.estado.estado).toBe('MOROSO');
    expect((await anular()).status).toBe(409);
  });

  test('motivo faltante o fechas al revés: 400; otro rol: 403; socio inexistente: 404', async () => {
    const j = await crearUsuario('JUGADOR');

    const sinTipo = await cargar(j.id, { observacion: 'x' });
    expect(sinTipo.status).toBe(400);
    expect(sinTipo.body.details).toHaveProperty('tipo');
    expect(
      (await cargar(j.id, { tipo: 'BECA', fechaInicio: '2099-02-01', fechaFin: '2099-01-01' }))
        .status,
    ).toBe(400);
    // Sin fecha desde se toma hoy: una fecha hasta pasada también es inválida.
    expect((await cargar(j.id, { tipo: 'BECA', fechaFin: '2000-01-01' })).status).toBe(400);
    expect((await cargar(j.id, { tipo: 'BECA' }, j)).status).toBe(403);
    expect((await cargar(999999, { tipo: 'BECA' })).status).toBe(404);
    const noExiste = await request(app)
      .patch('/api/cuenta-corriente/excepciones/999999/anular')
      .set(auth(tesorero));
    expect(noExiste.status).toBe(404);
  });
});

describe('POST /api/cuenta-corriente/cuotas/:cuotaId/pagos (pago manual)', () => {
  test('el tesorero registra un pago en efectivo', async () => {
    const j = await crearUsuario('JUGADOR');
    const cuota = await crearCuota(j.id, '2026-01', -10);

    const res = await request(app)
      .post(`/api/cuenta-corriente/cuotas/${cuota.id}/pagos`)
      .set(auth(tesorero))
      .send({ monto: 15000, metodoPago: 'EFECTIVO', fecha: '2026-01-05' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      cuota: { estado: 'PAGADA' },
      pago: { metodoPago: 'EFECTIVO', idTransaccionMp: null },
    });
    const pago = await db('pagos').where({ cuota_id: cuota.id }).first();
    expect(pago.registrado_por).toBe(tesorero.id);
  });

  test('Mercado Pago no se carga a mano: 400; un jugador no puede: 403', async () => {
    const j = await crearUsuario('JUGADOR');
    const cuota = await crearCuota(j.id, '2026-01', -10);
    const url = `/api/cuenta-corriente/cuotas/${cuota.id}/pagos`;

    expect(
      (
        await request(app)
          .post(url)
          .set(auth(tesorero))
          .send({ monto: 15000, metodoPago: 'MERCADO_PAGO' })
      ).status,
    ).toBe(400);
    expect(
      (await request(app).post(url).set(auth(j)).send({ monto: 15000, metodoPago: 'EFECTIVO' }))
        .status,
    ).toBe(403);
  });
});

describe('GET /api/cuenta-corriente/resumen', () => {
  test('devuelve los totales del período y la recaudación de los últimos 6 meses', async () => {
    const res = await request(app)
      .get('/api/cuenta-corriente/resumen?periodo=2099-01')
      .set(auth(tesorero));
    expect(res.status).toBe(200);
    const r = res.body;
    expect(r.periodo).toBe('2099-01');
    expect(r.alDia + r.morosos + r.exceptuados).toBe(r.sociosActivos);
    expect(r.porcentajeAlDia).toBeGreaterThanOrEqual(0);
    expect(r.porcentajeAlDia).toBeLessThanOrEqual(100);
    expect(r.cobranza.total).toBe(r.cobranza.pagadas + r.cobranza.pendientes + r.cobranza.vencidas);
    expect(r.recaudacionMensual.map((m) => m.mes)).toEqual([
      '2098-08',
      '2098-09',
      '2098-10',
      '2098-11',
      '2098-12',
      '2099-01',
    ]);
    expect(r.sociosPorDivision).toEqual(
      expect.arrayContaining([expect.objectContaining({ division: DIVISION })]),
    );
  });

  test('sin período usa el mes actual; período inválido: 400; otro rol: 403', async () => {
    const res = await request(app).get('/api/cuenta-corriente/resumen').set(auth(tesorero));
    expect(res.status).toBe(200);
    expect(res.body.periodo).toMatch(/^\d{4}-\d{2}$/);
    expect(
      (await request(app).get('/api/cuenta-corriente/resumen?periodo=2026-1').set(auth(tesorero)))
        .status,
    ).toBe(400);
    expect(
      (await request(app).get('/api/cuenta-corriente/resumen').set(auth(entrenador))).status,
    ).toBe(403);
  });
});
