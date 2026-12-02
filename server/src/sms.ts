import type pg from "pg";
import { pool, tx } from "./db.js";

const baseUrl = process.env.BASE_URL ?? "http://localhost:3000";
const maxAttempts = 5;

let flushing = false;
let flushAgain = false;

export function linkFor(token: string) {
  return `${baseUrl}/a/${token}`;
}

export async function queueSms(db: pg.PoolClient, appointmentId: number, phone: string, body: string) {
  await db.query("insert into messages (appointment_id, phone, body, status) values ($1, $2, $3, 'pending')", [
    appointmentId,
    phone,
    body,
  ]);
}

async function deliverSms(phone: string, body: string) {
  const webhook = process.env.SMS_WEBHOOK_URL;
  if (!webhook) return;
  const res = await fetch(webhook, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ phone, body }),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`SMS provider returned ${res.status}`);
}

export async function flushPendingMessages() {
  if (flushing) {
    flushAgain = true;
    return;
  }
  flushing = true;
  try {
    do {
      flushAgain = false;
      for (let i = 0; i < 100; i++) {
        const processed = await tx(async (db) => {
          const { rows } = await db.query<{ id: number; phone: string; body: string; attempts: number }>(
            `select id, phone, body, attempts
             from messages
             where status = 'pending'
             order by id
             limit 1
             for update skip locked`,
          );
          if (rows.length === 0) return false;
          const msg = rows[0];
          try {
            await deliverSms(msg.phone, msg.body);
            await db.query(
              "update messages set status = 'sent', attempts = attempts + 1, last_error = null, sent_at = now() where id = $1",
              [msg.id],
            );
          } catch (err) {
            const nextAttempts = msg.attempts + 1;
            const nextStatus = nextAttempts >= maxAttempts ? "failed" : "pending";
            const errorMsg = err instanceof Error ? err.message : String(err);
            await db.query("update messages set status = $2, attempts = $3, last_error = $4 where id = $1", [
              msg.id,
              nextStatus,
              nextAttempts,
              errorMsg.slice(0, 500),
            ]);
          }
          return true;
        });
        if (!processed) break;
      }
    } while (flushAgain);
  } finally {
    flushing = false;
  }
}

export function triggerSmsFlush() {
  queueMicrotask(() => {
    flushPendingMessages().catch((err) => {
      console.error("SMS outbox flush error:", err instanceof Error ? err.message : err);
    });
  });
}

export async function getRecentMessages(limit = 50) {
  const { rows } = await pool.query<{
    id: number;
    phone: string;
    body: string;
    status: string;
    attempts: number;
    created_at: Date;
    sent_at: Date | null;
  }>("select id, phone, body, status, attempts, created_at, sent_at from messages order by id desc limit $1", [limit]);
  return rows;
}
