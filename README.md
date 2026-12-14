# PalmTrack: palm tree management portal

Tree registry and map, care and treatment log, harvest and yield, costs and inventory, users with roles
(admin, manager, supervisor, field worker), a phone view for field workers, English and Arabic.

No external services and no npm packages: one Node.js program plus a SQLite file.

## 1. Try it on your own computer

Needs Node.js 22.5 or newer (https://nodejs.org).

    npm run seed      # optional: adds demo farms, trees and demo logins
    npm start         # open http://localhost:3000

On the first start the screen prints the admin email and password (or uses ADMIN_EMAIL / ADMIN_PASSWORD
from `.env`). Demo logins added by `npm run seed`:

| Who | Sign in with | Secret |
|---|---|---|
| Manager | manager@demo.test | demo-manager-1 |
| Supervisor | supervisor@demo.test | demo-supervisor-1 |
| Field worker | phone 0500000001 | PIN 1234 |

Run `npm test` to run the automatic checks.

## 2. Put it online

Pick one. Both need a small server (1 CPU, 1 GB RAM is plenty for thousands of trees).

**A. Docker (easiest)**

    cp .env.example .env      # edit the admin email and password
    docker compose up -d --build

**B. Without Docker**

    npm start                 # keep it running with systemd or pm2

Then:

1. **Domain and HTTPS.** Point your domain at the server and put a reverse proxy in front that provides HTTPS
   (Caddy is the simplest: `palm.example.com { reverse_proxy localhost:3000 }`). Keep `COOKIE_SECURE=1`.
   Workers' phones need HTTPS for the camera (QR scan) and location features.
2. **Change the admin password** at first sign-in (Account page).
3. **Remove demo users** if you ran the seed: Users and roles, set them inactive (or never run the seed in production).
4. **Add your farms and people.** Farms are created by the admin; use Users and roles to add managers,
   supervisors and workers and tick the farms each person may see.
5. **Load your trees** with Tree registry, Import CSV. Columns: `code, farm, block, variety, planted_year, status, lat, lng`.
   The farm name must match an existing farm.

## 3. Backups

Everything is in the `data/` folder (`palmtrack.db` and `session.key`). Stop the app and copy the folder, or
copy `palmtrack.db` regularly (daily is sensible). To restore, put the files back.

## 4. Security notes

- Passwords are hashed (scrypt). Sessions use a signed, HttpOnly cookie. Sign-in is rate limited.
- Each user only sees the farms they are assigned to. Workers only see their own tasks and logs.
- Update Node.js regularly. If you change `SESSION_SECRET`, everyone has to sign in again.

## Layout

    server/   API, database, login (Node.js, node:sqlite)
    public/   the web app (plain JavaScript, English and Arabic in i18n.js)
