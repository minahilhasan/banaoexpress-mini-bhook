// Local / traditional hosting entry. On Vercel the app is served by api/index.js instead.
import express from "express";
import path from "node:path";
import app from "./app.js";
import { ready } from "./db.js";

app.use(express.static(path.join(import.meta.dirname, "../client/dist")));
await ready();
const port = process.env.PORT || 4000;
app.listen(port, () => console.log(`http://localhost:${port}`));
