// One-time import of data saved by the old file-based version (server/db.json + server/uploads/).
//   DATABASE_URL=postgres://... npm run import-json            (defaults to server/db.json)
//   npm run import-json -- path/to/db.json path/to/uploads
// Run it against an EMPTY database, before the app has ever started against it.
import fs from "node:fs";
import path from "node:path";

process.env.IMPORTING = "1"; // do not create a fresh admin: the old one is imported
process.env.SEED_DEMO = "0"; // do not add the demo restaurants

const file = path.resolve(process.argv[2] || path.join(import.meta.dirname, "db.json"));
const uploads = path.resolve(process.argv[3] || path.join(path.dirname(file), "uploads"));
if (!fs.existsSync(file)) { console.error(`Cannot find ${file}`); process.exit(1); }
const old = JSON.parse(fs.readFileSync(file, "utf8"));

const { transaction, q } = await import("./db.js");
if ((await q("SELECT 1 FROM restaurants LIMIT 1")).length || (await q("SELECT 1 FROM users LIMIT 1")).length) {
  console.error("The database already has data. Import into an empty database only."); process.exit(1);
}

const counts = { restaurants: 0, items: 0, users: 0, bookings: 0, screenshots: 0, ratings: 0 };
await transaction(async (t) => {
  for (const r of old.restaurants ?? []) {
    await t(`INSERT INTO restaurants(id, name, area, rating, lat, lng, hidden, payment_info) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
      [r.id, r.name, r.area, r.rating ?? null, r.lat, r.lng, !!r.hidden, r.paymentInfo ?? ""]);
    counts.restaurants++;
    for (const m of r.menu ?? []) {
      await t(`INSERT INTO menu_items(id, restaurant_id, name, price, category) VALUES($1,$2,$3,$4,$5)`, [m.id, r.id, m.name, m.price, m.category]);
      counts.items++;
    }
  }
  if (counts.restaurants) await t(`SELECT setval(pg_get_serial_sequence('restaurants','id'), (SELECT max(id) FROM restaurants))`);

  const userIds = new Set();
  for (const u of old.users ?? []) {
    await t(`INSERT INTO users(id, email, role, name, hash, restaurant_id) VALUES($1,$2,$3,$4,$5,$6)`,
      [u.id, u.email, u.role, u.name ?? null, u.hash, u.restaurantId ?? null]);
    userIds.add(u.id); counts.users++;
  }
  for (const b of old.reservations ?? []) {
    const status = b.status === "pending" ? "awaiting_payment" : b.status;
    await t(`INSERT INTO reservations(code, restaurant_id, user_id, name, phone, time, guests, deposit, status, reject_reason, created_at, proof_at)
             VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [b.code, b.restaurantId, userIds.has(b.userId) ? b.userId : null, b.name, b.phone, b.time, b.guests, b.deposit ?? 200, status,
       b.rejectReason ?? null, b.createdAt ?? new Date().toISOString(), b.proof?.uploadedAt ?? null]);
    counts.bookings++;
    const img = b.proof && path.join(uploads, path.basename(b.proof.file));
    if (img && fs.existsSync(img)) {
      await t(`INSERT INTO proofs(code, type, data) VALUES($1,$2,$3)`, [b.code, b.proof.type, fs.readFileSync(img)]);
      counts.screenshots++;
    } else if (b.proof) {
      await t(`UPDATE reservations SET proof_at = NULL, status = 'awaiting_payment' WHERE code = $1`, [b.code]);
      console.warn(`Screenshot file missing for booking ${b.code}; set back to "awaiting payment".`);
    }
  }
  for (const x of old.ratings ?? []) {
    if (!userIds.has(x.userId)) continue;
    await t(`INSERT INTO ratings(user_id, item_id, restaurant_id, stars, at) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
      [x.userId, x.itemId, x.restaurantId, x.stars, x.at ?? new Date().toISOString()]);
    counts.ratings++;
  }
});
console.log("Imported:", counts);
process.exit(0);
