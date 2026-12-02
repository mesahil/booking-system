import { Router } from "express";
import { pool } from "./db.js";
import { AlreadyBookedError, book, cancelById, setCapacity, SlotTakenError } from "./booking.js";
import { subscribe } from "./events.js";
import { todayIST } from "./time.js";
import {
  clearStaffCookie,
  isDev,
  isStaffAuthenticated,
  requireStaff,
  setStaffCookie,
  verifyStaffPin,
} from "./auth.js";
import { isValidDateString, parsePositiveInt, phonePattern } from "./validate.js";

export const api = Router();

api.get("/auth/me", (req, res) => {
  res.json({ authenticated: isStaffAuthenticated(req), devMode: isDev });
});

api.post("/auth/login", (req, res) => {
  if (!verifyStaffPin(req.body?.pin)) {
    res.status(401).json({ error: "Invalid staff passcode" });
    return;
  }
  setStaffCookie(res);
  res.json({ ok: true });
});

api.post("/auth/logout", (_req, res) => {
  clearStaffCookie(res);
  res.status(204).end();
});

api.get("/clinics", async (_req, res) => {
  const { rows } = await pool.query("select id, name from clinics order by id");
  res.json(rows);
});

api.get("/clinics/:id/day", requireStaff, async (req, res) => {
  const clinicId = parsePositiveInt(req.params.id);
  if (!clinicId) {
    res.status(400).json({ error: "Invalid clinic id" });
    return;
  }

  const rawDate = req.query.date;
  if (rawDate !== undefined && !isValidDateString(rawDate)) {
    res.status(400).json({ error: "Invalid date (expected YYYY-MM-DD)" });
    return;
  }
  const date = typeof rawDate === "string" ? rawDate : todayIST();

  const clinicCheck = await pool.query("select id from clinics where id = $1", [clinicId]);
  if (clinicCheck.rowCount === 0) {
    res.status(404).json({ error: "Clinic not found" });
    return;
  }

  const params = [clinicId, date];
  const range = `s.starts_at >= $2::date::timestamp at time zone 'Asia/Kolkata'
    and s.starts_at < ($2::date + 1)::timestamp at time zone 'Asia/Kolkata'`;

  const slots = await pool.query(
    `select s.id, s.starts_at, s.capacity, s.booked, d.id as doctor_id, d.name as doctor
     from slots s join doctors d on d.id = s.doctor_id
     where d.clinic_id = $1 and ${range}
     order by s.starts_at, d.id`,
    params,
  );
  const appointments = await pool.query(
    `select a.id, a.slot_id, a.status, a.source, a.reason, p.name, p.phone, s.starts_at, d.name as doctor
     from appointments a
     join slots s on s.id = a.slot_id
     join doctors d on d.id = s.doctor_id
     join patients p on p.id = a.patient_id
     where d.clinic_id = $1 and ${range}
     order by s.starts_at, d.id, a.id`,
    params,
  );
  res.json({ slots: slots.rows, appointments: appointments.rows });
});

api.get("/clinics/:id/events", requireStaff, (req, res) => {
  const clinicId = parsePositiveInt(req.params.id);
  if (!clinicId) {
    res.status(400).json({ error: "Invalid clinic id" });
    return;
  }
  subscribe(String(clinicId), res);
});

api.post("/appointments", async (req, res) => {
  const { slotId, name, phone, reason, source } = req.body ?? {};
  const parsedSlotId = parsePositiveInt(slotId);
  const cleanName = typeof name === "string" ? name.trim() : "";
  const cleanPhone = typeof phone === "string" ? phone.trim() : "";
  const cleanReason = typeof reason === "string" ? reason.trim() : undefined;

  if (
    !parsedSlotId ||
    !cleanName ||
    cleanName.length > 120 ||
    !phonePattern.test(cleanPhone) ||
    (reason !== undefined && reason !== null && typeof reason !== "string") ||
    (cleanReason && cleanReason.length > 200) ||
    !["online", "phone"].includes(source)
  ) {
    res.status(400).json({ error: "Invalid booking details" });
    return;
  }

  if (source === "phone" && !isStaffAuthenticated(req)) {
    res.status(401).json({ error: "Staff login required" });
    return;
  }

  try {
    const booked = await book({
      slotId: parsedSlotId,
      name: cleanName,
      phone: cleanPhone,
      reason: source === "phone" ? cleanReason : undefined,
      source,
    });
    res.status(201).json({ id: booked.id });
  } catch (err) {
    if (err instanceof SlotTakenError) res.status(409).json({ error: "Slot is no longer available" });
    else if (err instanceof AlreadyBookedError) res.status(409).json({ error: "Already booked in this slot" });
    else throw err;
  }
});

api.post("/appointments/:id/cancel", requireStaff, async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  if (!id) {
    res.status(400).json({ error: "Invalid appointment id" });
    return;
  }
  const ok = await cancelById(id);
  res.status(ok ? 204 : 409).end();
});

api.patch("/slots/:id", requireStaff, async (req, res) => {
  const id = parsePositiveInt(req.params.id);
  const capacity = req.body?.capacity;
  if (!id) {
    res.status(400).json({ error: "Invalid slot id" });
    return;
  }
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 100) {
    res.status(400).json({ error: "Invalid capacity" });
    return;
  }
  const ok = await setCapacity(id, capacity);
  res.status(ok ? 204 : 409).end();
});

api.use((_req, res) => {
  res.status(404).json({ error: "Not found" });
});
