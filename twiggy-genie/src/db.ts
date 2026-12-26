import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { sanitiseText } from "./domain/guardrails.ts";

export type DB = DatabaseSync;

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS restaurants (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, city TEXT NOT NULL, cuisine TEXT NOT NULL, description TEXT NOT NULL,
  lat REAL NOT NULL, lng REAL NOT NULL, rating REAL NOT NULL, open_hours TEXT NOT NULL,
  is_open INTEGER NOT NULL, price_band INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS dishes (
  id TEXT PRIMARY KEY, restaurant_id TEXT NOT NULL REFERENCES restaurants(id), name TEXT NOT NULL,
  veg_type TEXT NOT NULL CHECK (veg_type IN ('veg','egg','nonveg')), jain_friendly INTEGER NOT NULL,
  spice_level INTEGER NOT NULL, allergens TEXT NOT NULL, price INTEGER NOT NULL,
  prep_minutes INTEGER NOT NULL, rating REAL NOT NULL);
CREATE INDEX IF NOT EXISTS dishes_by_restaurant ON dishes(restaurant_id);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, name TEXT NOT NULL,
  city TEXT NOT NULL, address TEXT NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL,
  diet TEXT NOT NULL CHECK (diet IN ('veg','jain','eggetarian','nonveg')), allergens TEXT NOT NULL,
  budget INTEGER NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS tokens (
  token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS carts (
  user_id TEXT PRIMARY KEY REFERENCES users(id), restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  constraints TEXT NOT NULL, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS cart_items (
  user_id TEXT NOT NULL REFERENCES carts(user_id) ON DELETE CASCADE, dish_id TEXT NOT NULL REFERENCES dishes(id),
  added_by TEXT NOT NULL DEFAULT '', quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 50),
  PRIMARY KEY (user_id, dish_id, added_by));
CREATE TABLE IF NOT EXISTS confirmations (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), cart_hash TEXT NOT NULL, total INTEGER NOT NULL,
  second_step INTEGER NOT NULL DEFAULT 0, expires_at INTEGER NOT NULL, used_at INTEGER);
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
  confirmation_id TEXT NOT NULL UNIQUE REFERENCES confirmations(id), status TEXT NOT NULL, total INTEGER NOT NULL,
  address TEXT NOT NULL, eta_minutes INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS orders_by_user ON orders(user_id, created_at);
CREATE TABLE IF NOT EXISTS order_items (
  order_id TEXT NOT NULL REFERENCES orders(id), dish_id TEXT NOT NULL, name TEXT NOT NULL,
  price INTEGER NOT NULL, quantity INTEGER NOT NULL, added_by TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS order_events (order_id TEXT NOT NULL REFERENCES orders(id), status TEXT NOT NULL, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS groups (code TEXT PRIMARY KEY, host_id TEXT NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL);
`;

export function openDb(path: string, dataDir: string): DB {
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  const { n } = db.prepare("SELECT COUNT(*) AS n FROM restaurants").get() as { n: number };
  if (n === 0) seed(db, dataDir);
  return db;
}

export function seed(db: DB, dataDir: string): void {
  const read = (file: string) => JSON.parse(readFileSync(join(dataDir, file), "utf8"));
  const insR = db.prepare("INSERT INTO restaurants VALUES (?,?,?,?,?,?,?,?,?,?,?)");
  const insD = db.prepare("INSERT INTO dishes VALUES (?,?,?,?,?,?,?,?,?,?)");
  transaction(db, () => {
    for (const r of read("restaurants.json"))
      insR.run(r.id, r.name, r.city, r.cuisine, sanitiseText(r.description), r.lat, r.lng, r.rating, r.open_hours, r.is_open ? 1 : 0, r.price_band);
    for (const d of read("dishes.json"))
      insD.run(d.id, d.restaurant_id, d.name, d.veg_type, d.jain_friendly ? 1 : 0, d.spice_level, JSON.stringify(d.allergens), d.price, d.prep_minutes, d.rating);
  });
}

export function transaction<T>(db: DB, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
