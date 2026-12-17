# Fitmeal Kitchen

## Project structure and choices

```text
client/                 React + Vite + TypeScript customer and staff UI
  src/App.tsx            Public pages, order basket, staff tablet flow
  src/style.css          Responsive UI and 80 mm print layout
server/                 Express + TypeScript REST API
  src/index.ts           API routes, sessions, validation, order transactions
  src/schema.ts          Drizzle PostgreSQL schema
  migrations/            Initial PostgreSQL migration
  seed.json              Starter menu
```

The frontend and API are separate deployable workspaces. Drizzle ORM uses PostgreSQL and integer kobo for prices. Zod validates API input. Staff and customer passwords use bcrypt, sessions use an HTTP-only cookie and PostgreSQL-backed `connect-pg-simple` store, and authentication/order endpoints are rate limited. Customers can check out as guests or create an account/sign in from the order page. Payment is physical at the kitchen and the order source supports `web` or `staff`; neither online payment nor delivery is offered.

The menu page has a bundled fallback so the interface remains browsable before an API is configured. At runtime the API's database menu is authoritative. Public images are served from Unsplash URLs in the seed file and can be replaced in the database. The starter About page defaults to Lagos and sample hours; set `VITE_RESTAURANT_LOCATION`, `VITE_RESTAURANT_HOURS`, and `VITE_RESTAURANT_PHONE` to the restaurant's real details before launch.

## Local setup

Requirements: Node.js 20+, npm, and a PostgreSQL database (Neon works). From the repository root:

1. Copy `server/.env.example` to `server/.env` and `client/.env.example` to `client/.env`. Set `DATABASE_URL`, a long random `SESSION_SECRET`, a new `STAFF_PASSWORD`, `CLIENT_ORIGIN`, and `VITE_API_URL` as needed. Do not commit `.env` files.
2. Create the schema: `psql "$DATABASE_URL" -f server/migrations/0001_init.sql` (PowerShell: `$env:DATABASE_URL='...'; psql $env:DATABASE_URL -f server/migrations/0001_init.sql`).
3. Install dependencies with `npm install` at the root.
4. Seed the menu and initial administrator: `npm --workspace server run seed`. The seed script reads `STAFF_EMAIL` and `STAFF_PASSWORD` from `server/.env`, hashes the password, and upserts that account. Rotate/remove it after provisioning your real team accounts.
5. Run `npm run dev`. The site is at `http://localhost:5173`; API health is `http://localhost:4000/api/health`. Run `npm test` for server validation tests and `npm run build` for both workspaces.

## Deploy

- **Neon:** create a PostgreSQL database and set its pooled or direct connection string as `DATABASE_URL` on Railway. Apply `server/migrations/0001_init.sql` once, then run the seed command from a trusted environment with your chosen admin credentials.
- **Railway:** deploy the repository with the root workspace scripts. Set the service root/start command to `npm --workspace server run start`, build command `npm --workspace server run build`, and set `PORT` (Railway normally injects it), `DATABASE_URL`, `SESSION_SECRET`, `CLIENT_ORIGIN` (the Vercel origin), `COOKIE_SECURE=true`, plus optional `RESTAURANT_LOCATION` and `RESTAURANT_CONTACT`. Use HTTPS. The API has credentialed CORS restricted to the configured frontend origin. Give the Vercel site and Railway API custom hostnames under the same registrable domain (for example `order.example.com` and `api.example.com`) so the `SameSite=Lax` staff session cookie works reliably across the two services.
- **Vercel:** import the repository, set the project root to `client`, install/build with the root lockfile/workspaces (or `npm install` in the client workspace), build command `npm run build`, output directory `dist`, and `VITE_API_URL` to the Railway API origin plus `/api`. Add `client/vercel.json` SPA rewrite. Rebuild after changing Vite environment variables because they are embedded at build time.

## API

All routes are under `/api`; request and response bodies are JSON.

| Method and route | Access | Purpose |
| --- | --- | --- |
| `GET /menu` | Public | Categories and available/unavailable menu items |
| `POST /orders` | Public for `source=web`; staff session for `source=staff` | Create order transactionally. Requires unique `idempotencyKey`; menu prices are fetched server-side. Returns the same order for a repeated key. |
| `GET /orders/:number` | Public | Retrieve confirmation by human order number; never exposes database IDs. |
| `POST /staff/login` | Public, rate limited | Start staff session using email/password |
| `GET /staff/me` | Staff | Current staff session |
| `POST /staff/logout` | Staff | End staff session |
| `GET /staff/orders` | Staff | Latest 50 orders, items, and last recorded print status |
| `POST /staff/orders/:number/print` | Staff | Create/return a printable slip from transient table/seat details. A successful print-slip request is tracked; repeating a successful request does not add an attempt. |
| `PUT /staff/menu/:id` | Staff | Update menu item fields; prices are integer kobo. |
| `POST /customers/register` | Public, rate limited | Create customer account and start a session |
| `POST /customers/login` | Public, rate limited | Start customer session |
| `GET /customers/me` | Customer | Read current account details |
| `POST /customers/logout` | Customer | End customer session |

Orders store the name and price snapshot for each item and the idempotency key. Table and seat are accepted only by the transient print endpoint; they are excluded from menu/order persistence and ordinary order response objects. Avoid adding request-body logging or analytics that would capture those transient print details.

## Printing

The tablet workflow returns a kitchen slip and offers **Print kitchen slip**, which invokes the browser's print dialog. The stylesheet targets an 80 mm receipt roll; the operator chooses the paired/connected printer and confirms. A browser cannot silently print to an arbitrary attached printer. Confirm the actual tablet/browser/printer combination, paper width, scaling, and margins before service. The receipt renderer is isolated in the `Receipt` UI component and `/staff/orders/:number/print` boundary so a future vendor-supported local bridge can replace the browser dialog. No printer model or silent printing capability is assumed.

Print status currently means the server prepared the printable slip (`ready`); browser print completion/cancellation is not observable by a normal website and is therefore not reported as a physical printer acknowledgement. Staff can review recent orders and use **View** to recover order details. For a future retry workflow, ask table/seat again transiently before generating a new slip.

## Security and operations

- Staff routes use the session middleware; sessions survive page refresh and are stored in PostgreSQL. Cookies are HTTP-only, SameSite=Lax and Secure in production. Keep the API and website on HTTPS in production and configure the exact `CLIENT_ORIGIN`.
- Set a unique random `SESSION_SECRET`; the local fallback is only for development. Rotate credentials after initial staff setup. The seed account is an administrator, and the current menu editor is available to any authenticated staff account.
- Authentication and order creation have rate limits. Database values are parameterized through Drizzle. Order totals use integer minor units and order plus line items save in one transaction.
- A confirmed customer order is not duplicated when its idempotency key is retried. The client keeps the key during retries and clears it on successful confirmation.
- Add a production session cleanup policy and point-in-time backups in the hosting/database settings. Set restaurant contact/location using Railway environment variables.

## Checks

The server test suite covers validation, staff-order authorization rules, integer minor-unit totals, and suppressing duplicate ready print attempts. Run `npm test`. Extend with database-backed integration tests against a disposable PostgreSQL instance before production rollout, especially around concurrent retries and the real printer/tablet pairing.
