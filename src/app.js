import express from 'express';
import helmet from 'helmet';
import { prisma } from './lib/db.js';
import { errorHandler } from './lib/http.js';
import { createAdminRouter } from './routes/admin-pages.js';
import { configureWeb, createWebRouter } from './routes/web.js';

export const app = express();
app.disable('x-powered-by');

// Behind a reverse proxy such as nginx the app must trust it, so visitor addresses (used by the
// admin login limits) are the real ones and requests count as secure. TRUST_PROXY is the number
// of proxies in front of the app; in production it defaults to 1.
const trustProxy = process.env.TRUST_PROXY ?? (process.env.NODE_ENV === 'production' ? '1' : '');
if (/^\d+$/.test(trustProxy) && Number(trustProxy) > 0) app.set('trust proxy', Number(trustProxy));
else if (trustProxy && !['0', 'false'].includes(trustProxy)) app.set('trust proxy', trustProxy);

app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      // Product photos may be hosted anywhere over https (the admin form accepts any https image link).
      'img-src': ["'self'", 'data:', 'https:'],
      // Helmet's default upgrades every request to https, which breaks http://localhost development.
      // It stays on in production.
      ...(process.env.NODE_ENV === 'production' ? {} : { 'upgrade-insecure-requests': null }),
    },
  },
}));

// EJS view engine and static files (public/).
configureWeb(app);

app.get('/health', (req, res) => res.json({ ok: true }));

// Admin pages. Mounted before the website's catch-all 404. They stay switched off (normal 404)
// until ADMIN_PASSWORD_HASH, ADMIN_TOTP_SECRET and SESSION_SECRET are all set.
app.use('/admin', createAdminRouter({ db: prisma }));

// Website pages.
app.use(createWebRouter(prisma));

app.use((req, res) => res.status(404).type('text/plain').send('Page not found.'));
app.use(errorHandler);
