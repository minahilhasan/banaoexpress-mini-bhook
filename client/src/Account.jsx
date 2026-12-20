import React, { useCallback, useEffect, useState } from "react";
import ProofImage from "./ProofImage.jsx";
import { BackButton } from "./nav.jsx";

export const CKEY = "ff_customer_token";
const get = () => { try { return sessionStorage.getItem(CKEY); } catch { return null; } };
const put = (t) => { try { t ? sessionStorage.setItem(CKEY, t) : sessionStorage.removeItem(CKEY); } catch { /* storage blocked */ } };
const fmt = (iso) => new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
const LABELS = { awaiting_payment: "Awaiting payment", proof_submitted: "Screenshot sent", confirmed: "Confirmed", rejected: "Payment rejected", completed: "Completed", cancelled: "Cancelled" };

export async function call(url, { method = "GET", body } = {}) {
  const token = get();
  const res = await fetch(url, {
    method, body: body && JSON.stringify(body),
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && token) { put(null); dispatchEvent(new Event("ff-signout")); }
  if (!res.ok) throw new Error(data.error || "Request failed");
  return data;
}

async function upload(code, file) {
  const res = await fetch(`/api/account/reservations/${code}/proof`, {
    method: "PUT", body: file, headers: { "Content-Type": file.type, Authorization: `Bearer ${get()}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Upload failed");
  return data;
}

export function useCustomer() {
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const out = () => setUser(null);
    addEventListener("ff-signout", out);
    if (get()) call("/api/account/me").then((r) => setUser(r.user)).catch(() => put(null)).finally(() => setReady(true));
    else setReady(true);
    return () => removeEventListener("ff-signout", out);
  }, []);
  return {
    user, ready,
    signIn: (r) => { put(r.token); setUser(r.user); },
    signOut: () => { put(null); setUser(null); },
  };
}

export function AuthForm({ onAuth }) {
  const [mode, setMode] = useState("signin");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault(); setError(""); setBusy(true);
    const f = Object.fromEntries(new FormData(e.target));
    try {
      const r = await call(mode === "signin" ? "/api/auth/login" : "/api/auth/register", { method: "POST", body: f });
      if (r.user.role !== "customer") throw new Error("That is a staff account. Staff sign in at the restaurant panel.");
      onAuth(r);
    } catch (err) { setError(err.message); }
    setBusy(false);
  }
  const reg = mode === "register";
  return (
    <form className="book" onSubmit={submit}>
      {reg && <label>Your name<input name="name" autoComplete="name" maxLength="60" required /></label>}
      <label>Email<input name="email" type="email" autoComplete="username" required /></label>
      <label>Password{reg && " (8+ characters)"}<input name="password" type="password" autoComplete={reg ? "new-password" : "current-password"} minLength={reg ? 8 : undefined} required /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button disabled={busy}>{reg ? "Create account" : "Sign in"}</button>
      <button type="button" className="link" onClick={() => { setMode(reg ? "signin" : "register"); setError(""); }}>
        {reg ? "Already have an account? Sign in" : "New here? Create an account"}
      </button>
    </form>
  );
}

// Payment instructions plus the screenshot upload. Used right after booking and on the dashboard.
export function PaymentBox({ b, onChange }) {
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  function pick(e) {
    const f = e.target.files[0]; setError("");
    if (f && !["image/png", "image/jpeg", "image/webp"].includes(f.type)) { setError("Choose a PNG, JPG or WebP screenshot."); return setFile(null); }
    if (f && f.size > 4 * 1024 * 1024) { setError("That image is over 4 MB."); return setFile(null); }
    setFile(f ?? null);
  }
  async function send(e) {
    e.preventDefault(); if (!file) return;
    setBusy(true); setError("");
    try { onChange(await upload(b.code, file)); setFile(null); e.target.reset(); } catch (err) { setError(err.message); }
    setBusy(false);
  }
  return (
    <div className="pay">
      <ol>
        <li>Send <strong>Rs {b.deposit}</strong> to:<p className="paydetails">{b.paymentInfo}</p></li>
        <li>Take a screenshot of the transfer confirmation.</li>
        <li>Upload it below. The restaurant checks it and confirms your table.</li>
      </ol>
      <form onSubmit={send} className="upload">
        <input type="file" accept="image/png,image/jpeg,image/webp" onChange={pick} aria-label="Transfer screenshot" />
        {error && <p className="error" role="alert">{error}</p>}
        <button disabled={!file || busy}>{b.hasProof ? "Replace screenshot" : "Send screenshot"}</button>
      </form>
    </div>
  );
}
export function OrderList({ b }) {
  if (!b.items?.length) return null;
  const left = Math.max(0, b.orderTotal - b.deposit);
  return (
    <div className="order">
      <h4>Your pre-order</h4>
      <ul>{b.items.map((i) => <li key={i.itemId}><span>{i.qty} × {i.name}</span><span>Rs {i.price * i.qty}</span></li>)}</ul>
      <p className="muted">Food total Rs {b.orderTotal}. Your Rs {b.deposit} deposit comes off it, leaving Rs {left} to pay at the restaurant.</p>
    </div>
  );
}

function Stars({ value, onRate, name }) {
  return (
    <span className="stars" role="group" aria-label={`Rate ${name}`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button key={n} type="button" className={n <= value ? "star on" : "star"} aria-label={`${n} out of 5`} aria-pressed={n === value} onClick={() => onRate(n)}>★</button>
      ))}
    </span>
  );
}

function BookingCard({ b, reload }) {
  const [err, setErr] = useState("");
  const fail = (e) => setErr(e.message);
  const rate = (itemId, stars) => call("/api/account/ratings", { method: "POST", body: { restaurantId: b.restaurantId, itemId, stars } }).then(reload).catch(fail);
  const cancel = () => confirm("Cancel this booking?") && call(`/api/account/reservations/${b.code}/cancel`, { method: "POST" }).then(reload).catch(fail);
  const open = ["awaiting_payment", "proof_submitted", "rejected"].includes(b.status);
  return (
    <div className="bcard">
      <div className="bhead">
        <div>
          <h3>{b.restaurant}</h3>
          <p className="muted">{b.area} · <a href={b.mapUrl} target="_blank" rel="noreferrer">Google Maps</a></p>
        </div>
        <span className={`badge ${b.status}`}>{LABELS[b.status]}</span>
      </div>
      <p>{fmt(b.time)} · {b.guests} {b.guests === 1 ? "guest" : "guests"} · code <code>{b.code}</code></p>
      {b.status !== "cancelled" && <OrderList b={b} />}
      {b.status === "awaiting_payment" && <PaymentBox b={b} onChange={reload} />}
      {b.status === "rejected" && <>
        <p className="error">Payment not accepted{b.rejectReason ? `: ${b.rejectReason}` : "."} Please upload a new screenshot.</p>
        <PaymentBox b={b} onChange={reload} />
      </>}
      {b.status === "proof_submitted" && <>
        <p className="note">Your screenshot was sent to {b.restaurant}. This page updates when they confirm.</p>
        <details><summary>View or replace my screenshot</summary>
          <ProofImage url={`/api/account/reservations/${b.code}/proof`} tokenKey={CKEY} version={b.proofAt} />
          <PaymentBox b={b} onChange={reload} />
        </details>
      </>}
      {b.status === "confirmed" && <p className="ok">Your table is confirmed. Your Rs {b.deposit} deposit comes off your bill.</p>}
      {b.status === "completed" && <>
        <h4>Rate what you ate</h4>
        <p className="muted">Tap the stars. You can change a rating later.</p>
        {b.rateable.map((m) => (
          <div className="raterow" key={m.id}><span>{m.name}</span><Stars value={m.stars} name={m.name} onRate={(n) => rate(m.id, n)} /></div>
        ))}
      </>}
      {err && <p className="error" role="alert">{err}</p>}
      {open && <p><button className="link" onClick={cancel}>Cancel booking</button></p>}
    </div>
  );
}

export default function Account() {
  const { user, ready, signIn, signOut } = useCustomer();
  const [rows, setRows] = useState(null);
  const [error, setError] = useState("");
  const load = useCallback(() => call("/api/account/reservations").then(setRows).catch((e) => setError(e.message)), []);
  useEffect(() => {
    if (!user) return;
    load();
    const t = setInterval(() => !document.hidden && load(), 15000);
    return () => clearInterval(t);
  }, [user, load]);

  if (!ready) return <div className="panel"><p className="muted">Loading…</p></div>;
  if (!user) return (
    <div className="panel narrow">
      <p className="brand">Bhook!</p>
      <h1>Your account</h1>
      <p className="muted">Sign in to track your bookings and rate dishes.</p>
      <AuthForm onAuth={signIn} />
      <p><a href="#/">← Back to the site</a></p>
    </div>
  );
  return (
    <div className="panel">
      <div className="bar">
        <span className="left"><BackButton /><span className="brand">Bhook! <small>My bookings</small></span></span>
        <span className="muted">{user.name} · <button className="link" onClick={signOut}>Sign out</button> · <a href="#/">Find food</a></span>
      </div>
      <h2>My bookings</h2>
      {error && <p className="error">{error}</p>}
      {!rows ? <p className="muted">Loading…</p> : rows.length === 0
        ? <p className="muted">No bookings yet. <a href="#/">Find a dish and reserve a table.</a></p>
        : rows.map((b) => <BookingCard key={b.code} b={b} reload={load} />)}
    </div>
  );
}
