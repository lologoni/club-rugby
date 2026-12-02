const { Router } = require('express');
const { z } = require('zod');
const { HttpError } = require('../middlewares/errorHandler');
const { validate, opcional } = require('../middlewares/validate');
const { requireAuth, requireRole } = require('../middlewares/auth');
const cc = require('../services/cuentaCorriente');

const router = Router();

const periodo = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Período inválido (AAAA-MM)');
const monto = z.coerce.number().positive('El monto debe ser mayor a 0').max(10_000_000);

const generarSchema = z.object({
  periodo,
  monto,
  fechaVencimiento: opcional(z.iso.date('Fecha inválida (AAAA-MM-DD)')),
});

const excepcionSchema = z
  .object({
    tipo: z.enum(['BECA', 'RETRASO_CONTEMPLADO', 'COLABORACION'], 'El motivo es obligatorio'),
    fechaInicio: opcional(z.iso.date('Fecha inválida (AAAA-MM-DD)')),
    fechaFin: opcional(z.iso.date('Fecha inválida (AAAA-MM-DD)')),
    observacion: opcional(z.string().trim().max(500)),
  })
  .refine((d) => !d.fechaInicio || !d.fechaFin || d.fechaFin >= d.fechaInicio, {
    message: 'La fecha hasta no puede ser anterior a la fecha desde',
    path: ['fechaFin'],
  });

const pagoManualSchema = z.object({
  monto,
  metodoPago: z.enum(['EFECTIVO', 'TRANSFERENCIA'], 'Método de pago inválido'),
  fecha: opcional(z.iso.date('Fecha inválida (AAAA-MM-DD)')),
});

function idDe(valor, mensaje) {
  const id = Number(valor);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, mensaje);
  return id;
}

router.use(requireAuth);

// Dashboard del tesorero.
router.get('/resumen', requireRole('TESORERO'), async (req, res) => {
  const filtro = opcional(periodo).safeParse(req.query.periodo);
  if (!filtro.success) throw new HttpError(400, 'Período inválido (AAAA-MM)');
  res.json(await cc.resumenFinanciero(filtro.data));
});

// "Generar cuotas del mes".
router.post(
  '/cuotas/generar',
  requireRole('TESORERO'),
  validate(generarSchema),
  async (req, res) => {
    res.status(201).json(await cc.generarCuotas(req.body));
  },
);

// Pago en efectivo o transferencia que carga el tesorero.
router.post(
  '/cuotas/:cuotaId/pagos',
  requireRole('TESORERO'),
  validate(pagoManualSchema),
  async (req, res) => {
    const cuotaId = idDe(req.params.cuotaId, 'Cuota no encontrada');
    const resultado = await cc.registrarPago(cuotaId, {
      ...req.body,
      fecha: req.body.fecha ? `${req.body.fecha}T12:00:00-03:00` : undefined,
      estadoTransaccion: 'APROBADO',
      registradoPor: req.usuario.id,
    });
    res.status(201).json(resultado);
  },
);

router.patch('/excepciones/:id/anular', requireRole('TESORERO'), async (req, res) => {
  res.json(await cc.anularExcepcion(idDe(req.params.id, 'Excepción no encontrada')));
});

// Historial: el tesorero ve cualquier socio; un jugador solo el suyo.
router.get('/:socioId', async (req, res) => {
  const socioId = idDe(req.params.socioId, 'Socio no encontrado');
  if (req.usuario.rol !== 'TESORERO' && req.usuario.id !== socioId) {
    throw new HttpError(403, 'No tenés permiso para esta acción');
  }
  res.json(await cc.obtenerCuentaCorriente(socioId));
});

router.post(
  '/:socioId/excepciones',
  requireRole('TESORERO'),
  validate(excepcionSchema),
  async (req, res) => {
    const socioId = idDe(req.params.socioId, 'Socio no encontrado');
    res.status(201).json(await cc.registrarExcepcion(socioId, req.body, req.usuario.id));
  },
);

module.exports = router;
