import { Router, type Response } from "express";
import { isDev } from "./auth.js";
import { pool } from "./db.js";
import { AlreadyBookedError, book, cancelByToken, confirmByToken, findByToken, SlotTakenError } from "./booking.js";
import { getRecentMessages } from "./sms.js";
import { addDays, formatDay, formatSlot, formatTime, todayIST } from "./time.js";
import { isValidDateString, isValidToken, parsePositiveInt, phonePattern } from "./validate.js";

export const pages = Router();

const css = `*{box-sizing:border-box}
body{font:15px/1.5 system-ui,-apple-system,sans-serif;margin:0;background:#f4f6f9;color:#1b2430}
.topbar{background:#fff;border-bottom:1px solid #e3e8ef;padding:10px 16px}
.topbar-in{max-width:640px;margin:0 auto;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px}
.brand{font-weight:700;color:#0f172a;text-decoration:none}
.nav{display:flex;gap:12px;font-size:13px}.nav a{color:#0a58ca;text-decoration:none}.nav a:hover{text-decoration:underline}
.wrap{max-width:640px;margin:0 auto;padding:16px}
.card{background:#fff;border:1px solid #e3e8ef;border-radius:10px;padding:16px;margin-bottom:14px}
.back{display:inline-block;font-size:13px;color:#0a58ca;text-decoration:none;margin-bottom:10px}
.back:hover{text-decoration:underline}
h1{font-size:20px;margin:0 0 4px}h2{font-size:15px;margin:16px 0 8px;color:#334155}
.clinics{display:grid;gap:10px;margin-top:12px}
.clinic-card{display:block;padding:14px;border:1px solid #dce3ec;border-radius:8px;background:#fff;text-decoration:none;color:inherit}
.clinic-card:hover{border-color:#0a58ca;background:#f8fbff}
.clinic-card b{display:block;font-size:16px;color:#0a58ca}
.tabs{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0 16px}
.tabs a,.tabs span{padding:6px 12px;border-radius:999px;font-size:13px;text-decoration:none;border:1px solid #d5dde7;color:#334155;background:#fff}
.tabs span.active{background:#0a58ca;border-color:#0a58ca;color:#fff;font-weight:600}
.slots{display:flex;flex-wrap:wrap;gap:8px}
.slots label{display:inline-flex;align-items:center;gap:6px;border:1px solid #cbd5e1;border-radius:8px;padding:8px 12px;background:#fff;cursor:pointer;font-size:14px}
.slots label:has(input:checked){border-color:#0a58ca;background:#eff6ff;color:#0a58ca;font-weight:600}
label.field{display:block;font-size:13px;font-weight:600;color:#334155;margin-top:10px}
input[type=text],input[type=tel]{width:100%;padding:10px 12px;margin-top:4px;border:1px solid #cbd5e1;border-radius:8px;font-size:16px}
.actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}
button,.btn{display:inline-block;padding:11px 18px;font-size:15px;font-weight:600;border:0;border-radius:8px;background:#0a58ca;color:#fff;cursor:pointer;text-decoration:none}
button.secondary,.btn.secondary{background:#eef2f6;color:#1e293b}
.error{background:#fef2f2;border:1px solid #fecaca;color:#991b1b;padding:10px 12px;border-radius:8px;margin:10px 0}
.badge{display:inline-block;padding:3px 10px;border-radius:999px;font-size:13px;font-weight:600;background:#eef2f6;color:#334155}
.badge.booked{background:#fef3c7;color:#92400e}.badge.confirmed{background:#dcfce7;color:#166534}.badge.cancelled{background:#fee2e2;color:#991b1b}
.badge.sent{background:#dcfce7;color:#166534}.badge.pending{background:#fef3c7;color:#92400e}.badge.failed{background:#fee2e2;color:#991b1b}
.muted{color:#64748b;font-size:13px}
ul.msgs{list-style:none;padding:0;margin:0;display:grid;gap:10px}
ul.msgs li{border:1px solid #e3e8ef;border-radius:8px;padding:10px 12px;background:#fff}`;

