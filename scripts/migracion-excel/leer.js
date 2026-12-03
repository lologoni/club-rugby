// Lectura de planillas .xlsx: busca la fila de encabezados aunque haya títulos arriba
// y las columnas estén en otro orden, y devuelve una fila por objeto con claves fijas.

const path = require('path');
const { createRequire } = require('module');
const { clave } = require('./limpieza');

// Las dependencias están instaladas en backend/.
const requireBackend = createRequire(path.join(__dirname, '../../backend/package.json'));
const ExcelJS = requireBackend('exceljs');

// Cuántas filas se revisan buscando los encabezados.
const FILAS_ENCABEZADO = 10;

// Valor "plano" de una celda: ExcelJS devuelve objetos para links, fórmulas y texto con formato.
function valorDe(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v;
  if (typeof v === 'object') {
    if ('result' in v) return valorDe(v.result);
    if ('text' in v) return v.text;
    if (Array.isArray(v.richText)) return v.richText.map((t) => t.text).join('');
    if ('error' in v) return null;
  }
  return v;
}

/**
 * @param {string} archivo  ruta al .xlsx
 * @param {Record<string, string[]>} columnas  campo -> encabezados aceptados (en formato clave())
 * @param {string[]} obligatorias  campos sin los cuales la hoja no se puede leer
 * @returns {Promise<Array<{ hoja: string, fila: number, datos: Record<string, any> }>>}
 */
async function leerPlanilla(archivo, columnas, obligatorias) {
  const libro = new ExcelJS.Workbook();
  await libro.xlsx.readFile(archivo);

  const filas = [];
  let hojasLeidas = 0;
  for (const hoja of libro.worksheets) {
    let encabezado = null;
    for (let n = 1; n <= Math.min(FILAS_ENCABEZADO, hoja.rowCount); n++) {
      const mapa = {};
      hoja.getRow(n).eachCell((celda, col) => {
        const k = clave(valorDe(celda.value));
        for (const [campo, alias] of Object.entries(columnas)) {
          if (!(campo in mapa) && alias.includes(k)) mapa[campo] = col;
        }
      });
      if (obligatorias.every((c) => c in mapa)) {
        encabezado = { fila: n, mapa };
        break;
      }
    }
    if (!encabezado) continue;
    hojasLeidas++;

    for (let n = encabezado.fila + 1; n <= hoja.rowCount; n++) {
      const row = hoja.getRow(n);
      const datos = {};
      for (const [campo, col] of Object.entries(encabezado.mapa)) {
        const v = valorDe(row.getCell(col).value);
        datos[campo] = typeof v === 'string' ? v.trim() : v;
      }
      if (Object.values(datos).every((v) => v === null || v === '')) continue;
      filas.push({ hoja: hoja.name, fila: n, datos });
    }
  }
  if (!hojasLeidas) {
    throw new Error(
      `${path.basename(archivo)}: ninguna hoja tiene los encabezados ${obligatorias.join(', ')}`,
    );
  }
  return filas;
}

const COLUMNAS_PADRON = {
  apellidoNombre: ['apellido y nombre', 'apellido y nombres', 'jugador', 'nombre completo'],
  apellido: ['apellido', 'apellidos'],
  nombre: ['nombre', 'nombres'],
  dni: ['dni', 'documento', 'dni pasaporte', 'nro documento', 'n documento'],
  fechaNacimiento: ['fecha de nacimiento', 'fecha nacimiento', 'fecha nac', 'f nac', 'nacimiento'],
  telefono: ['telefono', 'tel', 'celular', 'contacto', 'telefono contacto'],
  email: ['email', 'e mail', 'mail', 'correo', 'correo electronico'],
  division: ['division', 'categoria', 'plantel'],
  puesto: ['puesto', 'posicion'],
  nroSocio: ['n socio', 'nro socio', 'numero de socio', 'n de socio', 'socio'],
  observaciones: ['observaciones', 'observacion', 'obs', 'notas'],
};

const COLUMNAS_ESTADISTICAS = {
  fecha: ['fecha', 'fecha partido'],
  rival: ['rival', 'contra', 'vs'],
  condicion: ['condicion', 'local visitante', 'l v', 'localia'],
  division: ['division', 'categoria', 'plantel'],
  jugador: ['jugador', 'apellido y nombre', 'nombre'],
  dni: ['dni', 'documento'],
  minutos: ['minutos', 'min', 'minutos jugados'],
  // Los encabezados se comparan sin signos: "Tackles +" y "Tackles -" no se pueden distinguir.
  tacklesPositivos: ['tackles positivos', 'tackle positivo', 'tackles pos'],
  tacklesNegativos: ['tackles negativos', 'tackle negativo', 'tackles neg'],
  tacklesNeutros: ['tackles neutros', 'tackle neutro', 'tackles neu'],
  duelosGanados: ['duelos ganados', 'duelo ganado', 'duelos g'],
  duelosPerdidos: ['duelos perdidos', 'duelo perdido', 'duelos p'],
  duelosNeutros: ['duelos neutros', 'duelo neutro', 'duelos n'],
  obtencionesScrum: ['scrum', 'obtencion scrum', 'obtenciones scrum'],
  obtencionesLineout: ['lineout', 'line', 'obtencion lineout', 'obtenciones lineout'],
  obtencionesRuck: ['ruck', 'obtencion ruck', 'obtenciones ruck'],
  obtencionesMaul: ['maul', 'obtencion maul', 'obtenciones maul'],
  obtencionesKickoff: ['kick off', 'kickoff', 'obtencion kick off', 'obtenciones kick off'],
};

const leerPadron = (archivo) => leerPlanilla(archivo, COLUMNAS_PADRON, ['dni', 'division']);
const leerEstadisticas = (archivo) =>
  leerPlanilla(archivo, COLUMNAS_ESTADISTICAS, ['fecha', 'rival', 'jugador']);

module.exports = { leerPadron, leerEstadisticas, valorDe, requireBackend };
