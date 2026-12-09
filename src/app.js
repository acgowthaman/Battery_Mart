import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { config } from './lib/config.js';
import { errorHandler } from './lib/http.js';
import { prisma } from './lib/db.js';
import { configureWeb, createWebRouter } from './routes/web.js';
import auth from './routes/auth.js';
import products from './routes/products.js';
import cart from './routes/cart.js';
import checkout from './routes/checkout.js';
import payments from './routes/payments.js';
import webhookRouter from './routes/webhooks.js';
import orders from './routes/orders.js';
import admin from './routes/admin.js';
import swaggerUi from 'swagger-ui-express';
import { existsSync, readFileSync } from 'node:fs';
export const app = express();
app.disable('x-powered-by');
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      // Website: product photos may be hosted anywhere over https (the admin API accepts any image URL).
      'img-src': ["'self'", 'data:', 'https:'],
      // Helmet's default upgrades every request to https, which breaks http://localhost development.
      // It stays on in production.
      ...(process.env.NODE_ENV === 'production' ? {} : { 'upgrade-insecure-requests': null }),
    },
  },
}));
app.use(cors({ origin: config.corsOrigin.split(',').map(s => s.trim()) }));
// Website: EJS view engine and static files (public/). The pages themselves are mounted below.
configureWeb(app);
app.use('/api/webhooks', express.raw({ type: 'application/json', limit: '256kb' }), webhookRouter);
app.use(express.json({ limit: '64kb' }));
// Swagger documentation - development only
if (process.env.NODE_ENV !== 'production') {
  const swaggerFile = new URL(
    '../swagger-output.json',
    import.meta.url
  );

  if (existsSync(swaggerFile)) {
    const swaggerDocument = JSON.parse(
      readFileSync(swaggerFile, 'utf8')
    );

    app.use(
      '/api-docs',
      (req, res, next) => {
        // Allow Swagger UI's inline scripts in development.
        res.removeHeader('Content-Security-Policy');
        next();
      },
      swaggerUi.serve,
      swaggerUi.setup(swaggerDocument, {
        swaggerOptions: {
          persistAuthorization: true,
        },
      })
    );

    app.get('/api-docs.json', (req, res) => {
      res.json(swaggerDocument);
    });
  }
}
app.use('/api', rateLimit({ windowMs: 15 * 60 * 1000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false }));
app.use('/api/auth', rateLimit({ windowMs: 15 * 60 * 1000, limit: 30 }), auth);
app.use('/api/products', products);
app.use('/api/cart', cart);
app.use('/api/checkout', checkout);
app.use('/api/payments', payments);
app.use('/api/orders', orders);
app.use('/api/admin', admin);
app.get('/health', (req, res) => {
  /* #swagger.tags = ['Health'] */
  /* #swagger.summary = 'Check API server health' */

  res.json({ ok: true });
});
// Website pages. Mounted after every API route so /api/* behaviour is unchanged,
// and before the JSON 404 below (the web router leaves unknown /api paths to it).
app.use(createWebRouter(prisma));
app.use((req, res) => res.status(404).json({ error: 'Route not found' }));
app.use(errorHandler);
