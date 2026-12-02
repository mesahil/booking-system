const zone = "Asia/Kolkata";

export function todayIST() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(new Date());
}

export function addDays(date: string, days: number) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function formatDay(date: string) {
  return new Date(`${date}T12:00:00+05:30`).toLocaleDateString("en-IN", { timeZone: zone, weekday: "short", day: "numeric", month: "short" });
}

export function formatTime(d: Date) {
  return d.toLocaleTimeString("en-IN", { timeZone: zone, hour: "numeric", minute: "2-digit" });
}

export function formatSlot(d: Date) {
  const day = d.toLocaleDateString("en-IN", { timeZone: zone, weekday: "short", day: "numeric", month: "short" });
  return `${day}, ${formatTime(d)}`;
}
