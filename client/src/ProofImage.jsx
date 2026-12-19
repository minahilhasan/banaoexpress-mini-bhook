import React, { useEffect, useState } from "react";

// Screenshots are private, so they are fetched with the sign-in token and shown from memory.
export default function ProofImage({ url, tokenKey, version }) {
  const [src, setSrc] = useState("");
  const [err, setErr] = useState("");
  useEffect(() => {
    let blobUrl = "", dead = false;
    setSrc(""); setErr("");
    fetch(url, { headers: { Authorization: `Bearer ${sessionStorage.getItem(tokenKey)}` } })
      .then((r) => (r.ok ? r.blob() : Promise.reject()))
      .then((b) => { if (!dead) { blobUrl = URL.createObjectURL(b); setSrc(blobUrl); } })
      .catch(() => !dead && setErr("Could not load the screenshot."));
    return () => { dead = true; if (blobUrl) URL.revokeObjectURL(blobUrl); };
  }, [url, tokenKey, version]);
  if (err) return <p className="error">{err}</p>;
  return src ? <img className="proof" src={src} alt="Payment screenshot" /> : <p className="muted">Loading screenshot…</p>;
}
