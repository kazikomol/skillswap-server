import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MongoClient } from "mongodb";

const COLLECTIONS = ["users", "tasks", "proposals", "payments", "notifications", "reviews"];
const dataDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data");
const dataFile = path.join(dataDir, "db.json");

// One small data layer with two modes:
// - MONGODB_URI set  -> MongoDB Atlas (production)
// - no URI           -> local JSON file, so the project runs without any account
class Store {
  constructor() {
    this.mode = process.env.MONGODB_URI ? "mongodb" : "local-file";
    this.db = null;
    this.cache = Object.fromEntries(COLLECTIONS.map((c) => [c, []]));
  }

  async init() {
    if (this.mode === "mongodb") {
      const client = new MongoClient(process.env.MONGODB_URI);
      await client.connect();
      this.db = client.db(process.env.MONGODB_DB || "skillswap");
      for (const name of COLLECTIONS) {
        const docs = await this.db.collection(name).find({}).toArray();
        this.cache[name] = docs.map(({ _id, ...rest }) => ({ id: _id, ...rest }));
      }
    } else if (fs.existsSync(dataFile)) {
      const parsed = JSON.parse(fs.readFileSync(dataFile, "utf8"));
      for (const name of COLLECTIONS) this.cache[name] = parsed[name] || [];
    }
    return this.mode;
  }

  saveFile() {
    if (this.mode !== "local-file") return;
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(dataFile, JSON.stringify(this.cache, null, 2));
  }

  all(name) {
    return this.cache[name];
  }

  find(name, predicate) {
    return this.cache[name].filter(predicate);
  }

  findOne(name, predicate) {
    return this.cache[name].find(predicate) || null;
  }

  byId(name, id) {
    return this.cache[name].find((doc) => doc.id === id) || null;
  }

  async insert(name, doc) {
    this.cache[name].push(doc);
    if (this.mode === "mongodb") {
      const { id, ...rest } = doc;
      await this.db.collection(name).insertOne({ _id: id, ...rest });
    } else this.saveFile();
    return doc;
  }

  async update(name, id, changes) {
    const doc = this.byId(name, id);
    if (!doc) return null;
    Object.assign(doc, changes);
    if (this.mode === "mongodb") {
      const { id: _ignored, ...rest } = doc;
      await this.db.collection(name).replaceOne({ _id: id }, rest, { upsert: true });
    } else this.saveFile();
    return doc;
  }

  async remove(name, id) {
    this.cache[name] = this.cache[name].filter((doc) => doc.id !== id);
    if (this.mode === "mongodb") await this.db.collection(name).deleteOne({ _id: id });
    else this.saveFile();
  }

  async reset() {
    for (const name of COLLECTIONS) {
      this.cache[name] = [];
      if (this.mode === "mongodb") await this.db.collection(name).deleteMany({});
    }
    this.saveFile();
  }
}

export const store = new Store();
