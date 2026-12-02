import { tx } from "./db.js";
import { linkFor, queueSms, triggerSmsFlush } from "./sms.js";
import { formatSlot } from "./time.js";

export async function sendDueReminders() {
  const queued = await tx(async (db) => {
    const { rows } = await db.query<{ id: number; token: string; phone: string; clinic: string; starts_at: Date }>(
      `update appointments a set reminder_sent_at = now()
       from slots s, doctors d, clinics c, patients p
       where s.id = a.slot_id and d.id = s.doctor_id and c.id = d.clinic_id and p.id = a.patient_id
         and a.status = 'booked' and a.reminder_sent_at is null
         and s.starts_at between now() and now() + interval '24 hours'
         and a.created_at < s.starts_at - interval '24 hours'
       returning a.id, a.token, p.phone, c.name as clinic, s.starts_at`,
    );

    for (const r of rows) {
      await queueSms(
        db,
        r.id,
        r.phone,
        `Reminder - ${r.clinic}: ${formatSlot(r.starts_at)}. Confirm or cancel: ${linkFor(r.token)}`,
      );
    }
    return rows.length;
  });

  if (queued > 0) triggerSmsFlush();
}
