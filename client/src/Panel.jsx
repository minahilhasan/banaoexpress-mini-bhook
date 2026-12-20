import React, { useCallback, useEffect, useState } from "react";
import ProofImage from "./ProofImage.jsx";
import { BackButton, go } from "./nav.jsx";

const KEY = "ff_token";
const LABEL = { awaiting_payment: "Awaiting payment", proof_submitted: "To verify", confirmed: "Confirmed", rejected: "Rejected", completed: "Completed", cancelled: "Cancelled" };
const fmt = (iso) => new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

async function call(url, { method = "GET", body } = {}) {
  const token = sessionStorage.getItem(KEY);
  const res = await fetch(url, {
    method, body: body && JSON.stringify(body),
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && token) { sessionStorage.removeItem(KEY); location.reload(); }
  if (!res.ok) throw new Error(data.error || "Request failed");
  return data;
}

function useLoad(url) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const load = useCallback(() => call(url).then(setData).catch((e) => setError(e.message)), [url]);
  useEffect(() => { load(); }, [load]);
  return [data, load, error];
}

export default function Panel({ route }) {
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!sessionStorage.getItem(KEY)) return setReady(true);
    call("/api/me").then((r) => setUser(r.user)).catch(() => {}).finally(() => setReady(true));
  }, []);

  if (!ready) return <div className="panel"><p className="muted">Loading…</p></div>;
  if (!user) return <Login onLogin={setUser} />;

  const admin = user.role === "admin";
  const tabs = admin ? ["Overview", "Restaurants", "Managers", "Bookings", "Account"] : ["Bookings", "Menu", "Details", "Account"];
  const current = tabs.find((t) => t.toLowerCase() === route?.parts[1]) ?? tabs[0];
  const logout = () => { sessionStorage.removeItem(KEY); setUser(null); };

  return (
    <div className="panel">
      <div className="bar">
        <span className="left"><BackButton /><span className="brand">Bhook! <small>{admin ? "Admin" : "Restaurant"}</small></span></span>
        <span className="muted">{user.email} · <button className="link" onClick={logout}>Sign out</button> · <a href="#/">View site</a></span>
      </div>
      <nav role="tablist">{tabs.map((t) => <button key={t} role="tab" aria-selected={t === current} onClick={() => go("#/panel/" + t.toLowerCase())}>{t}</button>)}</nav>
      {current === "Overview" && <Overview />}
      {current === "Restaurants" && <Restaurants />}
      {current === "Managers" && <Managers />}
      {current === "Bookings" && <Bookings admin={admin} />}
      {current === "Menu" && <MenuEditor id={user.restaurantId} />}
      {current === "Details" && <RestaurantForm id={user.restaurantId} admin={false} />}
      {current === "Account" && <Account />}
    </div>
  );
}

function Login({ onLogin }) {
  const [error, setError] = useState("");
  async function submit(e) {
    e.preventDefault(); setError("");
    const f = Object.fromEntries(new FormData(e.target));
    try {
      const r = await call("/api/auth/login", { method: "POST", body: f });
      if (r.user.role === "customer") throw new Error("This is a customer account. Customers sign in under My bookings.");
      sessionStorage.setItem(KEY, r.token); onLogin(r.user);
    } catch (err) { setError(err.message); }
  }
  return (
    <div className="panel narrow">
      <p className="brand">Bhook!</p>
      <h1>Sign in</h1>
      <p className="muted">For restaurant managers and administrators.</p>
      <form className="book" onSubmit={submit}>
        <label>Email<input name="email" type="email" autoComplete="username" required /></label>
        <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
        {error && <p className="error" role="alert">{error}</p>}
        <button>Sign in</button>
      </form>
      <p><a href="#/">← Back to the site</a></p>
    </div>
  );
}

