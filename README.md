# PharmCare Rx — Cloud Pharmacy & Inventory Suite

## Architecture
- `database/`: Standard PostgreSQL (`schema.sql`, `seed.sql`) — portable to any Postgres host.
- `backend/`: Node.js + Express REST API (`pg` driver) deployed on Vercel.
- `frontend/`: Static HTML + Tailwind CSS + Vanilla JS deployed on Vercel.

## Setup Order
1. **Database:** Run `database/schema.sql` then `database/seed.sql` on your PostgreSQL host.
2. **Backend (Vercel Project 1):** Import repo -> Set Root Directory to `backend` -> Add env vars `DATABASE_URL`, `JWT_SECRET`, `FRONTEND_URL` -> Deploy.
3. **Frontend (Vercel Project 2):** Copy Backend Vercel URL into `frontend/js/api.js` -> Import same repo -> Set Root Directory to `frontend` -> Deploy.
# ExtolPharmacy
