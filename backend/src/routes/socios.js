const { Router } = require('express');
const { z } = require('zod');
const db = require('../db/knex');
const { HttpError } = require('../middlewares/errorHandler');
const { validate, opcional } = require('../middlewares/validate');
const { requireAuth, requireRole } = require('../middlewares/auth');
const { camposPersona, errorDuplicado } = require('../schemas/usuario');
const { listarSocios, obtenerSocio } = require('../services/socios');
const { resumenJugador } = require('../services/metricas');

const router = Router();
const STAFF = ['TESORERO', 'ANALISTA', 'ENTRENADOR'];

const filtrosSchema = z.object({
  busqueda: opcional(z.string().trim().max(80)),
  divisionId: opcional(z.coerce.number().int().positive()),
  estado: opcional(z.enum(['AL_DIA', 'MOROSO', 'EXCEPTUADO'], 'Estado inválido')),
  incluirBajas: opcional(z.enum(['true', 'false'])).transform((v) => v === 'true'),
});

const edicionSchema = z.object(camposPersona).partial();

function idDe(req) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'Socio no encontrado');
  return id;
}

async function socioOError(id) {
  const socio = await obtenerSocio(id);
  if (!socio) throw new HttpError(404, 'Socio no encontrado');
  return socio;
}

router.use(requireAuth);

router.get('/', requireRole(...STAFF), async (req, res) => {
  const filtros = filtrosSchema.safeParse(req.query);
  if (!filtros.success) {
    throw new HttpError(400, 'Filtros inválidos', z.flattenError(filtros.error).fieldErrors);
  }
  res.json({ socios: await listarSocios(filtros.data) });
});

// El staff ve cualquier socio; un jugador solo lo suyo.
function idPropioOStaff(req) {
  const id = idDe(req);
  if (!STAFF.includes(req.usuario.rol) && req.usuario.id !== id) {
    throw new HttpError(403, 'No tenés permiso para esta acción');
  }
  return id;
}

router.get('/:id', async (req, res) => {
  res.json({ socio: await socioOError(idPropioOStaff(req)) });
});

router.get('/:id/metricas', async (req, res) => {
  const id = idPropioOStaff(req);
  await socioOError(id);
  res.json(await resumenJugador(id));
});

// Cambiar el DNI no cambia la contraseña.
router.patch('/:id', requireRole('TESORERO'), validate(edicionSchema), async (req, res) => {
  const id = idDe(req);
  await socioOError(id);
  const d = req.body;

  try {
    // Knex ignora las claves undefined, así que solo se actualiza lo que vino.
    await db.transaction(async (trx) => {
      if (d.divisionId) {
        const division = await trx('divisiones').where({ id: d.divisionId }).first();
        if (!division) throw new HttpError(400, 'La división no existe');
      }
      await trx('usuarios').where({ id }).update({
        nombre: d.nombre,
        apellido: d.apellido,
        dni: d.dni,
        email: d.email,
        telefono: d.telefono,
        fecha_nacimiento: d.fechaNacimiento,
        updated_at: trx.fn.now(),
      });
      if (d.divisionId || d.puesto !== undefined) {
        await trx('jugadores')
          .where({ usuario_id: id })
          .update({ division_id: d.divisionId, puesto: d.puesto });
      }
    });
  } catch (err) {
    throw errorDuplicado(err);
  }

  res.json({ socio: await obtenerSocio(id) });
});

// Baja lógica (RNF-04): nunca se borra; no se permite con deuda o préstamo activo.
router.patch('/:id/baja', requireRole('TESORERO'), async (req, res) => {
  const id = idDe(req);
  const socio = await socioOError(id);

  if (socio.estado === 'INACTIVO') throw new HttpError(409, 'El socio ya está dado de baja');
  if (socio.deuda > 0) {
    throw new HttpError(409, `El socio tiene una deuda de $${socio.deuda}`, {
      deuda: socio.deuda,
    });
  }
  const prestamo = await db('prestamos').where({ entrenador_id: id, estado: 'ACTIVO' }).first();
  if (prestamo) throw new HttpError(409, 'El socio tiene un préstamo de material sin devolver');

  await db('usuarios')
    .where({ id })
    .update({ estado: 'INACTIVO', fecha_baja: db.raw('CURRENT_DATE'), updated_at: db.fn.now() });
  res.json({ socio: await obtenerSocio(id) });
});

module.exports = router;