function Overview() {
  const [s, , error] = useLoad("/api/admin/stats");
  if (!s) return <p className="muted">{error || "Loading…"}</p>;
  const cards = [["Restaurants", `${s.live} live of ${s.restaurants}`], ["Menu items", s.menuItems], ["Managers", s.managers],
    ["Bookings", s.bookings], ["Upcoming", s.upcoming], ["Payments to verify", s.pending], ["Customers", s.customers], ["Confirmed deposits", `Rs ${s.depositsHeld}`]];
  return <div className="stats">{cards.map(([k, v]) => <div key={k}><span>{k}</span><strong>{v}</strong></div>)}</div>;
}

function Modal({ title, onClose, children }) {
  useEffect(() => {
    const k = (e) => e.key === "Escape" && onClose();
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="modal" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="sheethead"><h3>{title}</h3><button className="ghost" onClick={onClose} aria-label="Close">✕</button></div>
        {children}
      </div>
    </div>
  );
}

function Bookings({ admin }) {
  const [rows, load, error] = useLoad("/api/panel/reservations");
  const [filter, setFilter] = useState("all");
  const [err, setErr] = useState("");
  const [viewing, setViewing] = useState(null);
  useEffect(() => {
    const t = setInterval(() => !document.hidden && load(), 20000);
    return () => clearInterval(t);
  }, [load]);
  if (!rows) return <p className="muted">{error || "Loading…"}</p>;

  const shown = rows.filter((b) => filter === "all" || b.status === filter);
  const toVerify = rows.filter((b) => b.status === "proof_submitted").length;
  const set = (code, status, reason) =>
    call(`/api/panel/reservations/${code}`, { method: "PATCH", body: { status, reason } }).then(() => { setErr(""); load(); }).catch((e) => setErr(e.message));
  const reject = (b) => {
    const reason = prompt("Why is this payment not accepted? The customer will see this (optional).");
    if (reason !== null) set(b.code, "rejected", reason);
  };
  const cancel = (b) => confirm(`Cancel the booking for ${b.name}?`) && set(b.code, "cancelled");

  return (
    <>
      <div className="budgets">
        {["all", ...Object.keys(LABEL)].map((s) => (
          <button key={s} className="chip" aria-pressed={filter === s} onClick={() => setFilter(s)}>
            {s === "all" ? "All" : LABEL[s]}{s === "proof_submitted" && toVerify > 0 && <b className="dot">{toVerify}</b>}
          </button>
        ))}
      </div>
      {err && <p className="error" role="alert">{err}</p>}
      {admin && <p className="muted">You can see every booking here. Only each restaurant's manager can confirm, reject or change a booking.</p>}
      {shown.length === 0 ? <p className="muted">No bookings here yet.</p> : (
        <div className="tablewrap"><table>
          <thead><tr><th>When</th>{admin && <th>Restaurant</th>}<th>Guest</th><th>Party</th><th>Code</th><th>Order</th><th>Payment</th><th>Status</th></tr></thead>
          <tbody>{shown.map((b) => (
            <tr key={b.code}>
              <td data-label="When">{fmt(b.time)}</td>{admin && <td data-label="Restaurant">{b.restaurant}</td>}
              <td data-label="Guest">{b.name}<br /><a href={`tel:${b.phone}`}>{b.phone}</a></td>
              <td data-label="Party">{b.guests}</td><td data-label="Code"><code>{b.code}</code></td>
              <td data-label="Order">{b.items?.length
                ? <>{b.items.map((i) => <div key={i.itemId}>{i.qty} × {i.name}</div>)}<span className="muted small">Food Rs {b.orderTotal}</span></>
                : <span className="muted">Table only</span>}</td>
              <td data-label="Payment">{b.hasProof
                ? <button className="chip" onClick={() => setViewing(b)}>View screenshot</button>
                : <span className="muted">None yet</span>}</td>
              <td data-label="Status">
                <span className={`badge ${b.status}`}>{LABEL[b.status]}</span>
                {b.status === "rejected" && b.rejectReason && <p className="muted small">{b.rejectReason}</p>}
                <div className="actions">
                  {!admin && b.status === "proof_submitted" && <>
                    <button onClick={() => set(b.code, "confirmed")}>Confirm payment</button>
                    <button className="ghost" onClick={() => reject(b)}>Reject</button>
                  </>}
                  {!admin && b.status === "confirmed" &&  <button onClick={() => set(b.code, "completed")}>Mark completed</button>}
                  {!admin && ["awaiting_payment", "rejected", "confirmed"].includes(b.status) && <button className="ghost" onClick={() => cancel(b)}>Cancel</button>}
                </div>
              </td>
            </tr>))}
          </tbody>
        </table></div>
      )}
      {viewing && (
        <Modal title={`Payment from ${viewing.name}`} onClose={() => setViewing(null)}>
          <ProofImage url={`/api/panel/reservations/${viewing.code}/proof`} tokenKey={KEY} version={viewing.proofAt} />
          <p className="muted">Uploaded {fmt(viewing.proofAt)}. Check the amount (Rs {viewing.deposit}) and sender in your own account before confirming. Screenshots can be faked.</p>
          {!admin && viewing.status === "proof_submitted" && (
            <div className="actions">
              <button onClick={() => { set(viewing.code, "confirmed"); setViewing(null); }}>Confirm payment</button>
              <button className="ghost" onClick={() => { const b = viewing; setViewing(null); reject(b); }}>Reject</button>
            </div>
          )}
        </Modal>
      )}
    </>
  );
}

function MenuRow({ item, onSave, onDelete }) {
  const [f, setF] = useState({ name: item.name, category: item.category, price: String(item.price) });
  const dirty = f.name !== item.name || f.category !== item.category || Number(f.price) !== item.price;
  const on = (k) => (e) => setF({ ...f, [k]: e.target.value });
  return (
    <div className="menurow">
      <input value={f.name} onChange={on("name")} aria-label="Item name" />
      <input value={f.category} onChange={on("category")} aria-label="Category" />
      <input value={f.price} onChange={on("price")} type="number" min="1" aria-label="Price in rupees" />
      <button className="icon-btn" disabled={!dirty} title="Save changes" aria-label={`Save ${item.name}`}
        onClick={() => onSave({ ...f, price: Number(f.price) })}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M5 12.5l4.5 4.5L19 7.5" />
        </svg>
      </button>
      <button className="icon-btn ghost" title="Delete item" aria-label={`Delete ${item.name}`}
        onClick={() => confirm(`Delete ${item.name}?`) && onDelete()}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 6h18" /><path d="M8 6V4h8v2" /><path d="M6 6l1 14h10l1-14" /><path d="M10 11v6M14 11v6" />
        </svg>
      </button>
    </div>
  );
}

function MenuEditor({ id }) {
  const [r, load, error] = useLoad(`/api/panel/restaurants/${id}`);
  const [err, setErr] = useState("");
  const base = `/api/panel/restaurants/${id}/menu`;
  const run = async (p) => { setErr(""); try { await p; await load(); } catch (e) { setErr(e.message); } };
  if (!r) return <p className="muted">{error || "Loading…"}</p>;
  async function add(e) {
    e.preventDefault(); const form = e.target, f = Object.fromEntries(new FormData(form));
    await run(call(base, { method: "POST", body: { ...f, price: Number(f.price) } })); form.reset();
  }
  return (
    <>
      <h2>Menu <small className="muted">· {r.name}</small></h2>
      <p className="muted">Changes go live on the site immediately. Prices are in Rs.</p>
      {r.menu.length === 0 && <p>No items yet. Add the first one below.</p>}
      {r.menu.map((m) => <MenuRow key={m.id + m.name + m.price + m.category} item={m}
        onSave={(b) => run(call(`${base}/${m.id}`, { method: "PATCH", body: b }))}
        onDelete={() => run(call(`${base}/${m.id}`, { method: "DELETE" }))} />)}
      {err && <p className="error" role="alert">{err}</p>}
      <form className="menurow add" onSubmit={add}>
        <input name="name" placeholder="New item" aria-label="New item name" required />
        <input name="category" placeholder="Category" aria-label="Category" required />
        <input name="price" type="number" min="1" placeholder="Price" aria-label="Price" required />
        <button>Add</button>
      </form>
    </>
  );
}

function RestaurantForm({ id, admin }) {
  const [r, , error] = useLoad(`/api/panel/restaurants/${id}`);
  const [saved, setSaved] = useState(null);
  const [msg, setMsg] = useState("");
  const cur = saved ?? r;
  if (!cur) return <p className="muted">{error || "Loading…"}</p>;
  async function save(e) {
    e.preventDefault(); const f = new FormData(e.target);
    const body = { name: f.get("name"), area: f.get("area"), lat: Number(f.get("lat")), lng: Number(f.get("lng")), paymentInfo: f.get("paymentInfo") };
    if (admin) { body.rating = f.get("rating") === "" ? null : Number(f.get("rating")); body.hidden = f.get("hidden") === "on"; }
    try { setSaved(await call(`/api/panel/restaurants/${id}`, { method: "PATCH", body })); setMsg("Saved."); } catch (err) { setMsg(err.message); }
  }
  return (
    <>
      <h2>Details</h2>
      <form className="book" onSubmit={save}>
        <label>Name<input name="name" defaultValue={cur.name} required /></label>
        <label>Area<input name="area" defaultValue={cur.area} required /></label>
        <div className="two">
          <label>Latitude<input name="lat" type="number" step="any" defaultValue={cur.lat} required /></label>
          <label>Longitude<input name="lng" type="number" step="any" defaultValue={cur.lng} required /></label>
        </div>
        <p className="muted">Tip: right-click your restaurant in Google Maps and click the coordinates to copy them.</p>
        <label>Payment details for deposits (shown to customers who book)
          <textarea name="paymentInfo" rows="3" maxLength="300" defaultValue={cur.paymentInfo ?? ""} placeholder="e.g. Easypaisa 0300-1234567, account title: Your Restaurant" />
        </label>
        <p className="muted">Customers send the deposit here and upload a screenshot. Leave empty to stop online reservations.</p>
        {admin && <>
          <label>Rating (0 to 5, leave empty if unrated)<input name="rating" type="number" step="0.1" min="0" max="5" defaultValue={cur.rating ?? ""} /></label>
          <label className="check"><input name="hidden" type="checkbox" defaultChecked={cur.hidden} /> Hidden from the public site</label>
        </>}
        {msg && <p className={msg === "Saved." ? "ok" : "error"} role="status">{msg}</p>}
        <button>Save details</button>
      </form>
    </>
  );
}

function Restaurants() {
  const [list, load, error] = useLoad("/api/panel/restaurants");
  const [editing, setEditing] = useState(null);
    const [secret, setSecret] = useState(null);
  const secretNote = secret && (
    <p className="ok" role="status">Manager account created for <strong>{secret.restaurant}</strong>:<br />
      Email <code>{secret.email}</code> · Password <code>{secret.password}</code><br />
      Copy it now and send it privately. It will not be shown again. <button type="button" className="link" onClick={() => setSecret(null)}>Dismiss</button></p>
  );
  const [err, setErr] = useState("");
  if (editing) return (<>
    <button className="chip" onClick={() => { setEditing(null); load(); }}>← All restaurants</button>
    {secretNote}
    <RestaurantForm id={editing} admin /><MenuEditor id={editing} />
  </>);
  if (!list) return <p className="muted">{error || "Loading…"}</p>;
   async function add(e) {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)); setErr("");
    try {
      const r = await call("/api/admin/restaurants", { method: "POST", body: { name: f.name, area: f.area, lat: Number(f.lat), lng: Number(f.lng), rating: f.rating === "" ? null : Number(f.rating), managerEmail: f.managerEmail } });
      setSecret({ restaurant: r.name, ...r.manager });
      setEditing(r.id);
    } catch (e2) { setErr(e2.message); }
  }
  const remove = async (r) => {
    if (!confirm(`Delete ${r.name}, its menu and its manager accounts? This cannot be undone.`)) return;
    try { await call(`/api/admin/restaurants/${r.id}`, { method: "DELETE" }); load(); } catch (e2) { setErr(e2.message); }
  };
  return (
    <>
      <h2>Restaurants</h2>
      {secretNote}
      {err && <p className="error">{err}</p>}
      {list.map((r) => (
        <div className="listrow" key={r.id}>
          <div><strong>{r.name}</strong><p className="muted">{r.area} · {r.items} items · {r.hidden ? "Hidden" : "Live"}{r.managers === 0 && " · No manager yet"}</p></div>
          <div className="actions"><button onClick={() => setEditing(r.id)}>Manage</button><button className="ghost" onClick={() => remove(r)}>Delete</button></div>
        </div>
      ))}
      <h2>Add a restaurant</h2>
      <p className="muted">New restaurants start hidden. Publish them once the menu is ready.</p>
      <form className="book" onSubmit={add}>
        <label>Name<input name="name" required /></label>
        <label>Area<input name="area" required /></label>
        <div className="two"><label>Latitude<input name="lat" type="number" step="any" required /></label><label>Longitude<input name="lng" type="number" step="any" required /></label></div>
        <label>Rating (optional)<input name="rating" type="number" step="0.1" min="0" max="5" /></label>
        <label>Manager email<input name="managerEmail" type="email" placeholder="owner@restaurant.com" required /></label>
        <p className="muted">A manager login is created with the restaurant. Its password is shown once.</p>
        <button>Create restaurant and manager</button>
        <button>Create and add menu</button>
      </form>
    </>
  );
}

