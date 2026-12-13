// Everything a signatory or witness does, from the link in their email. No
// Compare Legal account: the link's token is the authorisation. Deploy with
// --no-verify-jwt.
//
// Body: { token, action, ... }
//   action 'session'      → the envelope, their boxes and links to the PDFs
//   action 'send_code'    → text a six-digit code to the mobile the firm entered
//   action 'verify_code'  → { code }
//   action 'sign'         → { values: {fieldId: value}, witness_address?, attestation? }
//   action 'decline'      → { reason }
import { audit, BUCKET, clientMeta, corsHeaders, json, serviceClient, type Svc } from "../_shared/esign/http.ts";
import { hashToken } from "../_shared/esign/crypto.ts";
import { canSignNow, recipientsToNotify, type RoutingRecipient } from "../_shared/esign/routing.ts";
import { CODE_TTL_MS, MAX_ATTEMPTS, codeMatches, hashCode, maskMobile, newCode, sendAllowed } from "../_shared/esign/otp.ts";
import { sendSms } from "../_shared/esign/sms.ts";
import { esignSecret } from "../_shared/esign/seal-identity.ts";
import { firmSender, issueToken, sendEmail, sendInvite, sendReadyToDate, shell, esc } from "../_shared/esign/mail.ts";
import { finalise, progressPath, renderProgress } from "../_shared/esign/finalise.ts";

const REC_COLS = "id, envelope_id, name, email, mobile, role, status, sign_order, witness_for_recipient_id, otp_hash, otp_expires_at, otp_attempts, otp_sends, otp_window_start, otp_verified_at, access_token_enc";

// deno-lint-ignore no-explicit-any
type Rec = any;

