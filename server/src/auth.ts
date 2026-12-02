import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";

export const isDev = process.env.NODE_ENV !== "production";

const cookieName = "clinic_staff";
const staffPin = process.env.STAFF_PIN ?? "1234";
const secret = process.env.SESSION_SECRET ?? crypto.createHash("sha256").update(`clinic-session:${staffPin}`).digest("hex");
const sessionTtlMs = 12 * 60 * 60 * 1000;

function sign(payload: string) {
  return crypto.createHmac("sha256", secret).update(payload).digest("base64url");
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

export function createStaffCookieValue() {
  const exp = String(Date.now() + sessionTtlMs);
  return `${exp}.${sign(exp)}`;
}

export function isStaffAuthenticated(req: Request): boolean {
  const token = parseCookies(req.headers.cookie)[cookieName];
  if (!token) return false;
  const dot = token.indexOf(".");
  if (dot === -1) return false;
  const exp = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!/^\d+$/.test(exp) || Number(exp) <= Date.now()) return false;

  const expected = sign(exp);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function verifyStaffPin(pin: unknown): boolean {
  if (typeof pin !== "string") return false;
  const a = Buffer.from(pin.trim());
  const b = Buffer.from(staffPin);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function setStaffCookie(res: Response) {
  res.cookie(cookieName, createStaffCookieValue(), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.COOKIE_SECURE === "true",
    path: "/",
    maxAge: sessionTtlMs,
  });
}

export function clearStaffCookie(res: Response) {
  res.clearCookie(cookieName, { path: "/" });
}

export function requireStaff(req: Request, res: Response, next: NextFunction) {
  if (!isStaffAuthenticated(req)) {
    res.status(401).json({ error: "Staff login required" });
    return;
  }
  next();
}
