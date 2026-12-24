// Starts a real PostgreSQL (embedded binaries) for development/testing when Docker is unavailable.
// Databases are created as UTF-8 so the rupee sign and Tamil/Hindi text store correctly.
import EmbeddedPostgres from "embedded-postgres";
import fs from "node:fs";

const dir = ".pgdata";
const fresh = !fs.existsSync(dir);
const pg = new EmbeddedPostgres({
  databaseDir: dir, user: "postgres", password: "postgres", port: 54329, persistent: true,
  initdbFlags: ["--encoding=UTF8", "--locale=C"],
});
if (fresh) await pg.initialise();
await pg.start();
const c = pg.getPgClient();
await c.connect();
for (const db of ["hotel_erp", "hotel_erp_test"]) {
  const r = await c.query("SELECT 1 FROM pg_database WHERE datname = $1", [db]);
  if (r.rowCount === 0) await c.query(`CREATE DATABASE ${db} ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C' TEMPLATE template0`);
}
await c.end();
console.log("PostgreSQL ready on localhost:54329 (databases: hotel_erp, hotel_erp_test). Ctrl+C to stop.");
process.on("SIGINT", async () => { await pg.stop(); process.exit(0); });
setInterval(() => {}, 1 << 30);
