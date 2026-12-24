# RR Residency ERP: Stage 1 (Foundation)

Logins, roles and permissions, rooms, stock items, staff records, admin settings, approval engine,
tamper-evident activity log, CSV import. Later stages build on these.

## Run it on this PC (no Docker needed)
```
npm install
npm run db:local          # leave running: starts PostgreSQL on port 54329 (databases erp, erp_test)
npx prisma migrate deploy
npm run db:seed -- --demo # SAMPLE data and demo users (password Demo@12345 for all)
npm run dev               # http://localhost:3000
npm test                  # needs db:local running
```
Demo users: owner, admin, frontdesk, accountant, hr, store, manager, bar.

## Run it on the hotel server (Docker)
Copy `.env.example` to `.env`, set `POSTGRES_PASSWORD`, then `docker compose up -d --build`.
**Not finished:** the Docker image has not been built or tested (Docker is not installed on this PC), and creating the first admin user inside the container still needs a small script. Both are on the list for before go-live.
