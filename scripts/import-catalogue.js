import fs from 'node:fs';
import { resolve } from 'node:path';
import { formatImportSummary, importCatalogue } from '../src/lib/catalogue-import.js';

function parseArgs(argv) {
  const flags = { dryRun: false, publish: false };
  let filePath = null;

  for (const arg of argv) {
    if (arg === '--dry-run') flags.dryRun = true;
    else if (arg === '--publish') flags.publish = true;
    else if (arg.startsWith('-')) throw new Error(`Unknown option: ${arg}`);
    else if (!filePath) filePath = arg;
    else throw new Error(`Unexpected extra argument: ${arg}`);
  }

  if (!filePath) {
    throw new Error('Usage: node scripts/import-catalogue.js <file> [--dry-run] [--publish]');
  }
  return { filePath: resolve(filePath), ...flags };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (!fs.existsSync(opts.filePath)) {
    console.error(`File not found: ${opts.filePath}`);
    process.exit(1);
  }

  let records;
  try {
    records = JSON.parse(fs.readFileSync(opts.filePath, 'utf8'));
  } catch (err) {
    console.error(`Invalid JSON in ${opts.filePath}: ${err.message}`);
    process.exit(1);
  }

  if (!Array.isArray(records)) {
    console.error(`Expected a JSON array of products in ${opts.filePath}.`);
    process.exit(1);
  }

  let db = null;
  if (!opts.dryRun) {
    await import('dotenv/config');
    ({ prisma: db } = await import('../src/lib/db.js'));
  }

  try {
    const result = await importCatalogue({ db, records, dryRun: opts.dryRun, publish: opts.publish });
    console.log(formatImportSummary(result));
    if (!result.ok) process.exitCode = 1;
  } finally {
    if (db) await db.$disconnect();
  }
}

main().catch((err) => {
  console.error(err?.message ?? err);
  process.exit(1);
});
