// Vercel serves the whole Express app as one function. vercel.json sends every /api/* request here.
import app from "../server/app.js";

export default app;
