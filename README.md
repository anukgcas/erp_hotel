# RR Residency ERP: Stage 1 (Foundation)

Logins, roles and permissions, rooms, stock items, staff records, admin settings, approval engine,
tamper-evident activity log, CSV import. Later stages build on these.

## Run it on this PC (no Docker needed)
```
npm install
npm run db:local          # leave running: starts PostgreSQL on port 54329 (databases hotel_erp, hotel_erp_test)
npx prisma migrate deploy
npm run db:seed -- --demo # SAMPLE data and demo users (password Demo@12345 for all)
npm run dev               # http://localhost:3000
npm test                  # needs db:local running
```
Demo users: owner, admin, frontdesk, accountant, hr, store, manager, bar.

## Run it on the hotel server (Docker)
Copy `.env.example` to `.env`, set `POSTGRES_PASSWORD`, then `docker compose up -d --build`.
**Not finished:** the Docker image has not been built or tested (Docker is not installed on this PC), and creating the first admin user inside the container still needs a small script. Both are on the list for before go-live.

---

# Stage 2: Front office, online bookings, restaurant, bar, housekeeping, cash checks

Try it (sample data only):

```
npm run db:local                      # database (keep this window open)
npx prisma migrate deploy
npx tsx prisma/seed/index.ts --demo   # sample users, rooms, menu, tables, websites
npm run dev                           # http://localhost:3000
```

Log in with `owner`, `frontdesk`, `supervisor`, `hk`, `hksup`, `waiter`, `kitchen`, `bar`, `tech`, `maint`, `accountant` (password `Demo@12345`).
To see the outage warning: Admin > Settings > `dev.simulate_internet_down` = `true`.
Tests: `npx vitest run` (66 tests).

Notes: the background worker (src/instrumentation.ts) checks the internet each minute and sends queued WhatsApp/travel-website updates when it is back (set `DISABLE_WORKER=true` to stop it). Travel websites, WhatsApp and the payment gateway are **mocks** until real accounts are chosen (`ADAPTER_MODE=real` will refuse to run without them). Tax is only applied when rates are entered in Settings.

## Stage 3: Purchase and Stores, Accounts, Rentals, Staff and Attendance, full Maintenance

Start it: `node scripts/local-db.mjs`, then `npx prisma migrate deploy`, `npx tsx prisma/seed/index.ts --demo`, `npm run dev`. Log in at http://localhost:3000 with `owner` / `Demo@12345` (other demo users with the same password: `accountant`, `hr`, `store`, `manager`, `maint`, `tech`).

How to try it:
- **Purchase**: Purchase → Requests → ask for items → approve in Approvals → open the request, record 2–3 vendor quotations (the lowest is shown in green) → make the order → approve → open the order and record goods received (accept/reject) → enter the vendor invoice (a wrong amount is flagged and cannot be paid) → ask for approval to pay.
- **Accounts**: everything the hotel does is posted to the books by itself every minute (or press "Post everything to the books now"). Reports tab: profit and loss, balance sheet, cash flow, trial balance. Tax tab: tax collected, tax paid, CSV download. Mistakes are fixed with a reversing entry, never by editing.
- **Rentals**: add a tenant and agreement, raise the month's rent, record rent received; unpaid and overdue rent is listed at the top.
- **Attendance**: Staff → Attendance → Devices: add a device (copy the key), link each person to their machine number, then send a punch:
  `curl -X POST http://localhost:3000/api/biometric/punch -H "content-type: application/json" -H "x-device-key: <key>" -d '{"device":"GATE1","punches":[{"userId":"17","at":"2026-12-24T09:02:11+05:30"}]}'`
  Then Day tab → "Work out attendance". Missed punches show in red and need an approved correction.
- **Payroll**: Staff → Payroll → prepare a month that has ended → check (a different person) → send for approval → pay. Staff see only their own payslip under "My payslips".
- **Equipment**: Maintenance → Equipment: register equipment, regular services, service contracts; open faults with waiting time, repeat faults, repair cost by equipment and department.

Settings to fill in (Admin → Settings): tax rates, approval limits (Approval limits page), `purchase.match_tolerance`, `accounts.expense_approval_from`, `accounts.petty_cash_limit`, attendance minutes, `payroll.days_basis`, and the maintenance escalation values. They are empty until the hotel decides.

### "(proposed)" items and assumptions, please confirm
1. The chart of accounts (cash, bank, sales by department, expenses by type) is my proposal; the accountant should review it.
2. Tax reports show tax collected by category and tax paid on invoices and expenses, plus a CSV. They are not in the GST return format, and tax rates must be entered by the hotel.
3. Payroll: salary is worked out from actual attendance over the calendar days of the month (or a fixed days setting). PF, ESI and income tax are not calculated; use the "Other deduction" box.
4. Rent is the full monthly amount (no part-month); rent increases apply from the date you enter.
5. A purchase order to a vendor that is not the cheapest needs a written reason; an invoice that does not match the order and goods received cannot be paid unless approved as an exception.
6. Stock value uses the moving average cost. Restaurant and bar cost of goods is not posted to the books yet.
7. Repair costs enter the books when a ticket is fixed or closed.
8. Online travel site payouts are posted against guest receivables; I need to know whether each site pays the hotel or the guest pays at the desk.
9. The biometric machine's protocol is not known: the system takes punches by an HTTP push and has a "pull" adapter that is a mock until the machine model is known.
10. Deposit refunds have no approval step; there is no accounting period lock yet.
11. Leave requests that crowd a department show a warning; nobody can approve their own request.
