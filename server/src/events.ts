import pg from "pg";
import type { Response } from "express";
import { connectionString } from "./db.js";

const subscribers = new Map<string, Set<Response>>();

let listenerClient: pg.Client | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempt = 0;
let pingStarted = false;

function broadcastAll() {
  for (const set of subscribers.values()) {
    for (const res of set) res.write("data: changed\n\n");
  }
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  const delayMs = Math.min(1000 * 2 ** reconnectAttempt, 15_000);
  reconnectAttempt++;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectListener(true);
  }, delayMs);
}

async function connectListener(isReconnect: boolean) {
  const client = new pg.Client({ connectionString });
  listenerClient = client;

  const onDrop = (reason: string) => {
    if (listenerClient !== client) return;
    listenerClient = null;
    console.error(`Postgres LISTEN disconnected (${reason}); reconnecting...`);
    client.removeAllListeners();
    client.end().catch(() => {});
    scheduleReconnect();
  };

  client.on("error", (err) => onDrop(err.message));
  client.on("end", () => onDrop("connection ended"));
  client.on("notification", (msg) => {
    for (const res of subscribers.get(msg.payload ?? "") ?? []) res.write("data: changed\n\n");
  });

  try {
    await client.connect();
    await client.query("listen clinic");
    reconnectAttempt = 0;
    if (isReconnect) {
      console.log("Postgres LISTEN reconnected");
      broadcastAll();
    }
  } catch (err) {
    onDrop(err instanceof Error ? err.message : String(err));
  }
}

export async function startListening() {
  if (!pingStarted) {
    pingStarted = true;
    setInterval(() => {
      for (const set of subscribers.values()) for (const res of set) res.write(": ping\n\n");
    }, 25_000);
  }
  await connectListener(false);
}

export function subscribe(clinicId: string, res: Response) {
  res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  res.flushHeaders();

  let set = subscribers.get(clinicId);
  if (!set) subscribers.set(clinicId, (set = new Set()));
  set.add(res);

  res.on("close", () => {
    set.delete(res);
    if (set.size === 0) subscribers.delete(clinicId);
  });
}
