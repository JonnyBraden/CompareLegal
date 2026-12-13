// Text messages through Twilio's REST API.
// Secrets: TWILIO_ACCOUNT_SID (AC...), then either an API key
// (TWILIO_API_KEY_SID, SK..., and TWILIO_API_KEY_SECRET) or the account's
// TWILIO_AUTH_TOKEN, and either TWILIO_MESSAGING_SERVICE_SID or TWILIO_FROM (a
// number, or an alphanumeric sender such as "CompareLgl", up to 11 characters,
// which works for UK numbers).

function creds(): { account: string; user: string; pass: string } | null {
  const account = Deno.env.get("TWILIO_ACCOUNT_SID");
  const keySid = Deno.env.get("TWILIO_API_KEY_SID");
  const keySecret = Deno.env.get("TWILIO_API_KEY_SECRET");
  const token = Deno.env.get("TWILIO_AUTH_TOKEN");
  if (!account) return null;
  if (keySid && keySecret) return { account, user: keySid, pass: keySecret };
  if (token) return { account, user: account, pass: token };
  return null;
}

export function smsConfigured(): boolean {
  return Boolean(creds() && (Deno.env.get("TWILIO_MESSAGING_SERVICE_SID") || Deno.env.get("TWILIO_FROM")));
}

export async function sendSms(to: string, body: string, fetchImpl: typeof fetch = fetch): Promise<{ sid: string }> {
  const c = creds();
  const service = Deno.env.get("TWILIO_MESSAGING_SERVICE_SID");
  const from = Deno.env.get("TWILIO_FROM");
  if (!c || (!service && !from)) throw new Error("Text messages are not set up.");
  const form = new URLSearchParams({ To: to, Body: body });
  if (service) form.set("MessagingServiceSid", service); else form.set("From", from!);
  const res = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(c.account)}/Messages.json`, {
    method: "POST",
    headers: { Authorization: "Basic " + btoa(`${c.user}:${c.pass}`), "Content-Type": "application/x-www-form-urlencoded" },
    body: form,
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Twilio error ${res.status}: ${out?.message ?? "unknown"}`);
  return { sid: out.sid };
}
