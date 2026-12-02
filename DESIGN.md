# Clinic app: design and scale plan

This covers how the build works, how it holds at the 18-month target, how each directive and goal is handled, and where the directives pull against each other.

## 1. Load, today and at target

| | Today | Target (18 months) |
| --- | --- | --- |
| Clinics | 400 | 1,500 |
| Appointments a day | 18,000 | 70,000 |
| Morning booking burst | 200 / min | 1,000 / min (about 17 a second) |
| Live receptionist screens | 400 | 1,500 |
| SMS a day (at most 2 per appointment) | 36,000 | 140,000 |
| Appointment rows a year | ~6.5M | ~25M |

None of this is big for one Postgres primary. 17 booking writes a second is light, and 25M rows a year is a few GB. The hard part isn't volume; it's many people going for the same slot at the same moment, and keeping 1,500 screens in sync. Most of the design effort goes there.

## 2. Architecture

Solid boxes are in the build. Dashed boxes are added for the 18-month target (section 6).

```mermaid
flowchart TB
    P["Patient phone<br/>SMS link, booking page"]
    R["Receptionist screens<br/>live over SSE"]
    LB["Load balancer"]
    API["Node API instances<br/>stateless, scale out"]
    PGB["PgBouncer"]
    DB[("Postgres primary<br/>slots, appointments, outbox")]
    RR[("Read replica<br/>booking page, day view")]
    W["SMS outbox worker<br/>in-process now, split later"]
    SMS["SMS / WhatsApp provider"]

    P --> LB
    R <--> LB
    LB --> API
    API -->|bookings, cancels| PGB --> DB
    API -.->|reads| RR
    DB -->|replication| RR
    DB -->|LISTEN / NOTIFY| API
    DB --> W -.-> SMS -.-> P

    classDef planned stroke-dasharray: 5 5
    class PGB,RR,LB,SMS planned
```

- **Node API instances** are stateless. Anything that has to be shared lives in Postgres.
- **Postgres** is the single source of truth. Bookings, cancellations and capacity changes are all writes to the same rows the receptionist screen reads, so the screen can't drift from reality.
- **Live updates:** every write runs `pg_notify('clinic', clinic_id)` inside its transaction, so the event only fires if the change commits. Each API instance holds one `LISTEN` connection (with automatic exponential-backoff reconnect on DB drops) and pushes to its own SSE clients. Adding instances needs no extra infrastructure, and a receptionist screen can connect to any instance.
- **Transactional SMS outbox:** bookings and 24-hour reminders insert into `messages (status = 'pending')` in the same database transaction as the booking/reminder update, and an in-process worker (`flushPendingMessages` using `FOR UPDATE SKIP LOCKED`) delivers them separately with retries.
- **Read replica** (at target scale) serves the patient booking page and the receptionist day view. Writes and the slot check always go to the primary.

## 3. The tricky part: never double-book a slot

A booking is one conditional update in a transaction:

```sql
update slots set booked = booked + 1
where id = $1 and booked < capacity and starts_at > now()
```

When 200 requests arrive for the same slot, Postgres takes a row lock. The first transaction to commit gets the slot. Every other request re-checks `booked < capacity` after the lock is released, matches zero rows and gets a 409 with "slot no longer available". A `check (booked <= capacity)` constraint means even a bug elsewhere can't push a slot past capacity.

```mermaid
sequenceDiagram
    participant A as Patient A
    participant O as 199 other patients
    participant API as Node API
    participant DB as Postgres
    participant S as Receptionist screen

    A->>API: book slot 42
    O->>API: book slot 42 (same moment)
    API->>DB: update slots set booked = booked + 1 where booked < capacity
    Note over DB: row lock: one transaction at a time
    DB-->>API: 1 row updated (A)
    API->>DB: insert appointment, pg_notify, commit
    API-->>A: 201 booked, SMS with link
    DB-->>API: 0 rows updated (everyone else)
    API-->>O: 409 slot no longer available
    DB-->>API: notify clinic (LISTEN)
    API-->>S: SSE event, screen updates live
```

Overbooking is not a special case. A doctor who wants to overbook raises `capacity` on that slot (the receptionist enters it from the screen), and the same rule lets exactly `capacity` people in.

Cancelling marks the appointment cancelled and decrements `booked` in the same transaction, so a freed slot is immediately bookable again and can't be freed twice.

### Load demonstration

`npm run race` (see README) frees a slot, then fires 200 bookings for it at the same moment from 200 different patients. It checks both the HTTP responses and the database.

| Scenario | Runs | Result |
| --- | --- | --- |
| Capacity 1 | 20 | every run: 1 booked, 199 rejected, 1 row in the database (378–837 ms per 200-request burst) |
| Capacity 3 (overbook) | 5 | every run: 3 booked, 197 rejected (524–940 ms per 200-request burst) |
| Naive "read, then write" version | 3 | 16–50 bookings for one slot |