function esc(value: unknown) {
  return String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function sendPage(res: Response, title: string, body: string, status = 200) {
  const devNav = isDev ? `<a href="/dev/messages">Sent SMS</a>` : "";
  res
    .status(status)
    .type("html")
    .send(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${css}</style></head><body><header class="topbar"><div class="topbar-in"><a class="brand" href="/">ClinicCare</a><nav class="nav"><a href="/">All clinics</a><a href="/desk/">Receptionist</a>${devNav}</nav></div></header><main class="wrap">${body}</main></body></html>`,
    );
}

pages.get("/", async (_req, res) => {
  const { rows } = await pool.query("select id, name, address from clinics order by id");
  const list = rows
    .map(
      (c) =>
        `<a class="clinic-card" href="/book/${c.id}"><b>${esc(c.name)}</b><span class="muted">${esc(c.address)}</span></a>`,
    )
    .join("");
  sendPage(
    res,
    "Clinics",
    `<div class="card"><h1>Book an appointment</h1><p class="muted">Choose a clinic to view available slots. No login or app install needed.</p><div class="clinics">${list}</div></div>`,
  );
});

async function renderBooking(res: Response, clinicId: number, date: string, error?: string, status = 200) {
  const clinic = await pool.query("select name, address from clinics where id = $1", [clinicId]);
  if (clinic.rowCount === 0) {
    return sendPage(
      res,
      "Clinic not found",
      `<div class="card"><a class="back" href="/">← All clinics</a><h1>Clinic not found</h1><p class="muted">Please choose a clinic from the list.</p></div>`,
      404,
    );
  }

  const { rows } = await pool.query(
    `select s.id, s.starts_at, d.name as doctor
     from slots s join doctors d on d.id = s.doctor_id
     where d.clinic_id = $1 and s.booked < s.capacity and s.starts_at > now()
       and s.starts_at >= $2::date::timestamp at time zone 'Asia/Kolkata'
       and s.starts_at < ($2::date + 1)::timestamp at time zone 'Asia/Kolkata'
     order by d.id, s.starts_at`,
    [clinicId, date],
  );

  const byDoctor = new Map<string, string[]>();
  for (const s of rows) {
    const label = `<label><input type="radio" name="slotId" value="${s.id}" required>${formatTime(s.starts_at)}</label>`;
    byDoctor.set(s.doctor, [...(byDoctor.get(s.doctor) ?? []), label]);
  }
  const doctors = [...byDoctor].map(([doctor, slots]) => `<h2>${esc(doctor)}</h2><div class="slots">${slots.join("")}</div>`).join("");

  const today = todayIST();
  const nav = [0, 1, 2]
    .map((n) => addDays(today, n))
    .map((d) => (d === date ? `<span class="active">${formatDay(d)}</span>` : `<a href="/book/${clinicId}?date=${d}">${formatDay(d)}</a>`))
    .join("");

  const form = doctors
    ? `<form method="post" action="/book">
        <input type="hidden" name="clinicId" value="${clinicId}"><input type="hidden" name="date" value="${esc(date)}">
        ${doctors}
        <h2>Your details</h2>
        <label class="field">Full name<input type="text" name="name" maxlength="120" required></label>
        <label class="field">10-digit mobile number<input type="tel" name="phone" pattern="[6-9][0-9]{9}" inputmode="numeric" placeholder="98XXXXXXXX" required></label>
        <div class="actions"><button>Book appointment</button></div>
      </form>`
    : `<p class="muted">No free slots on this day. Try another day above.</p>`;

  sendPage(
    res,
    clinic.rows[0].name,
    `<div class="card"><a class="back" href="/">← All clinics</a><h1>${esc(clinic.rows[0].name)}</h1><p class="muted">${esc(clinic.rows[0].address)}</p><div class="tabs">${nav}</div>${error ? `<p class="error">${esc(error)}</p>` : ""}${form}</div>`,
    status,
  );
}

pages.get("/book/:clinicId", async (req, res) => {
  const clinicId = parsePositiveInt(req.params.clinicId);
  if (!clinicId) {
    return sendPage(
      res,
      "Invalid clinic",
      `<div class="card"><a class="back" href="/">← All clinics</a><h1>Invalid clinic link</h1><p class="muted">Please pick a clinic from the home page.</p></div>`,
      400,
    );
  }
  const rawDate = req.query.date;
  if (rawDate !== undefined && !isValidDateString(rawDate)) {
    return sendPage(
      res,
      "Invalid date",
      `<div class="card"><a class="back" href="/book/${clinicId}">← Back to clinic</a><h1>Invalid date</h1><p class="muted">Please choose a valid date from the tabs.</p></div>`,
      400,
    );
  }
  const date = typeof rawDate === "string" ? rawDate : todayIST();
  await renderBooking(res, clinicId, date);
});

pages.post("/book", async (req, res) => {
  const clinicId = parsePositiveInt(req.body?.clinicId);
  if (!clinicId) {
    return sendPage(
      res,
      "Invalid request",
      `<div class="card"><a class="back" href="/">← All clinics</a><h1>Invalid booking request</h1></div>`,
      400,
    );
  }
  const date = isValidDateString(req.body?.date) ? req.body.date : todayIST();
  const slotId = parsePositiveInt(req.body?.slotId);
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  const phone = typeof req.body?.phone === "string" ? req.body.phone.trim() : "";

  if (!slotId) {
    return renderBooking(res, clinicId, date, "Please select an available time slot.", 400);
  }
  if (!phonePattern.test(phone) || !name || name.length > 120) {
    return renderBooking(res, clinicId, date, "Please enter your name and a 10 digit mobile number.", 400);
  }
  try {
    const booked = await book({ slotId, name, phone, source: "online" });
    res.redirect(303, `/a/${booked.token}`);
  } catch (err) {
    if (err instanceof SlotTakenError) return renderBooking(res, clinicId, date, "Sorry, that slot was just taken. Please pick another.", 409);
    if (err instanceof AlreadyBookedError) return renderBooking(res, clinicId, date, "You already have this slot booked.", 409);
    throw err;
  }
});

pages.get("/a/:token", async (req, res) => {
  res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  if (!isValidToken(req.params.token)) {
    return sendPage(
      res,
      "Not found",
      `<div class="card"><a class="back" href="/">← All clinics</a><h1>Link not valid</h1></div>`,
      404,
    );
  }
  const a = await findByToken(req.params.token);
  if (!a) {
    return sendPage(
      res,
      "Not found",
      `<div class="card"><a class="back" href="/">← All clinics</a><h1>Link not valid</h1></div>`,
      404,
    );
  }

  const upcoming = a.starts_at > new Date();
  const statusText = { booked: "Booked - please confirm", confirmed: "Confirmed", cancelled: "Cancelled" }[a.status];
  const badgeClass = upcoming ? a.status : "";
  const actions =
    upcoming && a.status !== "cancelled"
      ? `<form method="post" class="actions">${a.status === "booked" ? `<button formaction="/a/${esc(req.params.token)}/confirm">Confirm appointment</button>` : ""}<button class="secondary" onclick="return confirm('Cancel this appointment?')" formaction="/a/${esc(req.params.token)}/cancel">Cancel appointment</button></form>`
      : "";

  sendPage(
    res,
    "Your appointment",
    `<div class="card">
      <h1>${esc(a.clinic)}</h1>
      <p class="muted">${esc(a.address)}</p>
      <p><b>${esc(a.doctor)}</b><br>${formatSlot(a.starts_at)}</p>
      <p><span class="badge ${badgeClass}">${upcoming ? statusText : "This appointment has passed."}</span></p>
      ${actions}
      <div class="actions"><a class="btn secondary" href="/book/${a.clinic_id}">Book another slot</a><a class="btn secondary" href="/">All clinics</a></div>
    </div>`,
  );
});

pages.post("/a/:token/confirm", async (req, res) => {
  if (!isValidToken(req.params.token)) {
    return sendPage(res, "Not found", `<div class="card"><a class="back" href="/">← All clinics</a><h1>Link not valid</h1></div>`, 404);
  }
  const existing = await findByToken(req.params.token);
  if (!existing) {
    return sendPage(res, "Not found", `<div class="card"><a class="back" href="/">← All clinics</a><h1>Link not valid</h1></div>`, 404);
  }
  await confirmByToken(req.params.token);
  res.redirect(303, `/a/${req.params.token}`);
});

pages.post("/a/:token/cancel", async (req, res) => {
  if (!isValidToken(req.params.token)) {
    return sendPage(res, "Not found", `<div class="card"><a class="back" href="/">← All clinics</a><h1>Link not valid</h1></div>`, 404);
  }
  const existing = await findByToken(req.params.token);
  if (!existing) {
    return sendPage(res, "Not found", `<div class="card"><a class="back" href="/">← All clinics</a><h1>Link not valid</h1></div>`, 404);
  }
  await cancelByToken(req.params.token);
  res.redirect(303, `/a/${req.params.token}`);
});

if (isDev) {
  pages.get("/dev/messages", async (_req, res) => {
    const rows = await getRecentMessages(50);
    const items = rows
      .map(
        (m) =>
          `<li><div style="display:flex;justify-content:space-between;gap:8px;align-items:center"><span class="muted">${formatSlot(m.created_at)} → ${esc(m.phone)}</span><span class="badge ${esc(m.status)}">${esc(m.status)}</span></div><div style="margin-top:4px">${esc(m.body).replace(/(https?:\/\/\S+)/, '<a href="$1">$1</a>')}</div></li>`,
      )
      .join("");
    sendPage(
      res,
      "Sent messages",
      `<div class="card"><a class="back" href="/">← All clinics</a><h1>Outbox messages (dev only)</h1><p class="muted">Disabled automatically when <code>NODE_ENV=production</code>.</p><ul class="msgs">${items || `<li class="muted">No messages yet.</li>`}</ul></div>`,
    );
  });
}
