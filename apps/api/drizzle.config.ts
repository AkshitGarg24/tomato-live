import { defineConfig } from 'drizzle-kit';

// Only for "npm run db:generate", which needs no database. src/migrate.ts applies the migrations.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/database/schema/*.ts',
  out: './src/database/migrations',
});
