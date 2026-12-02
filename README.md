# Clinic booking

Booking backend, receptionist screen and patient pages for the clinic app case.

- `server/` – Node + Express + Postgres. Booking API, patient pages (plain HTML, no JS needed), transactional SMS outbox, and the load test.
- `web/` – Receptionist screen (React + Vite), served by the server at `/desk/`.
- `DESIGN.md` – Scaling plan for 1,500 clinics / 70,000 appointments/day, production DB indexes, and directive trade-offs.

## Run it

Needs Node 20+ and Docker (or any local Postgres 16).

```bash
docker compose up -d

cd web && npm install && npm run build && cd ..
cd server && npm install && npm run seed && npm start
```

Then open:

| Page | URL |
| --- | --- |
| Clinic directory | http://localhost:3000/ |
| Patient booking | http://localhost:3000/book/1 |
| Receptionist screen | http://localhost:3000/desk/ |
| Sent SMS outbox (dev mode only) | http://localhost:3000/dev/messages |

Default staff login passcode for `/desk/` is `1234` (override with `STAFF_PIN` and `SESSION_SECRET`). Set `NODE_ENV=production` to disable `/dev/messages`.

Seed data has 3 clinics, 6 doctors and slots for today and the next two days. The sample appointments are on the day after tomorrow in City Care Clinic.

## Load test: 200 people, one freed slot

With the server running:

```bash
cd server && npm run race
```

What it does, 20 times over:

1. Creates a slot, books it as staff, and cancels it, so the slot is freed.
2. Fires 200 concurrent online booking requests for that slot from 200 different patients at once.
3. Checks the responses (1 × 201, 199 × 409) and checks the database (exactly 1 active booking, `booked = 1`).

It then repeats with capacity 3 (doctor allows overbooking) and expects exactly 3 winners. Last, it runs the same 200 people against a naive "read then write" booking to show the bug the real version prevents.

`USERS`, `RUNS`, and `STAFF_PIN` env vars configure the run, e.g. `USERS=500 RUNS=50 npm run race`.

## How double booking is prevented

A booking is one conditional update inside a transaction:

```sql
update slots set booked = booked + 1
where id = $1 and booked < capacity and starts_at > now()
```

Postgres locks the row, so concurrent requests queue on it. The first one to commit takes the place; the rest re-check `booked < capacity`, match zero rows and get a 409. A `check (booked <= capacity)` constraint backs this up. Overbooking is just a doctor raising `capacity` on a slot, so the same rule covers both cases. Cancelling decrements `booked` in the same transaction that marks the appointment cancelled.

## Patient links & SMS outbox

Every booking (online or by phone) queues an SMS inside the booking transaction (`messages` table, `status = 'pending'`) with a 128-bit random link `/a/<token>`, and a background outbox worker delivers pending messages separately.

The `/a/<token>` page shows clinic, address, doctor and time, and nothing about the patient or the reason for the visit. It works without JavaScript, is sent with `Cache-Control: no-store` and `Referrer-Policy: no-referrer`, and stops accepting changes once the appointment time has passed.

Patients booked more than a day ahead get one reminder queued atomically 24 hours before, only if they haven't confirmed yet (at most 2 SMS per appointment).

## Receptionist screen

Protected by staff login (`/api/auth/login`), supports browser Back/Forward navigation across clinics and dates (`/desk/clinic/:id?date=YYYY-MM-DD`), updates live via SSE fed by Postgres `LISTEN/NOTIFY` (with automatic DB reconnect), and lets staff book phone patients, cancel, and overbook.
