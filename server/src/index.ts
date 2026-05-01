import 'dotenv/config';
import express from 'express';
import { createServer } from 'http';
import { Server as SocketServer } from 'socket.io';
import cors from 'cors';
import { authMiddleware } from './middleware/auth';
import { createAuthRouter } from './routes/auth';
import { createOrdersRouter } from './routes/orders';
import { createUsersRouter } from './routes/users';
import { createAnalyticsRouter } from './routes/analytics';
import { createMarketRouter } from './routes/market';
import { createVouchersRouter } from './routes/vouchers';
import { createSolanaRpcRouter } from './routes/solana-rpc';
import { createStripeWebhooksRouter } from './routes/stripe-webhooks';
import { setupSocketHandlers } from './socket/handlers';

// Import db to trigger schema creation
import './db/connection';

// Process-level error handlers: log then exit so Render restarts the service automatically
function exitAfterLog(code: number) {
  setTimeout(() => process.exit(code), 1000); // allow logs to flush
}

process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err);
  exitAfterLog(1);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('[unhandledRejection]', { reason, promise: String(promise) });
  exitAfterLog(1);
});

const app = express();
const server = createServer(app);

const io = new SocketServer(server, {
  cors: {
    origin: process.env.CLIENT_ORIGIN || 'http://localhost:3000',
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
  },
});

app.use(cors({ origin: process.env.CLIENT_ORIGIN || 'http://localhost:3000' }));

// Stripe webhooks MUST be registered BEFORE express.json() because Stripe's
// signature scheme verifies the raw request body byte-for-byte. The router
// applies its own express.raw() middleware at the route level. authMiddleware
// is also intentionally bypassed here because Stripe authenticates the call
// via the signature, not via our own auth header.
app.use('/api/webhooks/stripe', createStripeWebhooksRouter(io));

app.use(express.json());
app.use(authMiddleware);

app.use('/api/auth', createAuthRouter());
app.use('/api/orders', createOrdersRouter(io));
app.use('/api/users', createUsersRouter());
app.use('/api/analytics', createAnalyticsRouter());
app.use('/api/market', createMarketRouter());
app.use('/api/vouchers', createVouchersRouter(io));
app.use('/api/solana-rpc', createSolanaRpcRouter());

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Socket.io
setupSocketHandlers(io);

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