The naive version is there to prove the test catches the bug. Without the conditional update, roughly one request in ten to four "wins".

**Why this holds at target scale:** the lock is per slot row. 1,000 bookings a minute spread across thousands of slots don't block each other; only people fighting for the same slot queue, and in the test all 200 were resolved in under a second.

## 4. Product directives

| Directive | How it's handled |
| --- | --- |
| Confirm or cancel without the app or a login | Every booking sends an SMS with `/a/<token>`. The token is 128 random bits, so it can't be guessed. The page has Confirm and Cancel buttons and nothing else to do. |
| Works for patients booked over the phone | The link belongs to the appointment, not to an account. The receptionist books with name and mobile number, and the patient gets the same SMS and link. |
| No extra work for staff; receptionist screen is the source of truth | Patient actions (book, confirm, cancel) show up on the screen live, with no refresh. Staff don't confirm anything; they only see who has and hasn't confirmed. |
| No double booking unless the doctor overbooks | Conditional update plus a database constraint (section 3). Overbooking is a per-slot capacity the doctor sets. |
| ₹8,000 phone on patchy data | Patient pages are server-rendered HTML with no JavaScript needed: about 4.1 KB for the link page and 6.7 KB for the booking page. They work on 2G. |
| Health data: minimum on the link, nothing about the reason | The link page shows clinic, address, doctor name, date, time and status. No patient name, no reason for visit, and no doctor specialty (a specialty can hint at the reason). The SMS shows only clinic and time. Pages are sent with `Cache-Control: no-store` and `Referrer-Policy: no-referrer`, and stop accepting changes once the appointment time passes. The reason is stored only for staff. |
| Messaging under ₹1 per appointment | One SMS at booking, plus one reminder 24 hours before, only if the patient booked more than a day ahead and hasn't confirmed. Worst case 2 SMS. At ₹0.12–0.30 per transactional SMS segment plus 18% GST, that's ₹0.30–0.71. Messages are kept to one 160-character segment. A WhatsApp utility message (about ₹0.145) is cheaper still where the patient uses WhatsApp. |

## 5. Goals

Software alone doesn't hit these numbers, so for each one: what the product does, and how we'd know it worked. Roll out to a set of clinics first and compare against the rest, so the effect isn't confused with seasonal changes.

**No-shows 22% → 12% in a quarter**
- The confirm/cancel link makes cancelling easier than not turning up, and the slot goes straight back on sale (proven safe in section 3).
- A reminder goes out only to patients who haven't confirmed.
- The receptionist screen counts "not confirmed yet" for the day. That's the list to call, or to overbook against.
- Measure: weekly no-show rate per clinic, pilot clinics vs the rest.

**Average wait 55 → 30 minutes**
- Most waiting comes from blanket overbooking and doctors running late. Confirmations tell the clinic who is actually coming, so a doctor can overbook only the slots that usually see no-shows, not every slot.
- Next step: show "Doctor is running about 20 minutes late" on the patient's link page. This needs to know when each consultation starts, which is a conflict with "no extra work" (see section 7).
- Measure: check-in to consultation time, sampled at pilot clinics.

**Clinic cancellations 40 → under 15 a quarter**
- Most clinic cancellations are a doctor becoming unavailable after patients have booked. Entering leave once on the screen should close those slots before anyone can book them.
- When the clinic must still cancel, one action cancels the affected appointments and sends each patient a link with the next free slots for the same doctor.
- Not in this build. Measure: clinic-initiated cancellations per quarter.

**App rating back to 4.2 in six months**
- Rating follows the experience: less waiting, fewer clinic cancellations, and no app needed just to confirm or cancel.
- Ask for a rating only after a visit that started roughly on time.
- Measure: weekly store rating and review themes.

**Booking screen under 2 seconds at the morning peak**
- Measured locally on a single Node + Postgres instance with 100 concurrent clients requesting `/book/1` (300 requests): ~101 pages a second, p50 ~634 ms, p95 ~1,023 ms. The target peak is 17 bookings a second; even at 6 page views per booking that is ~100 pages a second on a single node, and scales linearly with stateless API instances + a read replica.
- The page is ~6.7 KB of HTML with no JavaScript, so transfer on a slow connection stays well under a second.
- At target scale the slot list is read from the replica (with optional short-TTL caching).

## 6. What changes between now and the 18-month target

What breaks first at 10x is the database connection count, not the queries. Each API instance has a pool of 20, so adding instances multiplies connections. In order:

