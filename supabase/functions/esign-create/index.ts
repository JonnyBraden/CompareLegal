// Create and send a signing envelope. Called by a signed-in firm with
// e-signing switched on. Deploy with JWT verification on (the default).
//
// Body: {
//   kind: 'standard' | 'hmlr_deed', title, matter_ref?, message?,
//   signing_order?: 'any' | 'sequential', require_code?: boolean,
//   witness_exempt?: 'company_two_signatories' | 'unregistered_assent',   // deeds only
//   represented_confirmed?: boolean,                                       // deeds: every party has a conveyancer
//   documents: [{ title, path }],          // PDFs the firm uploaded to esign/<uid>/uploads/
//   recipients: [{ key, name, email, mobile?, role: 'signer'|'witness'|'cc', witness_for?: key,
//                  fields: [{ document?, type, page, x, y, w, h, required?, label? }] }],
//   deed_date_field?: { document?, page, x, y, w, h }                     // deeds: where the conveyancer's date goes
// }
import { PDFDocument } from "npm:pdf-lib@1.17.1";
import { audit, BUCKET, clientMeta, corsHeaders, json, requireEsignFirm, serviceClient } from "../_shared/esign/http.ts";
import { normaliseMobile } from "../_shared/esign/otp.ts";
import { smsConfigured } from "../_shared/esign/sms.ts";
import { recipientsToNotify, type RoutingRecipient } from "../_shared/esign/routing.ts";
import { sha256Hex } from "../_shared/esign/seal.ts";
import { firmSender, issueToken, sendInvite } from "../_shared/esign/mail.ts";
import { validateEnvelope, type PageBox } from "../_shared/esign/validate.ts";
import { esignSecret } from "../_shared/esign/seal-identity.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  // Set once the draft envelope exists; cleared once it's sent. A failure in
  // between deletes the draft so the firm isn't left with a stuck envelope.
  let draftId: string | null = null;
  const svc = serviceClient();
  try {
    const gate = await requireEsignFirm(req, svc);
    if (!gate.ok) return json({ error: gate.error }, gate.status);
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") return json({ error: "Bad request" }, 400);

    // Read each PDF's pages first, so boxes can be checked against them.
    const inDocs = Array.isArray(body.documents) ? body.documents : [];
    if (inDocs.length === 0) return json({ error: "Add the PDF to be signed." }, 400);
    if (inDocs.length > 10) return json({ error: "An envelope can hold up to 10 documents." }, 400);
    const pages: PageBox[][] = [];
    const hashes: string[] = [];
    for (const d of inDocs) {
      const path = typeof d?.path === "string" ? d.path : "";
      const segs = path.split("/");
      if (segs.length !== 3 || segs[0] !== gate.uid || segs[1] !== "uploads" || !/^[\w.-]+\.pdf$/i.test(segs[2])) {
        return json({ error: "That file can't be sent from here. Upload it again." }, 403);
      }
      const { data: file } = await svc.storage.from(BUCKET).download(path);
      if (!file) return json({ error: "A document couldn't be found. Upload it again." }, 404);
      const bytes = new Uint8Array(await file.arrayBuffer());
      try {
        const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
        pages.push(pdf.getPages().map((p) => { const b = p.getMediaBox(); return { x0: b.x, y0: b.y, x1: b.x + b.width, y1: b.y + b.height }; }));
      } catch {
        return json({ error: "A PDF couldn't be read. If it has a password, remove it and upload it again." }, 400);
      }
      hashes.push(sha256Hex(bytes));
    }

    const v = validateEnvelope(body, pages, normaliseMobile);
    if (!v.ok) return json({ error: v.error }, 400);
    const e = v.envelope;
    if (e.needsCodes && !smsConfigured()) {
      return json({ error: "Text message codes aren't set up yet, so this can't be sent. Contact Compare Legal." }, 503);
    }
    try { esignSecret(); } catch (err) {
      console.error("esign-create: setup incomplete", err);
      return json({ error: "E-signing isn't fully set up yet, so this can't be sent. Contact Compare Legal." }, 503);
    }
    const { ip, ua } = clientMeta(req);

    const { data: env, error: envErr } = await svc.from("esign_envelopes").insert({
      firm_id: gate.firm.id, created_by: gate.uid, kind: e.kind, title: e.title, matter_ref: e.matterRef,
      message: e.message, require_code: e.requireCode, witness_exempt: e.witnessExempt,
      signing_order: e.signingOrder, status: "draft",
    }).select("id").single();
    if (envErr || !env) return json({ error: "Could not create the envelope.", detail: envErr?.message }, 500);
    const envelopeId: string = env.id;
    draftId = envelopeId;
    const fail = async (msg: string, detail?: string) => {
      await svc.from("esign_envelopes").delete().eq("id", envelopeId);
      return json({ error: msg, detail }, 500);
    };

    const { data: docRows, error: docErr } = await svc.from("esign_documents").insert(e.documents.map((d, i) => ({
      envelope_id: envelopeId, position: i + 1, title: d.title, source_pdf_path: inDocs[i].path,
      page_count: pages[i].length, source_sha256: hashes[i],
    }))).select("id, position");
    if (docErr || !docRows) return await fail("Could not save the documents.", docErr?.message);
    const docId = (i: number) => docRows.find((r: { position: number }) => r.position === i + 1).id as string;

    const idByKey = new Map<string, string>();
    for (const r of e.recipients) {
      const { data: rec, error } = await svc.from("esign_recipients").insert({
        envelope_id: envelopeId, name: r.name, email: r.email, mobile: r.mobile, role: r.role, sign_order: r.signOrder, status: "pending",
      }).select("id").single();
      if (error || !rec) return await fail("Could not save a recipient.", error?.message);
      idByKey.set(r.key, rec.id);
    }
    for (const r of e.recipients) {
      if (!r.witnessFor) continue;
      const { error } = await svc.from("esign_recipients").update({ witness_for_recipient_id: idByKey.get(r.witnessFor) }).eq("id", idByKey.get(r.key));
      if (error) return await fail("Could not link a witness.", error.message);
    }

    const fieldRows: Record<string, unknown>[] = e.recipients.flatMap((r) => r.fields.map((f) => ({
      envelope_id: envelopeId, document_id: docId(f.document), recipient_id: idByKey.get(r.key),
      type: f.type, page: f.page, x: f.x, y: f.y, w: f.w, h: f.h, required: f.required, label: f.label,
    })));
    if (e.deedDate) {
      const f = e.deedDate;
      fieldRows.push({ envelope_id: envelopeId, document_id: docId(f.document), recipient_id: null, type: "deed_date", page: f.page, x: f.x, y: f.y, w: f.w, h: f.h, required: true, label: "Date" });
    }
    const { error: fErr } = await svc.from("esign_fields").insert(fieldRows);
    if (fErr) return await fail("Could not save the signing boxes.", fErr.message);

    await audit(svc, envelopeId, "created", {
      actorEmail: gate.email, ip, ua,
      data: {
        kind: e.kind, title: e.title, documents: e.documents.map((d, i) => ({ title: d.title, sha256: hashes[i] })),
        recipients: e.recipients.map((r) => ({ name: r.name, email: r.email, role: r.role, mobile: r.mobile ? `***${r.mobile.slice(-4)}` : null })),
        ...(e.kind === "hmlr_deed" ? { all_parties_represented_confirmed: true, witness_exempt: e.witnessExempt } : {}),
      },
    });

    // Invite whoever can sign now. Witnesses wait for their signatory.
    const routing: RoutingRecipient[] = e.recipients.map((r) => ({
      id: idByKey.get(r.key)!, role: r.role, signOrder: r.signOrder, status: "pending",
      witnessForRecipientId: r.witnessFor ? idByKey.get(r.witnessFor)! : null,
    }));
    const sender = await firmSender(svc, gate.firm.id);
    const mailEnv = { id: envelopeId, title: e.title, message: e.message, kind: e.kind, matter_ref: e.matterRef };
    const emailFailures: string[] = [];
    for (const n of recipientsToNotify(routing, e.signingOrder)) {
      const r = e.recipients.find((x) => idByKey.get(x.key) === n.id)!;
      const token = await issueToken(svc, { id: n.id }, false);
      await svc.from("esign_recipients").update({ status: "sent", last_sent_at: new Date().toISOString() }).eq("id", n.id);
      await audit(svc, envelopeId, "invited", { recipientId: n.id, actorEmail: r.email });
      draftId = null; // someone may now have a link: keep the envelope from here on
      try { await sendInvite("invite", mailEnv, sender, r, token); } catch (err) { console.error("esign: invite email failed", err); emailFailures.push(r.email); }
    }
    draftId = null;
    await svc.from("esign_envelopes").update({ status: "sent", sent_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", envelopeId);
    await audit(svc, envelopeId, "sent", { actorEmail: gate.email, ip, ua });
    return json({ envelope_id: envelopeId, status: "sent", email_failures: emailFailures });
  } catch (err) {
    console.error("esign-create", err);
    if (draftId) await svc.from("esign_envelopes").delete().eq("id", draftId).eq("status", "draft");
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
});
