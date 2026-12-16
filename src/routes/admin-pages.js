import express, { Router } from 'express';
import { createAdminHandlers } from './admin-handlers.js';

/** The Express router for /admin. Mount it before the website's catch-all 404. */
export function createAdminRouter(deps = {}) {
  const handlers = createAdminHandlers(deps);
  const router = Router();

  // Switched off (a setting is missing): behave as if these pages do not exist.
  if (!handlers.enabled) {
    router.use((req, res, next) => next('router'));
    return router;
  }

  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  router.use(handlers.headers);
  router.use(express.urlencoded({ extended: false, limit: '100kb', parameterLimit: 300 }));

  router.get('/login', wrap(handlers.loginForm));
  router.post('/login', wrap(handlers.login));

  router.use(handlers.requireSession);
  router.post('/logout', wrap(handlers.logout));
  router.get('/', wrap(handlers.dashboard));

  router.get('/shop', wrap(handlers.shopForm));
  router.post('/shop', wrap(handlers.shopSave));
  router.post('/shop/restore', wrap(handlers.shopRestore));

  router.get('/products', wrap(handlers.productList));
  router.get('/products/new', wrap(handlers.productNew));
  router.post('/products/new', wrap(handlers.productCreate));
  router.post('/products/bulk', wrap(handlers.productBulk));
  router.get('/products/:id', wrap(handlers.productEdit));
  router.post('/products/:id', wrap(handlers.productUpdate));

  router.get('/categories/new', wrap(handlers.categoryForm));
  router.post('/categories/new', wrap(handlers.categoryCreate));
  router.get('/categories/:id', wrap(handlers.categoryEdit));
  router.post('/categories/:id', wrap(handlers.categoryRename));

  router.use(handlers.errorPage);
  return router;
}
