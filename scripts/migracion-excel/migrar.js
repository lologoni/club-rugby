#!/usr/bin/env node
// Migración de las planillas Excel del club a la base (tarea 5.1).
//
// Uso (desde backend/):
//   npm run migrar-excel -- --padron <archivo.xlsx> [--estadisticas <archivo.xlsx>] [--simulacro]
//
// --simulacro hace todo dentro de una transacción y la deshace al final: sirve para ver el
// reporte sin tocar la base. Detalle en docs/migracion-excel.md.

const fs = require('fs');
const path = require('path');
const { requireBackend, leerPadron, leerEstadisticas } = require('./leer');
const L = require('./limpieza');

requireBackend('dotenv').config({
  path: path.join(__dirname, '../../backend/.env'),
  quiet: true,
});

const DIVISIONES = ['M15', 'M17', 'M19', 'Plantel Superior'];

class Reporte {
  constructor() {
    this.filas = [];
  }

  agregar(archivo, { hoja, fila }, resultado, detalle, referencia = '') {
    this.filas.push({
      archivo: path.basename(archivo),
      hoja,
      fila,
      resultado,
      referencia,
      detalle,
    });
  }

  contar(archivo, resultado) {
    const nombre = path.basename(archivo);
    return this.filas.filter((f) => f.archivo === nombre && f.resultado === resultado).length;
  }

  // Separador ; y BOM para que Excel en español lo abra directo.
  aCsv() {
    const celda = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const columnas = ['archivo', 'hoja', 'fila', 'resultado', 'referencia', 'detalle'];
    const lineas = [
      columnas.join(';'),
      ...this.filas.map((f) => columnas.map((c) => celda(f[c])).join(';')),
    ];
    return `﻿${lineas.join('\r\n')}\r\n`;
  }
}

async function asegurarDivisiones(trx) {
  for (const nombre of DIVISIONES) {
    await trx('divisiones').insert({ nombre }).onConflict('nombre').ignore();
  }
  const filas = await trx('divisiones').select('id', 'nombre');
  return Object.fromEntries(filas.map((d) => [d.nombre, d.id]));
}

