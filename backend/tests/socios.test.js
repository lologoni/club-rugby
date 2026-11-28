const request = require('supertest');
const bcrypt = require('bcryptjs');
const app = require('../src/app');
const db = require('../src/db/knex');

// Todo lo que crea este archivo usa este dominio para poder limpiarlo.
const DOMINIO = '@test-socios.local';
const DIVISIONES = ['TEST-SOCIOS-A', 'TEST-SOCIOS-B'];

async function limpiar() {
  const ids = db('usuarios').select('id').whereLike('email', `%${DOMINIO}`);
  await db('prestamos').whereIn('entrenador_id', ids).del();
  await db('cuotas').whereIn('jugador_id', ids).del();
  await db('jugadores').whereIn('usuario_id', ids).del();
  await db('usuarios').whereLike('email', `%${DOMINIO}`).del();
  await db('divisiones').whereIn('nombre', DIVISIONES).del();
}

async function crearUsuario(datos, divisionId) {
  const [u] = await db('usuarios')
    .insert({ password_hash: await bcrypt.hash('clave-segura', 10), ...datos })
    .returning('*');
  if (divisionId) await db('jugadores').insert({ usuario_id: u.id, division_id: divisionId });
  return u;
}

const token = async (email) =>
  (await request(app).post('/api/auth/login').send({ email, password: 'clave-segura' })).body.token;

let divA, divB, tesorero, jugador, moroso, conPrestamo, bajaPrevia;
let tTesorero, tAnalista, tJugador;

const get = (url, t = tTesorero) => request(app).get(url).set('Authorization', `Bearer ${t}`);
const patch = (url, body, t = tTesorero) =>
  request(app).patch(url).set('Authorization', `Bearer ${t}`).send(body);

beforeAll(async () => {
  await limpiar();
  [{ id: divA }, { id: divB }] = await db('divisiones')
    .insert(DIVISIONES.map((nombre) => ({ nombre })))
    .returning('id');

  const persona = (n, dni, extra = {}) => ({
    nombre: n,
    apellido: 'Prueba',
    dni,
    email: `${n.toLowerCase()}${DOMINIO}`,
    ...extra,
  });
  tesorero = await crearUsuario(persona('Tesorera', 'TS0000001', { rol: 'TESORERO' }));
  await crearUsuario(persona('Analista', 'TS0000002', { rol: 'ANALISTA' }));
  jugador = await crearUsuario(
    persona('Juan', 'TS0000003', { rol: 'JUGADOR', apellido: 'Zárate' }),
    divA,
  );
  moroso = await crearUsuario(persona('Moroso', 'TS0000004', { rol: 'JUGADOR' }), divB);
  conPrestamo = await crearUsuario(persona('Prestamo', 'TS0000005', { rol: 'JUGADOR' }), divA);
  bajaPrevia = await crearUsuario(
    persona('Baja', 'TS0000006', { rol: 'JUGADOR', estado: 'INACTIVO' }),
    divA,
  );

  await db('cuotas').insert({
    jugador_id: moroso.id,
    periodo: '2020-01',
    monto: 15000,
    fecha_vencimiento: '2020-01-10',
  });
  await db('prestamos').insert({
    entrenador_id: conPrestamo.id,
    responsable: 'Prestamo Prueba',
    fecha_estimada_devolucion: '2030-01-01',
  });

  tTesorero = await token(`tesorera${DOMINIO}`);
  tAnalista = await token(`analista${DOMINIO}`);
  tJugador = await token(`juan${DOMINIO}`);
});

afterAll(async () => {
  await limpiar();
  await db.destroy();
});

test('GET /api/divisiones: lista id y nombre', async () => {
  const res = await get('/api/divisiones', tJugador);
  expect(res.status).toBe(200);
  expect(res.body.divisiones).toEqual(
    expect.arrayContaining([{ id: divA, nombre: 'TEST-SOCIOS-A' }]),
  );
});

