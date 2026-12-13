// The firm's side of e-signing, for the signed-in firm (JWT verification on).
//
// Body: { action, ... }
//   'status'   → whether e-signing is on and text codes are set up (works when off)
//   'list'     → the firm's envelopes, newest first
//   'detail'   → { envelope_id }: recipients, audit trail, and download links once complete
//   'remind'   → { envelope_id }: email everyone whose turn it is the same link again (once an hour)
//   'void'     → { envelope_id, reason? }: cancel and tell everyone already sent it
//   'date'     → { envelope_id, date_text, by_name, confirm: true }: a conveyancer dates a deed (PG82 step 6)
import { audit, BUCKET, clientMeta, corsHeaders, json, requireEsignFirm, serviceClient } from "../_shared/esign/http.ts";
import { smsConfigured } from "../_shared/esign/sms.ts";
import { maskMobile } from "../_shared/esign/otp.ts";
import { firmSender, issueToken, sendCancelled, sendInvite } from "../_shared/esign/mail.ts";
import { finalise } from "../_shared/esign/finalise.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const svc = serviceClient();
    const body = await req.json().catch(() => ({}));
    const gate = await requireEsignFirm(req, svc);
    if (body.action === "status") {
      return json({ enabled: gate.ok, sms_ready: smsConfigured(), reason: gate.ok ? null : gate.error });
    }
    if (!gate.ok) return json({ error: gate.error }, gate.status);
    const { ip, ua } = clientMeta(req);

    if (body.action === "list") {
      const { data } = await svc.from("esign_envelopes")
        .select("id, kind, title, matter_ref, status, created_at, sent_at, completed_at, esign_recipients(name, role, status)")
        .eq("firm_id", gate.firm.id).order("created_at", { ascending: false }).limit(200);
      return json({ envelopes: data ?? [] });
    }

    const id = String(body.envelope_id ?? "");
    if (!UUID.test(id)) return json({ error: "Bad request" }, 400);
    const { data: env } = await svc.from("esign_envelopes").select("*").eq("id", id).eq("firm_id", gate.firm.id).maybeSingle();
    if (!env) return json({ error: "Not found" }, 404);

    switch (body.action) {
      case "detail": {
        const { data: recips } = await svc.from("esign_recipients")
          .select("id, name, email, mobile, role, status, sign_order, witness_for_recipient_id, signed_at, viewed_at, otp_verified_at, witness_address, decline_reason")
          .eq("envelope_id", id).order("sign_order");
        const { data: events } = await svc.from("esign_audit_events").select("sequence, type, occurred_at, actor_email, ip_address, data, hash")
          .eq("envelope_id", id).order("sequence");
        const { data: docs } = await svc.from("esign_documents").select("id, title, sealed_pdf_path, source_pdf_path").eq("envelope_id", id).order("position");
        const files: { title: string; url: string }[] = [];
        const link = async (path: string, title: string, name: string) => {
          const { data } = await svc.storage.from(BUCKET).createSignedUrl(path, 600, { download: name });
          if (data?.signedUrl) files.push({ title, url: data.signedUrl });
        };
        for (const d of docs ?? []) {
          if (d.sealed_pdf_path) await link(d.sealed_pdf_path, `${d.title} (signed)`, `${d.title} (signed).pdf`);
          else await link(d.source_pdf_path, `${d.title} (as sent)`, `${d.title}.pdf`);
        }
        if (env.certificate_path) await link(env.certificate_path, "audit report", `${env.title} - audit report.pdf`);
        return json({
          envelope: env,
          // deno-lint-ignore no-explicit-any
          recipients: (recips ?? []).map((r: any) => ({ ...r, mobile: maskMobile(r.mobile) })),
          events: events ?? [], files,
        });
      }

      case "remind": {
        if (!["sent", "partially_signed"].includes(env.status)) return json({ error: "Nothing is waiting to be signed." }, 409);
        if (env.last_reminded_at && Date.parse(env.last_reminded_at) > Date.now() - 3600_000) return json({ error: "You sent a reminder in the last hour." }, 429);
        const { data: waiting } = await svc.from("esign_recipients").select("id, name, email, role, access_token_enc")
          .eq("envelope_id", id).in("status", ["sent", "viewed"]);
        const sender = await firmSender(svc, gate.firm.id);
        for (const r of waiting ?? []) {
          const tk = await issueToken(svc, r, true);
          try { await sendInvite("reminder", env, sender, r, tk); } catch (e) { console.error("esign: reminder failed", e); }
          await audit(svc, id, "reminded", { recipientId: r.id, actorEmail: gate.email, ip, ua });
        }
        await svc.from("esign_envelopes").update({ last_reminded_at: new Date().toISOString() }).eq("id", id);
        return json({ reminded: (waiting ?? []).length });
      }

      case "void": {
        if (["completed", "voided", "declined"].includes(env.status)) return json({ error: "This envelope is already closed." }, 409);
        const reason = String(body.reason ?? "").trim().slice(0, 300) || null;
        await svc.from("esign_envelopes").update({ status: "voided", voided_at: new Date().toISOString(), void_reason: reason, updated_at: new Date().toISOString() }).eq("id", id);
        await svc.from("esign_recipients").update({ access_token_hash: null, access_token_enc: null }).eq("envelope_id", id).neq("status", "signed");
        await audit(svc, id, "voided", { actorEmail: gate.email, ip, ua, data: { reason } });
        const { data: told } = await svc.from("esign_recipients").select("name, email, status").eq("envelope_id", id).neq("status", "pending");
        const sender = await firmSender(svc, gate.firm.id);
        for (const r of told ?? []) { try { await sendCancelled(env, sender, r); } catch (e) { console.error("esign: cancel email failed", e); } }
        return json({ voided: true });
      }

      case "date": {
        if (body.confirm !== true) return json({ error: "Confirm that you are a conveyancer dating this deed." }, 400);
        const dateText = String(body.date_text ?? "").trim().slice(0, 60);
        const byName = String(body.by_name ?? "").trim().slice(0, 120);
        if (!dateText || !byName) return json({ error: "Give the date and your name." }, 400);
        const { error } = await svc.rpc("esign_date_deed", {
          p_envelope_id: id, p_date_text: dateText, p_by_name: byName, p_actor_email: gate.email, p_ip: ip, p_ua: ua,
        });
        if (error) return json({ error: String(error.message).replace(/^.*?:\s*/, "") }, 409);
        await finalise(svc, id);
        return json({ status: "completed" });
      }
    }
    return json({ error: "Unknown action" }, 400);
  } catch (err) {
    console.error("esign-firm", err);
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
});
