import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
const db = new PrismaClient();
const categories = [{ name: 'Car Batteries', slug: 'car-batteries' }, { name: 'Bike Batteries', slug: 'bike-batteries' }, { name: 'Inverter Batteries', slug: 'inverter-batteries' }, { name: 'UPS Batteries', slug: 'ups-batteries' }];
for (const category of categories) await db.category.upsert({ where: { slug: category.slug }, update: {}, create: category });
if (process.env.SEED_ADMIN_EMAIL && process.env.SEED_ADMIN_PASSWORD) {
  if (process.env.SEED_ADMIN_PASSWORD.length < 12) throw new Error('SEED_ADMIN_PASSWORD must be at least 12 characters');
  const email = process.env.SEED_ADMIN_EMAIL.toLowerCase();
  await db.user.upsert({ where: { email }, update: {}, create: { email, name: 'Shop Admin', passwordHash: await bcrypt.hash(process.env.SEED_ADMIN_PASSWORD, 12), role: 'ADMIN' } });
  console.log('Admin created if absent:', email);
}
console.log('Seed complete');
await db.$disconnect();
