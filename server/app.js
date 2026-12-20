import express from "express";
import crypto, { randomUUID } from "node:crypto";
import { q, one, ready, secret, hash, verify, transaction } from "./db.js";

const DEPOSIT = 200; // PKR, credited against the bill
const MAX_IMAGE = "4mb"; // Vercel rejects request bodies over 4.5 MB
const OPEN = ["awaiting_payment", "proof_submitted", "rejected"];
const BOOKING_LEAD_MS = 5 * 60e3;

const app = express();
app.set("trust proxy", 1);
app.use(express.json());
app.use("/api", async (req, res, next) => { await ready(); next(); });

const mapUrl = (r) => `https://www.google.com/maps/search/?api=1&query=${r.lat},${r.lng}`;
const str = (v, max) => typeof v === "string" && v.trim().length > 0 && v.trim().length <= max;
const num = (v, lo, hi) => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
const rid = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 && n < 2147483647 ? n : null; };
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });

const R = `id, name, area, rating, lat, lng, hidden, payment_info AS "paymentInfo"`;
const menuOf = (restaurantId) => q(
  `SELECT m.id, m.name, m.price, m.category, ROUND(AVG(x.stars)::numeric, 1)::float8 AS rating, COUNT(x.stars)::int AS ratings
   FROM menu_items m LEFT JOIN ratings x ON x.item_id = m.id WHERE m.restaurant_id = $1 GROUP BY m.id ORDER BY m.seq`, [restaurantId]);

app.get("/api/health", async (req, res) => { await q("SELECT 1"); res.json({ ok: true }); });

/* ---------- public ---------- */
app.get("/api/search", async (req, res) => {
  let text = String(req.query.q ?? "").trim().toLowerCase();
  let max = Number(req.query.max) || Infinity;
  const budget = text.match(/\s*(?:under|below)\s+(?:rs\.?\s*)?([\d,]+)$/);
  if (budget) { max = Math.min(max, Number(budget[1].replaceAll(",", ""))); text = text.slice(0, budget.index); }
  if (!text) return res.json([]);
  const rows = await q(
    `SELECT m.id AS "itemId", m.name AS item, m.category, m.price, r.id AS "restaurantId", r.name AS restaurant, r.area, r.rating, r.lat, r.lng,
            ROUND(AVG(x.stars)::numeric, 1)::float8 AS "itemRating", COUNT(x.stars)::int AS "itemRatings"
     FROM menu_items m JOIN restaurants r ON r.id = m.restaurant_id LEFT JOIN ratings x ON x.item_id = m.id
     WHERE NOT r.hidden AND (lower(m.name) LIKE $1 OR lower(m.category) LIKE $1) AND m.price <= $2
     GROUP BY m.id, r.id ORDER BY r.id, m.seq`,
    [`%${text.replace(/[\\%_]/g, "\\$&")}%`, Number.isFinite(max) ? Math.min(max, 2147483647) : 2147483647]);
  res.json(rows.map(({ lat, lng, ...x }) => ({ ...x, mapUrl: mapUrl({ lat, lng }) })));
});

app.get("/api/categories", async (req, res) => res.json(await q(
  `SELECT min(m.category) AS name, count(*)::int AS dishes FROM menu_items m JOIN restaurants r ON r.id = m.restaurant_id
   WHERE NOT r.hidden GROUP BY lower(m.category) ORDER BY dishes DESC, name LIMIT 24`)));

app.get("/api/restaurants/:id", async (req, res) => {
  const id = rid(req.params.id);
  const r = id && (await one(`SELECT ${R} FROM restaurants WHERE id = $1 AND NOT hidden`, [id]));
  if (!r) return bad(res, "Restaurant not found", 404);
  const { paymentInfo, hidden, ...rest } = r;
  res.json({ ...rest, menu: await menuOf(r.id), mapUrl: mapUrl(r), deposit: DEPOSIT, canBook: !!paymentInfo });
});

