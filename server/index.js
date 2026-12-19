import express from "express";
import fs from "node:fs";
import path from "node:path";
import crypto, { randomUUID } from "node:crypto";
import { db, save, hash, verify } from "./store.js";

const DEPOSIT = 200; // PKR, credited against the bill (demo: never charged)
const UPLOADS = process.env.UPLOAD_DIR || path.join(import.meta.dirname, "uploads");
fs.mkdirSync(UPLOADS, { recursive: true });
const app = express();
app.use(express.json());

const mapUrl = (r) => `https://www.google.com/maps/search/?api=1&query=${r.lat},${r.lng}`;
const str = (v, max) => typeof v === "string" && v.trim().length > 0 && v.trim().length <= max;
const num = (v, lo, hi) => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
const live = () => db.restaurants.filter((r) => !r.hidden);

const ratingStats = () => {
  const m = new Map();
  for (const x of db.ratings) { const s = m.get(x.itemId) ?? { sum: 0, n: 0 }; s.sum += x.stars; s.n++; m.set(x.itemId, s); }
  return m;
};
const withStats = (item, m) => {
  const s = m.get(item.id);
  return { ...item, rating: s ? Math.round((s.sum / s.n) * 10) / 10 : null, ratings: s?.n ?? 0 };
};
const clean = ({ proof, userId, ...b }) => ({ ...b, hasProof: !!proof, proofAt: proof?.uploadedAt ?? null });
const sniff = (b) => {
  if (b.length < 12) return null;
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return ["png", "image/png"];
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return ["jpg", "image/jpeg"];
  if (b.subarray(0, 4).toString() === "RIFF" && b.subarray(8, 12).toString() === "WEBP") return ["webp", "image/webp"];
  return null;
};
const sendProof = (b, res) => {
  if (!b?.proof) return res.status(404).json({ error: "No screenshot uploaded." });
  res.set({ "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox; default-src 'none'" });
  res.sendFile(path.join(UPLOADS, b.proof.file));
};

/* ---------- public ---------- */
app.get("/api/search", (req, res) => {
  let q = String(req.query.q ?? "").trim().toLowerCase();
  let max = Number(req.query.max) || Infinity;
  const budget = q.match(/\s*(?:under|below)\s+(?:rs\.?\s*)?([\d,]+)$/);
  if (budget) { max = Math.min(max, Number(budget[1].replaceAll(",", ""))); q = q.slice(0, budget.index); }
  if (!q) return res.json([]);
  const st = ratingStats();
  res.json(live().flatMap((r) =>
    r.menu.filter((m) => m.name.toLowerCase().includes(q) && m.price <= max).map((m) => {
      const s = withStats(m, st);
      return {
        itemId: m.id, item: m.name, price: m.price, itemRating: s.rating, itemRatings: s.ratings,
        restaurantId: r.id, restaurant: r.name, area: r.area, rating: r.rating, mapUrl: mapUrl(r),
      };
    })));
});

app.get("/api/restaurants/:id", (req, res) => {
  const r = live().find((x) => x.id === Number(req.params.id));
  if (!r) return res.status(404).json({ error: "Restaurant not found" });
  const { paymentInfo, hidden, ...rest } = r, st = ratingStats();
  res.json({ ...rest, menu: r.menu.map((m) => withStats(m, st)), mapUrl: mapUrl(r), deposit: DEPOSIT, canBook: !!paymentInfo });
});

/* ---------- auth ---------- */
const sign = (p) => {
  const body = Buffer.from(JSON.stringify(p)).toString("base64url");
  return `${body}.${crypto.createHmac("sha256", db.secret).update(body).digest("base64url")}`;
};
const readToken = (t = "") => {
  const [body, sig] = t.split(".");
  if (!body || !sig) return null;
  const good = crypto.createHmac("sha256", db.secret).update(body).digest("base64url");
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
  const p = JSON.parse(Buffer.from(body, "base64url"));
  return p.exp > Date.now() ? p : null;
};
const auth = (...roles) => (req, res, next) => {
  const p = readToken((req.headers.authorization ?? "").replace(/^Bearer /, ""));
  const user = p && db.users.find((u) => u.id === p.uid);
  if (!user) return res.status(401).json({ error: "Please sign in again." });
  if (!roles.includes(user.role)) return res.status(403).json({ error: "Not allowed." });
  req.user = user; next();
};
const pub = (u) => ({ id: u.id, email: u.email, role: u.role, name: u.name ?? null, restaurantId: u.restaurantId ?? null });

