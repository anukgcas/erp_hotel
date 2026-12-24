import { execSync } from "node:child_process";

// Applies migrations to the test database (needs the local DB: `npm run db:local`). Non-destructive.
export default function setup() {
  execSync("npx prisma migrate deploy", {
    stdio: "pipe", env: { ...process.env, DATABASE_URL: "postgresql://postgres:postgres@localhost:54329/hotel_erp_test" },
  });
}
