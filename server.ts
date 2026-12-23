import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { errorHandler, securityHeaders, strictCors } from './server/middleware.ts';
import authRoutes from './server/routes/auth.ts';
import academicsRoutes from './server/routes/academics.ts';
import attendanceRoutes from './server/routes/attendance.ts';
import analyticsRoutes from './server/routes/analytics.ts';
import { nowUtcIso } from './server/security.ts';

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(securityHeaders);
  app.use(strictCors);
  app.use(express.json({ limit: '1mb' }));

  // Liveness endpoint
  app.get('/api/v1/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'smartattend-api',
      version: '1.0.0',
      timestamp: nowUtcIso(),
    });
  });

  // Mount SmartAttend v1 REST API routers
  app.use('/api/v1', authRoutes);
  app.use('/api/v1', academicsRoutes);
  app.use('/api/v1', attendanceRoutes);
  app.use('/api/v1', analyticsRoutes);

  // Unknown API route handler
  app.use('/api', (_req, res) => {
    res.status(404).json({
      error: {
        code: 'ROUTE_NOT_FOUND',
        message: 'API endpoint not found. See GET /api/v1/openapi.json for available routes.',
      },
    });
  });

  // API error handler
  app.use('/api', errorHandler);

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.resolve(distDir, 'index.html'));
      });
    }
  }

  app.use(errorHandler);

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SmartAttend server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start SmartAttend server:', err);
  process.exit(1);
});
