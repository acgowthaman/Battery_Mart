
import { Router } from 'express';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { prisma } from '../lib/db.js';
import { config } from '../lib/config.js';
import { asyncRoute, httpError } from '../lib/http.js';
import { requireAuth } from '../middleware/auth.js';

const router = Router();

const registerSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().email().transform(x => x.toLowerCase()),
  password: z.string().min(8).max(128),
});

const loginSchema = registerSchema.pick({
  email: true,
  password: true,
});

function token(user) {
  return jwt.sign({}, config.jwtSecret, {
    subject: user.id,
    expiresIn: config.jwtExpiry,
    algorithm: 'HS256',
  });
}

router.post('/register', asyncRoute(async (req, res) => {
  /* #swagger.tags = ['Authentication'] */
  /* #swagger.summary = 'Register a customer account' */

  const input = registerSchema.parse(req.body);

  if (await prisma.user.findUnique({
    where: { email: input.email },
  })) {
    throw httpError(409, 'Email already registered');
  }

  const user = await prisma.user.create({
    data: {
      name: input.name,
      email: input.email,
      passwordHash: await bcrypt.hash(input.password, 12),
    },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
    },
  });

  res.status(201).json({ user, token: token(user) });
}));

router.post('/login', asyncRoute(async (req, res) => {
  /* #swagger.tags = ['Authentication'] */
  /* #swagger.summary = 'Login to customer account' */

  const input = loginSchema.parse(req.body);

  const user = await prisma.user.findUnique({
    where: { email: input.email },
  });

  if (!user || !(await bcrypt.compare(input.password, user.passwordHash))) {
    throw httpError(401, 'Invalid credentials');
  }

  res.json({
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
    },
    token: token(user),
  });
}));

router.get('/me', requireAuth, (req, res) => {
  /* #swagger.tags = ['Authentication'] */
  /* #swagger.summary = 'Get current authenticated customer' */
  /* #swagger.security = [{ "bearerAuth": [] }] */

  res.json({ user: req.user });
});

export default router;