1. **PgBouncer** in front of Postgres (transaction mode), so API instances can scale without exhausting connections. The `LISTEN` connection goes directly to Postgres, since it needs a session.
2. **Read replica** for the booking page and receptionist day view.
3. **External SMS/WhatsApp provider & standalone worker.** The transactional outbox (`messages` table with `status = 'pending'`, written inside the booking and reminder transactions, and processed with `FOR UPDATE SKIP LOCKED`) is already in this build. At target scale, wire `SMS_WEBHOOK_URL` / a DLT SMS + WhatsApp adapter and run the outbox flush in dedicated worker processes rather than inside the API servers.
4. **Indexes for the growing tables:**
   - `doctors (clinic_id)` — keeps `/book/:clinicId` and `/api/clinics/:id/day` fast across 4,500+ doctors.
   - `slots (starts_at)` — keeps day-range queries and reminder sweeps fast as slots accumulate.
   - `appointments (slot_id) where status = 'booked' and reminder_sent_at is null` — partial index for the 60-second reminder sweep.
   - `messages (id) where status = 'pending'` — partial index for the SMS outbox worker.
   - Monthly range partitions on `appointments` and `messages` once there are tens of millions of rows.
5. **Receptionist events carry the changed appointment,** not just "something changed". Today the screen refetches the day on each event, which is fine at ~50 appointments per clinic per day, but this cuts reads further at 1,500 screens.

## 7. Where directives conflict

**No login vs privacy.** Anyone who has the link can cancel. That's the price of no app and no login. A forwarded SMS gives someone else that power. Mitigation: the link shows nothing sensitive, can't be guessed, stops working after the visit, and cancelling asks for confirmation. A one-time code before cancelling would be safer but breaks "no login" and fails on patchy networks, so it's left out.

**No extra staff work vs shorter waits.** Telling patients the doctor is running late needs a "consultation started" signal. Nothing in the current workflow records that. The lightest option is a single "Next patient" tap on the receptionist screen, which replaces calling the name out. It is still extra work, so it's a decision for the product team; without it, wait-time messages would be guesses.

**Minimum information vs a useful link.** The link shows the doctor's name so the patient knows who they're seeing. Even a name can hint at the reason in a small clinic with a known specialist. Without it, the link is confusing at clinics with several doctors, so the name stays and the specialty doesn't.

**₹1 budget vs local languages.** An English SMS fits one 160-character segment. Hindi or other Indian scripts use Unicode, where a segment is only 70 characters, so the same message becomes 2–3 segments and two of them can exceed the budget. Plan: send in the patient's language on WhatsApp where possible (one message regardless of length), and keep the SMS fallback short.

**Overbooking vs wait time.** Overbooking reduces empty slots but is the main cause of long waits. The system allows it only when the doctor chooses it per slot, and gives them the confirmation data to choose it where no-shows are likely.

**Fairness of a freed slot.** In the build, a freed slot goes to whoever books first, which is what the load test proves. A waitlist that offers the slot to one patient at a time is fairer, but slower to fill, and the slot may go unused. First-come is the simpler default; a waitlist can sit on top of the same conditional update.

## 8. Hardening in this build and remaining production gaps

Already implemented in this build:

- **Staff authentication:** `/api/clinics/:id/day`, `/api/clinics/:id/events`, `POST /api/appointments` (`source = 'phone'`), `POST /api/appointments/:id/cancel`, and `PATCH /api/slots/:id` require an HMAC-signed `HttpOnly` staff session cookie (`/api/auth/login`).
- **Dev-only `/dev/messages`:** the mock SMS outbox page is only mounted when `NODE_ENV !== 'production'`.
- **Input validation:** malformed IDs, invalid dates, invalid tokens, missing `slotId`, and bad JSON payloads return `400`/`404` instead of `500`.
- **Database reconnect:** `pg.Pool` handles idle client errors and the `LISTEN clinic` subscriber reconnects with exponential backoff on DB drops, broadcasting a refresh to live screens once back.
- **Transactional SMS outbox:** booking and reminder messages are persisted atomically with the booking/reminder update and delivered separately by `flushPendingMessages()`.

Still needed before full production rollout:

- **Per-clinic staff accounts:** the current login uses a shared `STAFF_PIN`; production needs individual staff accounts scoped to each clinic's own `clinic_id`.
- **Real DLT SMS / WhatsApp provider & production infra:** plug in `SMS_WEBHOOK_URL` (or provider SDK) and add PgBouncer, a read replica, and the production indexes listed in section 6.

## Sources for messaging costs

- Meta, WhatsApp Business Platform pricing: https://developers.facebook.com/docs/whatsapp/pricing
- AiSensy, WhatsApp pricing update for India (utility ₹0.145): https://m.aisensy.com/blog/whatsapp-api-new-pricing/
- RichAutomate, SMS API pricing India 2026 (₹0.12–0.30 per transactional SMS, before GST): https://richautomate.in/blog/sms-api-pricing-india-2026
