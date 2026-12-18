import express from "express";
import path from "node:path";
import crypto, { randomUUID } from "node:crypto";
import { db, save, hash, verify } from "./store.js";

const DEPOSIT = 200; // PKR, credited against the bill (demo: never charged)
const STATUSES = ["pending", "confirmed", "completed", "cancelled"];
const app = express();
app.use(express.json());

const mapUrl = (r) => `https://www.google.com/maps/search/?api=1&query=${r.lat},${r.lng}`;
const str = (v, max) => typeof v === "string" && v.trim().length > 0 && v.trim().length <= max;
const num = (v, lo, hi) => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
const live = () => db.restaurants.filter((r) => !r.hidden);

/* ---------- public ---------- */
app.get("/api/search", (req, res) => {
  let q = String(req.query.q ?? "").trim().toLowerCase();
  let max = Number(req.query.max) || Infinity;
  const budget = q.match(/\s*(?:under|below)\s+(?:rs\.?\s*)?([\d,]+)$/);
  if (budget) { max = Math.min(max, Number(budget[1].replaceAll(",", ""))); q = q.slice(0, budget.index); }
  if (!q) return res.json([]);
  res.json(live().flatMap((r) =>
    r.menu.filter((m) => m.name.toLowerCase().includes(q) && m.price <= max).map((m) => ({
      itemId: m.id, item: m.name, price: m.price,
      restaurantId: r.id, restaurant: r.name, area: r.area, rating: r.rating, mapUrl: mapUrl(r),
    }))));
});

app.get("/api/restaurants/:id", (req, res) => {
  const r = live().find((x) => x.id === Number(req.params.id));
  if (!r) return res.status(404).json({ error: "Restaurant not found" });
  res.json({ ...r, mapUrl: mapUrl(r), deposit: DEPOSIT });
});

app.post("/api/reservations", (req, res) => {
  const { restaurantId, name, phone, time, guests } = req.body ?? {};
  const r = live().find((x) => x.id === restaurantId);
  const when = new Date(time);
  if (!r || !str(name, 80) || !/^\+?\d{10,13}$/.test(phone ?? "") ||
      !(when > new Date()) || !Number.isInteger(guests) || guests < 1 || guests > 20)
    return res.status(400).json({ error: "Check your name, phone, future time and guests (1-20)." });
  const booking = {
    code: randomUUID().slice(0, 8).toUpperCase(), restaurantId, name: name.trim(), phone,
    time: when.toISOString(), guests, deposit: DEPOSIT, status: "pending",
    paymentStatus: "DEMO_NOT_CHARGED", createdAt: new Date().toISOString(),
  };
  db.reservations.push(booking); save();
  res.status(201).json(booking);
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
const pub = (u) => ({ id: u.id, email: u.email, role: u.role, restaurantId: u.restaurantId ?? null });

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
  req.r.menu = req.r.menu.filter((x) => x.id !== req.params.itemId); save(); res.json({ ok: true });
});

app.get("/api/panel/reservations", panel, (req, res) => {
  const names = new Map(db.restaurants.map((r) => [r.id, r.name]));
  res.json(db.reservations
    .filter((b) => req.user.role === "admin" || b.restaurantId === req.user.restaurantId)
    .map((b) => ({ ...b, restaurant: names.get(b.restaurantId) ?? "(removed)" }))
    .sort((a, b) => a.time.localeCompare(b.time)));
});
app.patch("/api/panel/reservations/:code", panel, (req, res) => {
  const b = db.reservations.find((x) => x.code === req.params.code);
  if (!b || (req.user.role === "manager" && b.restaurantId !== req.user.restaurantId)) return res.status(404).json({ error: "Booking not found" });
  if (!STATUSES.includes(req.body?.status)) return res.status(400).json({ error: "Unknown status." });
  b.status = req.body.status; save(); res.json(b);
});

/* ---------- admin only ---------- */
const admin = auth("admin");
app.get("/api/admin/stats", admin, (req, res) => {
  const now = new Date().toISOString(), by = (s) => db.reservations.filter((b) => b.status === s).length;
  res.json({
    restaurants: db.restaurants.length, live: live().length, menuItems: db.restaurants.reduce((n, r) => n + r.menu.length, 0),
    managers: db.users.filter((u) => u.role === "manager").length, bookings: db.reservations.length,
    upcoming: db.reservations.filter((b) => b.time > now && b.status !== "cancelled").length,
    pending: by("pending"), confirmed: by("confirmed"),
    depositsHeld: db.reservations.filter((b) => b.status === "confirmed").reduce((n, b) => n + b.deposit, 0),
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
app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.status ? "Invalid request." : "Server error." }));
app.use(express.static(path.join(import.meta.dirname, "../client/dist")));

const port = process.env.PORT || 4000;
app.listen(port, () => console.log(`http://localhost:${port}`));
