import React, { useEffect, useRef, useState } from "react";
import Panel from "./Panel.jsx";
import Account, { AuthForm, OrderList, PaymentBox, call, useCustomer } from "./Account.jsx";
import { BackButton, go, parseRoute, useHash } from "./nav.jsx";
import { createRoot } from "react-dom/client";
import "@fontsource/fraunces/500.css";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "./style.css";

async function api(url, options) {
  const res = await fetch(url, options);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

const pad = (n) => String(n).padStart(2, "0");
const toLocalInput = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const earliest = () => toLocalInput(new Date(Math.ceil((Date.now() + 5 * 60e3) / 60e3) * 60e3));

function App({ route }) {
   const [showSplash, setShowSplash] = useState(true);
    
      useEffect(() => {
        const timer = setTimeout(() => {
          setShowSplash(false);
        }, 2000);
    
        return () => clearTimeout(timer);
      }, []);
  const { parts, params } = route;
  const term = parts[0] === "search" ? params.get("q") ?? "" : "";
  const max = params.get("max") ?? "";
  const view = parts[0] === "restaurant" && parts[1] ? "restaurant" : term ? "search" : "home";
  const placeId = view === "restaurant" ? parts[1] : null;

  const [q, setQ] = useState(term);
  const [homeMax, setHomeMax] = useState("");
  const [results, setResults] = useState(null);
  const [place, setPlace] = useState(null);
  const [sort, setSort] = useState("price");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [cats, setCats] = useState([]);
  const cache = useRef({});
  useEffect(() => { api("/api/categories").then(setCats).catch(() => {}); }, []);

  useEffect(() => { setQ(term); }, [term]);

  useEffect(() => {
    if (view !== "search") { setLoading(false); return; }
    const key = `${term}|${max}`;
    let dead = false;
    setError(""); setResults(cache.current[key] ?? null); setLoading(!cache.current[key]);
    api(`/api/search?${new URLSearchParams({ q: term, max })}`)
      .then((r) => { cache.current[key] = r; if (!dead) setResults(r); })
      .catch(() => !dead && setError("Something went wrong. Is the server running?"))
      .finally(() => !dead && setLoading(false));
    return () => { dead = true; setLoading(false); };
  }, [view, term, max]);

  useEffect(() => {
    setPlace(null);
    if (view !== "restaurant") return;
    let dead = false;
    setError("");
    api(`/api/restaurants/${encodeURIComponent(placeId)}`)
      .then((r) => { if (!dead) { setPlace(r); scrollTo(0, 0); } })
      .catch(() => !dead && setError("Could not load that restaurant."));
    return () => { dead = true; };
  }, [view, placeId]);

  const search = (t, budget = max || homeMax) => go(`#/search?${new URLSearchParams({ q: t, ...(budget ? { max: budget } : {}) })}`);
  const activeMax = view === "search" ? max : homeMax;
  const order = {
    price: (a, b) => a.price - b.price,
    dish: (a, b) => (b.itemRating ?? 0) - (a.itemRating ?? 0),
    rating: (a, b) => (b.rating ?? 0) - (a.rating ?? 0),
  };
  const sorted = [...(results ?? [])].sort(order[sort]);
  if (showSplash) {
  return (
    <div className="splash-screen">
      <div className="splash-content">
        <div className="splash-logo">
          Bhook<span>!</span>
        </div>

        <div className="splash-line"></div>

        <p>Your cravings, our tables.</p>

        <div className="splash-loader">
          <span></span>
          <span></span>
          <span></span>
        </div>
      </div>
    </div>
  );
}
  return (
    <main>
      <header>
        <div className="toprow"><span className="brand">Bhook!</span><a href="#/account">My bookings</a></div>
        <h1>Find the dish.<br />Then choose the table.</h1>
        <p>Compare prices and ratings for what you want to eat, and reserve your spot.</p>
      </header>
      <form className="search" onSubmit={(e) => { e.preventDefault(); if (q.trim()) search(q.trim()); }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Try biryani, burger, pizza" aria-label="Food item" />
        <button>Search</button>
      </form>
      <div className="budgets">
        {[["", "Any price"], ["1000", "Under Rs 1000"], ["2000", "Under Rs 2000"], ["3000", "Under Rs 3000"]].map(([v, label]) => (
          <button key={label} className="chip" aria-pressed={activeMax === v}
            onClick={() => (view === "search" ? search(term, v) : q.trim() ? search(q.trim(), v) : setHomeMax(v))}>{label}</button>
        ))}
      </div>
      {error && <p className="error">{error}</p>}
      {view === "restaurant" ? (
        place ? <Restaurant key={place.id} r={place} /> : !error && <p role="status">Loading…</p>
      ) : (
        <>
          {view === "search" && <div><BackButton /></div>}
          {view === "home" && (
            <>
              <h2>Popular dishes</h2>
              <div className="tiles">{["Biryani", "Burger", "Pizza", "Karahi", "Fries", "Kheer"].map((t) => <button key={t} onClick={() => search(t)}>{t}<span aria-hidden="true">→</span></button>)}</div>
              {/* {cats.length > 0 && (
                <>
                  <h2>Browse by category</h2>
                  <div className="budgets">{cats.map((c) => <button key={c.name} className="chip" onClick={() => search(c.name)}>{c.name}</button>)}</div>
                </>
              )} */}
            </>
          )}
          {view === "search" && loading && <p role="status">Finding places…</p>}
          {view === "search" && results?.length === 0 && <p>Nothing matched. Try another dish or a higher budget.</p>}
          {sorted.length > 0 && (
            <label>Sort by <select value={sort} onChange={(e) => setSort(e.target.value)}>
              <option value="price">Lowest price</option><option value="dish">Best rated dish</option><option value="rating">Top rated restaurant</option>
            </select></label>
          )}
          {view === "search" && sorted.map((x) => (
            <article key={x.itemId}>
              <div className="info">
                <h3>{x.item}{x.category && <small className="muted"> · {x.category}</small>}</h3>
                <p>{x.restaurant}, {x.area}</p>
                <p className="muted">
                  {x.rating ? `Restaurant ★ ${x.rating}` : "New restaurant"} · {x.itemRatings ? `Dish ★ ${x.itemRating} (${x.itemRatings})` : "Dish not rated yet"} · <a href={x.mapUrl} target="_blank" rel="noreferrer">Google Maps</a>
                </p>
              </div>
              <div className="right"><strong>Rs {x.price}</strong><button onClick={() => go(`#/restaurant/${x.restaurantId}`)}>View menu</button></div>
            </article>
          ))}
        </>
      )}
      <footer><a href="#/panel">Restaurant or admin login</a></footer>
    </main>
  );
}

function Restaurant({ r }) {
  const { user, ready, signIn, signOut } = useCustomer();
  const [booking, setBooking] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [cart, setCart] = useState({});
  const [min, setMin] = useState(earliest);
  useEffect(() => {
    const t = setInterval(() => setMin(earliest()), 30000);
    return () => clearInterval(t);
  }, []);

  const canOrder = r.canBook && !booking;
  const setQty = (id, n) => setCart((c) => {
    const next = { ...c };
    if (n > 0) next[id] = Math.min(n, 20); else delete next[id];
    return next;
  });
  const chosen = r.menu.filter((m) => cart[m.id]);
  const total = chosen.reduce((n, m) => n + m.price * cart[m.id], 0);

  async function reserve(e) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    setBusy(true); setError("");
    try {
      setBooking(await call("/api/reservations", {
        method: "POST",
        body: {
          phone: f.phone, guests: Number(f.guests), time: new Date(f.time).toISOString(), restaurantId: r.id,
          items: chosen.map((m) => ({ itemId: m.id, qty: cart[m.id] })),
        },
      }));
      setCart({});
    } catch (err) { setError(err.message); }
    setBusy(false);
  }

  return (
    <section>
      <BackButton />
      <h2>{r.name}</h2>
      <p className="muted">{r.area} · {r.rating ? `★ ${r.rating}` : "New"} · <a href={r.mapUrl} target="_blank" rel="noreferrer">Google Maps</a></p>
      {[...new Set(r.menu.map((m) => m.category))].map((c) => (
        <div key={c}><h3>{c}</h3><ul>{r.menu.filter((m) => m.category === c).map((m) => (
          <li key={m.id}>
            <span>{m.name} {m.ratings > 0 && <small className="muted">★ {m.rating} ({m.ratings})</small>}</span>
            <span>Rs {m.price}</span>
          </li>
        ))}</ul></div>
      ))}
      <h2>Reserve a spot</h2>
      {!r.canBook ? <p className="muted">This restaurant is not taking online reservations yet.</p>
        : booking ? (
          <>
            <p className="ok">Table requested. Your code is <strong>{booking.code}</strong>.</p>
            <OrderList b={booking} />
            {booking.status === "proof_submitted"
              ? <p className="ok">Screenshot sent. {r.name} will confirm shortly. <a href="#/account">Track it in My bookings</a>.</p>
              : <PaymentBox b={booking} onChange={setBooking} />}
          </>
        ) : (
          <>
            <div className="picker">
              <h3>Add food to your booking <small className="muted">(optional)</small></h3>
              {[...new Set(r.menu.map((m) => m.category))].map((c) => (
                <div key={c}><h4>{c}</h4><ul>{r.menu.filter((m) => m.category === c).map((m) => (
                  <li key={m.id}>
                    <span>{m.name}</span>
                    <span className="priceqty">Rs {m.price}
                      <span className="stepper">
                        <button type="button" aria-label={`Remove one ${m.name}`} disabled={!cart[m.id]} onClick={() => setQty(m.id, (cart[m.id] ?? 0) - 1)}>−</button>
                        <output aria-label={`${m.name} quantity`}>{cart[m.id] ?? 0}</output>
                        <button type="button" aria-label={`Add one ${m.name}`} onClick={() => setQty(m.id, (cart[m.id] ?? 0) + 1)}>+</button>
                      </span>
                    </span>
                  </li>
                ))}</ul></div>
              ))}
            </div>
            {chosen.length > 0 ? (
              <div className="order">
                <h4>Your pre-order</h4>
                <ul>{chosen.map((m) => <li key={m.id}><span>{cart[m.id]} × {m.name}</span><span>Rs {m.price * cart[m.id]}</span></li>)}</ul>
                <p className="muted">Food total Rs {total}. You pay for the food at the restaurant, and your Rs {r.deposit} deposit comes off it.
                  {" "}<button type="button" className="link" onClick={() => setCart({})}>Clear order</button></p>
              </div>
            ) : <p className="muted">Just the table? Fill in the form below. To also order food, tap + on a dish in the list above.</p>}
            {!ready ? null : !user ? (
              <>
                <p className="muted">Create a free account to reserve a table and track your booking.</p>
                <AuthForm onAuth={signIn} />
              </>
            ) : (
              <form className="book" onSubmit={reserve}>
                <p className="muted">Booking as {user.name} · <button type="button" className="link" onClick={signOut}>Not you?</button></p>
                <label>Phone<input name="phone" type="tel" pattern="\+?[0-9]{10,13}" placeholder="03001234567" required /></label>
                <label>Date and time<input name="time" type="datetime-local" min={min} required /></label>
                <label>Guests<input name="guests" type="number" min="1" max="20" defaultValue="2" required /></label>
                <p className="muted">Next you will send a Rs {r.deposit} deposit by transfer and upload a screenshot. It comes off your bill.</p>
                {error && <p className="error" role="alert">{error}</p>}
                <button disabled={busy}>Continue to payment</button>
              </form>
            )}
          </>
        )}
    </section>
  );
}

function Root() {
  const route = parseRoute(useHash());
  const top = route.parts[0];
  return top === "panel" ? <Panel route={route} /> : top === "account" ? <Account /> : <App route={route} />;
}

createRoot(document.getElementById("root")).render(<Root />);
