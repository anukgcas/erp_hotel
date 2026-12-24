// Starts a real PostgreSQL (embedded binaries) for development/testing when Docker is unavailable.
import EmbeddedPostgres from "embedded-postgres";
import fs from "node:fs";

const dir = ".pgdata";
const fresh = !fs.existsSync(dir);
const pg = new EmbeddedPostgres({
  databaseDir: dir, user: "postgres", password: "postgres", port: 54329, persistent: true,
});
if (fresh) await pg.initialise();
await pg.start();
for (const db of ["erp", "erp_test"]) {
  try { await pg.createDatabase(db); } catch { /* exists */ }
}
console.log("PostgreSQL ready on localhost:54329 (databases: erp, erp_test). Ctrl+C to stop.");
process.on("SIGINT", async () => { await pg.stop(); process.exit(0); });
setInterval(() => {}, 1 << 30);