describe('GET /api/socios', () => {
  test('filtra por división, oculta bajas y ordena por apellido', async () => {
    const res = await get(`/api/socios?divisionId=${divA}`, tAnalista);
    expect(res.status).toBe(200);
    expect(res.body.socios.map((s) => s.id)).toEqual([conPrestamo.id, jugador.id]);
    expect(res.body.socios[1]).toMatchObject({
      nombre: 'Juan',
      apellido: 'Zárate',
      division: 'TEST-SOCIOS-A',
      estado: 'ACTIVO',
      estadoFinanciero: 'AL_DIA',
      deuda: 0,
    });
  });

  test('incluirBajas=true trae también a los INACTIVO', async () => {
    const res = await get(`/api/socios?divisionId=${divA}&incluirBajas=true`);
    expect(res.body.socios.map((s) => s.id)).toContain(bajaPrevia.id);
  });

  test('busca por nombre y apellido o por DNI', async () => {
    const porNombre = await get('/api/socios?busqueda=juan zár');
    expect(porNombre.body.socios.map((s) => s.id)).toEqual([jugador.id]);
    const porDni = await get('/api/socios?busqueda=TS0000004');
    expect(porDni.body.socios.map((s) => s.id)).toEqual([moroso.id]);
  });

  test('filtra por estado financiero', async () => {
    const res = await get(`/api/socios?estado=MOROSO&divisionId=${divB}`);
    expect(res.body.socios).toEqual([
      expect.objectContaining({ id: moroso.id, estadoFinanciero: 'MOROSO', deuda: 15000 }),
    ]);
  });

  test('filtro inválido: 400; jugador: 403', async () => {
    expect((await get('/api/socios?estado=OTRO')).status).toBe(400);
    expect((await get('/api/socios', tJugador)).status).toBe(403);
  });
});

describe('GET /api/socios/:id', () => {
  test('el jugador ve su ficha pero no la de otro', async () => {
    expect((await get(`/api/socios/${jugador.id}`, tJugador)).body.socio.id).toBe(jugador.id);
    expect((await get(`/api/socios/${moroso.id}`, tJugador)).status).toBe(403);
  });

  test('un usuario que no es jugador: 404', async () => {
    expect((await get(`/api/socios/${tesorero.id}`)).status).toBe(404);
  });
});

describe('PATCH /api/socios/:id', () => {
  test('el tesorero edita datos personales y división', async () => {
    const res = await patch(`/api/socios/${jugador.id}`, {
      telefono: '351 555-0000',
      fechaNacimiento: '2004-02-29',
      divisionId: divB,
      puesto: 'Wing',
    });
    expect(res.status).toBe(200);
    expect(res.body.socio).toMatchObject({
      telefono: '351 555-0000',
      fechaNacimiento: '2004-02-29',
      divisionId: divB,
      division: 'TEST-SOCIOS-B',
      puesto: 'Wing',
      nombre: 'Juan',
    });
  });

  test('DNI repetido: 409; división inexistente: 400; datos inválidos: 400', async () => {
    expect((await patch(`/api/socios/${jugador.id}`, { dni: 'TS0000004' })).status).toBe(409);
    expect((await patch(`/api/socios/${jugador.id}`, { divisionId: 999999 })).status).toBe(400);
    expect((await patch(`/api/socios/${jugador.id}`, { email: 'x' })).status).toBe(400);
  });

  test('solo tesorería: analista 403', async () => {
    expect((await patch(`/api/socios/${jugador.id}`, { puesto: 'Ala' }, tAnalista)).status).toBe(
      403,
    );
  });
});

describe('PATCH /api/socios/:id/baja', () => {
  test('con deuda: 409 con el monto', async () => {
    const res = await patch(`/api/socios/${moroso.id}/baja`);
    expect(res.status).toBe(409);
    expect(res.body.details).toEqual({ deuda: 15000 });
  });

  test('con préstamo activo: 409', async () => {
    expect((await patch(`/api/socios/${conPrestamo.id}/baja`)).status).toBe(409);
  });

  test('ya dado de baja: 409; inexistente: 404', async () => {
    expect((await patch(`/api/socios/${bajaPrevia.id}/baja`)).status).toBe(409);
    expect((await patch('/api/socios/999999/baja')).status).toBe(404);
  });

  test('sin deuda ni préstamo: queda INACTIVO con fecha de baja y pierde el acceso', async () => {
    const res = await patch(`/api/socios/${jugador.id}/baja`);
    expect(res.status).toBe(200);
    expect(res.body.socio.estado).toBe('INACTIVO');
    const fila = await db('usuarios').where({ id: jugador.id }).first();
    expect(fila.fecha_baja).not.toBeNull();
    expect((await get(`/api/socios/${jugador.id}`, tJugador)).status).toBe(401);
  });
});
