import fs from 'node:fs';
import { join, resolve } from 'node:path';
import { applyImageImport, formatImageSummary, planImageImport } from '../src/lib/image-import.js';

function parseArgs(argv) {
  const flags = { dryRun: false, replace: false };
  let dir = null;
  for (const arg of argv) {
    if (arg === '--dry-run') flags.dryRun = true;
    else if (arg === '--replace') flags.replace = true;
    else if (arg.startsWith('-')) throw new Error(`Unknown option: ${arg}`);
    else if (!dir) dir = arg;
    else throw new Error(`Unexpected extra argument: ${arg}`);
  }
  return { dir: resolve(dir ?? 'images'), ...flags };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(opts.dir) || !fs.statSync(opts.dir).isDirectory()) {
    console.error(`Folder not found: ${opts.dir}\nUsage: node scripts/import-images.js [folder] [--dry-run] [--replace]`);
    process.exit(1);
  }

  const files = fs
    .readdirSync(opts.dir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => ({ name: entry.name, size: fs.statSync(join(opts.dir, entry.name)).size }));

  await import('dotenv/config');
  const { prisma: db } = await import('../src/lib/db.js');
  try {
    const products = await db.product.findMany({ select: { id: true, sku: true, slug: true, imageUrl: true } });
    const plan = planImageImport({ files, products, replace: opts.replace });
    let result = null;
    if (!opts.dryRun) {
      result = await applyImageImport({ plan, db, sourceDir: opts.dir, destDir: resolve('public/images/products') });
      if (result.failed.length) process.exitCode = 1;
    }
    console.log(formatImageSummary(plan, { dryRun: opts.dryRun, result }));
  } finally {
    await db.$disconnect();
  }
}

main().catch((err) => {
  console.error(err?.message ?? err);
  process.exit(1);
});
