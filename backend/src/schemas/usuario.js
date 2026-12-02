const { z } = require('zod');
const { HttpError } = require('../middlewares/errorHandler');
const { opcional } = require('../middlewares/validate');

const email = z.string().trim().toLowerCase().pipe(z.email('Correo inválido'));

// Datos personales que comparten el alta (POST /auth/register) y la edición de socios.
const camposPersona = {
  nombre: z.string().trim().min(1, 'Obligatorio').max(80),
  apellido: z.string().trim().min(1, 'Obligatorio').max(80),
  // Se aceptan puntos y espacios ("30.123.456") y se guarda sin ellos.
  dni: z
    .string()
    .transform((s) => s.replace(/[.\s]/g, ''))
    .pipe(z.string().regex(/^[A-Za-z0-9]{6,15}$/, 'DNI o pasaporte inválido')),
  email,
  telefono: opcional(z.string().trim().max(40)),
  fechaNacimiento: opcional(z.iso.date('Fecha inválida (AAAA-MM-DD)')),
  divisionId: opcional(z.coerce.number().int().positive()),
  puesto: opcional(z.string().trim().max(30)),
};

// Traduce el error de unique de Postgres a un 409 legible.
function errorDuplicado(err) {
  if (err.code === '23505' && /dni|email/.test(err.constraint)) {
    const campo = err.constraint.includes('dni') ? 'DNI' : 'correo';
    return new HttpError(409, `Ya existe un usuario con ese ${campo}`);
  }
  return err;
}

module.exports = { email, camposPersona, errorDuplicado };