/* ---------- auth ---------- */
const sign = (p) => {
  const body = Buffer.from(JSON.stringify(p)).toString("base64url");
  return `${body}.${crypto.createHmac("sha256", secret()).update(body).digest("base64url")}`;
};
const readToken = (t = "") => {
  const [body, sig] = t.split(".");
  if (!body || !sig) return null;
  const good = crypto.createHmac("sha256", secret()).update(body).digest("base64url");
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
  try { const p = JSON.parse(Buffer.from(body, "base64url")); return p.exp > Date.now() ? p : null; } catch { return null; }
};
const U = `id, email, role, name, hash, restaurant_id AS "restaurantId"`;
const auth = (...roles) => async (req, res, next) => {
  const p = readToken((req.headers.authorization ?? "").replace(/^Bearer /, ""));
  const user = p && (await one(`SELECT ${U} FROM users WHERE id = $1`, [p.uid]));
  if (!user) return bad(res, "Please sign in again.", 401);
  if (!roles.includes(user.role)) return bad(res, "Not allowed.", 403);
  req.user = user; next();
};
const pub = (u) => ({ id: u.id, email: u.email, role: u.role, name: u.name ?? null, restaurantId: u.restaurantId ?? null });

// Attempt counters live in the database because serverless instances do not share memory.
const limited = async (key, max, ms) => !!(await one(
  `SELECT 1 FROM rate_limits WHERE key = $1 AND n >= $2 AND now() - t < $3::float8 * interval '1 second'`, [key, max, ms / 1000]));
const hit = async (key, ms) => {
  await q(`INSERT INTO rate_limits(key, n, t) VALUES($1, 1, now()) ON CONFLICT (key) DO UPDATE SET
             n = CASE WHEN now() - rate_limits.t > $2::float8 * interval '1 second' THEN 1 ELSE rate_limits.n + 1 END,
             t = CASE WHEN now() - rate_limits.t > $2::float8 * interval '1 second' THEN now() ELSE rate_limits.t END`, [key, ms / 1000]);
  if (Math.random() < 0.05) await q(`DELETE FROM rate_limits WHERE t < now() - interval '1 day'`);
};

const DUMMY = hash("dummy");
app.post("/api/auth/login", async (req, res) => {
  const email = String(req.body?.email ?? "").trim().toLowerCase().slice(0, 120);
  const password = String(req.body?.password ?? "");
  const key = `login|${req.ip}|${email}`;
  if (await limited(key, 5, 15 * 60e3)) return bad(res, "Too many attempts. Try again in 15 minutes.", 429);
  const user = await one(`SELECT ${U} FROM users WHERE email = $1`, [email]);
  if (!(user ? verify(password, user.hash) : (verify(password, DUMMY), false))) {
    await hit(key, 15 * 60e3);
    return bad(res, "Wrong email or password.", 401);
  }
  await q(`DELETE FROM rate_limits WHERE key = $1`, [key]);
  res.json({ token: sign({ uid: user.id, exp: Date.now() + 12 * 3600e3 }), user: pub(user) });
});

app.get("/api/me", auth("admin", "manager"), (req, res) => res.json({ user: pub(req.user) }));

app.post("/api/me/password", auth("admin", "manager"), async (req, res) => {
  const { current, next } = req.body ?? {};
  if (typeof current !== "string" || !verify(current, req.user.hash)) return bad(res, "Current password is wrong.");
  if (typeof next !== "string" || next.length < 10) return bad(res, "New password needs at least 10 characters.");
  await q(`UPDATE users SET hash = $1 WHERE id = $2`, [hash(next), req.user.id]);
  res.json({ ok: true });
});

/* ---------- customers ---------- */
app.post("/api/auth/register", async (req, res) => {
  const { name, email, password } = req.body ?? {};
  const e = String(email ?? "").trim().toLowerCase(), key = `register|${req.ip}`;
  if (await limited(key, 10, 3600e3)) return bad(res, "Too many sign-ups from this network. Try again later.", 429);
  if (!str(name, 60)) return bad(res, "Enter your name.");
  if (!/^\S+@\S+\.\S+$/.test(e) || e.length > 120) return bad(res, "Enter a valid email.");
  if (typeof password !== "string" || password.length < 8 || password.length > 100) return bad(res, "Password needs at least 8 characters.");
  const user = await one(
    `INSERT INTO users(id, email, role, name, hash) VALUES($1, $2, 'customer', $3, $4) ON CONFLICT (email) DO NOTHING
     RETURNING ${U}`, [`c-${randomUUID().slice(0, 8)}`, e, name.trim(), hash(password)]);
  if (!user) return bad(res, "That email already has an account. Try signing in.", 409);
  await hit(key, 3600e3);
  res.status(201).json({ token: sign({ uid: user.id, exp: Date.now() + 12 * 3600e3 }), user: pub(user) });
});

