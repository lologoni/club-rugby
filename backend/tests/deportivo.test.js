const request = require('supertest');
const bcrypt = require('bcryptjs');
const app = require('../src/app');
const db = require('../src/db/knex');

// Todo lo que crea este archivo usa este dominio y esta división para poder limpiarlo.
const DOMINIO = '@test-deportivo.local';
const DIVISION = 'TEST-DEPORTIVO';

async function limpiar() {
  const ids = db('usuarios').select('id').whereLike('email', `%${DOMINIO}`);
  const division = db('divisiones').select('id').where({ nombre: DIVISION });
  await db('metricas_partido').whereIn('jugador_id', ids).del();
  await db('partidos').whereIn('division_id', division).del();
  await db('jugadores').whereIn('usuario_id', ids).del();
  await db('usuarios').whereLike('email', `%${DOMINIO}`).del();
  await db('divisiones').where({ nombre: DIVISION }).del();
}

async function crearUsuario(nombre, rol, divisionId) {
  const [u] = await db('usuarios')
    .insert({
      nombre,
      apellido: 'Prueba',
      dni: `TD-${nombre}`,
      email: `${nombre.toLowerCase()}${DOMINIO}`,
      rol,
      password_hash: await bcrypt.hash('clave-segura', 10),
    })
    .returning('*');
  if (divisionId) await db('jugadores').insert({ usuario_id: u.id, division_id: divisionId });
  return u;
}

const token = async (email) =>
  (await request(app).post('/api/auth/login').send({ email, password: 'clave-segura' })).body.token;

const CERO = {
  minutosJugados: 0,
  tacklesPositivos: 0,
  tacklesNegativos: 0,
  tacklesNeutros: 0,
  duelosGanados: 0,
  duelosPerdidos: 0,
  duelosNeutros: 0,
  obtencionesScrum: 0,
  obtencionesLineout: 0,
  obtencionesRuck: 0,
  obtencionesMaul: 0,
  obtencionesKickoff: 0,
};

let divisionId, jugador, otro, jugado, segundo, agendado;
let tAnalista, tEntrenador, tJugador;

const get = (url, t = tAnalista) => request(app).get(url).set('Authorization', `Bearer ${t}`);
const put = (url, body, t = tAnalista) =>
  request(app).put(url).set('Authorization', `Bearer ${t}`).send(body);

beforeAll(async () => {
  await limpiar();
  [{ id: divisionId }] = await db('divisiones').insert({ nombre: DIVISION }).returning('id');
  await crearUsuario('Analista', 'ANALISTA');
  await crearUsuario('Entrenador', 'ENTRENADOR');
  jugador = await crearUsuario('Juan', 'JUGADOR', divisionId);
  otro = await crearUsuario('Otro', 'JUGADOR', divisionId);

  const partido = (rival, fecha, estado) => ({
    division_id: divisionId,
    rival,
    fecha,
    condicion: 'LOCAL',
    estado,
  });
  [jugado, segundo, agendado] = await db('partidos')
    .insert([
      partido('Hindú', '2026-08-29T15:30:00Z', 'JUGADO'),
      partido('Tala', '2026-09-05T15:30:00Z', 'JUGADO'),
      partido('Universitario', '2030-01-01T15:30:00Z', 'AGENDADO'),
    ])
    .returning('*');

  tAnalista = await token(`analista${DOMINIO}`);
  tEntrenador = await token(`entrenador${DOMINIO}`);
  tJugador = await token(`juan${DOMINIO}`);
});

afterAll(async () => {
  await limpiar();
  await db.destroy();
});

test('GET /api/partidos?estado=JUGADO solo trae jugados, por fecha descendente', async () => {
  const res = await get(`/api/partidos?divisionId=${divisionId}&estado=JUGADO`);
  expect(res.status).toBe(200);
  expect(res.body.partidos.map((p) => p.id)).toEqual([segundo.id, jugado.id]);
  expect(res.body.partidos[1]).toMatchObject({ rival: 'Hindú', division: DIVISION, divisionId });
});

