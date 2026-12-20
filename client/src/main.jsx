import React, { useEffect, useState } from "react";
import Panel from "./Panel.jsx";
import Account, { AuthForm, PaymentBox, call, useCustomer } from "./Account.jsx";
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

function App() {
   const [showSplash, setShowSplash] = useState(true);

  useEffect(() => {
    const timer = setTimeout(() => {
      setShowSplash(false);
    }, 2000);

    return () => clearTimeout(timer);
  }, []);
  const [q, setQ] = useState("");
  const [results, setResults] = useState(null);
  const [sort, setSort] = useState("price");
  const [place, setPlace] = useState(null);
  const [error, setError] = useState("");
  const [max, setMax] = useState("");
  const [loading, setLoading] = useState(false);

  const run = (p) => { setError(""); p.catch(() => setError("Something went wrong. Is the server running?")); };
  const search = (term, budget = max) => {
    setQ(term); setMax(budget); setPlace(null); setResults(null); setLoading(true);
    run(api(`/api/search?${new URLSearchParams({ q: term, max: budget })}`).then(setResults).finally(() => setLoading(false)));
  };
  const open = (id) => run(api(`/api/restaurants/${id}`).then((r) => { setPlace(r); scrollTo(0, 0); }));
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

        <p>Your cravings, your choices.</p>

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
    <>
    <main>
      <header>
        <div className="toprow"><span className="brand">Bhook!</span><a href="#/account">My bookings</a></div>
        <h1>Find the dish.<br />Then choose the table.</h1>
        <p>Compare prices and ratings for what you want to eat, and reserve your spot.</p>
      </header>
      <form className="search" onSubmit={(e) => { e.preventDefault(); search(q); }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Try biryani, burger, pizza" aria-label="Food item" />
        <button>Search</button>
      </form>
      <div className="budgets">
        {[["", "Any price"], ["1000", "Under Rs 1000"], ["2000", "Under Rs 2000"], ["2500", "Under Rs 2500"]].map(([v, label]) => (
          <button key={label} className="chip" aria-pressed={max === v} onClick={() => (q ? search(q, v) : setMax(v))}>{label}</button>
        ))}
      </div>
      {error && <p className="error">{error}</p>}
      {place ? <Restaurant key={place.id} r={place} back={() => setPlace(null)} /> : (
        <>
          {!results && !loading && (
            <>
              <h2>Popular dishes</h2>
              <div className="tiles">{["Biryani", "Burger", "Pizza", "Karahi", "Fries", "Kheer"].map((t) => <button key={t} onClick={() => search(t)}>{t}<span aria-hidden="true">→</span></button>)}</div>
            </>
          )}
          {loading && <p role="status">Finding places…</p>}
          {results?.length === 0 && <p>Nothing matched. Try another dish or a higher budget.</p>}
          {sorted.length > 0 && (
            <label>Sort by <select value={sort} onChange={(e) => setSort(e.target.value)}>
              <option value="price">Lowest price</option><option value="dish">Best rated dish</option><option value="rating">Top rated restaurant</option>
            </select></label>
          )}
          {sorted.map((x) => (
            <article key={x.itemId}>
              <div className="info">
                <h3>{x.item}</h3>
                <p>{x.restaurant}, {x.area}</p>
                <p className="muted">
                  {x.rating ? `Restaurant ★ ${x.rating}` : "New restaurant"} · {x.itemRatings ? `Dish ★ ${x.itemRating} (${x.itemRatings})` : "Dish not rated yet"} · <a href={x.mapUrl} target="_blank" rel="noreferrer">Google Maps</a>
                </p>
              </div>
              <div className="right"><strong>Rs {x.price}</strong><button onClick={() => open(x.restaurantId)}>View menu</button></div>
            </article>
          ))}
        </>
      )}
      <footer><a href="#/panel">Restaurant or admin login</a></footer>
    </main>
    </>
  );
}

function Restaurant({ r, back }) {
  const { user, ready, signIn, signOut } = useCustomer();
  const [booking, setBooking] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function reserve(e) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target));
    setBusy(true); setError("");
    try {
      setBooking(await call("/api/reservations", {
        method: "POST",
        body: { phone: f.phone, guests: Number(f.guests), time: new Date(f.time).toISOString(), restaurantId: r.id },
      }));
    } catch (err) { setError(err.message); }
    setBusy(false);
  }

  return (
    <section>
      <button className="chip" onClick={back}>← Back</button>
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
            {booking.status === "proof_submitted"
              ? <p className="ok">Screenshot sent. {r.name} will confirm shortly. <a href="#/account">Track it in My bookings</a>.</p>
              : <PaymentBox b={booking} onChange={setBooking} />}
          </>
        ) : !ready ? null : !user ? (
          <>
            <p className="muted">Create a free account to reserve a table and track your booking.</p>
            <AuthForm onAuth={signIn} />
          </>
        ) : (
          <form className="book" onSubmit={reserve}>
            <p className="muted">Booking as {user.name} · <button type="button" className="link" onClick={signOut}>Not you?</button></p>
            <label>Phone<input name="phone" type="tel" pattern="\+?[0-9]{10,13}" placeholder="03001234567" required /></label>
            <label>Date and time<input name="time" type="datetime-local" required /></label>
            <label>Guests<input name="guests" type="number" min="1" max="20" defaultValue="2" required /></label>
            <p className="muted">Next you will send a Rs {r.deposit} deposit by transfer and upload a screenshot. It comes off your bill.</p>
            {error && <p className="error">{error}</p>}
            <button disabled={busy}>Continue to payment</button>
          </form>
        )}
    </section>
  );
}

function Root() {
  const route = () => (location.hash.startsWith("#/panel") ? "panel" : location.hash.startsWith("#/account") ? "account" : "home");
  const [page, setPage] = useState(route);
  useEffect(() => {
    const f = () => setPage(route());
    addEventListener("hashchange", f);
    return () => removeEventListener("hashchange", f);
  }, []);
  return page === "panel" ? <Panel /> : page === "account" ? <Account /> : <App />;
}

createRoot(document.getElementById("root")).render(<Root />);
