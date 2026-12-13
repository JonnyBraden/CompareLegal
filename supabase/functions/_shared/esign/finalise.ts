// Completion: stamp every box onto each document, seal it, build the audit
// report, save both, and email them to the firm. Runs when the last person
// signs a standard envelope, or when a conveyancer dates a deed.

import { stampAndSeal, stampProgressPdf, buildCertificate, type StampField } from "./stamp.ts";
import { sha256Hex } from "./seal.ts";
import { getOrCreateSealIdentity } from "./seal-identity.ts";
import { firmSender, sendCompleted, toBase64 } from "./mail.ts";
import { maskMobile } from "./otp.ts";
import { audit, BUCKET, type Svc } from "./http.ts";

const MAX_ATTACH_BYTES = 20 * 1024 * 1024;

type FieldRow = { document_id: string; type: StampField["type"]; page: number; x: number; y: number; w: number; h: number; value: string | null };
const toStamp = (f: FieldRow): StampField => ({ type: f.type, page: f.page, x: Number(f.x), y: Number(f.y), w: Number(f.w), h: Number(f.h), value: f.value });
export const fileName = (title: string, suffix: string) =>
  `${title.replace(/[^\w .()-]+/g, "_").trim().slice(0, 80) || "Document"}${suffix}.pdf`;

async function download(svc: Svc, path: string): Promise<Uint8Array | null> {
  const { data } = await svc.storage.from(BUCKET).download(path);
  return data ? new Uint8Array(await data.arrayBuffer()) : null;
}
async function upload(svc: Svc, path: string, bytes: Uint8Array) {
  const { error } = await svc.storage.from(BUCKET).upload(path, new Blob([bytes as BlobPart], { type: "application/pdf" }), { contentType: "application/pdf", upsert: true });
  if (error) throw new Error(`Could not save ${path}: ${error.message}`);
}

/** After a signature: an unsealed copy showing signatures so far, for the next signer. Best effort. */
export async function renderProgress(svc: Svc, envelopeId: string, firmId: string) {
  const { data: docs } = await svc.from("esign_documents").select("id, source_pdf_path").eq("envelope_id", envelopeId);
  const { data: fields } = await svc.from("esign_fields").select("document_id, type, page, x, y, w, h, value").eq("envelope_id", envelopeId);
  for (const d of docs ?? []) {
    try {
      const filled = ((fields ?? []) as FieldRow[]).filter((f) => f.document_id === d.id && f.value);
      if (!filled.length) continue;
      const src = await download(svc, d.source_pdf_path);
      if (!src) continue;
      await upload(svc, progressPath(firmId, envelopeId, d.id), await stampProgressPdf(src, filled.map(toStamp)));
    } catch { /* preview only */ }
  }
}
export const progressPath = (firmId: string, envId: string, docId: string) => `${firmId}/${envId}/${docId}-progress.pdf`;

export async function finalise(svc: Svc, envelopeId: string): Promise<void> {
  const { data: env } = await svc.from("esign_envelopes")
    .select("id, firm_id, title, message, kind, matter_ref, completed_at, dated_text, dated_by_name, dated_at, status")
    .eq("id", envelopeId).single();
  if (env.status !== "completed") throw new Error("Envelope is not complete.");
  const sender = await firmSender(svc, env.firm_id);
  const identity = await getOrCreateSealIdentity(svc, env.firm_id, sender.firmName);

  const { data: docs } = await svc.from("esign_documents").select("id, position, title, source_pdf_path")
    .eq("envelope_id", envelopeId).order("position");
  const { data: fields } = await svc.from("esign_fields").select("document_id, type, page, x, y, w, h, value").eq("envelope_id", envelopeId);

  const sealed: { title: string; bytes: Uint8Array; sourceHash: string; sealedHash: string }[] = [];
  for (const d of docs ?? []) {
    const src = await download(svc, d.source_pdf_path);
    if (!src) throw new Error(`The PDF for "${d.title}" is missing.`);
    const mine = ((fields ?? []) as FieldRow[]).filter((f) => f.document_id === d.id).map(toStamp);
    const { sealed: bytes, sourceHash } = await stampAndSeal(src, mine, identity, {
      name: sender.firmName, reason: env.kind === "hmlr_deed" ? `Deed signed and dated: ${d.title}` : `Signed: ${d.title}`,
      location: "England and Wales", contactInfo: "",
    });
    const path = `${env.firm_id}/${env.id}/${d.id}-signed.pdf`;
    await upload(svc, path, bytes);
    const sealedHash = sha256Hex(bytes);
    await svc.from("esign_documents").update({ sealed_pdf_path: path, sealed_sha256: sealedHash, source_sha256: sourceHash }).eq("id", d.id);
    sealed.push({ title: d.title, bytes, sourceHash, sealedHash });
  }

  await audit(svc, env.id, "sealed", { data: { documents: sealed.map((d) => ({ title: d.title, sha256: d.sealedHash })) } });

  const { data: recips } = await svc.from("esign_recipients")
    .select("id, name, email, mobile, role, signed_at, otp_verified_at, witness_for_recipient_id, witness_address, attestation")
    .eq("envelope_id", env.id).order("sign_order");
  const nameById = new Map((recips ?? []).map((r: { id: string; name: string }) => [r.id, r.name]));
  const { data: events } = await svc.from("esign_audit_events").select("sequence, type, occurred_at, actor_email, ip_address")
    .eq("envelope_id", env.id).order("sequence");
  const cert = await buildCertificate({
    envelopeId: env.id, title: env.title, firmName: sender.firmName, kind: env.kind,
    completedAt: env.completed_at ?? new Date().toISOString(),
    documents: sealed.map((d) => ({ title: d.title, sourceHash: d.sourceHash, sealedHash: d.sealedHash })),
    dated: env.dated_at ? { by: env.dated_by_name, date: env.dated_text, at: env.dated_at } : null,
    // deno-lint-ignore no-explicit-any
    recipients: (recips ?? []).map((r: any) => ({
      name: r.name, email: r.email, role: r.role, mobileMasked: maskMobile(r.mobile)?.replace(/•/g, "x") ?? null,
      signedAt: r.signed_at, codeVerifiedAt: r.otp_verified_at,
      witnessForName: r.witness_for_recipient_id ? nameById.get(r.witness_for_recipient_id) ?? null : null,
      witnessAddress: r.witness_address, attestation: r.attestation,
    })),
    // deno-lint-ignore no-explicit-any
    events: (events ?? []).map((e: any) => ({ sequence: e.sequence, type: e.type, occurredAt: e.occurred_at, actorEmail: e.actor_email, ip: e.ip_address })),
  });
  const certPath = `${env.firm_id}/${env.id}/audit-report.pdf`;
  await upload(svc, certPath, cert);
  await svc.from("esign_envelopes").update({ certificate_path: certPath, updated_at: new Date().toISOString() }).eq("id", env.id);

  if (sender.firmEmail) {
    const total = sealed.reduce((n, d) => n + d.bytes.length, 0) + cert.length;
    const attachments = total <= MAX_ATTACH_BYTES
      ? [
        ...sealed.map((d, i) => ({ filename: fileName(sealed.length > 1 ? `${i + 1}. ${d.title}` : d.title, " (signed)"), content: toBase64(d.bytes) })),
        { filename: fileName(env.title, " - audit report"), content: toBase64(cert) },
      ]
      : [];
    try { await sendCompleted(env, sender.firmEmail, attachments); } catch (e) { console.error("esign: completion email failed", e); }
  }
}
