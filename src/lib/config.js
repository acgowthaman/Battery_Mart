import 'dotenv/config';
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('JWT_SECRET must be at least 32 characters');
if (process.env.NODE_ENV === 'production' && process.env.DEV_FAKE_PAYMENTS === 'true') throw new Error('Fake payments cannot be enabled in production');
export const config = {
  port: Number(process.env.PORT || 4000),
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:3000',
  jwtSecret: process.env.JWT_SECRET,
  jwtExpiry: process.env.JWT_EXPIRES_IN || '7d',
  fakePayments: process.env.NODE_ENV !== 'production' && process.env.DEV_FAKE_PAYMENTS === 'true',
  reservationMinutes: Math.max(1, Number(process.env.CHECKOUT_RESERVATION_MINUTES || 15)),
  razorpayKeyId: process.env.RAZORPAY_KEY_ID,
  razorpayKeySecret: process.env.RAZORPAY_KEY_SECRET,
  webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET
};
