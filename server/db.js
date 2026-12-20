import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import seed from "./data.js";

const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
const isProd = !!process.env.VERCEL || process.env.NODE_ENV === "production";

/* ---------- passwords ---------- */
export const hash = (pw) => {
  const salt = crypto.randomBytes(16).toString("hex");
  return `${salt}:${crypto.scryptSync(pw, salt, 64).toString("hex")}`;
};
export const verify = (pw, stored) => {
  const [salt, key] = stored.split(":");
  return crypto.timingSafeEqual(Buffer.from(key, "hex"), crypto.scryptSync(pw, salt, 64));
};

/* ---------- connection ----------
   DATABASE_URL set (Neon on Vercel): real Postgres through `pg`.
   Not set (your laptop): an embedded Postgres stored in .data/pgdata, so nothing to install. */
let pool, lite;
async function open() {
  if (url) {
    const { default: pg } = await import("pg");
    pool = new pg.Pool({ connectionString: url, max: 3, idleTimeoutMillis: 10000, connectionTimeoutMillis: 10000 });
    pool.on("error", (e) => console.error("Database pool error:", e.message));
  } else {
    if (isProd) throw new Error("DATABASE_URL is not set. Add a Postgres database to this project.");
    const name = "@electric-sql/pglite"; // variable on purpose: keeps it out of the Vercel bundle
    const { PGlite } = await import(name);
    const dir = process.env.PGLITE_DIR || path.join(import.meta.dirname, "../.data/pgdata");
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    lite = new PGlite(dir);
    await lite.waitReady;
  }
}
const run = async (text, params = []) => (pool ? (await pool.query(text, params)).rows : (await lite.query(text, params)).rows);

async function tx(fn) {
  if (lite) return lite.transaction((t) => fn((text, params = []) => t.query(text, params).then((r) => r.rows)));
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    const out = await fn((text, params = []) => c.query(text, params).then((r) => r.rows));
    await c.query("COMMIT");
    return out;
  } catch (e) {
    await c.query("ROLLBACK").catch(() => {});
    throw e;
  } finally { c.release(); }
}

