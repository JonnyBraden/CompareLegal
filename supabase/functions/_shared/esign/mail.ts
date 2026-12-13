// Email for e-signing, through Resend, in Compare Legal's look. Every message
// goes out in the firm's name with replies to the firm.
// Secrets: RESEND_API_KEY, MAIL_FROM (shared with notify-enquiry), APP_URL
// (optional, default https://comparelegal.com).

import { decryptSecret, encryptSecret, mintToken } from "./crypto.ts";
import { esignSecret } from "./seal-identity.ts";
import type { Svc } from "./http.ts";

export const esc = (s: unknown) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

export const appUrl = () => (Deno.env.get("APP_URL") || "https://comparelegal.com").replace(/\/+$/, "");
export const signLink = (token: string) => `${appUrl()}/sign/#t=${token}`;

export type Sender = { firmName: string; replyTo: string | null };
export type MailEnvelope = { id: string; title: string; message?: string | null; kind: string; matter_ref?: string | null };

function bare(from: string): string {
  const m = from.match(/<([^>]+)>/);
  return (m ? m[1] : from).trim();
}

export async function sendEmail(args: {
  to: string; subject: string; html: string; text: string; fromName?: string; replyTo?: string | null;
  attachments?: { filename: string; content: string }[];
}, fetchImpl: typeof fetch = fetch): Promise<void> {
  const key = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("MAIL_FROM");
  if (!key || !from) throw new Error("Email is not set up (RESEND_API_KEY, MAIL_FROM).");
  const name = (args.fromName ?? "").replace(/[\r\n"<>\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  const payload: Record<string, unknown> = {
    from: name ? `"${name} via Compare Legal" <${bare(from)}>` : from,
    to: [args.to], subject: args.subject, html: args.html, text: args.text,
  };
  if (args.replyTo) payload.reply_to = args.replyTo;
  if (args.attachments?.length) payload.attachments = args.attachments;
  const res = await fetchImpl("https://api.resend.com/emails", {
    method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`Resend error ${res.status}: ${await res.text()}`);
}

/** Evergreen-and-gold email shell. */
export function shell(heading: string, bodyHtml: string, button?: { url: string; label: string }): string {
  const btn = button
    ? `<p style="margin:26px 0 6px"><a href="${esc(button.url)}" style="display:inline-block;background:#0E6B4F;color:#fff;text-decoration:none;padding:13px 22px;border-radius:999px;font-weight:700;font-size:15px">${esc(button.label)}</a></p>
       <p style="font-size:12px;color:#54665C;word-break:break-all;margin:10px 0 0">Or paste this link into your browser: ${esc(button.url)}</p>`
    : "";
  return `<!doctype html><html><body style="margin:0;background:#F3F6F1;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#0F2A20">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F3F6F1;padding:28px 14px"><tr><td align="center">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border:1px solid #D6DED4;border-radius:18px;overflow:hidden">
<tr><td style="background:#0E6B4F;padding:16px 26px"><span style="color:#fff;font-weight:800;font-size:16px">Compare <span style="color:#FFC94A">Legal</span></span><span style="color:#DDEFE6;font-size:12px;margin-left:8px">e-signing</span></td></tr>
<tr><td style="padding:26px 26px 8px"><h1 style="margin:0 0 14px;font-size:21px;line-height:1.3">${heading}</h1><div style="font-size:15px;line-height:1.6">${bodyHtml}</div>${btn}</td></tr>
<tr><td style="padding:18px 26px 24px;font-size:11px;color:#54665C;border-top:1px solid #E6ECE4">Sent by Compare Legal on behalf of the firm named above. If you weren't expecting this, reply to this email or ignore it.</td></tr>
</table></td></tr></table></body></html>`;
}

/**
 * The signer's link token. reuse=true repeats the link already in their inbox
 * (reminders); otherwise a new token is minted and the old one stops working.
 */
export async function issueToken(svc: Svc, rec: { id: string; access_token_enc?: string | null }, reuse: boolean): Promise<string> {
  const secret = `${esignSecret()}|esign-link`;
  if (reuse && rec.access_token_enc) {
    try { return await decryptSecret(rec.access_token_enc, secret); } catch { /* mint a new one */ }
  }
  const tk = mintToken();
  const { error } = await svc.from("esign_recipients")
    .update({ access_token_hash: tk.hash, access_token_enc: await encryptSecret(tk.token, secret) }).eq("id", rec.id);
  if (error) throw new Error(`Could not issue a signing link: ${error.message}`);
  return tk.token;
}

export type InviteKind = "invite" | "turn" | "reminder";

export async function sendInvite(kind: InviteKind, env: MailEnvelope, sender: Sender, to: { name: string; email: string; role: string }, token: string) {
  const asWitness = to.role === "witness" ? " as a witness" : "";
  const firm = esc(sender.firmName);
  const lead = {
    invite: `${firm} has sent you a document to sign${asWitness}.`,
    turn: `It's your turn to sign${asWitness}. ${firm} sent this to you.`,
    reminder: `A reminder from ${firm}: this document is still waiting for you to sign${asWitness}.`,
  }[kind];
  const subject = { invite: `Please sign: ${env.title}`, turn: `Your turn to sign: ${env.title}`, reminder: `Reminder: please sign ${env.title}` }[kind];
  const deed = env.kind === "hmlr_deed"
    ? (to.role === "witness"
      ? `<p><b>Before you start:</b> you must have been physically present when the person you are witnessing signed. Have your mobile phone with you: we'll text you a code.</p>`
      : `<p><b>Before you start:</b> your witness must be physically with you while you sign, and you'll need your mobile phone: we'll text you a code. Your witness can't be a party to the deed, and shouldn't be your spouse, partner or a relative.</p>`)
    : "";
  const note = kind === "invite" && env.message
    ? `<p style="white-space:pre-wrap;border-left:3px solid #FFC94A;padding-left:10px;color:#54665C">${esc(env.message)}</p>` : "";
  const ref = env.matter_ref ? `<p style="color:#54665C;font-size:13px">Your reference: ${esc(env.matter_ref)}</p>` : "";
  const url = signLink(token);
  await sendEmail({
    to: to.email, subject, fromName: sender.firmName, replyTo: sender.replyTo,
    html: shell(esc(env.title), `<p>Dear ${esc(to.name)},</p><p>${lead}</p>${deed}${note}${ref}`, { url, label: "Review and sign" }),
    text: `Dear ${to.name},\n\n${lead.replace(/&amp;/g, "&")}\n\n${env.title}\n\nReview and sign: ${url}\n`,
  });
}

export async function sendCancelled(env: MailEnvelope, sender: Sender, to: { name: string; email: string }) {
  await sendEmail({
    to: to.email, subject: `Cancelled: ${env.title}`, fromName: sender.firmName, replyTo: sender.replyTo,
    html: shell(`${esc(env.title)} has been cancelled`, `<p>Dear ${esc(to.name)},</p><p>${esc(sender.firmName)} has cancelled this signing request, so you don't need to do anything. Your link no longer works.</p>`),
    text: `Dear ${to.name},\n\n${sender.firmName} has cancelled this signing request (${env.title}). You don't need to do anything.\n`,
  });
}

/** To the firm: everyone has signed a deed, now date it. */
export async function sendReadyToDate(env: MailEnvelope, firmEmail: string) {
  const url = `${appUrl()}/#portal`;
  await sendEmail({
    to: firmEmail, subject: `Ready to date: ${env.title}`,
    html: shell(`${esc(env.title)} is ready to date`, `<p>Every signatory and witness has signed. A conveyancer at your firm now needs to date the deed in Compare Legal (practice guide 82, step 6). Don't print it or date a saved copy.</p>`, { url, label: "Date the deed" }),
    text: `Every signatory and witness has signed ${env.title}. Date the deed in your Compare Legal portal: ${url}\n`,
  });
}

/** To the firm: completed, with the sealed PDFs and audit report attached. */
export async function sendCompleted(env: MailEnvelope, firmEmail: string, attachments: { filename: string; content: string }[]) {
  const url = `${appUrl()}/#portal`;
  const deed = env.kind === "hmlr_deed"
    ? `<p>To register it, lodge a PDF of the deed certified as a true copy, with the conveyancer's certificate from practice guide 82 (appendix 2). Keep the audit report on file. Don't lodge it.</p>` : "";
  await sendEmail({
    to: firmEmail, subject: `Completed: ${env.title}`,
    html: shell(`${esc(env.title)} is complete`, `<p>${attachments.length ? "The sealed document and the audit report are attached." : "The files are too large to attach, so download them from your portal."} They are also saved in your Compare Legal portal.</p>${deed}<p style="color:#54665C;font-size:13px">Signers haven't been sent the finished copy. Send it to them when you're ready.</p>`, { url, label: "Open the portal" }),
    text: `${env.title} is complete. Download it from your Compare Legal portal: ${url}\n`,
    attachments,
  });
}

export function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export async function firmSender(svc: Svc, firmId: string): Promise<Sender & { firmEmail: string | null }> {
  const { data: firm } = await svc.from("firms").select("name, email, owner").eq("id", firmId).maybeSingle();
  const listed: string | null = /@/.test(firm?.email ?? "") ? String(firm.email).trim() : null;
  let account: string | null = null;
  if (firm?.owner) {
    try { account = (await svc.auth.admin.getUserById(firm.owner)).data?.user?.email ?? null; } catch { /* none */ }
  }
  // Clients reply to the firm's listed email; firm notices go to the account.
  return { firmName: firm?.name || "Your solicitor", replyTo: listed ?? account, firmEmail: account ?? listed };
}
