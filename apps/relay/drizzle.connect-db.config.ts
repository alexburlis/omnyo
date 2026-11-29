import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "./src/connect-db/schema.ts",
  out: "./connect-db-migrations",
  dialect: "sqlite",
});
