// Stamp signed field values onto the execution PDF, then seal it; and build
// the certificate of completion. Ported from Scriptum's signing engine.
// pdf-lib coordinates are PDF user space
// (origin bottom-left); a field's (x, y) is its bottom-left corner.

import { PDFDocument, StandardFonts, rgb, type PDFFont } from "npm:pdf-lib@1.17.1";
import fontkit from "npm:@pdf-lib/fontkit@1.1.1";
import { saveSealedPdf, sha256Hex, type SealIdentity, type SealOptions } from "./seal.ts";
import { signatureFontBytes } from "./signature-font.ts";
import { layoutSignatureImage, layoutSignatureText, SIGNATURE_INK } from "./signature-layout.ts";

export type StampField = {
  type: "signature" | "initials" | "date_signed" | "name" | "text" | "checkbox" | "deed_date";
  page: number; // 1-based
  x: number;
  y: number;
  w: number;
  h: number;
  value: string | null;
  /** Text fields: point size chosen in the editor. */
  font_size?: number | null;
  /** Text fields: wrap onto several lines inside the box. */
  multiline?: boolean | null;
};

/** Load the uploaded PDF, stamp every filled field, then seal the whole file. */
export async function stampAndSeal(
  sourcePdf: Uint8Array,
  fields: StampField[],
  identity: SealIdentity,
  options: SealOptions,
): Promise<{ sealed: Uint8Array; sourceHash: string }> {
  const sourceHash = sha256Hex(sourcePdf);
  const doc = await PDFDocument.load(sourcePdf);
  await applyStamps(doc, fields);
  const sealed = await saveSealedPdf(doc, identity, options);
  return { sealed, sourceHash };
}

/**
 * Stamp the filled fields onto the source and return the PDF UNSEALED. Used for
 * the in-progress copy a later signer sees (so they can see the signatures
 * already applied above theirs); the final file is still sealed via stampAndSeal.
 */
export async function stampProgressPdf(sourcePdf: Uint8Array, fields: StampField[]): Promise<Uint8Array> {
  const doc = await PDFDocument.load(sourcePdf);
  await applyStamps(doc, fields);
  return await doc.save();
}

/**
 * Print the sender's own text onto the PDF before it is sent, and return the
 * prepared file (unsealed). Every recipient then signs this prepared copy.
 */
export async function stampSenderFields(sourcePdf: Uint8Array, fields: StampField[]): Promise<Uint8Array> {
  const doc = await PDFDocument.load(sourcePdf);
  await applyStamps(doc, fields);
  return await doc.save();
}

/** Split text into lines no wider than maxWidth. */
function wrapLines(text: string, maxWidth: number, measure: (s: string) => number): string[] {
  const lines: string[] = [];
  for (const para of text.replace(/\r\n?/g, "\n").split("\n")) {
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) { lines.push(""); continue; }
    let cur = "";
    for (const word of words) {
      const next = cur ? `${cur} ${word}` : word;
      if (measure(next) <= maxWidth || !cur) cur = next;
      else { lines.push(cur); cur = word; }
    }
    lines.push(cur);
  }
  return lines;
}

/** pdf-lib's standard fonts are WinAnsi only: swap what they can't draw. */
function winAnsiSafe(s: string): string {
  return s
    .replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, "-").replace(/\u2026/g, "...").replace(/\u00A0/g, " ")
    // deno-lint-ignore no-control-regex
    .replace(/[^\x09\x0A\x0D\x20-\x7E\u00A0-\u00FF\u20AC]/g, "?");
}

/** Can the signature font draw every character of `text`? */
let fontCoverage: ((cp: number) => boolean) | null = null;
async function signatureFontCovers(text: string): Promise<boolean> {
  if (!fontCoverage) {
    const fk = fontkit.create(await signatureFontBytes());
    fontCoverage = (cp: number) => fk.hasGlyphForCodePoint(cp);
  }
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp === 0x20) continue;
    if (!fontCoverage(cp)) return false;
  }
  return true;
}

