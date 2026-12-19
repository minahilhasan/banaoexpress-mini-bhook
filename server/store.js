import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import seed from "./data.js";

const file = process.env.DB_FILE || path.join(import.meta.dirname, "db.json");

export const hash = (pw) => {
  const salt = crypto.randomBytes(16).toString("hex");
  return `${salt}:${crypto.scryptSync(pw, salt, 64).toString("hex")}`;
};
export const verify = (pw, stored) => {
  const [salt, key] = stored.split(":");
  return crypto.timingSafeEqual(Buffer.from(key, "hex"), crypto.scryptSync(pw, salt, 64));
};

const demoPay = (name) => `DEMO ONLY: Easypaisa 0300-0000000, account title: ${name}. Replace this in Details with real payment info.`;

export const db = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : (() => {
  const password = process.env.ADMIN_PASSWORD || crypto.randomBytes(9).toString("base64url");
  const email = (process.env.ADMIN_EMAIL || "admin@foodfinder.local").toLowerCase();
  console.log(`\nFirst run. Admin login: ${email} / ${password}\n(Shown once. Set ADMIN_EMAIL and ADMIN_PASSWORD to choose your own.)\n`);
  return {
    secret: crypto.randomBytes(32).toString("hex"),
    restaurants: seed.map((r) => ({ ...r, hidden: false, paymentInfo: demoPay(r.name) })),
    users: [{ id: "u-admin", email, role: "admin", hash: hash(password) }],
    reservations: [],
    ratings: [],
  };
})();

// Upgrade data saved by older versions of the app.
db.ratings ??= [];
db.restaurants.forEach((r) => { r.paymentInfo ??= demoPay(r.name); });
db.reservations.forEach((b) => { if (b.status === "pending") b.status = "awaiting_payment"; });

export const save = () => {
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(db, null, 2));
  fs.renameSync(`${file}.tmp`, file);
};
save();
