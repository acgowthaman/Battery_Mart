import { app } from './app.js';
import { prisma } from './lib/db.js';
import { config } from './lib/config.js';
import { ensureShopFile } from './lib/shop-store.js';

// First start after the shop file was introduced: build data/shop.json from the SHOP_* settings
// so nothing is lost. An existing file is never touched.
await ensureShopFile();

const server = app.listen(config.port, () => console.log(`Battery Mart listening on http://localhost:${config.port}`));

async function shutdown() {
  server.close();
  await prisma.$disconnect();
}
process.on('SIGINT', () => shutdown().then(() => process.exit(0)));
process.on('SIGTERM', () => shutdown().then(() => process.exit(0)));
