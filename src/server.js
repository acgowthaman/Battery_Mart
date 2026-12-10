import { app } from './app.js';
import { prisma } from './lib/db.js';
import { config } from './lib/config.js';
import { expireReservations } from './services/orders.js';
import { ensureShopFile } from './lib/shop-store.js';
// First start after this change: build data/shop.json from the SHOP_* settings so nothing is lost.
await ensureShopFile();
const server = app.listen(config.port, () => console.log(`Battery shop API listening on http://localhost:${config.port}`));
// For multi-instance deployments, replace this interval with a single scheduled worker.
const cleanup = setInterval(() => expireReservations().catch(console.error), 60_000);
cleanup.unref();
async function shutdown() { clearInterval(cleanup); server.close(); await prisma.$disconnect(); }
process.on('SIGINT', () => shutdown().then(() => process.exit(0)));
process.on('SIGTERM', () => shutdown().then(() => process.exit(0)));
