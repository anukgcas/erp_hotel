import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    globalSetup: ["./tests/global-setup.ts"],
    env: { DATABASE_URL: "postgresql://postgres:postgres@localhost:54329/hotel_erp_test", UPLOAD_DIR: ".test-uploads" },
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 120000,
  },
});