const attempts = new Map();
const DUMMY = hash("dummy");
app.post("/api/auth/login", (req, res) => {
  const email = String(req.body?.email ?? "").trim().toLowerCase();
  const password = String(req.body?.password ?? "");
  const key = `${req.ip}|${email}`, a = attempts.get(key);
  if (a && a.n >= 5 && Date.now() - a.t < 15 * 60e3)
    return res.status(429).json({ error: "Too many attempts. Try again in 15 minutes." });
  const user = db.users.find((u) => u.email === email);
  if (!(user ? verify(password, user.hash) : (verify(password, DUMMY), false))) {
    attempts.set(key, { n: (a?.n ?? 0) + 1, t: Date.now() });
    return res.status(401).json({ error: "Wrong email or password." });
  }
  attempts.delete(key);
  res.json({ token: sign({ uid: user.id, exp: Date.now() + 12 * 3600e3 }), user: pub(user) });
});

app.get("/api/me", auth("admin", "manager"), (req, res) => res.json({ user: pub(req.user) }));

app.post("/api/me/password", auth("admin", "manager"), (req, res) => {
  const { current, next } = req.body ?? {};
  if (typeof current !== "string" || !verify(current, req.user.hash)) return res.status(400).json({ error: "Current password is wrong." });
  if (typeof next !== "string" || next.length < 10) return res.status(400).json({ error: "New password needs at least 10 characters." });
  req.user.hash = hash(next); save(); res.json({ ok: true });
});

/* ---------- customers ---------- */
const regs = new Map();
app.post("/api/auth/register", (req, res) => {
  const { name, email, password } = req.body ?? {};
  const e = String(email ?? "").trim().toLowerCase(), now = Date.now(), r = regs.get(req.ip);
  const fresh = r && now - r.t < 3600e3;
  if (fresh && r.n >= 10) return res.status(429).json({ error: "Too many sign-ups from this network. Try again later." });
  if (!str(name, 60)) return res.status(400).json({ error: "Enter your name." });
  if (!/^\S+@\S+\.\S+$/.test(e) || e.length > 120) return res.status(400).json({ error: "Enter a valid email." });
  if (typeof password !== "string" || password.length < 8 || password.length > 100) return res.status(400).json({ error: "Password needs at least 8 characters." });
  if (db.users.some((u) => u.email === e)) return res.status(409).json({ error: "That email already has an account. Try signing in." });
  const user = { id: `c-${randomUUID().slice(0, 8)}`, email: e, role: "customer", name: name.trim(), hash: hash(password) };
  db.users.push(user); save();
  regs.set(req.ip, fresh ? { n: r.n + 1, t: r.t } : { n: 1, t: now });
  res.status(201).json({ token: sign({ uid: user.id, exp: now + 12 * 3600e3 }), user: pub(user) });
});

const customer = auth("customer");
const OPEN = ["awaiting_payment", "proof_submitted", "rejected"];
const view = (b) => {
  const r = db.restaurants.find((x) => x.id === b.restaurantId);
  const given = new Map(db.ratings.filter((x) => x.userId === b.userId).map((x) => [x.itemId, x.stars]));
  return {
    ...clean(b), restaurant: r?.name ?? "(removed)", area: r?.area, mapUrl: r && mapUrl(r), paymentInfo: r?.paymentInfo ?? "",
    rateable: b.status === "completed" && r ? r.menu.map((m) => ({ id: m.id, name: m.name, category: m.category, stars: given.get(m.id) ?? 0 })) : [],
  };
};
const mine = (req, res, next) => {
  const b = db.reservations.find((x) => x.code === req.params.code && x.userId === req.user.id);
  if (!b) return res.status(404).json({ error: "Booking not found" });
  req.b = b; next();
};

app.get("/api/account/me", customer, (req, res) => res.json({ user: pub(req.user) }));