async function routingFor(svc: Svc, envelopeId: string): Promise<Rec[]> {
  const { data } = await svc.from("esign_recipients").select(REC_COLS).eq("envelope_id", envelopeId);
  return data ?? [];
}
const toRouting = (r: Rec): RoutingRecipient => ({ id: r.id, role: r.role, signOrder: r.sign_order, status: r.status, witnessForRecipientId: r.witness_for_recipient_id });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const body = await req.json().catch(() => ({}));
    const token = typeof body?.token === "string" ? body.token : "";
    if (!/^[\w-]{20,100}$/.test(token)) return json({ error: "This signing link isn't valid." }, 400);
    const svc = serviceClient();
    const { data: me } = await svc.from("esign_recipients").select(REC_COLS).eq("access_token_hash", hashToken(token)).maybeSingle();
    if (!me) return json({ error: "This signing link isn't valid. If you've had a newer email about this document, use the link in that one." }, 404);
    const { data: env } = await svc.from("esign_envelopes")
      .select("id, firm_id, kind, title, message, matter_ref, status, signing_order, require_code, witness_exempt").eq("id", me.envelope_id).single();
    const { ip, ua } = clientMeta(req);
    const needsCode = env.kind === "hmlr_deed" || env.require_code;
    const all = await routingFor(svc, env.id);
    const open = env.status === "sent" || env.status === "partially_signed";
    const myTurn = open && canSignNow(toRouting(me), all.map(toRouting), env.signing_order);
    const codeFresh = !!me.otp_verified_at && Date.parse(me.otp_verified_at) > Date.now() - 30 * 60_000;

    switch (body.action) {
      case "session": {
        const { data: firm } = await svc.from("firms").select("name, logo_url, reg_no, nation, phone").eq("id", env.firm_id).single();
        if (me.status === "sent") {
          await svc.from("esign_recipients").update({ status: "viewed", viewed_at: new Date().toISOString() }).eq("id", me.id);
          await audit(svc, env.id, "viewed", { recipientId: me.id, actorEmail: me.email, ip, ua });
          me.status = "viewed";
        }
        const principal = me.witness_for_recipient_id ? all.find((r) => r.id === me.witness_for_recipient_id) : null;
        const witness = all.find((r) => r.witness_for_recipient_id === me.id);
        const showDocs = (myTurn || me.status === "signed") && env.status !== "voided" && env.status !== "completed";
        const { data: docRows } = await svc.from("esign_documents").select("id, position, title, source_pdf_path, page_count").eq("envelope_id", env.id).order("position");
        const documents = [];
        for (const d of docRows ?? []) {
          let url: string | null = null;
          if (showDocs) {
            for (const p of [progressPath(env.firm_id, env.id, d.id), d.source_pdf_path]) {
              const { data } = await svc.storage.from(BUCKET).createSignedUrl(p, 3600);
              if (data?.signedUrl) { url = data.signedUrl; break; }
            }
          }
          documents.push({ id: d.id, title: d.title, page_count: d.page_count, url });
        }
        const { data: fields } = await svc.from("esign_fields").select("id, document_id, type, page, x, y, w, h, required, label")
          .eq("recipient_id", me.id).order("page");
        return json({
          envelope: { title: env.title, message: env.message, kind: env.kind, status: env.status, matter_ref: env.matter_ref },
          firm: { name: firm?.name, logo_url: firm?.logo_url, reg_no: firm?.reg_no, nation: firm?.nation, phone: firm?.phone },
          me: { name: me.name, role: me.role, status: me.status, mobile_masked: maskMobile(me.mobile) },
          witness_for: principal?.name ?? null, witness_name: witness?.name ?? null,
          can_sign: myTurn && me.status !== "signed", needs_code: needsCode, code_verified: codeFresh,
          documents, fields: showDocs ? fields ?? [] : [],
        });
      }

      case "send_code": {
        if (!needsCode) return json({ error: "No code is needed for this document." }, 400);
        if (!myTurn || me.status === "signed") return json({ error: "It isn't your turn to sign yet." }, 409);
        if (!me.mobile) return json({ error: "Your solicitor hasn't given us a mobile number for you. Please contact them." }, 409);
        const now = Date.now();
        const allow = sendAllowed(me.otp_sends, me.otp_window_start, now);
        if (!allow.ok) return json({ error: "We've sent several codes already. Please wait an hour, or contact your solicitor." }, 429);
        const code = newCode();
        await svc.from("esign_recipients").update({
          otp_hash: hashCode(code, me.id, esignSecret()), otp_expires_at: new Date(now + CODE_TTL_MS).toISOString(),
          otp_attempts: 0, otp_sends: allow.sends, otp_window_start: allow.windowStart,
        }).eq("id", me.id);
        const { firmName } = await firmSender(svc, env.firm_id);
        try {
          await sendSms(me.mobile, `${code} is your Compare Legal code to sign "${env.title.slice(0, 60)}" for ${firmName.slice(0, 40)}. It expires in 10 minutes. Don't share it.`);
        } catch (e) {
          console.error("esign: sms failed", e);
          return json({ error: "We couldn't send the text. Please try again in a minute." }, 502);
        }
        await audit(svc, env.id, "code_sent", { recipientId: me.id, actorEmail: me.email, ip, ua, data: { to: `***${me.mobile.slice(-4)}` } });
        return json({ sent: true, mobile_masked: maskMobile(me.mobile) });
      }

      case "verify_code": {
        if (!needsCode) return json({ verified: true });
        const code = String(body.code ?? "").replace(/\s/g, "");
        if (!me.otp_hash || !me.otp_expires_at || Date.parse(me.otp_expires_at) < Date.now()) return json({ error: "That code has expired. Send a new one." }, 400);
        if (me.otp_attempts >= MAX_ATTEMPTS) return json({ error: "Too many wrong codes. Send a new one." }, 429);
        if (!codeMatches(code, me.id, esignSecret(), me.otp_hash)) {
          await svc.from("esign_recipients").update({ otp_attempts: me.otp_attempts + 1 }).eq("id", me.id);
          await audit(svc, env.id, "code_failed", { recipientId: me.id, actorEmail: me.email, ip, ua });
          return json({ error: "That code isn't right. Check the text and try again." }, 400);
        }
        await svc.from("esign_recipients").update({ otp_verified_at: new Date().toISOString(), otp_hash: null, otp_expires_at: null }).eq("id", me.id);
        await audit(svc, env.id, "code_verified", { recipientId: me.id, actorEmail: me.email, ip, ua });
        return json({ verified: true });
      }

      case "sign": {
        if (!myTurn) return json({ error: env.status === "voided" ? "Your solicitor has cancelled this document." : "It isn't your turn to sign yet." }, 409);
        const values = body.values && typeof body.values === "object" ? body.values : {};
        const { data: result, error } = await svc.rpc("esign_submit_signature", {
          p_recipient_id: me.id, p_field_values: values,
          p_witness_address: typeof body.witness_address === "string" ? body.witness_address : null,
          p_attestation: typeof body.attestation === "string" ? body.attestation : null,
          p_ip: ip, p_ua: ua,
        });
        if (error) {
          const msg = String(error.message || "Could not record your signature.").replace(/^.*?:\s*/, "");
          return json({ error: msg.charAt(0).toUpperCase() + msg.slice(1) + "." }, /already|turn|earlier|not open/.test(msg) ? 409 : 400);
        }
        const status = result?.status as string;
        const sender = await firmSender(svc, env.firm_id);
        if (status === "partially_signed") {
          const fresh = await routingFor(svc, env.id);
          for (const n of recipientsToNotify(fresh.map(toRouting), env.signing_order)) {
            const r = fresh.find((x) => x.id === n.id);
            const tk = await issueToken(svc, r, false);
            await svc.from("esign_recipients").update({ status: "sent", last_sent_at: new Date().toISOString() }).eq("id", r.id);
            await audit(svc, env.id, "invited", { recipientId: r.id, actorEmail: r.email });
            try { await sendInvite("turn", env, sender, r, tk); } catch (e) { console.error("esign: turn email failed", e); }
          }
          await renderProgress(svc, env.id, env.firm_id);
        } else if (status === "awaiting_date") {
          await renderProgress(svc, env.id, env.firm_id);
          if (sender.firmEmail) { try { await sendReadyToDate(env, sender.firmEmail); } catch (e) { console.error("esign: ready email failed", e); } }
        } else if (status === "completed") {
          await finalise(svc, env.id);
        }
        return json({ signed: true, status });
      }

      case "decline": {
        if (!open || me.status === "signed" || me.role === "cc") return json({ error: "This can't be declined now." }, 409);
        const reason = String(body.reason ?? "").trim().slice(0, 500);
        await svc.from("esign_recipients").update({ status: "declined", decline_reason: reason || null }).eq("id", me.id);
        await svc.from("esign_envelopes").update({ status: "declined", updated_at: new Date().toISOString() }).eq("id", env.id);
        await audit(svc, env.id, "declined", { recipientId: me.id, actorEmail: me.email, ip, ua, data: { reason } });
        const sender = await firmSender(svc, env.firm_id);
        if (sender.firmEmail) {
          try {
            await sendEmail({
              to: sender.firmEmail, subject: `Declined: ${env.title}`,
              html: shell(`${esc(me.name)} declined to sign`, `<p>${esc(me.name)} declined to sign <b>${esc(env.title)}</b>.</p>${reason ? `<p>Their reason: ${esc(reason)}</p>` : ""}<p>The envelope is closed. Fix the issue and send a new one from your portal.</p>`),
              text: `${me.name} declined to sign ${env.title}.${reason ? ` Reason: ${reason}` : ""}`,
            });
          } catch (e) { console.error("esign: decline email failed", e); }
        }
        return json({ declined: true });
      }
    }
    return json({ error: "Unknown action" }, 400);
  } catch (err) {
    console.error("esign-signer", err);
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
});
