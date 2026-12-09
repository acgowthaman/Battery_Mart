# Battery Shop Backend API

Node.js 20+, Express, PostgreSQL, Prisma 6, Razorpay. All amounts are **integer INR paise** (₹1 = 100 paise).

## Quick start

1. Install Node.js 20+ and Docker Desktop.
2. Run `cp .env.example .env` and set a unique `JWT_SECRET` (32+ characters).
3. Run `docker compose up -d` to start PostgreSQL.
4. Run `npm install` and `npx prisma generate`.
5. Run `npx prisma migrate deploy` to apply the included initial SQL migration.
6. Run `npm run db:seed` to create battery categories.
7. Run `npm run dev`. Test `http://localhost:4000/health`.

To create an admin for a **fresh database**, set `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` (12+ characters) in your local environment before `npm run db:seed`. The seed does not promote an existing customer to admin. Never commit admin credentials.

## Website

The same server also serves the public product catalogue (Home, Products, Product details, About, Contact) at `/`.
It is server-rendered with EJS and reads from the existing database. Set the shop's phone, WhatsApp number and address in `.env`;
see [docs/frontend.md](docs/frontend.md) and `FEdesign.md`. The `/api/*` endpoints below are unchanged.

## Razorpay configuration

Set `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET` in `.env`. Configure the Razorpay dashboard webhook URL `https://YOUR_DOMAIN/api/webhooks/razorpay` and subscribe to `payment.captured`. Configure auto-capture in your Razorpay account. Use test keys before going live. The webhook receives the original raw request body and verifies its HMAC signature. The browser should call `/api/payments/verify` after checkout and poll `/api/orders/:id` for the final status. Never trust client-reported payment success.

For **local-only** testing without Razorpay credentials, set `DEV_FAKE_PAYMENTS=true`, `NODE_ENV=development`. Checkout responds with `devFakePayments: true`, then call `POST /api/payments/dev-confirm/:orderId` using the same customer's bearer token. This is **not** a real payment and is forbidden when `NODE_ENV=production`.

## API endpoints

| Method | Endpoint | Access |
|---|---|---|
| POST | `/api/auth/register` | Public |
| POST | `/api/auth/login` | Public |
| GET | `/api/auth/me` | Customer/admin |
| GET | `/api/products?search=&category=&page=1&limit=12` | Public |
| GET | `/api/products/categories` | Public |
| GET | `/api/products/:id` | Public |
| GET | `/api/cart` | Customer |
| POST | `/api/cart/items` | Customer |
| PATCH | `/api/cart/items/:productId` | Customer |
| DELETE | `/api/cart/items/:productId` | Customer |
| POST | `/api/checkout` | Customer |
| POST | `/api/payments/verify` | Customer |
| POST | `/api/webhooks/razorpay` | Signed webhook |
| GET | `/api/orders` | Customer |
| GET | `/api/orders/:id` | Customer |
| POST | `/api/orders/:id/cancel` | Customer (unpaid only) |
| POST | `/api/admin/categories` | Admin |
| GET/POST | `/api/admin/products` | Admin |
| PATCH/DELETE | `/api/admin/products/:id` | Admin |
| GET | `/api/admin/orders` | Admin |
| PATCH | `/api/admin/orders/:id` | Admin |
| GET | `/api/admin/stats` | Admin |

Use `Authorization: Bearer YOUR_JWT` for protected endpoints.

### Example requests

Register:
```bash
curl -X POST http://localhost:4000/api/auth/register -H 'Content-Type: application/json' -d '{"name":"Customer","email":"customer@example.com","password":"ChangeMe123!"}'
```

Create product (replace `TOKEN` and `CATEGORY_UUID`):
```bash
curl -X POST http://localhost:4000/api/admin/products -H 'Authorization: Bearer TOKEN' -H 'Content-Type: application/json' -d '{"name":"12V Car Battery","slug":"12v-car-battery","brand":"Demo","sku":"DEMO-12V-001","pricePaise":499900,"stock":10,"categoryId":"CATEGORY_UUID"}'
```

Add to cart (replace `PRODUCT_UUID`):
```bash
curl -X POST http://localhost:4000/api/cart/items -H 'Authorization: Bearer TOKEN' -H 'Content-Type: application/json' -d '{"productId":"PRODUCT_UUID","quantity":1}'
```

Checkout:
```bash
curl -X POST http://localhost:4000/api/checkout -H 'Authorization: Bearer TOKEN' -H 'Content-Type: application/json' -d '{"shippingName":"Test Customer","shippingPhone":"9876543210","shippingAddress":"12 Main Road, near bus stand","shippingCity":"Chennai","shippingState":"Tamil Nadu","shippingPincode":"600001"}'
```

## Important operational notes

- Checkout reserves stock transactionally. Unpaid reservations expire after 15 minutes by default. A single-server cleanup interval handles expiration; use a dedicated worker for multiple replicas.
- Cart is cleared when an order is reserved. If gateway creation fails, stock is restored but cart is **not** automatically restored.
- Payment confirmation checks captured status, currency, amount, and gateway order ID. A late capture after cancellation needs manual reconciliation/refund; do not fulfill such orders automatically.
- Customer cancellation is available only before payment. Paid cancellations, returns, exchanges, and refunds require an additional workflow.
- Tax/GST, delivery charges, coupon codes, battery fitment matching, exchange-old-battery pricing, shipping provider integration, email/SMS, and refunds are **not included**.
- This is a functional starter, not a security-audited production system. Before launch add integration tests against PostgreSQL and Razorpay sandbox, monitoring, backups, a persistent worker, strict CORS, HTTPS, secret management, payment reconciliation, and a refund process.

## Tests

`npm test` runs a small unit test. Full database and Razorpay integration tests are not included.