async function migrarPadron(trx, archivo, hoy, reporte) {
  const filas = await leerPadron(archivo);
  const divisionId = await asegurarDivisiones(trx);

  const existentes = await trx('usuarios as u')
    .leftJoin('jugadores as j', 'j.usuario_id', 'u.id')
    .select('u.dni', 'u.email', 'u.nombre', 'u.apellido', 'j.nro_socio');
  const dniBase = new Set(existentes.map((u) => u.dni.toUpperCase()));
  const emailsUsados = new Set(existentes.map((u) => u.email));
  const sociosUsados = new Set(existentes.map((u) => u.nro_socio).filter(Boolean));
  const nombres = new Map(
    existentes.map((u) => [
      L.clave(`${u.nombre} ${u.apellido}`),
      `${u.nombre} ${u.apellido} (ya en la base)`,
    ]),
  );
  const dniArchivo = new Map();
  let proximoSocio = Math.max(1000, ...sociosUsados) + 1;

  for (const f of filas) {
    const d = f.datos;
    const advertencias = [];
    let ref = d.dni ?? d.apellidoNombre ?? '';
    try {
      const dni = L.limpiarDni(d.dni);
      ref = dni;
      const { nombre, apellido } = L.limpiarNombre(d);
      ref = `${dni} ${apellido}, ${nombre}`;
      const division = L.limpiarDivision(d.division);

      if (dniArchivo.has(dni))
        throw new Error(`DNI repetido: ya está en la fila ${dniArchivo.get(dni)}`);
      dniArchivo.set(dni, f.fila);
      if (dniBase.has(dni)) {
        reporte.agregar(archivo, f, 'OMITIDA', 'El DNI ya existe en la base; no se modifica', ref);
        continue;
      }

      let fechaNacimiento = null;
      try {
        fechaNacimiento = L.limpiarFecha(d.fechaNacimiento);
      } catch (err) {
        advertencias.push(`${err.message} (se deja vacía)`);
      }

      let email = null;
      try {
        email = L.limpiarEmail(d.email);
      } catch (err) {
        advertencias.push(err.message);
      }
      if (email && emailsUsados.has(email)) {
        advertencias.push(`El correo ${email} ya lo usa otra persona`);
        email = null;
      }
      if (!email) {
        email = `${dni.toLowerCase()}@sin-correo.club`;
        advertencias.push(`Sin correo válido: se usa ${email} hasta que lo actualice el tesorero`);
      }

      const { puesto, advertencia: avisoPuesto } = L.limpiarPuesto(d.puesto);
      if (avisoPuesto) advertencias.push(avisoPuesto);

      let nroSocio = null;
      try {
        nroSocio = L.limpiarNroSocio(d.nroSocio);
      } catch (err) {
        advertencias.push(err.message);
      }
      if (nroSocio && sociosUsados.has(nroSocio)) {
        advertencias.push(`El N° de socio ${nroSocio} ya existe; se asigna otro`);
        nroSocio = null;
      }
      if (!nroSocio) {
        while (sociosUsados.has(proximoSocio)) proximoSocio++;
        nroSocio = proximoSocio;
      }

      const claveNombre = L.clave(`${nombre} ${apellido}`);
      if (nombres.has(claveNombre)) {
        advertencias.push(
          `Mismo nombre que ${nombres.get(claveNombre)} con otro DNI: revisar si es la misma persona`,
        );
      }

      const obs = L.interpretarObservacion(d.observaciones, hoy);
      if (obs?.sinRegla) {
        advertencias.push(`Observación sin regla, revisar a mano: "${d.observaciones}"`);
      }

      await trx.transaction(async (sp) => {
        const [u] = await sp('usuarios')
          .insert({
            nombre,
            apellido,
            dni,
            email,
            telefono: L.limpiarTelefono(d.telefono),
            fecha_nacimiento: fechaNacimiento,
            rol: 'JUGADOR',
            estado: obs?.baja ? 'INACTIVO' : 'ACTIVO',
            fecha_alta: hoy,
            fecha_baja: obs?.baja ? hoy : null,
          })
          .returning('id');
        await sp('jugadores').insert({
          usuario_id: u.id,
          nro_socio: nroSocio,
          division_id: divisionId[division],
          puesto,
        });
        if (obs?.excepcion) {
          const e = obs.excepcion;
          await sp('excepciones').insert({
            jugador_id: u.id,
            tipo: e.tipo,
            fecha_inicio: e.fechaInicio,
            fecha_fin: e.fechaFin,
            observacion: `Importado del Excel: ${e.observacion}`,
          });
        }
      });

      emailsUsados.add(email);
      sociosUsados.add(nroSocio);
      nombres.set(claveNombre, `${nombre} ${apellido} (fila ${f.fila})`);
      const extra = [];
      if (obs?.baja) extra.push('Importado como dado de baja');
      if (obs?.excepcion) {
        const { tipo, fechaFin } = obs.excepcion;
        extra.push(`Excepción ${tipo} ${fechaFin ? `hasta ${fechaFin}` : 'sin vencimiento'}`);
      }
      reporte.agregar(
        archivo,
        f,
        advertencias.length ? 'IMPORTADA CON ADVERTENCIAS' : 'IMPORTADA',
        [...extra, ...advertencias].join(' | '),
        ref,
      );
    } catch (err) {
      reporte.agregar(archivo, f, 'RECHAZADA', err.message, ref);
    }
  }
}

// "Rodríguez, Tomás" o "Tomás Rodríguez" -> claves posibles para buscar al jugador.
function clavesNombre(texto) {
  const partes = String(texto).split(',');
  if (partes.length === 2) return [L.clave(`${partes[1]} ${partes[0]}`)];
  return [L.clave(texto)];
}

