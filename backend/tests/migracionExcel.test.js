const path = require('path');
const db = require('../src/db/knex');
const L = require('../../scripts/migracion-excel/limpieza');
const { migrar } = require('../../scripts/migracion-excel/migrar');

const EJEMPLOS = path.join(__dirname, '../../scripts/migracion-excel/ejemplos');
const PADRON = path.join(EJEMPLOS, 'padron.xlsx');
const ESTADISTICAS = path.join(EJEMPLOS, 'estadisticas.xlsx');

// DNIs de padron.xlsx que no están en los seeds (40123456 sí está).
const DNIS = [
  '41556102',
  '42118930',
  '40998123',
  '43200777',
  '44120556',
  '46789001',
  '47555888',
  '46001002',
  '39888123',
  '41556999',
];

async function limpiar() {
  const ids = db('usuarios').select('id').whereIn('dni', DNIS);
  const partidos = db('partidos')
    .select('id')
    .whereRaw(`fecha::date IN ('2026-07-11', '2026-07-18')`)
    .whereIn('rival', ['Pucará', 'Hindú', 'Hindu']);
  await db('metricas_partido').whereIn('partido_id', partidos).del();
  await db('partidos')
    .whereRaw(`fecha::date IN ('2026-07-11', '2026-07-18')`)
    .whereIn('rival', ['Pucará', 'Hindú', 'Hindu'])
    .del();
  await db('excepciones').whereIn('jugador_id', ids).del();
  await db('jugadores').whereIn('usuario_id', ids).del();
  await db('usuarios').whereIn('dni', DNIS).del();
}

const porFila = (reporte, archivo) =>
  Object.fromEntries(reporte.filas.filter((f) => f.archivo === archivo).map((f) => [f.fila, f]));

beforeAll(limpiar);
afterAll(async () => {
  await limpiar();
  await db.destroy();
});

describe('limpieza', () => {
  test('DNI: saca puntos y espacios; vacío o raro se rechaza', () => {
    expect(L.limpiarDni('30.123.456')).toBe('30123456');
    expect(L.limpiarDni(' 30 123 456 ')).toBe('30123456');
    expect(L.limpiarDni(30123456)).toBe('30123456');
    expect(L.limpiarDni('aa123456')).toBe('AA123456');
    expect(() => L.limpiarDni('')).toThrow('Falta el DNI');
    expect(() => L.limpiarDni('12')).toThrow('DNI inválido');
  });

  test('nombre: "Apellido, Nombre" o columnas separadas, con mayúsculas normalizadas', () => {
    expect(L.limpiarNombre({ apellidoNombre: 'RODRÍGUEZ, tomás' })).toEqual({
      apellido: 'Rodríguez',
      nombre: 'Tomás',
    });
    expect(L.limpiarNombre({ apellido: 'de paola', nombre: 'juan  cruz' })).toEqual({
      apellido: 'De Paola',
      nombre: 'Juan Cruz',
    });
    expect(() => L.limpiarNombre({ apellidoNombre: 'Tomás Rodríguez' })).toThrow(
      'No se puede separar',
    );
  });

  test('fechas: celda de Excel, dd/mm/aaaa, d-m-aa y aaaa-mm-dd; inexistentes se rechazan', () => {
    expect(L.limpiarFecha(new Date('2003-04-12T00:00:00Z'))).toBe('2003-04-12');
    expect(L.limpiarFecha('15/03/2002')).toBe('2002-03-15');
    expect(L.limpiarFecha('7-11-05')).toBe('2005-11-07');
    expect(L.limpiarFecha('1-1-95')).toBe('1995-01-01');
    expect(L.limpiarFecha('2026-07-18')).toBe('2026-07-18');
    expect(L.limpiarFecha('')).toBeNull();
    expect(() => L.limpiarFecha('31/02/2006')).toThrow('Fecha inválida');
    expect(() => L.limpiarFecha('ayer')).toThrow('Fecha inválida');
  });

  test('división y puesto: acepta variantes; un puesto desconocido solo advierte', () => {
    expect(L.limpiarDivision('Primera')).toBe('Plantel Superior');
    expect(L.limpiarDivision('M-17')).toBe('M17');
    expect(L.limpiarDivision('sub 15')).toBe('M15');
    expect(() => L.limpiarDivision('Infantiles')).toThrow('División desconocida');
    expect(L.limpiarPuesto('2da linea')).toEqual({ puesto: 'Segunda línea' });
    expect(L.limpiarPuesto('9')).toEqual({ puesto: 'Medio scrum' });
    expect(L.limpiarPuesto('utility').advertencia).toMatch('Puesto desconocido');
  });

  test('correo y contadores', () => {
    expect(L.limpiarEmail(' JBenedetti@Hotmail.com ')).toBe('jbenedetti@hotmail.com');
    expect(L.limpiarEmail('')).toBeNull();
    expect(() => L.limpiarEmail('santi.diaz@gmail')).toThrow('Correo inválido');
    expect(L.limpiarContador('', 'Scrum')).toBe(0);
    expect(L.limpiarContador('4', 'Scrum')).toBe(4);
    expect(() => L.limpiarContador(-1, 'Scrum')).toThrow('Scrum inválido');
    expect(() => L.limpiarContador('2,5', 'Scrum')).toThrow('Scrum inválido');
  });

  test('observaciones: becas, colaboraciones, retrasos y bajas', () => {
    const hoy = '2026-12-02';
    expect(L.interpretarObservacion('', hoy)).toBeNull();
    expect(L.interpretarObservacion('Becado 50%', hoy)).toEqual({
      excepcion: { tipo: 'BECA', fechaInicio: hoy, fechaFin: null, observacion: 'Becado 50%' },
    });
    expect(L.interpretarObservacion('Ayuda en buffet hasta 31/12', hoy).excepcion).toMatchObject({
      tipo: 'COLABORACION',
      fechaFin: '2026-12-31',
    });
    // "hasta 15/01" escrito en diciembre es del año siguiente.
    expect(L.interpretarObservacion('Paga hasta el 15/01', hoy).excepcion.fechaFin).toBe(
      '2027-01-15',
    );
    expect(L.interpretarObservacion('Atrasado, avisó', hoy).excepcion).toMatchObject({
      tipo: 'RETRASO_CONTEMPLADO',
      fechaFin: '2027-01-01',
    });
    expect(L.interpretarObservacion('Dejó en octubre', hoy)).toEqual({ baja: true });
    expect(L.interpretarObservacion('Hermano de Juan', hoy)).toEqual({ sinRegla: true });
  });
});

