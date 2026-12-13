// Text messages through Twilio's REST API.
// Secrets: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and either
// TWILIO_MESSAGING_SERVICE_SID or TWILIO_FROM (a number, or an alphanumeric
// sender such as "CompareLgl", up to 11 characters, which works for UK numbers).

export function smsConfigured(): boolean {
  return Boolean(Deno.env.get("TWILIO_ACCOUNT_SID") && Deno.env.get("TWILIO_AUTH_TOKEN") &&
    (Deno.env.get("TWILIO_MESSAGING_SERVICE_SID") || Deno.env.get("TWILIO_FROM")));
}

export async function sendSms(to: string, body: string, fetchImpl: typeof fetch = fetch): Promise<{ sid: string }> {
  const sid = Deno.env.get("TWILIO_ACCOUNT_SID");
  const token = Deno.env.get("TWILIO_AUTH_TOKEN");
  const service = Deno.env.get("TWILIO_MESSAGING_SERVICE_SID");
  const from = Deno.env.get("TWILIO_FROM");
  if (!sid || !token || (!service && !from)) throw new Error("Text messages are not set up.");
  const form = new URLSearchParams({ To: to, Body: body });
  if (service) form.set("MessagingServiceSid", service); else form.set("From", from!);
  const res = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
    method: "POST",
    headers: { Authorization: "Basic " + btoa(`${sid}:${token}`), "Content-Type": "application/x-www-form-urlencoded" },
    body: form,
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Twilio error ${res.status}: ${out?.message ?? "unknown"}`);
  return { sid: out.sid };
}
