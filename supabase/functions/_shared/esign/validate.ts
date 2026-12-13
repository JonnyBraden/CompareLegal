// Checks a new envelope before anything is saved. Pure (no I/O), so it is unit
// tested. For a deed (kind 'hmlr_deed') it enforces HM Land Registry practice
// guide 82's conveyancer-certified process:
//   - one deed per envelope, and the firm confirms every party has a conveyancer;
//   - every signatory and witness has an email and a mobile number (step 1);
//   - every signatory has exactly one witness, who isn't a signatory and has a
//     different email and mobile (unless one of the two no-witness exceptions);
//   - every signatory and witness has a signature box (steps 4 and 5);
//   - there is a box for the date, which the conveyancer fills (step 6).

export type PageBox = { x0: number; y0: number; x1: number; y1: number };
export type Role = "signer" | "witness" | "cc";
export type FieldType = "signature" | "initials" | "date_signed" | "name" | "text" | "checkbox";
export type Box = { document: number; page: number; x: number; y: number; w: number; h: number };
export type CleanField = Box & { type: FieldType; required: boolean; label: string | null };
export type CleanRecipient = {
  key: string; name: string; email: string; mobile: string | null; role: Role;
  witnessFor: string | null; signOrder: number; fields: CleanField[];
};
export type CleanEnvelope = {
  kind: "standard" | "hmlr_deed"; title: string; matterRef: string | null; message: string | null;
  requireCode: boolean; signingOrder: "any" | "sequential";
  witnessExempt: "company_two_signatories" | "unregistered_assent" | null;
  documents: { title: string }[]; recipients: CleanRecipient[]; deedDate: Box | null; needsCodes: boolean;
};

const FIELD_TYPES = new Set<FieldType>(["signature", "initials", "date_signed", "name", "text", "checkbox"]);
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const fail = (error: string) => ({ ok: false as const, error });

function cleanBox(f: unknown, pages: PageBox[][], who: string): { ok: true; box: Box } | { ok: false; error: string } {
  // deno-lint-ignore no-explicit-any
  const b = f as any;
  if (!b || typeof b !== "object") return fail(`A box for ${who} is malformed.`);
  const document = b.document == null ? 0 : Number(b.document);
  if (!Number.isInteger(document) || document < 0 || document >= pages.length) return fail(`A box for ${who} is on a document that isn't in the envelope.`);
  const page = Number(b.page);
  if (!Number.isInteger(page) || page < 1 || page > pages[document].length) return fail(`A box for ${who} is on a page the document doesn't have.`);
  const [x, y, w, h] = [b.x, b.y, b.w, b.h].map(Number);
  if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return fail(`A box for ${who} has an invalid size or position.`);
  const p = pages[document][page - 1];
  if (x < p.x0 - 2 || y < p.y0 - 2 || x + w > p.x1 + 2 || y + h > p.y1 + 2) return fail(`A box for ${who} runs off page ${page}.`);
  return { ok: true, box: { document, page, x, y, w, h } };
}

