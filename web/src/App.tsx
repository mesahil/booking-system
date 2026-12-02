import { useCallback, useEffect, useState, type FormEvent } from "react";
import BookByPhone from "./BookByPhone";

export type Slot = { id: number; starts_at: string; capacity: number; booked: number; doctor: string };
type Appointment = {
  id: number;
  slot_id: number;
  status: "booked" | "confirmed" | "cancelled";
  source: "online" | "phone";
  reason: string | null;
  name: string;
  phone: string;
};
type Clinic = { id: number; name: string };

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());

export const time = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" });

function shiftDate(dateStr: string, days: number) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function parseDeskUrl() {
  const match = window.location.pathname.match(/^\/desk\/clinic\/(\d+)\/?$/);
  const clinicId = match ? Number(match[1]) : 1;
  const params = new URLSearchParams(window.location.search);
  const rawDate = params.get("date");
  const date = rawDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : today;
  return { clinicId: clinicId > 0 ? clinicId : 1, date };
}

function buildDeskUrl(clinicId: number, date: string) {
  const query = date === today ? "" : `?date=${date}`;
  return `/desk/clinic/${clinicId}${query}`;
}

export default function App() {
  const initial = parseDeskUrl();
  const [authChecked, setAuthChecked] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [devMode, setDevMode] = useState(false);
  const [pin, setPin] = useState("");
  const [loginError, setLoginError] = useState("");

  const [clinics, setClinics] = useState<Clinic[]>([]);
  const [clinicId, setClinicId] = useState(initial.clinicId);
  const [date, setDate] = useState(initial.date);
  const [slots, setSlots] = useState<Slot[]>([]);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [live, setLive] = useState(false);
  const [selectedSlot, setSelectedSlot] = useState<number>();
  const [loadError, setLoadError] = useState("");

  useEffect(() => {
    const onPopState = () => {
      const next = parseDeskUrl();
      setClinicId(next.clinicId);
      setDate(next.date);
      setSelectedSlot(undefined);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  function navigate(nextClinicId: number, nextDate: string) {
    const nextUrl = buildDeskUrl(nextClinicId, nextDate);
    if (window.location.pathname + window.location.search !== nextUrl) {
      window.history.pushState(null, "", nextUrl);
    }
    setClinicId(nextClinicId);
    setDate(nextDate);
    setSelectedSlot(undefined);
  }

  useEffect(() => {
    fetch("/api/auth/me")
      .then((r) => r.json())
      .then((data) => {
        setAuthenticated(Boolean(data.authenticated));
        setDevMode(Boolean(data.devMode));
        setAuthChecked(true);
      })
      .catch(() => setAuthChecked(true));

    fetch("/api/clinics")
      .then((r) => r.json())
      .then((data) => {
        if (Array.isArray(data)) setClinics(data);
      })
      .catch(() => {});
  }, []);

  const load = useCallback(async () => {
    if (!authenticated) return;
    setLoadError("");
    const res = await fetch(`/api/clinics/${clinicId}/day?date=${date}`);
    if (res.status === 401) {
      setAuthenticated(false);
      return;
    }
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      setLoadError(body.error ?? "Failed to load clinic schedule");
      setSlots([]);
      setAppointments([]);
      return;
    }
    const data = await res.json();
    setSlots(data.slots);
    setAppointments(data.appointments);
  }, [authenticated, clinicId, date]);

  useEffect(() => {
    if (!authenticated) return;
    load();
    const events = new EventSource(`/api/clinics/${clinicId}/events`);
    events.onopen = () => setLive(true);
    events.onerror = () => setLive(false);
    events.onmessage = () => load();
    return () => {
      events.close();
      setLive(false);
    };
  }, [authenticated, clinicId, load]);

  async function handleLogin(e: FormEvent) {
    e.preventDefault();
    setLoginError("");
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pin }),
    });
    if (res.ok) {
      setPin("");
      setAuthenticated(true);
    } else {
      const data = await res.json().catch(() => ({}));
      setLoginError(data.error ?? "Invalid passcode");
    }
  }

  async function handleLogout() {
    await fetch("/api/auth/logout", { method: "POST" });
    setAuthenticated(false);
    setSlots([]);
    setAppointments([]);
  }

  async function cancel(id: number) {
    if (!confirm("Cancel this appointment?")) return;
    const res = await fetch(`/api/appointments/${id}/cancel`, { method: "POST" });
    if (res.status === 401) setAuthenticated(false);
  }

  async function changeCapacity(slot: Slot, capacity: number) {
    const res = await fetch(`/api/slots/${slot.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ capacity }),
    });
    if (res.status === 401) setAuthenticated(false);
  }

  if (!authChecked) {
    return (
      <div className="login-wrap">
        <div className="card login-card">Loading…</div>
      </div>
    );
  }

  if (!authenticated) {
    return (
      <div className="login-wrap">
        <div className="card login-card">
          <div className="login-top">
            <a className="back-link" href="/">← All clinics</a>
            {devMode && <a className="back-link" href="/dev/messages">Sent SMS</a>}
          </div>
          <h1>Receptionist Login</h1>
          <p className="muted">Enter clinic staff passcode to view patient schedules and manage bookings.</p>
          <form onSubmit={handleLogin} className="login-form">
            <input
              type="password"
              inputMode="numeric"
              placeholder="Staff passcode (demo: 1234)"
              value={pin}
              onChange={(e) => setPin(e.target.value)}
              autoFocus
              required
            />
            <button type="submit">Unlock desk</button>
          </form>
          {loginError && <p className="error">{loginError}</p>}
        </div>
      </div>
    );
  }

  const active = appointments.filter((a) => a.status !== "cancelled");
  const now = Date.now();

  return (
    <div className="shell">
      <nav className="topbar">
        <div className="topbar-in">
          <div className="brand-group">
            <span className="brand">ClinicCare</span>
            <span className="subtitle">Reception Desk</span>
          </div>
          <div className="nav-links">
            <a href="/">All clinics</a>
            <a href={`/book/${clinicId}`}>Patient booking</a>
            {devMode && <a href="/dev/messages">Sent SMS</a>}
            <span className={live ? "live on" : "live"}>{live ? "● Live" : "○ Reconnecting…"}</span>
            <button type="button" className="btn-ghost" onClick={handleLogout}>Sign out</button>
          </div>
        </div>
      </nav>

      <div className="page">
        <header className="controls">
          <div className="control-group">
            <label className="field-label">
              Clinic
              <select value={clinicId} onChange={(e) => navigate(Number(e.target.value), date)}>
                {clinics.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </label>
          </div>

          <div className="control-group date-nav">
            <button type="button" className="btn-secondary" onClick={() => navigate(clinicId, shiftDate(date, -1))}>‹ Prev</button>
            <input type="date" value={date} onChange={(e) => e.target.value && navigate(clinicId, e.target.value)} />
            <button type="button" className="btn-secondary" onClick={() => navigate(clinicId, today)}>Today</button>
            <button type="button" className="btn-secondary" onClick={() => navigate(clinicId, shiftDate(date, 1))}>Next ›</button>
          </div>
        </header>

        <div className="stats">
          <div className="stat-card"><b>{active.length}</b><span>Booked</span></div>
          <div className="stat-card confirmed"><b>{active.filter((a) => a.status === "confirmed").length}</b><span>Confirmed</span></div>
          <div className="stat-card pending"><b>{active.filter((a) => a.status === "booked").length}</b><span>Not confirmed</span></div>
          <div className="stat-card cancelled"><b>{appointments.length - active.length}</b><span>Cancelled</span></div>
        </div>

        <BookByPhone
          slots={slots}
          selected={selectedSlot}
          onSelect={setSelectedSlot}
          onUnauthorized={() => setAuthenticated(false)}
        />

        {loadError && <p className="error card">{loadError}</p>}

        <div className="table-wrap">
          <table>
            <thead>
              <tr><th>Time</th><th>Doctor</th><th>Patients</th><th>Slot</th></tr>
            </thead>
            <tbody>
              {slots.map((slot) => {
                const past = new Date(slot.starts_at).getTime() < now;
                const full = slot.booked >= slot.capacity;
                return (
                  <tr key={slot.id} className={past ? "past" : ""}>
                    <td className="time-cell">{time(slot.starts_at)}</td>
                    <td className="doctor-cell">{slot.doctor}</td>
                    <td>
                      {appointments.filter((a) => a.slot_id === slot.id).map((a) => (
                        <div key={a.id} className={`appt ${a.status}`}>
                          <span className="patient-name">{a.name} · {a.phone}</span>
                          {a.reason && <span className="muted"> · {a.reason}</span>}
                          <span className="tag">{a.source}</span>
                          <span className={`tag ${a.status}`}>{a.status === "booked" ? "not confirmed" : a.status}</span>
                          {a.status !== "cancelled" && !past && <button className="link" onClick={() => cancel(a.id)}>Cancel</button>}
                        </div>
                      ))}
                      {appointments.every((a) => a.slot_id !== slot.id) && <span className="muted">—</span>}
                    </td>
                    <td className="slot">
                      <span className="cap">{slot.booked}/{slot.capacity}</span>
                      {!past && !full && <button onClick={() => setSelectedSlot(slot.id)}>Book</button>}
                      {!past && full && <button className="btn-secondary" onClick={() => changeCapacity(slot, slot.capacity + 1)}>Overbook +1</button>}
                      {!past && slot.capacity > 1 && slot.capacity > slot.booked && (
                        <button className="btn-secondary" onClick={() => changeCapacity(slot, slot.capacity - 1)}>−1</button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {slots.length === 0 && !loadError && <p className="empty muted">No slots scheduled on this day.</p>}
        </div>
      </div>
    </div>
  );
}
