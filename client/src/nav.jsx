import React, { useEffect, useState } from "react";

const KEY = "ff_nav";
const here = () => location.hash || "#/";
const read = () => { try { return JSON.parse(sessionStorage.getItem(KEY)) ?? []; } catch { return []; } };
const write = (s) => { try { sessionStorage.setItem(KEY, JSON.stringify(s.slice(-50))); } catch { /* storage blocked */ } };

let stack = read();
if (stack.at(-1) !== here()) { stack.push(here()); write(stack); }
addEventListener("hashchange", () => {
  const h = here();
  if (stack.length >= 2 && stack.at(-2) === h) stack.pop(); // the person went back
  else if (stack.at(-1) !== h) stack.push(h);
  write(stack);
});

export const go = (hash) => { location.hash = hash; };

export function parseRoute(hash) {
  const [path, query = ""] = hash.replace(/^#\/?/, "").split("?");
  let parts = [];
  try { parts = path.split("/").filter(Boolean).map(decodeURIComponent); } catch { /* bad address: treat as home */ }
  return { parts, params: new URLSearchParams(query) };
}

export function useHash() {
  const [h, setH] = useState(() => location.hash);
  useEffect(() => {
    const f = () => setH(location.hash);
    addEventListener("hashchange", f);
    return () => removeEventListener("hashchange", f);
  }, []);
  return h;
}

export function BackButton({ fallback = "#/" }) {
  return (
    <button type="button" className="chip" onClick={() => (stack.length > 1 ? history.back() : go(fallback))}>← Back</button>
  );
}

export function BackToHome() {
  return (
    <button
      type="button"
      className="chip"
      onClick={() => go("#/")}
    >
      ⌂ Back to Home
    </button>
  );
}