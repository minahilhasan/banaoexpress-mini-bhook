# FoodFinder
Search a dish, compare restaurants, reserve a table with a deposit paid by transfer (screenshot verified by the restaurant).

## Run it on your laptop
Needs Node 22.

    npm run setup
    npm run build
    ADMIN_EMAIL=you@example.com ADMIN_PASSWORD='a-long-password' npm start    # http://localhost:4000

With no `DATABASE_URL`, an embedded Postgres keeps your data in `.data/` (git-ignored). Nothing to install.
For frontend work run `npm run dev` and, in `client/`, `npm run dev` (it proxies `/api` to port 4000).

## Deploy on Vercel
1. **Push the project to GitHub.** (`node_modules`, `.data` and `.env*` are already ignored.)
2. **Import it in Vercel:** Add New > Project > pick the repo. Leave the preset on "Other"; `vercel.json` sets the build.
3. **Add the database:** in the project, open **Storage > Create Database > Neon (Postgres)** and connect it to the project
   for Production and Preview. Vercel adds `DATABASE_URL` for you. Pick a region near your users.
4. **Set environment variables** (Settings > Environment Variables):
   - `ADMIN_EMAIL` and `ADMIN_PASSWORD`: your admin login (created on first start).
   - `AUTH_SECRET`: a random string of 32+ characters (`openssl rand -hex 32`).
   - `SEED_DEMO=0` if you do not want the fictional demo restaurants.
5. **Deploy** (or Redeploy if you added variables after the first deploy).
6. **Check it:** open `https://YOUR-APP.vercel.app/api/health`. You should see `{"ok":true}`. Then open `/#/panel` and sign in.
7. In **Settings > Functions**, set the function region to match your database region (faster queries).

Tables are created automatically on first start. There is nothing to migrate by hand.

### Moving data you already entered locally (old `db.json` version)
Run once, against an empty database, before the deployed app has ever been opened:

    DATABASE_URL='postgres://...' npm run import-json

It reads `server/db.json` and `server/uploads/` and copies restaurants, menus, accounts (same passwords), bookings,
screenshots and ratings. Get the connection string from the Neon console (Vercel > Storage > your database > Open in Neon).
If the deployed app already ran and made demo data, clear it first in Neon's SQL editor:
`DROP SCHEMA public CASCADE; CREATE SCHEMA public;`

## How reservations work
1. A customer creates an account, picks a restaurant and books a table.
2. They send the deposit (Rs 200) to the restaurant's payment details and upload a screenshot of the transfer (PNG, JPG or WebP, up to 4 MB).
3. The restaurant manager opens the panel (`/#/panel`), views the screenshot, checks their own account, then confirms or rejects it.
4. The customer's "My bookings" page shows the status and refreshes every 15 seconds.
5. After the visit the manager marks it completed, and the customer can rate each dish.

Money moves outside the app, and screenshots can be faked, so managers must check their own account.
Screenshots are private (only the customer, that restaurant's managers and the admin can open them).

## Where things live
- **Postgres** (Neon): restaurants, menus, accounts, bookings, ratings, and the screenshots themselves (table `proofs`).
- `server/app.js` is the API. `api/index.js` runs it on Vercel; `server/index.js` runs it locally.
- Neon's free plan has a small storage limit. Screenshots are the biggest items, so delete old completed bookings' data if you ever near it.
- Free databases sleep when idle, so the first request after a quiet period can take a second or two.