/** Draw every filled field onto the document (shared by seal + progress). */
async function applyStamps(doc: PDFDocument, fields: StampField[]): Promise<void> {
  const helv = await doc.embedFont(StandardFonts.Helvetica);
  const oblique = await doc.embedFont(StandardFonts.HelveticaOblique);
  const pages = doc.getPages();
  // The typed-signature font, embedded only when a typed signature needs it.
  let script: PDFFont | null = null;
  const scriptFont = async () => {
    if (!script) {
      doc.registerFontkit(fontkit);
      script = await doc.embedFont(await signatureFontBytes(), { subset: true });
    }
    return script;
  };

  for (const f of fields) {
    const page = pages[f.page - 1];
    if (!page || f.value == null || f.value === "") continue;
    const isSig = f.type === "signature" || f.type === "initials";

    if (isSig && f.value.startsWith("data:image/png")) {
      try {
        const png = await doc.embedPng(f.value);
        // Keep its shape, left-aligned and centred top to bottom: the same as
        // the signer saw it in the box (shared rules in signature-layout.ts).
        const at = layoutSignatureImage(f.w, f.h, png.width, png.height);
        page.drawImage(png, { x: f.x + at.x, y: f.y + at.y, width: at.width, height: at.height });
        continue;
      } catch { /* fall through to text */ }
    }

    if (isSig) {
      // Typed: the same font, size and position the signing page showed.
      const text = f.value.replace(/\s+/g, " ").trim();
      const ink = rgb(SIGNATURE_INK.r, SIGNATURE_INK.g, SIGNATURE_INK.b);
      let font: PDFFont | null = null;
      let drawText = text;
      try {
        if (await signatureFontCovers(text)) font = await scriptFont();
      } catch { /* font unavailable: fall back below */ }
      if (!font) {
        // A character the signature font lacks: plain italic, laid out the same way.
        font = oblique;
        drawText = winAnsiSafe(text);
      }
      const at = layoutSignatureText(f.w, f.h, font.widthOfTextAtSize(drawText, 1));
      page.drawText(drawText, { x: f.x + at.x, y: f.y + at.baseline, size: at.size, font, color: ink });
      continue;
    }

    if (f.type === "checkbox") {
      if (f.value === "true" || f.value === "1" || f.value === "x") {
        page.drawText("X", { x: f.x + 1, y: f.y + 1, size: Math.min(f.h, 14), font: helv, color: rgb(0, 0, 0) });
      }
      continue;
    }

    const font = helv;
    const ink = rgb(0.06, 0.09, 0.16);
    const text = winAnsiSafe(f.value);

    if (f.type === "text" && (f.multiline || text.includes("\n"))) {
      // Wrapped text, top-aligned in the box. Shrink until it fits the height.
      let size = Math.max(6, Math.min(Number(f.font_size) || 10, 24));
      let lines = wrapLines(text, f.w - 2, (t) => font.widthOfTextAtSize(t, size));
      while (size > 6 && lines.length * size * 1.18 > f.h) {
        size -= 0.5;
        lines = wrapLines(text, f.w - 2, (t) => font.widthOfTextAtSize(t, size));
      }
      let y = f.y + f.h - size;
      for (const ln of lines) {
        if (y < f.y - 0.5) break;
        page.drawText(ln, { x: f.x + 1, y, size, font, color: ink });
        y -= size * 1.18;
      }
      continue;
    }

    // One line: the chosen size (text) or sized to the box, then shrink to fit
    // the width so long names never overflow.
    let size = f.type === "text" && f.font_size
      ? Math.max(6, Math.min(Number(f.font_size), 24, f.h))
      : Math.max(8, Math.min(f.h * 0.8, 12));
    while (size > 6 && font.widthOfTextAtSize(text, size) > f.w) size -= 0.5;
    page.drawText(text, { x: f.x + 1, y: f.y + Math.max(1, (f.h - size) / 2), size, font, color: ink });
  }
}

export type CertificateInfo = {
  envelopeId: string;
  title: string;
  firmName: string;
  /** "standard" or "hmlr_deed" (HM Land Registry practice guide 82). */
  kind: string;
  completedAt: string;
  documents: { title: string; sourceHash: string; sealedHash: string }[];
  /** Deeds: who dated the deed in the platform, and the date they gave it. */
  dated?: { by: string; date: string; at: string } | null;
  recipients: {
    name: string;
    email: string;
    role: string;
    mobileMasked?: string | null;
    signedAt: string | null;
    codeVerifiedAt?: string | null;
    witnessForName?: string | null;
    witnessAddress?: string | null;
    attestation?: string | null;
  }[];
  events: { sequence: number; type: string; occurredAt: string; actorEmail: string | null; ip: string | null }[];
};

const fmtTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/London", dateStyle: "long", timeStyle: "medium" }) + " (UK time)" : "";

/**
 * The certificate of completion / audit report (its own PDF). For a deed this
 * is the platform audit report PG82 says to keep on file; it is NOT lodged at
 * HM Land Registry.
 */
export async function buildCertificate(info: CertificateInfo): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const reg = await doc.embedFont(StandardFonts.Helvetica);
  let page = doc.addPage([595, 842]);
  const left = 48;
  let y = 790;
  const ink = rgb(0.06, 0.16, 0.13);
  const grey = rgb(0.33, 0.4, 0.36);
  const evergreen = rgb(0.055, 0.42, 0.31);

  const line = (text: string, opts: { size?: number; font?: typeof reg; color?: typeof ink; gap?: number } = {}) => {
    const size = opts.size ?? 10;
    if (y < 60) {
      page = doc.addPage([595, 842]);
      y = 790;
    }
    let t = winAnsiSafe(text);
    const font = opts.font ?? reg;
    while (t.length > 4 && font.widthOfTextAtSize(t, size) > 595 - left * 2) t = t.slice(0, -2);
    page.drawText(t, { x: left, y, size, font, color: opts.color ?? ink });
    y -= opts.gap ?? size + 6;
  };

  page.drawRectangle({ x: 0, y: 822, width: 595, height: 20, color: evergreen });
  line(info.kind === "hmlr_deed" ? "Signing audit report: deed" : "Certificate of completion", { size: 20, font: bold });
  line(`${info.firmName}, signed using Compare Legal e-signing (comparelegal.com)`, { size: 10, color: grey, gap: 20 });

  line("Envelope", { size: 12, font: bold });
  line(info.title);
  line(`Reference: ${info.envelopeId}`, { color: grey });
  line(`Completed: ${fmtTime(info.completedAt)}`, { color: grey, gap: info.kind === "hmlr_deed" ? 12 : 18 });
  if (info.kind === "hmlr_deed") {
    line("Signed under the conveyancer-certified process in HM Land Registry practice guide 82.", { size: 9, color: grey });
    line("Keep this report on file. Do not lodge it with HM Land Registry.", { size: 9, color: grey, gap: 18 });
  }

  line(info.documents.length > 1 ? `Documents (${info.documents.length})` : "Document", { size: 12, font: bold });
  info.documents.forEach((d, i) => {
    line(info.documents.length > 1 ? `${i + 1}. ${d.title}` : d.title, { font: bold });
    line(`SHA-256 as sent for signing: ${d.sourceHash}`, { size: 8, color: grey });
    line(`SHA-256 as completed and sealed: ${d.sealedHash}`, { size: 8, color: grey, gap: 14 });
  });
  y -= 4;

  line(info.kind === "hmlr_deed" ? "Signatories and witnesses" : "Signers", { size: 12, font: bold });
  for (const r of info.recipients) {
    line(`${r.name} <${r.email}> - ${r.role === "witness" ? "witness" : r.role === "cc" ? "copy only" : "signatory"}`, { font: bold });
    if (r.mobileMasked) line(`Mobile: ${r.mobileMasked}${r.codeVerifiedAt ? `; one-time code entered ${fmtTime(r.codeVerifiedAt)}` : ""}`, { color: grey, size: 9 });
    if (r.signedAt) line(`Signed: ${fmtTime(r.signedAt)}`, { color: grey, size: 9 });
    if (r.witnessForName) line(`Witnessed the signature of: ${r.witnessForName}`, { color: grey, size: 9 });
    if (r.witnessAddress) line(`Witness address: ${r.witnessAddress}`, { color: grey, size: 9 });
    if (r.attestation) line(`Confirmed: ${r.attestation}`, { color: grey, size: 9 });
    y -= 4;
  }
  y -= 8;

  if (info.dated) {
    line("Dating", { size: 12, font: bold });
    line(`Dated ${info.dated.date} by ${info.dated.by} in the platform on ${fmtTime(info.dated.at)}`, { size: 10, gap: 20 });
  }

  line("Audit trail", { size: 12, font: bold });
  for (const e of info.events) {
    line(`#${e.sequence}  ${fmtTime(e.occurredAt)}  ${e.type}${e.actorEmail ? "  " + e.actorEmail : ""}${e.ip ? "  IP " + e.ip : ""}`, { size: 8, color: grey, gap: 12 });
  }

  return await doc.save();
}
