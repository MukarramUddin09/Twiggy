import { config } from "dotenv";

config({ path: [".env.local", ".env"], quiet: true });

import { closeDb, getDb } from "./client";
import { seedDatabase } from "./seed-data";

async function main() {
  const db = await getDb();
  const result = await seedDatabase(db);
  console.log(
    `Seed complete: ${result.restaurantsCount} restaurants, ${result.dishesCount} dishes (idempotent upsert).`
  );
  await closeDb();
}

main().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});
