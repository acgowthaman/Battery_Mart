# Battery Mart

A catalogue website for a battery shop, with a phone-friendly admin page for the owner.

- **Website:** Home, Products, Product details, About and Contact. Customers browse and then **call or WhatsApp** the shop. There is no cart, checkout, payment or customer login.
- **Admin pages** (`/admin`): edit the shop information (name, phone, WhatsApp, address, hours, About text) and manage products (add, edit, set the price, show or hide) and add categories.

Node.js 20+, Express, EJS, PostgreSQL, Prisma 6. Prices are stored as whole **paise** (₹1 = 100 paise); a price of 0 means "Ask for price".

## Quick start

1. Install Node.js 20+ and Docker Desktop.
2. `cp .env.example .env`
3. `docker compose up -d` (starts PostgreSQL).
4. `npm install` and `npx prisma generate`
5. `npx prisma migrate deploy`
6. `npm run db:seed` (creates the battery categories)
7. `npm run admin:setup` and paste the printed lines into `.env` (see below)
8. `npm run dev`, then open `http://localhost:4000` and `http://localhost:4000/admin/login`

Health check: `http://localhost:4000/health`.

## Shop information

Shop details are stored in `data/shop.json`, not in the database, so the website keeps showing the phone number, address and hours even if the database is down.

- On the first start, `data/shop.json` is created from any `SHOP_*` values in `.env`. After that the file wins and the `SHOP_*` values are ignored. Edit the details in the admin page.
- Edits show on the website immediately, with no restart.
- Before every save the previous file is copied to `data/backups/` (the last 20 are kept). The admin page can restore any of them.
- A missing, empty or damaged file never takes the site down: it falls back to the `.env` values.
- **Back up the `data/` folder** with the rest of the server. The 20 automatic copies sit on the same disk, so they do not protect against losing the disk. `data/` is excluded from git, so deploying new code never overwrites the owner's edits.

## Admin pages

### Setting up sign-in

The admin needs a password **and** a 6-digit code from an authenticator app (Google Authenticator, Microsoft Authenticator, Authy, 1Password...). Run this **on the server**:

```
npm run admin:setup
```

It asks for a new password (at least 12 characters), then prints:

1. three lines to paste into `.env`: `ADMIN_PASSWORD_HASH`, `ADMIN_TOTP_SECRET` and `SESSION_SECRET`,
2. a QR code (and a text code) to add to the authenticator app,
3. **10 one-time recovery codes**, shown once. Print them or write them down and keep them somewhere safe.

Restart the app afterwards. Without all three settings, `/admin` is switched off and shows the normal 404. There is no default password and the second step cannot be skipped.

Options: `npm run admin:setup -- --password-only` and `npm run admin:setup -- --authenticator-only` (the second also issues new recovery codes). Changing either one signs everyone out.

### If the phone is lost

Sign in with the password and a recovery code in place of the 6-digit code (each works once; the dashboard warns when 3 or fewer are left). With no recovery codes, run `npm run admin:setup` again on the server. Resetting is deliberately not possible from the website.

### Good to know

- **Run exactly one copy of the app** (plain `npm start`, or one `pm2 start`; not PM2 cluster mode, several containers or several servers). The "code already used" marker and the failed-login counters are kept in memory. With several copies each would keep its own, so a copied code could be reused once and the login limits would be weaker. A restart clears them, which at worst allows a code used just before the restart to work once more within about 90 seconds.
- **Use HTTPS in production.** The session cookie is `Secure`, `HttpOnly` and `SameSite=Strict`, and in production signing in over plain HTTP is refused. Behind nginx, forward `X-Forwarded-Proto` and `X-Forwarded-For`; the app trusts one proxy by default (`TRUST_PROXY`).
- **Keep the server clock accurate** (time sync on). Authenticator codes depend on it.
- Login limits: 5 failed attempts per 15 minutes per visitor address, and 20 failures across all addresses pause the login form for 15 minutes.
- Every sign-in and every save is appended to `data/admin-log.jsonl` (what changed, with old and new values; never passwords or codes).
- There is no product delete: hide the product instead (it can be shown again). Page addresses of products never change after they are created.
- Orders, customers and payments do not exist in the app. The old database tables for them are left in place, unused.

## Tests

- `npm test` runs the unit and page tests (no database needed).
- `npm run test:db` runs the admin product and category flows against a real PostgreSQL database. Create a separate database whose name ends in `_test` (for example `battery_shop_test`), apply the migrations to it with `DATABASE_URL=<its url> npx prisma migrate deploy`, and set `DATABASE_URL_TEST`. The tests **empty that database's tables** and refuse to run unless its name ends in `_test`.

## Launch checklist

- HTTPS works, and in the browser's developer tools the `bm_admin` cookie is marked `Secure` and `HttpOnly`.
- Server time synchronisation is on.
- Exactly one app process is running.
- `data/` is part of the server backup.
- Restore drill: change a shop detail, then restore the earlier version from the admin page.
- Lost-phone drill: sign in with a recovery code, then run `npm run admin:setup` to issue a new authenticator and codes.