const customer = auth("customer");
const RES = `SELECT b.code, b.restaurant_id AS "restaurantId", b.name, b.phone, b.time, b.guests, b.deposit, b.status,
    b.reject_reason AS "rejectReason", b.created_at AS "createdAt", (b.proof_at IS NOT NULL) AS "hasProof", b.proof_at AS "proofAt",
    r.name AS restaurant, r.area, r.lat, r.lng, r.payment_info AS "paymentInfo"
  FROM reservations b LEFT JOIN restaurants r ON r.id = b.restaurant_id`;

const withItems = async (rows) => {
  if (!rows.length) return rows;
  const items = await q(`SELECT code, item_id AS "itemId", name, price, qty FROM reservation_items WHERE code = ANY($1::text[]) ORDER BY id`,
    [rows.map((b) => b.code)]);
  const by = new Map();
  for (const { code, ...rest } of items) by.set(code, [...(by.get(code) ?? []), rest]);
  return rows.map((b) => {
    const list = by.get(b.code) ?? [];
    return { ...b, items: list, orderTotal: list.reduce((n, i) => n + i.price * i.qty, 0) };
  });
};

const forCustomer = async (rows, userId) => Promise.all((await withItems(rows)).map(async ({ lat, lng, ...b }) => ({
  ...b, restaurant: b.restaurant ?? "(removed)", mapUrl: lat == null ? null : mapUrl({ lat, lng }), paymentInfo: b.paymentInfo ?? "",
  rateable: b.status === "completed" && b.restaurantId
    ? await q(`SELECT m.id, m.name, m.category, COALESCE(x.stars, 0)::int AS stars FROM menu_items m
               LEFT JOIN ratings x ON x.item_id = m.id AND x.user_id = $2 WHERE m.restaurant_id = $1 ORDER BY m.seq`, [b.restaurantId, userId])
    : [],
})));
const mine = async (req, res, next) => {
  const b = await one(`SELECT code, status FROM reservations WHERE code = $1 AND user_id = $2`, [req.params.code, req.user.id]);
  if (!b) return bad(res, "Booking not found", 404);
  req.b = b; next();
};
const oneForCustomer = async (code, user) => (await forCustomer(await q(`${RES} WHERE b.code = $1`, [code]), user.id))[0];

app.get("/api/account/me", customer, (req, res) => res.json({ user: pub(req.user) }));

