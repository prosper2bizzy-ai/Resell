// Run with the production env loaded: npm run seed
import { initStore } from "../src/store/index.js";
import { seedIfNeeded } from "../src/seed.js";

await initStore();
await seedIfNeeded();
console.log("Seed complete.");
process.exit(0);
