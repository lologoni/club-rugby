const { Router } = require('express');
const db = require('../db/knex');
const { requireAuth } = require('../middlewares/auth');

const router = Router();

router.get('/', requireAuth, async (req, res) => {
  res.json({ divisiones: await db('divisiones').select('id', 'nombre').orderBy('id') });
});

module.exports = router;