export function validateEnvelope(
  // deno-lint-ignore no-explicit-any
  body: any, pages: PageBox[][], normaliseMobile: (s: unknown) => string | null,
): { ok: true; envelope: CleanEnvelope } | { ok: false; error: string } {
  const kind = body.kind === "hmlr_deed" ? "hmlr_deed" : "standard";
  const deed = kind === "hmlr_deed";
  const title = str(body.title, 200);
  if (!title) return fail("Give the envelope a title.");
  const docs = (Array.isArray(body.documents) ? body.documents : []).map((d: { title?: unknown }, i: number) => ({ title: str(d?.title, 200) || `Document ${i + 1}` }));
  if (docs.length !== pages.length || docs.length === 0) return fail("Add the PDF to be signed.");
  if (deed && docs.length !== 1) return fail("Send one deed per envelope.");
  const witnessExempt = deed && (body.witness_exempt === "company_two_signatories" || body.witness_exempt === "unregistered_assent") ? body.witness_exempt : null;
  if (deed && body.represented_confirmed !== true) return fail("Confirm that every party to the deed is represented by a conveyancer.");
  const requireCode = deed || body.require_code === true;
  const signingOrder = body.signing_order === "sequential" ? "sequential" : "any";

  const raw = Array.isArray(body.recipients) ? body.recipients : [];
  if (raw.length === 0) return fail("Add at least one signatory.");
  if (raw.length > 40) return fail("An envelope can have up to 40 recipients.");
  const recipients: CleanRecipient[] = [];
  const keys = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const r = raw[i] ?? {};
    const key = str(r.key, 40) || `r${i}`;
    if (keys.has(key)) return fail("Two recipients have the same key.");
    keys.add(key);
    const role: Role = r.role === "witness" ? "witness" : r.role === "cc" ? "cc" : "signer";
    const name = str(r.name, 120);
    const email = str(r.email, 200).toLowerCase();
    const label = name || `Recipient ${i + 1}`;
    if (!name) return fail(`Give recipient ${i + 1} a name.`);
    if (!EMAIL.test(email)) return fail(`Check the email address for ${label}.`);
    let mobile: string | null = null;
    if (str(r.mobile, 40)) {
      mobile = normaliseMobile(r.mobile);
      if (!mobile) return fail(`Check the mobile number for ${label}. It must be a mobile that can receive texts.`);
    }
    if (role !== "cc" && requireCode && !mobile) {
      return fail(`Add a mobile number for ${label}. ${deed ? "A deed" : "This envelope"} needs a texted code for every signatory and witness.`);
    }
    const fields: CleanField[] = [];
    for (const f of Array.isArray(r.fields) ? r.fields : []) {
      if (role === "cc") return fail(`${label} only receives a copy, so can't have boxes.`);
      if (!FIELD_TYPES.has(f?.type)) return fail(`Unknown box type for ${label}.`);
      const c = cleanBox(f, pages, label);
      if (!c.ok) return c;
      fields.push({ ...c.box, type: f.type, required: f.type === "date_signed" ? true : f.required !== false, label: f.type === "text" ? (str(f.label, 120) || null) : null });
    }
    if (role !== "cc" && !fields.some((f) => f.type === "signature")) return fail(`Place a signature box for ${label}.`);
    if (fields.length > 60) return fail(`${label} has too many boxes.`);
    recipients.push({ key, name, email, mobile, role, witnessFor: role === "witness" ? (str(r.witness_for, 40) || null) : null, signOrder: i + 1, fields });
  }

  const emails = recipients.map((r) => r.email);
  if (new Set(emails).size !== emails.length) return fail("Each recipient needs their own email address.");
  const signers = recipients.filter((r) => r.role === "signer");
  const witnesses = recipients.filter((r) => r.role === "witness");
  if (signers.length === 0) return fail("Add at least one signatory.");
  for (const w of witnesses) {
    const p = recipients.find((r) => r.key === w.witnessFor);
    if (!p || p.role !== "signer") return fail(`Choose who ${w.name} is witnessing.`);
    if (witnesses.filter((x) => x.witnessFor === w.witnessFor).length > 1) return fail(`${p.name} has more than one witness.`);
  }
  // In sequential order a witness signs straight after their signatory.
  if (signingOrder === "sequential") {
    let n = 1;
    for (const s of recipients.filter((r) => r.role !== "witness")) {
      s.signOrder = n++;
      const w = witnesses.find((x) => x.witnessFor === s.key);
      if (w) w.signOrder = n++;
    }
  }

  let deedDate: Box | null = null;
  if (deed) {
    if (witnessExempt) {
      if (witnesses.length) return fail("Remove the witnesses, or untick the no-witness option.");
      if (witnessExempt === "company_two_signatories" && signers.length < 2) return fail("A company signing without a witness needs two authorised signatories.");
    } else {
      for (const s of signers) {
        if (!witnesses.some((w) => w.witnessFor === s.key)) return fail(`Add a witness for ${s.name}. Each signatory to a deed needs one.`);
      }
      const signerMobiles = new Set(signers.map((s) => s.mobile));
      const signerEmails = new Set(signers.map((s) => s.email));
      for (const w of witnesses) {
        if (signerEmails.has(w.email)) return fail(`${w.name} can't be a witness and a signatory.`);
        if (signerMobiles.has(w.mobile)) return fail(`${w.name} has the same mobile number as a signatory. A witness needs their own phone.`);
      }
    }
    const mobiles = recipients.filter((r) => r.role !== "cc").map((r) => r.mobile);
    if (new Set(mobiles).size !== mobiles.length) return fail("Each signatory and witness needs their own mobile number.");
    if (!body.deed_date_field) return fail("Place the date box. You'll fill it in when you date the deed, after everyone has signed.");
    const c = cleanBox(body.deed_date_field, pages, "the date");
    if (!c.ok) return c;
    deedDate = c.box;
    if (recipients.some((r) => r.fields.some((f) => f.type === "date_signed"))) {
      return fail("On a deed, only the conveyancer dates it. Remove the signers' \"Date signed\" boxes and use the deed date box.");
    }
  }

  return {
    ok: true,
    envelope: {
      kind, title, matterRef: str(body.matter_ref, 80) || null, message: str(body.message, 2000) || null,
      requireCode, signingOrder, witnessExempt, documents: docs, recipients, deedDate,
      needsCodes: requireCode,
    },
  };
}