/* ---------- schema (safe to run on every start) ---------- */
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS meta (key text PRIMARY KEY, value text NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS restaurants (
     id serial PRIMARY KEY, name text NOT NULL, area text NOT NULL, rating double precision,
     lat double precision NOT NULL, lng double precision NOT NULL,
     hidden boolean NOT NULL DEFAULT false, payment_info text NOT NULL DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS menu_items (
     id text PRIMARY KEY, restaurant_id int NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
     name text NOT NULL, price int NOT NULL, category text NOT NULL, seq bigserial)`,
  `CREATE INDEX IF NOT EXISTS menu_items_restaurant ON menu_items(restaurant_id)`,
  `CREATE TABLE IF NOT EXISTS users (
     id text PRIMARY KEY, email text UNIQUE NOT NULL, role text NOT NULL, name text, hash text NOT NULL,
     restaurant_id int REFERENCES restaurants(id) ON DELETE CASCADE)`,
  `CREATE TABLE IF NOT EXISTS reservations (
     code text PRIMARY KEY, restaurant_id int REFERENCES restaurants(id) ON DELETE SET NULL,
     user_id text REFERENCES users(id) ON DELETE SET NULL, name text NOT NULL, phone text NOT NULL,
     time timestamptz NOT NULL, guests int NOT NULL, deposit int NOT NULL, status text NOT NULL,
     reject_reason text, created_at timestamptz NOT NULL DEFAULT now(), proof_at timestamptz)`,
  `CREATE INDEX IF NOT EXISTS reservations_restaurant ON reservations(restaurant_id)`,
  `CREATE INDEX IF NOT EXISTS reservations_user ON reservations(user_id)`,
  // Screenshots live in their own table so booking lists never load the image bytes.
  `CREATE TABLE IF NOT EXISTS proofs (
     code text PRIMARY KEY REFERENCES reservations(code) ON DELETE CASCADE, type text NOT NULL, data bytea NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS reservation_items (
     id serial PRIMARY KEY, code text NOT NULL REFERENCES reservations(code) ON DELETE CASCADE,
     item_id text NOT NULL, name text NOT NULL, price int NOT NULL, qty int NOT NULL CHECK (qty BETWEEN 1 AND 20))`,
  `CREATE INDEX IF NOT EXISTS reservation_items_code ON reservation_items(code)`,
  `CREATE TABLE IF NOT EXISTS ratings (
     user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     item_id text NOT NULL REFERENCES menu_items(id) ON DELETE CASCADE,
     restaurant_id int NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
     stars int NOT NULL CHECK (stars BETWEEN 1 AND 5), at timestamptz NOT NULL DEFAULT now(),
     PRIMARY KEY (user_id, item_id))`,
  `CREATE TABLE IF NOT EXISTS rate_limits (key text PRIMARY KEY, n int NOT NULL, t timestamptz NOT NULL)`,
];

export const demoPay = (name) => `DEMO ONLY: Easypaisa 0300-0000000, account title: ${name}. Replace this in Details with real payment info.`;
let SECRET;

async function init() {
  await open();
  await tx(async (t) => {
    await t("SELECT pg_advisory_xact_lock(727274)"); // two cold starts must not set up at the same time
    for (const sql of SCHEMA) await t(sql);

    await t(`INSERT INTO meta(key, value) VALUES('secret', $1) ON CONFLICT DO NOTHING`, [crypto.randomBytes(32).toString("hex")]);
    SECRET = process.env.AUTH_SECRET || (await t(`SELECT value FROM meta WHERE key='secret'`))[0].value;

    const first = await t(`INSERT INTO meta(key, value) VALUES('seeded', '1') ON CONFLICT DO NOTHING RETURNING key`);
    if (first.length && process.env.SEED_DEMO !== "0") {
      for (const r of seed) {
        await t(`INSERT INTO restaurants(id, name, area, rating, lat, lng, payment_info) VALUES($1,$2,$3,$4,$5,$6,$7)`,
          [r.id, r.name, r.area, r.rating, r.lat, r.lng, demoPay(r.name)]);
        for (const m of r.menu) await t(`INSERT INTO menu_items(id, restaurant_id, name, price, category) VALUES($1,$2,$3,$4,$5)`, [m.id, r.id, m.name, m.price, m.category]);
      }
      await t(`SELECT setval(pg_get_serial_sequence('restaurants','id'), (SELECT max(id) FROM restaurants))`);
    }

    if (!process.env.IMPORTING && !(await t(`SELECT 1 FROM users WHERE role='admin' LIMIT 1`)).length) {
      let email = (process.env.ADMIN_EMAIL || "").trim().toLowerCase(), password = process.env.ADMIN_PASSWORD;
      if (!email || !password) {
        if (isProd) return console.warn("No admin account yet. Set ADMIN_EMAIL and ADMIN_PASSWORD in the project settings and redeploy.");
        email ||= "admin@foodfinder.local";
        password ||= crypto.randomBytes(9).toString("base64url");
        console.log(`\nFirst run. Admin login: ${email} / ${password}\n(Shown once. Set ADMIN_EMAIL and ADMIN_PASSWORD to choose your own.)\n`);
      }
      await t(`INSERT INTO users(id, email, role, hash) VALUES($1,$2,'admin',$3) ON CONFLICT (email) DO NOTHING`, ["u-admin", email, hash(password)]);
    }
  });
}

let starting;
export const ready = () => (starting ??= init().catch((e) => { starting = null; throw e; }));
export const q = async (text, params = []) => { await ready(); return run(text, params); };
export const one = async (text, params = []) => (await q(text, params))[0];
export const secret = () => SECRET;
export const transaction = async (fn) => { await ready(); return tx(fn); };
