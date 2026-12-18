# FoodFinder
Needs Node 20.19+ or 22.12+.

    npm run setup
    npm run build
    ADMIN_EMAIL=you@example.com ADMIN_PASSWORD='a-long-password' npm start    # http://localhost:4000

Panel: open `/#/panel` (link in the site footer).
- **Admin** creates restaurants, edits any menu, publishes or hides restaurants, creates manager accounts
  (the generated password is shown once) and sees every booking.
- **Manager** edits only their own restaurant's menu and details, and confirms or cancels bookings.

If you skip ADMIN_PASSWORD, a random one is printed on first run. Data lives in `server/db.json`
(ignored by git, lost on hosts with temporary disks; use a real database before going live).

Demo limits: sample restaurants are fictional, no real payment, no table availability check.