describe('métricas por partido y jugador', () => {
  const url = () => `/api/partidos/${jugado.id}/metricas/${jugador.id}`;

  test('sin carga previa devuelve ceros con cargada: false', async () => {
    const res = await get(url(), tEntrenador);
    expect(res.status).toBe(200);
    expect(res.body.metricas).toEqual({
      partidoId: jugado.id,
      jugadorId: jugador.id,
      cargada: false,
      ...CERO,
    });
  });

  test('el analista carga y una segunda carga actualiza sin duplicar', async () => {
    const primera = await put(url(), { ...CERO, minutosJugados: 40 });
    expect(primera.status).toBe(200);
    expect(primera.body.metricas).toMatchObject({ cargada: true, minutosJugados: 40 });

    const segunda = await put(url(), { ...CERO, minutosJugados: 80, tacklesPositivos: 3 });
    expect(segunda.body.metricas).toMatchObject({ minutosJugados: 80, tacklesPositivos: 3 });

    const filas = await db('metricas_partido').where({
      partido_id: jugado.id,
      jugador_id: jugador.id,
    });
    expect(filas).toHaveLength(1);
    expect((await get(url())).body.metricas.minutosJugados).toBe(80);
  });

  test('entrenador y jugador no pueden cargar: 403', async () => {
    expect((await put(url(), CERO, tEntrenador)).status).toBe(403);
    expect((await put(url(), CERO, tJugador)).status).toBe(403);
  });

  test('un valor negativo o faltante: 400', async () => {
    expect((await put(url(), { ...CERO, tacklesNegativos: -1 })).status).toBe(400);
    expect((await put(url(), { minutosJugados: 10 })).status).toBe(400);
  });

  test('partido AGENDADO: 409; partido o jugador inexistente: 404', async () => {
    expect((await put(`/api/partidos/${agendado.id}/metricas/${jugador.id}`, CERO)).status).toBe(
      409,
    );
    expect((await put(`/api/partidos/999999999/metricas/${jugador.id}`, CERO)).status).toBe(404);
    expect((await get(`/api/partidos/${jugado.id}/metricas/999999999`)).status).toBe(404);
  });
});

describe('GET /api/socios/:id/metricas', () => {
  beforeAll(async () => {
    await put(`/api/partidos/${jugado.id}/metricas/${jugador.id}`, {
      ...CERO,
      minutosJugados: 80,
      tacklesPositivos: 3,
      tacklesNeutros: 1,
      duelosGanados: 2,
      duelosPerdidos: 1,
    });
    await put(`/api/partidos/${segundo.id}/metricas/${jugador.id}`, {
      ...CERO,
      minutosJugados: 60,
      tacklesPositivos: 6,
      tacklesNegativos: 2,
      duelosGanados: 6,
      duelosPerdidos: 5,
      obtencionesRuck: 4,
    });
  });

  test('suma totales, calcula efectividad y ordena partidos por fecha', async () => {
    const res = await get(`/api/socios/${jugador.id}/metricas`, tJugador);
    expect(res.status).toBe(200);
    expect(res.body.totales).toEqual({
      partidosCargados: 2,
      minutos: 140,
      tackles: { positivos: 9, negativos: 2, neutros: 1, efectividad: 81.8 },
      duelos: { ganados: 8, perdidos: 6, neutros: 0, efectividad: 57.1 },
      obtenciones: { scrum: 0, lineout: 0, ruck: 4, maul: 0, kickoff: 0 },
    });
    expect(res.body.partidos.map((p) => p.rival)).toEqual(['Hindú', 'Tala']);
    expect(res.body.partidos[0]).toEqual({
      partidoId: jugado.id,
      fecha: '2026-08-29T15:30:00.000Z',
      rival: 'Hindú',
      minutos: 80,
      tackles: { positivos: 3, negativos: 0, neutros: 1 },
      duelos: { ganados: 2, perdidos: 1, neutros: 0 },
    });
  });

  test('sin métricas: efectividad null y partidos vacío', async () => {
    const res = await get(`/api/socios/${otro.id}/metricas`, tEntrenador);
    expect(res.body.totales).toMatchObject({
      partidosCargados: 0,
      minutos: 0,
      tackles: { positivos: 0, negativos: 0, neutros: 0, efectividad: null },
    });
    expect(res.body.partidos).toEqual([]);
  });

  test('un jugador no ve las métricas de otro: 403', async () => {
    expect((await get(`/api/socios/${otro.id}/metricas`, tJugador)).status).toBe(403);
  });
});