app.post("/api/reservations", customer, (req, res) => {
  const { restaurantId, phone, time, guests } = req.body ?? {};
  const r = live().find((x) => x.id === restaurantId);
  const when = new Date(time);
  if (!r || !/^\+?\d{10,13}$/.test(phone ?? "") || !(when > new Date()) || !Number.isInteger(guests) || guests < 1 || guests > 20)
    return res.status(400).json({ error: "Check your phone number, a future time and guests (1-20)." });
  if (!r.paymentInfo) return res.status(400).json({ error: "This restaurant is not taking reservations yet." });
  if (db.reservations.filter((b) => b.userId === req.user.id && b.status === "awaiting_payment").length >= 3)
    return res.status(400).json({ error: "Please pay for your open bookings first, or cancel them." });
  const booking = {
    code: randomUUID().slice(0, 8).toUpperCase(), restaurantId, userId: req.user.id, name: req.user.name, phone,
    time: when.toISOString(), guests, deposit: DEPOSIT, status: "awaiting_payment", createdAt: new Date().toISOString(),
  };
  db.reservations.push(booking); save();
  res.status(201).json(view(booking));
});

app.get("/api/account/reservations", customer, (req, res) =>
  res.json(db.reservations.filter((b) => b.userId === req.user.id).sort((a, b) => b.time.localeCompare(a.time)).map(view)));

const imageBody = express.raw({ type: ["image/png", "image/jpeg", "image/webp"], limit: "5mb" });
app.put("/api/account/reservations/:code/proof", customer, mine, imageBody, (req, res) => {
  const b = req.b;
  if (!OPEN.includes(b.status)) return res.status(409).json({ error: "This booking no longer needs a screenshot." });
  const kind = Buffer.isBuffer(req.body) && sniff(req.body);
  if (!kind) return res.status(400).json({ error: "Upload a PNG, JPG or WebP screenshot." });
  const file = `${b.code}-${randomUUID().slice(0, 8)}.${kind[0]}`;
  fs.writeFileSync(path.join(UPLOADS, file), req.body);
  if (b.proof) fs.rmSync(path.join(UPLOADS, b.proof.file), { force: true });
  b.proof = { file, type: kind[1], uploadedAt: new Date().toISOString() };
  b.status = "proof_submitted"; delete b.rejectReason; save();
  res.json(view(b));
});
app.get("/api/account/reservations/:code/proof", customer, mine, (req, res) => sendProof(req.b, res));
app.post("/api/account/reservations/:code/cancel", customer, mine, (req, res) => {
  if (!OPEN.includes(req.b.status)) return res.status(409).json({ error: "Please contact the restaurant to change a confirmed booking." });
  req.b.status = "cancelled"; save(); res.json(view(req.b));
});

app.post("/api/account/ratings", customer, (req, res) => {
  const { restaurantId, itemId, stars } = req.body ?? {};
  const r = db.restaurants.find((x) => x.id === restaurantId), item = r?.menu.find((m) => m.id === itemId);
  if (!item || !Number.isInteger(stars) || stars < 1 || stars > 5) return res.status(400).json({ error: "Pick 1 to 5 stars for a dish on the menu." });
  if (!db.reservations.some((b) => b.userId === req.user.id && b.restaurantId === r.id && b.status === "completed"))
    return res.status(403).json({ error: "You can rate dishes after your visit is marked completed." });
  const old = db.ratings.find((x) => x.userId === req.user.id && x.itemId === itemId);
  if (old) Object.assign(old, { stars, at: new Date().toISOString() });
  else db.ratings.push({ userId: req.user.id, restaurantId: r.id, itemId, stars, at: new Date().toISOString() });
  save(); res.json({ ok: true });
});

/* ---------- panel: shared by managers (own restaurant) and admin (all) ---------- */
const panel = auth("admin", "manager");
const owned = (req, res, next) => {
  const r = db.restaurants.find((x) => x.id === Number(req.params.id));
  if (!r) return res.status(404).json({ error: "Restaurant not found" });
  if (req.user.role === "manager" && req.user.restaurantId !== r.id) return res.status(403).json({ error: "Not allowed." });
  req.r = r; next();
};
const menuItem = (b) => {
  const item = { name: b?.name?.trim?.(), price: b?.price, category: b?.category?.trim?.() };
  return str(item.name, 80) && str(item.category, 30) && Number.isInteger(item.price) && item.price >= 1 && item.price <= 100000 ? item : null;
};