app.post("/api/reservations", customer, async (req, res) => {
  const { restaurantId, phone, time, guests } = req.body ?? {};
  const id = rid(restaurantId), when = new Date(time);
  if (!id || !/^\+?\d{10,13}$/.test(phone ?? "") || Number.isNaN(when.getTime()) || !Number.isInteger(guests) || guests < 1 || guests > 20)
    return bad(res, "Check your phone number, the date and time, and guests (1-20).");
  // One minute of grace, because the person may have opened the form a little earlier.
  if (when.getTime() < Date.now() + BOOKING_LEAD_MS - 60e3) return bad(res, "Please choose a time at least 5 minutes from now.");

  const raw = Array.isArray(req.body?.items) ? req.body.items : [];
  if (raw.length > 30) return bad(res, "Too many dishes in one order.");
  const want = new Map();
  for (const x of raw) {
    if (typeof x?.itemId !== "string" || !Number.isInteger(x.qty) || x.qty < 1 || x.qty > 20) return bad(res, "Check the dishes in your order.");
    want.set(x.itemId, (want.get(x.itemId) ?? 0) + x.qty);
  }
  if ([...want.values()].some((n) => n > 20)) return bad(res, "You can order at most 20 of one dish.");

  const r = await one(`SELECT payment_info AS "paymentInfo" FROM restaurants WHERE id = $1 AND NOT hidden`, [id]);
  if (!r) return bad(res, "Restaurant not found.", 404);
  if (!r.paymentInfo) return bad(res, "This restaurant is not taking reservations yet.");
  const dishes = want.size ? await q(`SELECT id, name, price FROM menu_items WHERE restaurant_id = $1 AND id = ANY($2::text[])`, [id, [...want.keys()]]) : [];
  if (dishes.length !== want.size) return bad(res, "One of those dishes is no longer on the menu. Please refresh the page.");
  const open = await one(`SELECT count(*)::int AS n FROM reservations WHERE user_id = $1 AND status = 'awaiting_payment'`, [req.user.id]);
  if (open.n >= 3) return bad(res, "Please pay for your open bookings first, or cancel them.");

  const code = randomUUID().slice(0, 8).toUpperCase();
  await transaction(async (t) => {
    await t(`INSERT INTO reservations(code, restaurant_id, user_id, name, phone, time, guests, deposit, status)
             VALUES($1,$2,$3,$4,$5,$6,$7,$8,'awaiting_payment')`, [code, id, req.user.id, req.user.name, phone, when.toISOString(), guests, DEPOSIT]);
    for (const d of dishes) await t(`INSERT INTO reservation_items(code, item_id, name, price, qty) VALUES($1,$2,$3,$4,$5)`, [code, d.id, d.name, d.price, want.get(d.id)]);
  });
  res.status(201).json(await oneForCustomer(code, req.user));
});

app.get("/api/account/reservations", customer, async (req, res) =>
  res.json(await forCustomer(await q(`${RES} WHERE b.user_id = $1 ORDER BY b.time DESC`, [req.user.id]), req.user.id)));

