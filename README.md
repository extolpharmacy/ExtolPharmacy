# ExtolPharmacy

Cloud-based pharmacy management system for inventory, procurement, checkout, patient balances, sales returns, finance and reporting.

## Production architecture

- **Frontend:** Static HTML, CSS and JavaScript hosted on Render.
- **Backend:** Node.js and Express REST API hosted on Render.
- **Database:** PostgreSQL hosted on Supabase.
- **Domain and DNS:** Domain registered through DigitalPlat; Cloudflare is used for DNS/proxy services.
- **Source control:** GitHub repository, `extolpharmacy/ExtolPharmacy`.

## Repository structure

- `frontend/` — application pages and browser-side JavaScript.
- `backend/` — Express API, authentication, business routes and PostgreSQL access.
- `database/schema.sql` — baseline database schema.
- `database/migrations/` — incremental database changes. Apply required migrations to the intended Supabase database before deploying code that depends on them.

The baseline schema is not a substitute for applying later migrations to an existing production database.

## Backend configuration

Configure these environment variables in the Render backend service:

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Supabase PostgreSQL connection string. Keep this secret. |
| `FRONTEND_URL` | Exact public frontend origin(s), comma-separated if more than one is required. Do not use a wildcard in production. |
| `JWT_SECRET` | Long, randomly generated secret used to sign authentication tokens. Keep this secret. |
| `JWT_EXPIRES_IN` | Token lifetime, if configured by the application. |
| `NODE_ENV` | Set to `production` for production deployment. |
| `PORT` | Render provides the port for the running service. |

Never commit production credentials or share them in screenshots, support requests or chat messages.

## Deployment notes

1. Deploy the backend service from the repository using the `backend` directory as its root and `npm start` as its start command.
2. Deploy the frontend as a static site from the `frontend` directory, using the build and publish settings configured for that service.
3. Set `FRONTEND_URL` to the exact public frontend origin. The backend CORS policy rejects browser origins that are not explicitly allowed.
4. Confirm the frontend API configuration points to the public Render backend URL.
5. Apply any required SQL migration to Supabase before deploying application changes that depend on it.
6. After deployment, check the backend health endpoint at `/api/health`, then sign in and test the main application workflows.

## Database and recovery

The production database is hosted on Supabase. Keep database credentials private. The Supabase Free plan does not include the same automatic backup retention features as paid plans; arrange and securely store manual database backups.

Database backups and recovery should be performed using the supported PostgreSQL/Supabase backup tools. Do not expose database credentials or raw database dumps through public application endpoints.

## Local development

The backend requires Node.js 18 or later.

```bash
cd backend
npm install
npm run dev
```

Configure a local `.env` file with development database credentials and a development JWT secret. Do not use production secrets in local development.

## Security and operational checks

- Keep `DATABASE_URL` and `JWT_SECRET` private.
- Use HTTPS for public application access.
- Keep the production `FRONTEND_URL` restricted to trusted frontend origins.
- Review Render deployment logs after releases.
- Test the health endpoint and sign-in after backend deployments.
- Verify critical workflows after releases: inventory, procurement, checkout, patient payments, returns/refunds, finance and reports.

## API security controls

- Browser API requests are restricted by the configured `FRONTEND_URL` CORS allowlist.
- Login is limited to 30 requests per client IP per 15 minutes; registration is limited to 10 requests per client IP per hour. Excess requests receive HTTP 429 and a retry interval.
- Authentication rate-limit counters are stored in application memory. They reset when the backend restarts and are not shared between multiple backend instances. If the service is scaled to multiple instances, use a shared rate-limit store before relying on these limits across the whole deployment.
- The API sends security headers to prevent MIME sniffing and framing, restrict referrers, and enable HSTS in production.
- In production, Express trusts the nearest Render proxy to obtain the client IP for rate limiting.