describe('migrar (planillas de ejemplo)', () => {
  test('el simulacro arma el reporte completo y no guarda nada', async () => {
    const antes = await db('usuarios').count({ n: '*' }).first();
    const reporte = await migrar({
      padron: PADRON,
      estadisticas: ESTADISTICAS,
      simulacro: true,
      db,
    });
    expect(await db('usuarios').count({ n: '*' }).first()).toEqual(antes);
    expect(reporte.filas.filter((f) => f.archivo === 'padron.xlsx')).toHaveLength(15);
    expect(reporte.aCsv()).toMatch(/^﻿archivo;hoja;fila;resultado;referencia;detalle\r\n/);
  });

  test('importa el padrón con excepciones y bajas, y rechaza las filas con errores', async () => {
    const reporte = await migrar({ padron: PADRON, estadisticas: ESTADISTICAS, db });
    const p = porFila(reporte, 'padron.xlsx');

    expect(p[8]).toMatchObject({
      resultado: 'RECHAZADA',
      detalle: 'DNI repetido: ya está en la fila 4',
    });
    expect(p[10].detalle).toMatch('No se puede separar apellido y nombre');
    expect(p[11].detalle).toBe('Falta el DNI');
    expect(p[13].detalle).toBe('División desconocida: "Infantiles"');
    expect(p[18]).toMatchObject({ resultado: 'IMPORTADA CON ADVERTENCIAS' });
    expect(p[18].detalle).toMatch('Mismo nombre que Matías Alvarez');

    const benedetti = await db('usuarios as u')
      .join('jugadores as j', 'j.usuario_id', 'u.id')
      .join('divisiones as d', 'd.id', 'j.division_id')
      .where('u.dni', '42118930')
      .first(
        'u.id',
        'u.nombre',
        'u.apellido',
        'u.email',
        'd.nombre as division',
        'j.puesto',
        'j.nro_socio',
      );
    expect(benedetti).toMatchObject({
      nombre: 'Joaquín',
      apellido: 'Benedetti',
      email: 'jbenedetti@hotmail.com',
      division: 'Plantel Superior',
      puesto: 'Hooker',
      nro_socio: 2002,
    });
    expect(await db('excepciones').where({ jugador_id: benedetti.id })).toEqual([
      expect.objectContaining({ tipo: 'BECA', fecha_fin: null }),
    ]);

    const kessler = await db('usuarios').where({ dni: '47555888' }).first();
    expect(kessler.estado).toBe('INACTIVO');
    const cardozo = await db('usuarios').where({ dni: '40998123' }).first();
    expect(cardozo.email).toBe('40998123@sin-correo.club');
    const molina = await db('jugadores as j')
      .join('usuarios as u', 'u.id', 'j.usuario_id')
      .where('u.dni', '39888123')
      .first();
    expect(molina.nro_socio).not.toBe(2001);

    const e = porFila(reporte, 'estadisticas.xlsx');
    expect(e[3].resultado).toBe('IMPORTADA');
    expect(e[2].detalle).toMatch('Hay más de un jugador');
    expect(e[6].detalle).toBe('No se encontró al jugador "Pérez, Juan"');
    expect(e[7].detalle).toBe('El jugador ya aparece en otra fila de este partido');
    expect(e[9].detalle).toBe('Tackles negativos inválido: "-1"');
    expect(e[11].detalle).toBe('Condición inválida: "X"');
    expect(e[12].detalle).toBe('Falta la fecha del partido');

    const pucara = await db('partidos')
      .where({ rival: 'Pucará' })
      .whereRaw(`fecha::date = '2026-07-11'`);
    expect(pucara).toHaveLength(1);
    expect(pucara[0]).toMatchObject({ estado: 'JUGADO', condicion: 'LOCAL' });
    expect(await db('metricas_partido').where({ partido_id: pucara[0].id })).toHaveLength(3);
  });

  test('correrla dos veces no duplica nada', async () => {
    const reporte = await migrar({ padron: PADRON, estadisticas: ESTADISTICAS, db });
    const p = porFila(reporte, 'padron.xlsx');
    expect(p[4]).toMatchObject({ resultado: 'OMITIDA' });
    expect(reporte.filas.some((f) => f.resultado.startsWith('IMPORTADA'))).toBe(false);
    expect(porFila(reporte, 'estadisticas.xlsx')[3]).toMatchObject({ resultado: 'OMITIDA' });
  });
});
