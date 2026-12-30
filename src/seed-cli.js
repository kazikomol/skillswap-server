import "dotenv/config";
import { store } from "./store.js";
import { seed } from "./seed.js";

// Warning: this clears existing data and adds the starter data again.
await store.init();
await store.reset();
await seed();
console.log(`Starter data added (${store.mode}).`);
process.exit(0);
