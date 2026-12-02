import pg from "pg";
import { connectionString } from "../src/db.js";

const api = process.env.API_URL ?? "http://localhost:3000/api";
const staffPin = process.env.STAFF_PIN ?? "1234";
const users = Number(process.env.USERS ?? 200);
const runs = Number(process.env.RUNS ?? 20);

const db = new pg.Pool({ connectionString, max: 50 });
let minutesAhead = 60 * 24 * 30 + Math.floor(Math.random() * 100_000);

async function loginStaff() {
  const res = await fetch(`${api}/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pin: staffPin }),
  });
  if (!res.ok) throw new Error(`Staff login failed with status ${res.status}`);
  const cookie = res.headers.get("set-cookie");
  if (!cookie) throw new Error("Staff login did not return a session cookie");
  return cookie.split(";")[0];
}

const staffCookie = await loginStaff();

async function freedSlot(capacity: number) {
  minutesAhead += 15;
  const { rows } = await db.query(
    `insert into slots (doctor_id, starts_at, capacity) values (1, now() + $1 * interval '1 minute', $2) returning id`,
    [minutesAhead, capacity],
  );
  const slotId = rows[0].id;

  const res = await post("/appointments", { slotId, name: "First Patient", phone: "9000000000", source: "phone" }, staffCookie);
  if (!res.ok) throw new Error(`Failed to create initial phone booking: ${res.status}`);
  const { id } = await res.json();
  const cancelRes = await fetch(`${api}/appointments/${id}/cancel`, {
    method: "POST",
    headers: { cookie: staffCookie },
  });
  if (!cancelRes.ok) throw new Error(`Failed to cancel initial booking: ${cancelRes.status}`);
  return slotId;
}

function post(path: string, body: object, cookie?: string) {
  return fetch(api + path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  });
}

async function race(capacity: number) {
  const slotId = await freedSlot(capacity);

  const started = performance.now();
  const statuses = await Promise.all(
    Array.from({ length: users }, (_, i) =>
      post("/appointments", { slotId, name: `Patient ${i + 1}`, phone: String(9100000000 + i), source: "online" }).then((r) => r.status),
    ),
  );
  const ms = Math.round(performance.now() - started);

  const { rows } = await db.query(
    `select s.booked, (select count(*)::int from appointments where slot_id = s.id and status <> 'cancelled') as active
     from slots s where s.id = $1`,
    [slotId],
  );
  const won = statuses.filter((s) => s === 201).length;
  const rejected = statuses.filter((s) => s === 409).length;
  const ok = won === capacity && rejected === users - capacity && rows[0].active === capacity && rows[0].booked === capacity;
  console.log(
    `  slot ${slotId}: ${won} booked, ${rejected} rejected, db has ${rows[0].active} active booking(s), ${ms} ms  ${ok ? "PASS" : "FAIL"}`,
  );
  return ok;
}

async function naiveRace() {
  minutesAhead += 15;
  const { rows } = await db.query(
    `insert into slots (doctor_id, starts_at) values (1, now() + $1 * interval '1 minute') returning id`,
    [minutesAhead],
  );
  const slotId = rows[0].id;

  const results = await Promise.all(
    Array.from({ length: users }, async (_, i) => {
      const client = await db.connect();
      try {
        const slot = await client.query("select booked, capacity from slots where id = $1", [slotId]);
        if (slot.rows[0].booked >= slot.rows[0].capacity) return false;
        await client.query("update slots set booked = $2 where id = $1", [slotId, slot.rows[0].booked + 1]);
        const patient = await client.query(
          "insert into patients (name, phone) values ($1, $2) on conflict (phone, name) do update set name = excluded.name returning id",
          [`Patient ${i + 1}`, String(9100000000 + i)],
        );
        await client.query(
          "insert into appointments (slot_id, patient_id, source, token) values ($1, $2, 'online', md5(random()::text))",
          [slotId, patient.rows[0].id],
        );
        return true;
      } finally {
        client.release();
      }
    }),
  );
  const winners = results.filter(Boolean).length;
  await db.query("update appointments set status = 'cancelled' where slot_id = $1", [slotId]);
  return winners;
}

let failures = 0;

console.log(`\n${users} people try to book the same freed slot (capacity 1), ${runs} runs`);
for (let i = 0; i < runs; i++) if (!(await race(1))) failures++;

console.log(`\nDoctor allows overbooking (capacity 3), 5 runs`);
for (let i = 0; i < 5; i++) if (!(await race(3))) failures++;

console.log(`\nFor comparison: naive "check then write" booking, same ${users} people`);
await Promise.all(Array.from({ length: 50 }, () => db.query("select 1")));
for (let i = 0; i < 3; i++) console.log(`  slot ended up with ${await naiveRace()} bookings`);

console.log(failures === 0 ? "\nAll runs passed: never more bookings than capacity." : `\n${failures} run(s) failed.`);
await db.end();
process.exit(failures === 0 ? 0 : 1);
