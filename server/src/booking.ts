import crypto from "node:crypto";
import type pg from "pg";
import { pool, tx } from "./db.js";
import { linkFor, queueSms, triggerSmsFlush } from "./sms.js";
import { formatSlot } from "./time.js";

export class SlotTakenError extends Error {}
export class AlreadyBookedError extends Error {}

export type BookingInput = {
  slotId: number;
  name: string;
  phone: string;
  reason?: string;
  source: "online" | "phone";
};

function notify(db: pg.PoolClient, clinicId: number) {
  return db.query("select pg_notify('clinic', $1)", [String(clinicId)]);
}

export async function book(input: BookingInput) {
  const booked = await tx(async (db) => {
    const slot = await db.query(
      `update slots set booked = booked + 1
       where id = $1 and booked < capacity and starts_at > now()
       returning starts_at, (select clinic_id from doctors where id = slots.doctor_id) as clinic_id`,
      [input.slotId],
    );
    if (slot.rowCount === 0) throw new SlotTakenError();
    const { starts_at, clinic_id } = slot.rows[0];

    const patient = await db.query(
      `insert into patients (name, phone) values ($1, $2)
       on conflict (phone, name) do update set name = excluded.name
       returning id`,
      [input.name, input.phone],
    );

    const token = crypto.randomBytes(16).toString("base64url");
    let appointment;
    try {
      appointment = await db.query(
        `insert into appointments (slot_id, patient_id, reason, source, token)
         values ($1, $2, $3, $4, $5) returning id`,
        [input.slotId, patient.rows[0].id, input.reason || null, input.source, token],
      );
    } catch (err) {
      if ((err as pg.DatabaseError).code === "23505") throw new AlreadyBookedError();
      throw err;
    }

    const clinic = await db.query("select name from clinics where id = $1", [clinic_id]);
    const appointmentId = appointment.rows[0].id as number;
    const clinicName = clinic.rows[0].name as string;
    const startsAt = starts_at as Date;

    await queueSms(
      db,
      appointmentId,
      input.phone,
      `${clinicName}: appointment ${formatSlot(startsAt)}. Confirm or cancel: ${linkFor(token)}`,
    );

    await notify(db, clinic_id);
    return { id: appointmentId, token, startsAt, clinic: clinicName };
  });

  triggerSmsFlush();
  return booked;
}

async function cancelWhere(column: "id" | "token", value: string | number) {
  return tx(async (db) => {
    const { rows } = await db.query(
      `update appointments a set status = 'cancelled'
       from slots s, doctors d
       where a.${column} = $1 and a.status <> 'cancelled'
         and s.id = a.slot_id and d.id = s.doctor_id and s.starts_at > now()
       returning a.slot_id, d.clinic_id`,
      [value],
    );
    if (rows.length === 0) return false;
    await db.query("update slots set booked = booked - 1 where id = $1", [rows[0].slot_id]);
    await notify(db, rows[0].clinic_id);
    return true;
  });
}

export const cancelById = (id: number) => cancelWhere("id", id);
export const cancelByToken = (token: string) => cancelWhere("token", token);

export async function confirmByToken(token: string) {
  return tx(async (db) => {
    const { rows } = await db.query(
      `update appointments a set status = 'confirmed'
       from slots s, doctors d
       where a.token = $1 and a.status = 'booked'
         and s.id = a.slot_id and d.id = s.doctor_id and s.starts_at > now()
       returning d.clinic_id`,
      [token],
    );
    if (rows.length === 0) return false;
    await notify(db, rows[0].clinic_id);
    return true;
  });
}

export async function setCapacity(slotId: number, capacity: number) {
  return tx(async (db) => {
    const { rows } = await db.query(
      `update slots set capacity = $2
       where id = $1 and $2 >= booked
       returning (select clinic_id from doctors where id = slots.doctor_id) as clinic_id`,
      [slotId, capacity],
    );
    if (rows.length === 0) return false;
    await notify(db, rows[0].clinic_id);
    return true;
  });
}

export async function findByToken(token: string) {
  const { rows } = await pool.query(
    `select a.status, s.starts_at, d.name as doctor, c.id as clinic_id, c.name as clinic, c.address
     from appointments a
     join slots s on s.id = a.slot_id
     join doctors d on d.id = s.doctor_id
     join clinics c on c.id = d.clinic_id
     where a.token = $1`,
    [token],
  );
  return rows[0] as
    | { status: string; starts_at: Date; doctor: string; clinic_id: number; clinic: string; address: string }
    | undefined;
}