app.get("/api/panel/restaurants", panel, (req, res) => {
  const list = req.user.role === "admin" ? db.restaurants : db.restaurants.filter((r) => r.id === req.user.restaurantId);
  res.json(list.map(({ menu, ...r }) => ({ ...r, items: menu.length })));
});
app.get("/api/panel/restaurants/:id", panel, owned, (req, res) => res.json(req.r));

app.patch("/api/panel/restaurants/:id", panel, owned, (req, res) => {
  const b = req.body ?? {}, admin = req.user.role === "admin", out = {};
  if ("name" in b) { if (!str(b.name, 80)) return res.status(400).json({ error: "Name is required." }); out.name = b.name.trim(); }
  if ("area" in b) { if (!str(b.area, 60)) return res.status(400).json({ error: "Area is required." }); out.area = b.area.trim(); }
  if ("lat" in b) { if (!num(b.lat, -90, 90)) return res.status(400).json({ error: "Latitude must be -90 to 90." }); out.lat = b.lat; }
  if ("lng" in b) { if (!num(b.lng, -180, 180)) return res.status(400).json({ error: "Longitude must be -180 to 180." }); out.lng = b.lng; }
  if ("paymentInfo" in b) {
    if (typeof b.paymentInfo !== "string" || b.paymentInfo.length > 300) return res.status(400).json({ error: "Payment details must be under 300 characters." });
    out.paymentInfo = b.paymentInfo.trim();
  }
  if (admin && "rating" in b) { if (b.rating !== null && !num(b.rating, 0, 5)) return res.status(400).json({ error: "Rating must be 0 to 5, or empty." }); out.rating = b.rating; }
  if (admin && "hidden" in b) out.hidden = b.hidden === true;
  Object.assign(req.r, out); save(); res.json(req.r);
});

app.post("/api/panel/restaurants/:id/menu", panel, owned, (req, res) => {
  const item = menuItem(req.body);
  if (!item) return res.status(400).json({ error: "Give a name, a category and a whole-number price." });
  req.r.menu.push({ id: `${req.r.id}-${randomUUID().slice(0, 8)}`, ...item }); save(); res.status(201).json(req.r);
});
app.patch("/api/panel/restaurants/:id/menu/:itemId", panel, owned, (req, res) => {
  const m = req.r.menu.find((x) => x.id === req.params.itemId), item = menuItem(req.body);
  if (!m) return res.status(404).json({ error: "Item not found" });
  if (!item) return res.status(400).json({ error: "Give a name, a category and a whole-number price." });
  Object.assign(m, item); save(); res.json(m);
});
app.delete("/api/panel/restaurants/:id/menu/:itemId", panel, owned, (req, res) => {
  req.r.menu = req.r.menu.filter((x) => x.id !== req.params.itemId);
  db.ratings = db.ratings.filter((x) => x.itemId !== req.params.itemId); save(); res.json({ ok: true });
});

app.get("/api/panel/reservations", panel, (req, res) => {
  const names = new Map(db.restaurants.map((r) => [r.id, r.name]));
  res.json(db.reservations
    .filter((b) => req.user.role === "admin" || b.restaurantId === req.user.restaurantId)
    .map((b) => ({ ...clean(b), restaurant: names.get(b.restaurantId) ?? "(removed)" }))
    .sort((a, b) => a.time.localeCompare(b.time)));
});
const theirs = (req, res, next) => {
  const b = db.reservations.find((x) => x.code === req.params.code);
  if (!b || (req.user.role === "manager" && b.restaurantId !== req.user.restaurantId)) return res.status(404).json({ error: "Booking not found" });
  req.b = b; next();
};
app.get("/api/panel/reservations/:code/proof", panel, theirs, (req, res) => sendProof(req.b, res));

const FROM = { confirmed: ["proof_submitted"], rejected: ["proof_submitted"], completed: ["confirmed"], cancelled: [...OPEN, "confirmed"] };
app.patch("/api/panel/reservations/:code", panel, theirs, (req, res) => {
  const { status, reason } = req.body ?? {}, b = req.b;
  if (!FROM[status]) return res.status(400).json({ error: "Unknown status." });
  if (!FROM[status].includes(b.status)) return res.status(409).json({ error: `A booking that is "${b.status}" cannot be changed to "${status}".` });
  if (reason != null && (typeof reason !== "string" || reason.length > 200)) return res.status(400).json({ error: "Reason must be under 200 characters." });
  if (status === "rejected") b.rejectReason = (reason ?? "").trim(); else delete b.rejectReason;
  b.status = status; save(); res.json(clean(b));
});

