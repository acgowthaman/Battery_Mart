import { ZodError } from 'zod';
export const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
export function errorHandler(err, req, res, next) {
  if (err instanceof ZodError) return res.status(400).json({ error: 'Invalid input', details: err.flatten() });
  if (err.code === 'P2002') return res.status(409).json({ error: 'A unique value already exists' });
  if (err.code === 'P2025') return res.status(404).json({ error: 'Record not found' });
  if (err.status && err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: err.message });
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
}
export function httpError(status, message) { return Object.assign(new Error(message), { status }); }
