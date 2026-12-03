// Normalización de los datos que vienen de las planillas del club.
// Cada función devuelve el valor limpio o lanza un Error con el motivo, que va al reporte.

const sinTildes = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '');

// Para comparar textos: minúsculas, sin tildes ni signos y con un solo espacio.
const clave = (s) =>
  sinTildes(String(s ?? ''))
    .toLowerCase()
    .replace(/[^a-z0-9ñ ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const vacio = (v) => v === null || v === undefined || String(v).trim() === '';

// "RODRÍGUEZ" -> "Rodríguez", "juan cruz" -> "Juan Cruz"
const capitalizar = (s) =>
  String(s)
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .replace(/(^|[\s'-])(\p{L})/gu, (_, sep, letra) => sep + letra.toUpperCase());

// Acepta "Apellido, Nombre" o columnas separadas.
function limpiarNombre({ apellidoNombre, apellido, nombre }) {
  if (!vacio(apellido) && !vacio(nombre)) {
    return { apellido: capitalizar(apellido), nombre: capitalizar(nombre) };
  }
  if (vacio(apellidoNombre)) throw new Error('Falta el nombre');
  const partes = String(apellidoNombre).split(',');
  if (partes.length !== 2 || vacio(partes[0]) || vacio(partes[1])) {
    throw new Error(
      `No se puede separar apellido y nombre de "${apellidoNombre}" (usar "Apellido, Nombre")`,
    );
  }
  return { apellido: capitalizar(partes[0]), nombre: capitalizar(partes[1]) };
}

// "30.123.456", "30 123 456" o 30123456 (número) -> "30123456". Pasaportes alfanuméricos.
function limpiarDni(valor) {
  if (vacio(valor)) throw new Error('Falta el DNI');
  const dni = String(valor)
    .replace(/[.\s-]/g, '')
    .toUpperCase();
  if (!/^[A-Z0-9]{6,15}$/.test(dni)) throw new Error(`DNI inválido: "${valor}"`);
  return dni;
}

const iso = (anio, mes, dia) => {
  const d = new Date(Date.UTC(anio, mes - 1, dia));
  if (d.getUTCFullYear() !== anio || d.getUTCMonth() !== mes - 1 || d.getUTCDate() !== dia) {
    return null;
  }
  return d.toISOString().slice(0, 10);
};

// Celda de fecha de Excel (Date), "dd/mm/aaaa", "d-m-aa" o "aaaa-mm-dd" -> "aaaa-mm-dd".
function limpiarFecha(valor) {
  if (vacio(valor)) return null;
  if (valor instanceof Date) {
    if (Number.isNaN(valor.getTime())) throw new Error('Fecha inválida');
    return valor.toISOString().slice(0, 10);
  }
  const texto = String(valor).trim();
  let m = texto.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  let fecha = m && iso(Number(m[1]), Number(m[2]), Number(m[3]));
  if (!m) {
    m = texto.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/);
    if (m) {
      let anio = Number(m[3]);
      // Años de dos dígitos: 00-30 son 2000-2030, el resto 1900.
      if (m[3].length === 2) anio += anio <= 30 ? 2000 : 1900;
      fecha = iso(anio, Number(m[2]), Number(m[1]));
    }
  }
  if (!fecha) throw new Error(`Fecha inválida: "${texto}"`);
  return fecha;
}

function limpiarEmail(valor) {
  if (vacio(valor)) return null;
  const email = String(valor).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error(`Correo inválido: "${valor}"`);
  return email;
}

function limpiarTelefono(valor) {
  if (vacio(valor)) return null;
  return String(valor).trim().replace(/\s+/g, ' ').slice(0, 40);
}

const DIVISIONES = {
  'Plantel Superior': ['plantel superior', 'ps', 'superior', 'primera', 'mayores', 'plantel'],
  M19: ['m19', 'm 19', 'menores 19', 'sub 19', 'juveniles'],
  M17: ['m17', 'm 17', 'menores 17', 'sub 17'],
  M15: ['m15', 'm 15', 'menores 15', 'sub 15'],
};
function limpiarDivision(valor) {
  const k = clave(valor);
  for (const [division, alias] of Object.entries(DIVISIONES)) {
    if (alias.includes(k)) return division;
  }
  throw new Error(vacio(valor) ? 'Falta la división' : `División desconocida: "${valor}"`);
}

const PUESTOS = {
  Pilar: ['pilar', 'pilar izquierdo', 'pilar derecho', '1', '3'],
  Hooker: ['hooker', 'hoocker', 'talonador', '2'],
  'Segunda línea': ['segunda linea', '2da linea', '2da', 'segunda', '4', '5'],
  Ala: ['ala', 'tercera linea ala', 'flanker', '6', '7'],
  Octavo: ['octavo', '8'],
  'Medio scrum': ['medio scrum', 'medio', 'scrum half', '9'],
  Apertura: ['apertura', 'apertura 10', '10'],
  Centro: ['centro', 'primer centro', 'segundo centro', '12', '13'],
  Wing: ['wing', 'ala tres cuartos', '11', '14'],
  Fullback: ['fullback', 'full back', 'full', 'fb', '15'],
};
// Devuelve { puesto, advertencia }: un puesto que no se reconoce no rechaza la fila.
function limpiarPuesto(valor) {
  if (vacio(valor)) return { puesto: null };
  const k = clave(valor);
  for (const [puesto, alias] of Object.entries(PUESTOS)) {
    if (alias.includes(k)) return { puesto };
  }
  return { puesto: null, advertencia: `Puesto desconocido: "${valor}" (se deja vacío)` };
}

function limpiarNroSocio(valor) {
  if (vacio(valor)) return null;
  const n = Number(String(valor).replace(/[^\d]/g, ''));
  if (!Number.isInteger(n) || n <= 0) throw new Error(`N° de socio inválido: "${valor}"`);
  return n;
}

// Contadores de la planilla de estadísticas: vacío = 0.
function limpiarContador(valor, campo) {
  if (vacio(valor)) return 0;
  const n = Number(String(valor).replace(',', '.'));
  if (!Number.isInteger(n) || n < 0) throw new Error(`${campo} inválido: "${valor}"`);
  return n;
}

function limpiarCondicion(valor) {
  const k = clave(valor);
  if (['l', 'local'].includes(k)) return 'LOCAL';
  if (['v', 'visitante', 'visita'].includes(k)) return 'VISITANTE';
  throw new Error(
    vacio(valor) ? 'Falta si fue local o visitante' : `Condición inválida: "${valor}"`,
  );
}

const sumarDias = (fechaISO, dias) => {
  const d = new Date(`${fechaISO}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
};

// Días de vigencia de un retraso o una colaboración si la observación no dice hasta cuándo.
const VIGENCIA_DIAS = 30;

/**
 * Convierte el texto libre de la columna Observaciones en una excepción o una baja.
 * Reglas, en orden: baja > beca > colaboración > retraso. "hasta dd/mm[/aaaa]" fija la fecha fin.
 *
 * @param {string} texto
 * @param {string} hoy  fecha de la migración (aaaa-mm-dd)
 * @returns {{ baja?: true, excepcion?: { tipo, fechaInicio, fechaFin, observacion }, sinRegla?: true } | null}
 */
function interpretarObservacion(texto, hoy) {
  if (vacio(texto)) return null;
  const original = String(texto).trim();
  const k = clave(original);

  if (/\b(baja|dejo|no juega mas|se fue)\b/.test(k)) return { baja: true };

  let tipo = null;
  if (/\bbecad?[oa]?\b/.test(k)) tipo = 'BECA';
  else if (/\b(buffet|cancha|colabora\w*|ayuda\w*|trabaja\w*)\b/.test(k)) tipo = 'COLABORACION';
  else if (/\b(retras\w*|atrasad\w*|paga\w*|avis\w*|demora\w*|despues|proxima semana)\b/.test(k)) {
    tipo = 'RETRASO_CONTEMPLADO';
  }
  if (!tipo) return { sinRegla: true };

  let fechaFin = null;
  const hasta = original.match(/hasta(?: el)? (\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{2,4}))?/i);
  if (hasta) {
    const anioHoy = Number(hoy.slice(0, 4));
    let anio = hasta[3] ? Number(hasta[3]) : anioHoy;
    if (anio < 100) anio += 2000;
    fechaFin = iso(anio, Number(hasta[2]), Number(hasta[1]));
    // "hasta 15/01" escrito en diciembre es del año que viene.
    if (fechaFin && !hasta[3] && fechaFin < hoy)
      fechaFin = iso(anio + 1, Number(hasta[2]), Number(hasta[1]));
  }
  if (!fechaFin && tipo !== 'BECA') fechaFin = sumarDias(hoy, VIGENCIA_DIAS);

  return { excepcion: { tipo, fechaInicio: hoy, fechaFin, observacion: original } };
}

module.exports = {
  clave,
  vacio,
  capitalizar,
  limpiarNombre,
  limpiarDni,
  limpiarFecha,
  limpiarEmail,
  limpiarTelefono,
  limpiarDivision,
  limpiarPuesto,
  limpiarNroSocio,
  limpiarContador,
  limpiarCondicion,
  interpretarObservacion,
  VIGENCIA_DIAS,
};
