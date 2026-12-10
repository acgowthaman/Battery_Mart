import 'dotenv/config';

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');

export const config = {
  port: Number(process.env.PORT || 4000),
};
