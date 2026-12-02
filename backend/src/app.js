const express = require('express');
const cors = require('cors');
const healthRoutes = require('./routes/health');
const authRoutes = require('./routes/auth');
const cuentaCorrienteRoutes = require('./routes/cuentaCorriente');
const { notFound, errorHandler } = require('./middlewares/errorHandler');

const app = express();

app.use(cors({ origin: process.env.CORS_ORIGIN || 'http://localhost:5173' }));
app.use(express.json());

app.use('/api/health', healthRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/cuenta-corriente', cuentaCorrienteRoutes);

app.use(notFound);
app.use(errorHandler);

module.exports = app;
