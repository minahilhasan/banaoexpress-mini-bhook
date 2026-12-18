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

export const db = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : (() => {
  const password = process.env.ADMIN_PASSWORD || crypto.randomBytes(9).toString("base64url");
  const email = (process.env.ADMIN_EMAIL || "admin@foodfinder.local").toLowerCase();
  console.log(`\nFirst run. Admin login: ${email} / ${password}\n(Shown once. Set ADMIN_EMAIL and ADMIN_PASSWORD to choose your own.)\n`);
  return {
    secret: crypto.randomBytes(32).toString("hex"),
    restaurants: seed.map((r) => ({ ...r, hidden: false })),
    users: [{ id: "u-admin", email, role: "admin", hash: hash(password) }],
    reservations: [],
  };
})();

export const save = () => {
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(db, null, 2));
  fs.renameSync(`${file}.tmp`, file);
};
save();