async function migrarEstadisticas(trx, archivo, reporte) {
  const filas = await leerEstadisticas(archivo);
  const divisionId = await asegurarDivisiones(trx);

  const jugadores = await trx('jugadores as j')
    .join('usuarios as u', 'u.id', 'j.usuario_id')
    .select('u.id', 'u.dni', 'u.nombre', 'u.apellido', 'j.division_id');
  const porDni = new Map(jugadores.map((j) => [j.dni.toUpperCase(), j]));
  const porNombre = new Map();
  for (const j of jugadores) {
    const k = L.clave(`${j.nombre} ${j.apellido}`);
    porNombre.set(k, [...(porNombre.get(k) || []), j]);
  }

  const partidos = new Map();
  const cargadas = new Set();

  for (const f of filas) {
    const d = f.datos;
    let ref = `${d.jugador ?? ''} vs ${d.rival ?? ''}`;
    try {
      const fecha = L.limpiarFecha(d.fecha);
      if (!fecha) throw new Error('Falta la fecha del partido');
      if (L.vacio(d.rival)) throw new Error('Falta el rival');
      const rival = L.capitalizar(d.rival);
      const condicion = L.limpiarCondicion(d.condicion);
      const division = L.limpiarDivision(d.division);
      ref = `${fecha} ${rival} · ${d.jugador ?? d.dni}`;

      let jugador;
      if (!L.vacio(d.dni)) {
        jugador = porDni.get(L.limpiarDni(d.dni));
        if (!jugador) throw new Error(`No hay ningún jugador con DNI ${d.dni}`);
      } else {
        if (L.vacio(d.jugador)) throw new Error('Falta el jugador');
        let candidatos = clavesNombre(d.jugador).flatMap((k) => porNombre.get(k) || []);
        if (candidatos.length > 1) {
          candidatos = candidatos.filter((j) => j.division_id === divisionId[division]);
        }
        if (candidatos.length === 0) throw new Error(`No se encontró al jugador "${d.jugador}"`);
        if (candidatos.length > 1) {
          throw new Error(`Hay más de un jugador "${d.jugador}"; agregar la columna DNI`);
        }
        jugador = candidatos[0];
      }

      const metricas = {
        minutos_jugados: L.limpiarContador(d.minutos, 'Minutos'),
        tackles_positivos: L.limpiarContador(d.tacklesPositivos, 'Tackles positivos'),
        tackles_negativos: L.limpiarContador(d.tacklesNegativos, 'Tackles negativos'),
        tackles_neutros: L.limpiarContador(d.tacklesNeutros, 'Tackles neutros'),
        duelos_ganados: L.limpiarContador(d.duelosGanados, 'Duelos ganados'),
        duelos_perdidos: L.limpiarContador(d.duelosPerdidos, 'Duelos perdidos'),
        duelos_neutros: L.limpiarContador(d.duelosNeutros, 'Duelos neutros'),
        obtenciones_scrum: L.limpiarContador(d.obtencionesScrum, 'Scrum'),
        obtenciones_lineout: L.limpiarContador(d.obtencionesLineout, 'Lineout'),
        obtenciones_ruck: L.limpiarContador(d.obtencionesRuck, 'Ruck'),
        obtenciones_maul: L.limpiarContador(d.obtencionesMaul, 'Maul'),
        obtenciones_kickoff: L.limpiarContador(d.obtencionesKickoff, 'Kick-off'),
      };

      const clavePartido = `${division}|${fecha}|${L.clave(rival)}`;
      const claveFila = `${clavePartido}|${jugador.id}`;
      if (cargadas.has(claveFila))
        throw new Error('El jugador ya aparece en otra fila de este partido');

      await trx.transaction(async (sp) => {
        let partidoId = partidos.get(clavePartido);
        if (!partidoId) {
          // Mismo partido si coincide división, día y rival (sin importar tildes ni mayúsculas).
          const delDia = await sp('partidos')
            .select('id', 'rival')
            .where({ division_id: divisionId[division] })
            .whereRaw('fecha::date = ?', [fecha]);
          partidoId = delDia.find((p) => L.clave(p.rival) === L.clave(rival))?.id;
          if (!partidoId) {
            [{ id: partidoId }] = await sp('partidos')
              .insert({
                division_id: divisionId[division],
                rival,
                fecha: `${fecha}T12:00:00-03:00`,
                condicion,
                lugar: condicion === 'LOCAL' ? 'Cancha del club' : null,
                estado: 'JUGADO',
              })
              .returning('id');
          }
        }

        const yaHabia = await sp('metricas_partido')
          .where({ partido_id: partidoId, jugador_id: jugador.id })
          .first();
        if (yaHabia) {
          const error = new Error(
            'Ya había métricas cargadas para este jugador y partido; no se modifican',
          );
          error.omitida = true;
          throw error;
        }
        await sp('metricas_partido').insert({
          partido_id: partidoId,
          jugador_id: jugador.id,
          ...metricas,
        });
        partidos.set(clavePartido, partidoId);
      });

      cargadas.add(claveFila);
      reporte.agregar(archivo, f, 'IMPORTADA', '', ref);
    } catch (err) {
      reporte.agregar(archivo, f, err.omitida ? 'OMITIDA' : 'RECHAZADA', err.message, ref);
    }
  }
}

