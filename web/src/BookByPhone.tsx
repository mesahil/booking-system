import { useState, type FormEvent } from "react";
import { time, type Slot } from "./App";

type Props = {
  slots: Slot[];
  selected?: number;
  onSelect: (id?: number) => void;
  onUnauthorized: () => void;
};

export default function BookByPhone({ slots, selected, onSelect, onUnauthorized }: Props) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");

  const free = slots.filter((s) => s.booked < s.capacity && new Date(s.starts_at).getTime() > Date.now());

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    const res = await fetch("/api/appointments", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slotId: selected, name, phone, reason, source: "phone" }),
    });
    if (res.status === 401) {
      onUnauthorized();
      return;
    }
    if (res.ok) {
      setName("");
      setPhone("");
      setReason("");
      onSelect(undefined);
    } else {
      const data = await res.json().catch(() => ({}));
      setError(data.error ?? "Booking failed");
    }
  }

  return (
    <form className="phone-booking card" onSubmit={submit}>
      <div className="phone-title">Phone booking</div>
      <div className="phone-fields">
        <select required value={selected ?? ""} onChange={(e) => onSelect(Number(e.target.value) || undefined)}>
          <option value="">Pick a slot</option>
          {free.map((s) => (
            <option key={s.id} value={s.id}>{time(s.starts_at)} · {s.doctor}</option>
          ))}
        </select>
        <input required placeholder="Patient name" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
        <input required placeholder="10-digit mobile" pattern="[6-9][0-9]{9}" value={phone} onChange={(e) => setPhone(e.target.value)} />
        <input placeholder="Reason (staff only)" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
        <button type="submit">Book slot</button>
      </div>
      {error && <div className="error">{error}</div>}
    </form>
  );
}
