import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
const db = new PrismaClient();
const categories = [{ name: 'Car Batteries', slug: 'car-batteries' }, { name: 'Bike Batteries', slug: 'bike-batteries' }, { name: 'Inverter Batteries', slug: 'inverter-batteries' }, { name: 'UPS Batteries', slug: 'ups-batteries' }];
for (const category of categories) await db.category.upsert({ where: { slug: category.slug }, update: {}, create: category });
console.log('Seed complete');
await db.$disconnect();
