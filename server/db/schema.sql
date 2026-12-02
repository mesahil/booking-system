drop table if exists messages, appointments, slots, patients, doctors, clinics cascade;

create table clinics (
  id serial primary key,
  name text not null,
  address text not null
);

create table doctors (
  id serial primary key,
  clinic_id int not null references clinics(id),
  name text not null
);

create table patients (
  id serial primary key,
  name text not null,
  phone text not null,
  unique (phone, name)
);

create table slots (
  id serial primary key,
  doctor_id int not null references doctors(id),
  starts_at timestamptz not null,
  capacity int not null default 1 check (capacity >= 1),
  booked int not null default 0 check (booked >= 0 and booked <= capacity),
  unique (doctor_id, starts_at)
);

create table appointments (
  id serial primary key,
  slot_id int not null references slots(id),
  patient_id int not null references patients(id),
  reason text,
  source text not null check (source in ('online', 'phone')),
  status text not null default 'booked' check (status in ('booked', 'confirmed', 'cancelled')),
  token text not null unique,
  reminder_sent_at timestamptz,
  created_at timestamptz not null default now()
);

create unique index appointments_one_per_patient on appointments (slot_id, patient_id) where status <> 'cancelled';
create index appointments_slot on appointments (slot_id);

create table messages (
  id serial primary key,
  appointment_id int not null references appointments(id),
  phone text not null,
  body text not null,
  status text not null default 'pending' check (status in ('pending', 'sent', 'failed')),
  attempts int not null default 0,
  last_error text,
  sent_at timestamptz,
  created_at timestamptz not null default now()
);
