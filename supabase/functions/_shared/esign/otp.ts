import { Buffer } from "node:buffer";
// One-time codes texted to signatories and witnesses (HM Land Registry
// practice guide 82, steps 3 and 5: at least six digits, sent by text to the
// mobile number the conveyancer entered).
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";

export const CODE_TTL_MS = 10 * 60_000;
export const MAX_ATTEMPTS = 5;
export const MAX_SENDS_PER_HOUR = 5;

/** UK-friendly: 07700 900123 / +44 7700 900123 / 0044... → +447700900123. Null if not a mobile number we can text. */
export function normaliseMobile(raw: unknown): string | null {
  let s = String(raw ?? "").replace(/[\s().-]/g, "");
  if (!s) return null;
  if (s.startsWith("00")) s = "+" + s.slice(2);
  if (/^07\d{9}$/.test(s)) s = "+44" + s.slice(1);
  if (/^\+440?7\d{9}$/.test(s)) s = "+44" + s.slice(s.indexOf("7", 3));
  if (!/^\+[1-9]\d{7,14}$/.test(s)) return null;
  // A UK number must be a mobile (07...), since landlines can't receive texts.
  if (s.startsWith("+44") && !/^\+447\d{9}$/.test(s)) return null;
  return s;
}

/** +447700900123 → +44 •••• ••0123 */
export function maskMobile(m: string | null | undefined): string | null {
  if (!m) return null;
  return `${m.slice(0, 3)} •••• ••${m.slice(-4)}`;
}

export function newCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export function hashCode(code: string, recipientId: string, secret: string): string {
  return createHmac("sha256", `${secret}|esign-otp`).update(`${recipientId}:${code}`).digest("hex");
}

export function codeMatches(code: string, recipientId: string, secret: string, stored: string | null): boolean {
  if (!stored || !/^\d{6}$/.test(code)) return false;
  const a = Buffer.from(hashCode(code, recipientId, secret), "hex");
  const b = Buffer.from(stored, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Whether another code may be sent now, given the recipient's send window. */
export function sendAllowed(sends: number, windowStart: string | null, now: number): { ok: boolean; sends: number; windowStart: string } {
  const start = windowStart ? Date.parse(windowStart) : 0;
  if (!start || now - start > 3600_000) return { ok: true, sends: 1, windowStart: new Date(now).toISOString() };
  if (sends >= MAX_SENDS_PER_HOUR) return { ok: false, sends, windowStart: new Date(start).toISOString() };
  return { ok: true, sends: sends + 1, windowStart: new Date(start).toISOString() };
}
