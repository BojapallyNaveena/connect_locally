import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import http from 'http';
import { Server } from 'socket.io';
import sequelize from './config/db.js';

dotenv.config();

// Prevent crashes from uncaught errors
process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception (server kept alive):', err.message);
});
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled Rejection (server kept alive):', reason);
});

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});
const PORT = process.env.PORT || 5000;

// Socket.io Integration
io.on('connection', (socket) => {
  socket.on('join_chat', (userId) => {
    socket.join(userId.toString());
  });

  socket.on('send_message', (data) => {
    io.to(data.receiverId.toString()).emit('receive_message', data);
  });

  socket.on('disconnect', () => {});
});

// Middleware
const allowedOrigins = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(',').map((origin) => origin.trim()).filter(Boolean)
  : null;

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || !allowedOrigins || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(new Error('Not allowed by CORS'));
    },
    credentials: true
  })
);
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

import authRoutes from './routes/auth.js';
import jobRoutes from './routes/jobs.js';
import messageRoutes from './routes/messages.js';
import reviewRoutes from './routes/reviews.js';
import paymentRoutes from './routes/payments.js';
import applicationRoutes from './routes/applications.js';
import ragRoutes from './routes/rag.js';
import n8nRoutes from './routes/n8n.js';
import './models/index.js';

let dbReadyPromise = null;

export const ensureDbReady = async () => {
  if (!dbReadyPromise) {
    dbReadyPromise = (async () => {
      await sequelize.authenticate();
      const useAlter = !process.env.VERCEL && sequelize.getDialect() === 'mysql';
      await sequelize.sync(useAlter ? { alter: true } : {});
      console.log(`Database connected and synced (${sequelize.getDialect()})`);
    })().catch((err) => {
      dbReadyPromise = null;
      throw err;
    });
  }
  return dbReadyPromise;
};

const formatErrorMessage = (err) =>
  err?.message ||
  (Array.isArray(err?.errors) ? err.errors.map((e) => e.message).filter(Boolean).join('; ') : '') ||
  String(err);

app.get('/api/health', async (req, res) => {
  try {
    await ensureDbReady();
    res.status(200).json({ ok: true, dialect: sequelize.getDialect() });
  } catch (err) {
    res.status(500).json({ ok: false, dialect: sequelize.getDialect(), error: formatErrorMessage(err) });
  }
});

// Ensure DB is connected and synced before handling API requests (important for Vercel cold starts)
app.use('/api', async (req, res, next) => {
  try {
    await ensureDbReady();
    next();
  } catch (err) {
    console.error('Database connection error:', err);
    res.status(500).json({
      message: 'Database connection failed',
      error: formatErrorMessage(err)
    });
  }
});

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/jobs', jobRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/reviews', reviewRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/applications', applicationRoutes);
app.use('/api/rag', ragRoutes);
app.use('/api/n8n', n8nRoutes);

app.get('/', (req, res) => {
  res.send(`HyperLocal Connect API is running with ${sequelize.getDialect()}...`);
});

// Only start the HTTP/Socket.io listener outside Vercel's serverless runtime
if (!process.env.VERCEL) {
  ensureDbReady()
    .then(() => {
      server.listen(PORT, () => {
        console.log(`Server is running on port ${PORT}`);
      });
    })
    .catch((err) => {
      console.error('MySQL connection error:', err);
    });
}

export default app;