/* ---------- admin only ---------- */
const admin = auth("admin");
app.get("/api/admin/stats", admin, (req, res) => {
  const now = new Date().toISOString(), by = (s) => db.reservations.filter((b) => b.status === s).length;
  res.json({
    restaurants: db.restaurants.length, live: live().length, menuItems: db.restaurants.reduce((n, r) => n + r.menu.length, 0),
    managers: db.users.filter((u) => u.role === "manager").length, bookings: db.reservations.length,
    upcoming: db.reservations.filter((b) => b.time > now && b.status !== "cancelled").length,
    pending: by("proof_submitted"), confirmed: by("confirmed"), customers: db.users.filter((u) => u.role === "customer").length,
    depositsHeld: db.reservations.filter((b) => ["confirmed", "completed"].includes(b.status)).reduce((n, b) => n + b.deposit, 0),
  });
});

app.post("/api/admin/restaurants", admin, (req, res) => {
  const b = req.body ?? {};
  if (!str(b.name, 80) || !str(b.area, 60) || !num(b.lat, -90, 90) || !num(b.lng, -180, 180) || (b.rating != null && !num(b.rating, 0, 5)))
    return res.status(400).json({ error: "Name, area, valid coordinates and (optional) rating 0-5 are needed." });
  const r = { id: Math.max(0, ...db.restaurants.map((x) => x.id)) + 1, name: b.name.trim(), area: b.area.trim(),
    rating: b.rating ?? null, lat: b.lat, lng: b.lng, hidden: true, menu: [] };
  db.restaurants.push(r); save(); res.status(201).json(r);
});
app.delete("/api/admin/restaurants/:id", admin, (req, res) => {
  const id = Number(req.params.id);
  if (!db.restaurants.some((r) => r.id === id)) return res.status(404).json({ error: "Restaurant not found" });
  db.restaurants = db.restaurants.filter((r) => r.id !== id);
  db.ratings = db.ratings.filter((x) => x.restaurantId !== id);
  db.users = db.users.filter((u) => u.restaurantId !== id); save(); res.json({ ok: true });
});

const newPassword = () => crypto.randomBytes(9).toString("base64url");
app.get("/api/admin/managers", admin, (req, res) =>
  res.json(db.users.filter((u) => u.role === "manager").map((u) => ({ ...pub(u), restaurant: db.restaurants.find((r) => r.id === u.restaurantId)?.name }))));
app.post("/api/admin/managers", admin, (req, res) => {
  const email = String(req.body?.email ?? "").trim().toLowerCase(), restaurantId = req.body?.restaurantId;
  if (!/^\S+@\S+\.\S+$/.test(email)) return res.status(400).json({ error: "Enter a valid email." });
  if (!db.restaurants.some((r) => r.id === restaurantId)) return res.status(400).json({ error: "Pick a restaurant." });
  if (db.users.some((u) => u.email === email)) return res.status(409).json({ error: "That email already has an account." });
  const password = newPassword();
  const user = { id: `u-${randomUUID().slice(0, 8)}`, email, role: "manager", restaurantId, hash: hash(password) };
  db.users.push(user); save(); res.status(201).json({ user: pub(user), password });
});
app.post("/api/admin/managers/:id/reset", admin, (req, res) => {
  const u = db.users.find((x) => x.id === req.params.id && x.role === "manager");
  if (!u) return res.status(404).json({ error: "Manager not found" });
  const password = newPassword(); u.hash = hash(password); save(); res.json({ password });
});
app.delete("/api/admin/managers/:id", admin, (req, res) => {
  db.users = db.users.filter((u) => !(u.id === req.params.id && u.role === "manager")); save(); res.json({ ok: true });
});

app.use("/api", (req, res) => res.status(404).json({ error: "Not found" }));
app.use((err, req, res, next) => {
  if (err.status === 413) return res.status(413).json({ error: "That image is too large (max 5 MB)." });
  res.status(err.status || 500).json({ error: err.status ? "Invalid request." : "Server error." });
});
app.use(express.static(path.join(import.meta.dirname, "../client/dist")));

const port = process.env.PORT || 4000;
app.listen(port, () => console.log(`http://localhost:${port}`));