function Managers() {
  const [list, load, error] = useLoad("/api/admin/managers");
  const [rests] = useLoad("/api/panel/restaurants");
  const [secret, setSecret] = useState(null);
  const [err, setErr] = useState("");
  if (!list || !rests) return <p className="muted">{error || "Loading…"}</p>;
  const run = async (p, who) => {
    setErr("");
    try { const r = await p; if (r?.password) setSecret({ who, password: r.password }); load(); } catch (e) { setErr(e.message); }
  };
  async function add(e) {
    e.preventDefault(); const form = e.target, f = Object.fromEntries(new FormData(form));
    await run(call("/api/admin/managers", { method: "POST", body: { email: f.email, restaurantId: Number(f.restaurantId) } }), f.email);
    form.reset();
  }
  return (
    <>
      <h2>Managers</h2>
      {secret && <p className="ok" role="status">Password for <strong>{secret.who}</strong>: <code>{secret.password}</code><br />Copy it now and send it privately. It will not be shown again.</p>}
      {err && <p className="error">{err}</p>}
      {list.length === 0 && <p className="muted">No managers yet.</p>}
      {list.map((u) => (
        <div className="listrow" key={u.id}>
          <div><strong>{u.email}</strong><p className="muted">{u.restaurant ?? "(restaurant removed)"}</p></div>
          <div className="actions">
            <button onClick={() => confirm(`Reset the password for ${u.email}?`) && run(call(`/api/admin/managers/${u.id}/reset`, { method: "POST" }), u.email)}>Reset password</button>
            <button className="ghost" onClick={() => confirm(`Remove ${u.email}?`) && run(call(`/api/admin/managers/${u.id}`, { method: "DELETE" }))}>Remove</button>
          </div>
        </div>
      ))}
      <h2>Add a manager</h2>
      <form className="book" onSubmit={add}>
        <label>Email<input name="email" type="email" required /></label>
        <label>Restaurant<select name="restaurantId" required>{rests.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
        <button>Create account</button>
      </form>
    </>
  );
}

function Account() {
  const [msg, setMsg] = useState("");
  async function submit(e) {
    e.preventDefault(); const form = e.target, f = Object.fromEntries(new FormData(form));
    try { await call("/api/me/password", { method: "POST", body: f }); setMsg("Password changed."); form.reset(); } catch (err) { setMsg(err.message); }
  }
  return (
    <>
      <h2>Change password</h2>
      <form className="book" onSubmit={submit}>
        <label>Current password<input name="current" type="password" autoComplete="current-password" required /></label>
        <label>New password (10+ characters)<input name="next" type="password" autoComplete="new-password" minLength="10" required /></label>
        {msg && <p className={msg === "Password changed." ? "ok" : "error"} role="status">{msg}</p>}
        <button>Update password</button>
      </form>
    </>
  );
}
