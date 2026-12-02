import { readFile } from "node:fs/promises";
import { pool } from "../src/db.js";
import { book } from "../src/booking.js";

const schema = await readFile(new URL("./schema.sql", import.meta.url), "utf8");
await pool.query(schema);

await pool.query(`
  insert into clinics (name, address) values
    ('City Care Clinic', 'Sector 18, Noida'),
    ('Sunrise Family Clinic', 'Indirapuram, Ghaziabad'),
    ('Green Park Health Centre', 'Green Park, New Delhi');

  insert into doctors (clinic_id, name) values
    (1, 'Dr. Anita Rao'), (1, 'Dr. Vikram Mehta'),
    (2, 'Dr. Suresh Iyer'), (2, 'Dr. Neha Kapoor'),
    (3, 'Dr. Farhan Ali'), (3, 'Dr. Priya Nair');

  insert into slots (doctor_id, starts_at)
  select d.id, ((now() at time zone 'Asia/Kolkata')::date + day + time '09:00' + n * interval '15 minutes') at time zone 'Asia/Kolkata'
  from doctors d, generate_series(0, 2) day, generate_series(0, 15) n;
`);

const patients = [
  ["Ramesh Kumar", "9810011122", "Fever for 3 days"],
  ["Sunita Devi", "9876543210", "BP follow-up"],
  ["Amit Sharma", "9911223344", "Back pain"],
  ["Pooja Verma", "9899001122", "Skin rash"],
  ["Mohd. Imran", "9718887766", "Diabetes review"],
  ["Kavita Singh", "9654321098", "Cough"],
] as const;

const { rows: slots } = await pool.query(
  `select s.id from slots s join doctors d on d.id = s.doctor_id
   where d.clinic_id = 1 and s.starts_at > now() + interval '1 day'
   order by s.starts_at limit 12`,
);

for (const [i, [name, phone, reason]] of patients.entries()) {
  await book({ slotId: slots[i * 2].id, name, phone, reason, source: i % 2 ? "phone" : "online" });
}

console.log("Seeded 3 clinics, 6 doctors, 288 slots, 6 appointments");
await pool.end();
