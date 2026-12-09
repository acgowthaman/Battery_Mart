import Razorpay from 'razorpay';
import crypto from 'node:crypto';
import { config } from './config.js';
export const razorpay = config.razorpayKeyId && config.razorpayKeySecret ? new Razorpay({ key_id: config.razorpayKeyId, key_secret: config.razorpayKeySecret }) : null;
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !/^[a-f0-9]{64}$/i.test(b)) return false;
  const x = Buffer.from(a, 'utf8'); const y = Buffer.from(b, 'utf8');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
export function verifyCheckoutSignature(orderId, paymentId, signature) {
  if (!config.razorpayKeySecret) return false;
  const expected = crypto.createHmac('sha256', config.razorpayKeySecret).update(`${orderId}|${paymentId}`).digest('hex');
  return safeEqual(expected, signature);
}
export function verifyWebhookSignature(rawBody, signature) {
  if (!config.webhookSecret) return false;
  const expected = crypto.createHmac('sha256', config.webhookSecret).update(rawBody).digest('hex');
  return safeEqual(expected, signature);
}