const sniff = (b) => {
  if (b.length < 12) return null;
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.subarray(0, 4).toString() === "RIFF" && b.subarray(8, 12).toString() === "WEBP") return "image/webp";
  return null;
};
const sendProof = async (code, res) => {
  const p = await one(`SELECT type, data FROM proofs WHERE code = $1`, [code]);
  if (!p) return bad(res, "No screenshot uploaded.", 404);
  res.set({ "Content-Type": p.type, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox; default-src 'none'" });
  res.send(Buffer.from(p.data));
};

const imageBody = express.raw({ type: ["image/png", "image/jpeg", "image/webp"], limit: MAX_IMAGE });
app.put("/api/account/reservations/:code/proof", customer, mine, imageBody, async (req, res) => {
  if (!OPEN.includes(req.b.status)) return bad(res, "This booking no longer needs a screenshot.", 409);
  const type = Buffer.isBuffer(req.body) && sniff(req.body);
  if (!type) return bad(res, "Upload a PNG, JPG or WebP screenshot.");
  await q(`INSERT INTO proofs(code, type, data) VALUES($1,$2,$3) ON CONFLICT (code) DO UPDATE SET type = EXCLUDED.type, data = EXCLUDED.data`,
    [req.b.code, type, req.body]);
  await q(`UPDATE reservations SET status = 'proof_submitted', proof_at = now(), reject_reason = NULL WHERE code = $1`, [req.b.code]);
  res.json(await oneForCustomer(req.b.code, req.user));
});
app.get("/api/account/reservations/:code/proof", customer, mine, (req, res) => sendProof(req.b.code, res));
app.post("/api/account/reservations/:code/cancel", customer, mine, async (req, res) => {
  const done = await q(`UPDATE reservations SET status = 'cancelled' WHERE code = $1 AND status = ANY($2::text[]) RETURNING code`, [req.b.code, OPEN]);
  if (!done.length) return bad(res, "Please contact the restaurant to change a confirmed booking.", 409);
  res.json(await oneForCustomer(req.b.code, req.user));
});

app.post("/api/account/ratings", customer, async (req, res) => {
  const { restaurantId, itemId, stars } = req.body ?? {};
  const id = rid(restaurantId);
  const item = id && typeof itemId === "string" && (await one(`SELECT 1 AS ok FROM menu_items WHERE id = $1 AND restaurant_id = $2`, [itemId, id]));
  if (!item || !Number.isInteger(stars) || stars < 1 || stars > 5) return bad(res, "Pick 1 to 5 stars for a dish on the menu.");
  if (!(await one(`SELECT 1 AS ok FROM reservations WHERE user_id = $1 AND restaurant_id = $2 AND status = 'completed' LIMIT 1`, [req.user.id, id])))
    return bad(res, "You can rate dishes after your visit is marked completed.", 403);
  await q(`INSERT INTO ratings(user_id, item_id, restaurant_id, stars) VALUES($1,$2,$3,$4)
           ON CONFLICT (user_id, item_id) DO UPDATE SET stars = EXCLUDED.stars, at = now()`, [req.user.id, itemId, id, stars]);
  res.json({ ok: true });
});

/* ---------- panel: shared by managers (own restaurant) and admin (all) ---------- */
const panel = auth("admin", "manager");
const owned = async (req, res, next) => {
  const id = rid(req.params.id);
  const r = id && (await one(`SELECT ${R} FROM restaurants WHERE id = $1`, [id]));
  if (!r) return bad(res, "Restaurant not found", 404);
  if (req.user.role === "manager" && req.user.restaurantId !== r.id) return bad(res, "Not allowed.", 403);
  req.r = r; next();
};
const menuItem = (b) => {
  const item = { name: b?.name?.trim?.(), price: b?.price, category: b?.category?.trim?.() };
  return str(item.name, 80) && str(item.category, 30) && Number.isInteger(item.price) && item.price >= 1 && item.price <= 100000 ? item : null;
};

app.get("/api/panel/restaurants", panel, async (req, res) => {
  const only = req.user.role === "admin" ? null : req.user.restaurantId;
  res.json(await q(`SELECT ${R}, (SELECT count(*)::int FROM menu_items WHERE restaurant_id = r.id) AS items,
                           (SELECT count(*)::int FROM users WHERE restaurant_id = r.id AND role = 'manager') AS managers
                    FROM restaurants r WHERE ($1::int IS NULL OR id = $1) ORDER BY id`, [only]));
});
app.get("/api/panel/restaurants/:id", panel, owned, async (req, res) => res.json({ ...req.r, menu: await menuOf(req.r.id) }));

const COL = { name: "name", area: "area", lat: "lat", lng: "lng", paymentInfo: "payment_info", rating: "rating", hidden: "hidden" };
app.patch("/api/panel/restaurants/:id", panel, owned, async (req, res) => {
  const b = req.body ?? {}, admin = req.user.role === "admin", out = {};
  if ("name" in b) { if (!str(b.name, 80)) return bad(res, "Name is required."); out.name = b.name.trim(); }
  if ("area" in b) { if (!str(b.area, 60)) return bad(res, "Area is required."); out.area = b.area.trim(); }
  if ("lat" in b) { if (!num(b.lat, -90, 90)) return bad(res, "Latitude must be -90 to 90."); out.lat = b.lat; }
  if ("lng" in b) { if (!num(b.lng, -180, 180)) return bad(res, "Longitude must be -180 to 180."); out.lng = b.lng; }
  if ("paymentInfo" in b) {
    if (typeof b.paymentInfo !== "string" || b.paymentInfo.length > 300) return bad(res, "Payment details must be under 300 characters.");
    out.paymentInfo = b.paymentInfo.trim();
  }
  if (admin && "rating" in b) { if (b.rating !== null && !num(b.rating, 0, 5)) return bad(res, "Rating must be 0 to 5, or empty."); out.rating = b.rating; }
  if (admin && "hidden" in b) out.hidden = b.hidden === true;
  const keys = Object.keys(out);
  if (!keys.length) return res.json(req.r);
  res.json(await one(`UPDATE restaurants SET ${keys.map((k, i) => `${COL[k]} = $${i + 1}`).join(", ")} WHERE id = $${keys.length + 1} RETURNING ${R}`,
    [...keys.map((k) => out[k]), req.r.id]));
});

app.post("/api/panel/restaurants/:id/menu", panel, owned, async (req, res) => {
  const item = menuItem(req.body);
  if (!item) return bad(res, "Give a name, a category and a whole-number price.");
  const id = `${req.r.id}-${randomUUID().slice(0, 8)}`;
  await q(`INSERT INTO menu_items(id, restaurant_id, name, price, category) VALUES($1,$2,$3,$4,$5)`, [id, req.r.id, item.name, item.price, item.category]);
  res.status(201).json({ id, ...item });
});
app.patch("/api/panel/restaurants/:id/menu/:itemId", panel, owned, async (req, res) => {
  const item = menuItem(req.body);
  if (!item) return bad(res, "Give a name, a category and a whole-number price.");
  const done = await q(`UPDATE menu_items SET name = $1, price = $2, category = $3 WHERE id = $4 AND restaurant_id = $5 RETURNING id`,
    [item.name, item.price, item.category, req.params.itemId, req.r.id]);
  if (!done.length) return bad(res, "Item not found", 404);
  res.json({ id: req.params.itemId, ...item });
});
app.delete("/api/panel/restaurants/:id/menu/:itemId", panel, owned, async (req, res) => {
  await q(`DELETE FROM menu_items WHERE id = $1 AND restaurant_id = $2`, [req.params.itemId, req.r.id]); // ratings go with it
  res.json({ ok: true });
});

app.get("/api/panel/reservations", panel, async (req, res) => {
  const only = req.user.role === "admin" ? null : req.user.restaurantId;
  const rows = await withItems(await q(`${RES} WHERE ($1::int IS NULL OR b.restaurant_id = $1) ORDER BY b.time`, [only]));
  res.json(rows.map(({ lat, lng, paymentInfo, ...b }) => ({ ...b, restaurant: b.restaurant ?? "(removed)" })));
});
const theirs = async (req, res, next) => {
  const b = await one(`SELECT code, status, restaurant_id AS "restaurantId" FROM reservations WHERE code = $1`, [req.params.code]);
  if (!b || (req.user.role === "manager" && b.restaurantId !== req.user.restaurantId)) return bad(res, "Booking not found", 404);
  req.b = b; next();
};
app.get("/api/panel/reservations/:code/proof", panel, theirs, (req, res) => sendProof(req.b.code, res));

const FROM = { confirmed: ["proof_submitted"], rejected: ["proof_submitted"], completed: ["confirmed"], cancelled: [...OPEN, "confirmed"] };
app.patch("/api/panel/reservations/:code", panel, theirs, async (req, res) => {
    if (req.user.role !== "manager") return bad(res, "Only the restaurant's manager can change a booking.", 403);
  const { status, reason } = req.body ?? {};
  if (!FROM[status]) return bad(res, "Unknown status.");
  if (reason != null && (typeof reason !== "string" || reason.length > 200)) return bad(res, "Reason must be under 200 characters.");
  const done = await q(`UPDATE reservations SET status = $1, reject_reason = $2 WHERE code = $3 AND status = ANY($4::text[]) RETURNING code`,
    [status, status === "rejected" ? (reason ?? "").trim() : null, req.b.code, FROM[status]]);
  if (!done.length) {
    const now = await one(`SELECT status FROM reservations WHERE code = $1`, [req.b.code]);
    return bad(res, `A booking that is "${now?.status}" cannot be changed to "${status}".`, 409);
  }
  res.json({ code: req.b.code, status });
});

/* ---------- admin only ---------- */
const admin = auth("admin");
app.get("/api/admin/stats", admin, async (req, res) => res.json(await one(
  `SELECT (SELECT count(*)::int FROM restaurants) AS restaurants,
          (SELECT count(*)::int FROM restaurants WHERE NOT hidden) AS live,
          (SELECT count(*)::int FROM menu_items) AS "menuItems",
          (SELECT count(*)::int FROM users WHERE role = 'manager') AS managers,
          (SELECT count(*)::int FROM users WHERE role = 'customer') AS customers,
          (SELECT count(*)::int FROM reservations) AS bookings,
          (SELECT count(*)::int FROM reservations WHERE time > now() AND status <> 'cancelled') AS upcoming,
          (SELECT count(*)::int FROM reservations WHERE status = 'proof_submitted') AS pending,
          (SELECT count(*)::int FROM reservations WHERE status = 'confirmed') AS confirmed,
          (SELECT COALESCE(SUM(deposit), 0)::int FROM reservations WHERE status IN ('confirmed', 'completed')) AS "depositsHeld"`)));

app.post("/api/admin/restaurants", admin, async (req, res) => {
  const b = req.body ?? {};
  const email = String(b.managerEmail ?? "").trim().toLowerCase();
  if (!str(b.name, 80) || !str(b.area, 60) || !num(b.lat, -90, 90) || !num(b.lng, -180, 180) || (b.rating != null && !num(b.rating, 0, 5)))
    return bad(res, "Name, area, valid coordinates and (optional) rating 0-5 are needed.");
  if (!/^\S+@\S+\.\S+$/.test(email) || email.length > 120) return bad(res, "Every restaurant needs a manager. Enter the manager's email.");
  if (await one(`SELECT 1 AS ok FROM users WHERE email = $1`, [email])) return bad(res, "That email already has an account. Use a different email for this manager.", 409);
  const password = newPassword();
  const restaurant = await transaction(async (t) => {
    const [r] = await t(`INSERT INTO restaurants(name, area, rating, lat, lng, hidden) VALUES($1,$2,$3,$4,$5,true) RETURNING ${R}`,
      [b.name.trim(), b.area.trim(), b.rating ?? null, b.lat, b.lng]);
    await t(`INSERT INTO users(id, email, role, hash, restaurant_id) VALUES($1,$2,'manager',$3,$4)`,
      [`u-${randomUUID().slice(0, 8)}`, email, hash(password), r.id]);
    return r;
  });
  res.status(201).json({ ...restaurant, manager: { email, password } });
});
app.delete("/api/admin/restaurants/:id", admin, async (req, res) => {
  const id = rid(req.params.id);
  const done = id && (await q(`DELETE FROM restaurants WHERE id = $1 RETURNING id`, [id]));
  if (!done?.length) return bad(res, "Restaurant not found", 404);
  res.json({ ok: true });
});

const newPassword = () => crypto.randomBytes(9).toString("base64url");
app.get("/api/admin/managers", admin, async (req, res) => res.json(await q(
  `SELECT u.id, u.email, u.role, u.name, u.restaurant_id AS "restaurantId", r.name AS restaurant
   FROM users u LEFT JOIN restaurants r ON r.id = u.restaurant_id WHERE u.role = 'manager' ORDER BY u.email`)));
app.post("/api/admin/managers", admin, async (req, res) => {
  const email = String(req.body?.email ?? "").trim().toLowerCase(), id = rid(req.body?.restaurantId);
  if (!/^\S+@\S+\.\S+$/.test(email) || email.length > 120) return bad(res, "Enter a valid email.");
  if (!id || !(await one(`SELECT 1 AS ok FROM restaurants WHERE id = $1`, [id]))) return bad(res, "Pick a restaurant.");
  const password = newPassword();
  const user = await one(`INSERT INTO users(id, email, role, hash, restaurant_id) VALUES($1,$2,'manager',$3,$4) ON CONFLICT (email) DO NOTHING RETURNING ${U}`,
    [`u-${randomUUID().slice(0, 8)}`, email, hash(password), id]);
  if (!user) return bad(res, "That email already has an account.", 409);
  res.status(201).json({ user: pub(user), password });
});
app.post("/api/admin/managers/:id/reset", admin, async (req, res) => {
  const password = newPassword();
  const done = await q(`UPDATE users SET hash = $1 WHERE id = $2 AND role = 'manager' RETURNING id`, [hash(password), req.params.id]);
  if (!done.length) return bad(res, "Manager not found", 404);
  res.json({ password });
});
app.delete("/api/admin/managers/:id", admin, async (req, res) => {
  await q(`DELETE FROM users WHERE id = $1 AND role = 'manager'`, [req.params.id]);
  res.json({ ok: true });
});

app.use("/api", (req, res) => bad(res, "Not found", 404));
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.status === 413) return bad(res, "That image is too large (max 4 MB).", 413);
  console.error(err);
  bad(res, err.status ? "Invalid request." : "Server error.", err.status || 500);
});

export default app;