/**
 * @param {{ padron?: string, estadisticas?: string, simulacro?: boolean, db: import('knex').Knex }} opciones
 * @returns {Promise<Reporte>}
 */
async function migrar({ padron, estadisticas, simulacro = false, db }) {
  const reporte = new Reporte();
  const trx = await db.transaction();
  try {
    const { rows } = await trx.raw('SELECT CURRENT_DATE::text AS hoy');
    const hoy = rows[0].hoy;
    if (padron) await migrarPadron(trx, padron, hoy, reporte);
    if (estadisticas) await migrarEstadisticas(trx, estadisticas, reporte);
    if (simulacro) await trx.rollback();
    else await trx.commit();
  } catch (err) {
    if (!trx.isCompleted()) await trx.rollback();
    throw err;
  }
  return reporte;
}

function leerArgumentos(argv) {
  const opciones = { simulacro: false };
  const base = process.env.INIT_CWD || process.cwd();
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--simulacro') opciones.simulacro = true;
    else if (argv[i] === '--padron') opciones.padron = path.resolve(base, argv[++i] ?? '');
    else if (argv[i] === '--estadisticas')
      opciones.estadisticas = path.resolve(base, argv[++i] ?? '');
    else throw new Error(`Opción desconocida: ${argv[i]}`);
  }
  if (!opciones.padron && !opciones.estadisticas) {
    throw new Error('Indicar --padron y/o --estadisticas con la ruta al .xlsx');
  }
  for (const archivo of [opciones.padron, opciones.estadisticas].filter(Boolean)) {
    if (!fs.existsSync(archivo)) throw new Error(`No existe el archivo ${archivo}`);
  }
  return opciones;
}

async function main() {
  const opciones = leerArgumentos(process.argv.slice(2));
  const db = require('../../backend/src/db/knex');
  try {
    const reporte = await migrar({ ...opciones, db });

    const carpeta = path.join(__dirname, 'reportes');
    fs.mkdirSync(carpeta, { recursive: true });
    const sello = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    const salida = path.join(
      carpeta,
      `reporte-${sello}${opciones.simulacro ? '-simulacro' : ''}.csv`,
    );
    fs.writeFileSync(salida, reporte.aCsv());

    console.log(
      opciones.simulacro
        ? '\nSIMULACRO: no se guardó nada en la base.\n'
        : '\nMigración terminada.\n',
    );
    for (const archivo of [opciones.padron, opciones.estadisticas].filter(Boolean)) {
      console.log(path.basename(archivo));
      for (const r of ['IMPORTADA', 'IMPORTADA CON ADVERTENCIAS', 'OMITIDA', 'RECHAZADA']) {
        console.log(`  ${r.padEnd(28)} ${reporte.contar(archivo, r)}`);
      }
    }
    console.log(`\nReporte fila por fila: ${salida}`);
  } finally {
    await db.destroy();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  });
}

module.exports = { migrar, Reporte };
