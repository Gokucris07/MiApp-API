import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import dotenv from 'dotenv';
import authRoutes from './routes/auth.routes';
import storesRoutes from './routes/stores.routes';
import membershipsRoutes from './routes/memberships.routes';
import transactionsRoutes from './routes/transactions.routes';
import ticketsRoutes from './routes/tickets.routes';
import redemptionsRoutes from './routes/redemptions.routes';
import usersRoutes from './routes/users.routes';
import { initSentry } from './utils/sentry';
dotenv.config();
initSentry();

const app = express();

// Render/Railway ponen un proxy delante: necesario para que el rate limit vea la IP real
app.set('trust proxy', 1);
app.use(helmet());
app.use(cors());
app.use(express.json());

app.use('/auth', authRoutes);
app.use('/stores', storesRoutes);
app.use('/memberships', membershipsRoutes);
app.use('/transactions', transactionsRoutes);
app.use('/tickets', ticketsRoutes);
app.use('/redemptions', redemptionsRoutes);
app.use('/users', usersRoutes);

app.get('/health', (req, res) => {
  res.status(200).json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    version: '1.1.0'
  });
});

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`🚀 ScanEat API corriendo en http://localhost:${PORT}`);
});

export default app;