// Typed signatures: the same font and layout in the sealed PDF as on the signing page.
// deno test -A supabase/functions/_shared/esign/signature.test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { PDFDict, PDFDocument, PDFName } from "npm:pdf-lib@1.17.1";
import { stampProgressPdf, type StampField } from "./stamp.ts";
import { _resetSignatureFontCache, FONT_SHA256, SIGNATURE_FONT_PATH, verifySignatureFont } from "./signature-font.ts";
import { layoutSignatureImage, layoutSignatureText } from "./signature-layout.ts";

// The sealing code reads the font from the site (APP_URL). Serve the repo's copy.
Deno.env.set("APP_URL", "https://staging.example.test/");
const realFetch = globalThis.fetch;
const fontFile = new URL("../../../../public/fonts/signature.ttf", import.meta.url);
let fontResponse: () => Promise<Response> = async () => new Response(await Deno.readFile(fontFile));
const fontUrls: string[] = [];
globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.endsWith(SIGNATURE_FONT_PATH)) { fontUrls.push(url); return fontResponse(); }
  return realFetch(input, init);
}) as typeof fetch;

async function blankPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]);
  return await doc.save();
}

/** Base font names of every font in the file. */
async function fontNames(pdf: Uint8Array): Promise<string[]> {
  const doc = await PDFDocument.load(pdf);
  const names: string[] = [];
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFDict && obj.get(PDFName.of("Type")) === PDFName.of("Font")) {
      const base = obj.get(PDFName.of("BaseFont"));
      if (base) names.push(base.toString().replace(/^\//, ""));
    }
  }
  return names;
}

const sig = (value: string, extra: Partial<StampField> = {}): StampField =>
  ({ type: "signature", page: 1, x: 100, y: 200, w: 140, h: 24, value, ...extra });
const FONT = "CompareLegalSignature";

Deno.test("the bundled font file matches the pinned hash", async () => {
  await verifySignatureFont(await Deno.readFile(fontFile));
  assertEquals(FONT_SHA256.length, 64);
});

Deno.test("a typed signature is drawn in the bundled signature font", async () => {
  const fonts = await fontNames(await stampProgressPdf(await blankPdf(), [sig("J. Braden")]));
  assert(fonts.some((f) => f.includes(FONT)), `fonts: ${fonts.join(", ")}`);
});

Deno.test("names with accents stay in the signature font", async () => {
  const out = await stampProgressPdf(await blankPdf(), [sig("Zoë Łukasiewicz-O'Neill")]);
  assert((await fontNames(out)).some((f) => f.includes(FONT)));
});

Deno.test("characters the font lacks fall back to plain italic instead of failing", async () => {
  const fonts = await fontNames(await stampProgressPdf(await blankPdf(), [sig("李华")]));
  assert(!fonts.some((f) => f.includes(FONT)));
  assert(fonts.includes("Helvetica-Oblique"));
});

Deno.test("no signature font is embedded when nobody typed a signature", async () => {
  const out = await stampProgressPdf(await blankPdf(), [
    { type: "text", page: 1, x: 50, y: 50, w: 100, h: 14, value: "Hello" },
  ]);
  assertEquals((await fontNames(out)).filter((f) => f.includes(FONT)).length, 0);
});

Deno.test("the font is read from the site's own address", async () => {
  _resetSignatureFontCache();
  fontUrls.length = 0;
  await stampProgressPdf(await blankPdf(), [sig("J. Braden")]);
  assertEquals(fontUrls, ["https://staging.example.test/fonts/signature.ttf"]);
});

Deno.test("a changed font file is refused: plain italic, and signing still works", async () => {
  _resetSignatureFontCache();
  const good = fontResponse;
  fontResponse = async () => new Response(new Uint8Array([1, 2, 3]));
  try {
    const fonts = await fontNames(await stampProgressPdf(await blankPdf(), [sig("J. Braden")]));
    assert(!fonts.some((f) => f.includes(FONT)));
    assert(fonts.includes("Helvetica-Oblique"));
  } finally {
    fontResponse = good;
    _resetSignatureFontCache();
  }
});

Deno.test("the site being unreachable falls back to plain italic", async () => {
  _resetSignatureFontCache();
  const good = fontResponse;
  fontResponse = () => Promise.reject(new Error("offline"));
  try {
    const fonts = await fontNames(await stampProgressPdf(await blankPdf(), [sig("J. Braden")]));
    assert(fonts.includes("Helvetica-Oblique"));
  } finally {
    fontResponse = good;
    _resetSignatureFontCache();
  }
});

Deno.test("layout: text shrinks to fit the width and is centred top to bottom", () => {
  const roomy = layoutSignatureText(140, 24, 3);
  assertEquals(roomy.size, 16.8);
  const tight = layoutSignatureText(100, 24, 10);
  assert(tight.size * 10 <= 100 - 4 + 0.01 && tight.size < 16.8);
  const img = layoutSignatureImage(140, 24, 300, 100);
  assertEquals(img.x, 0);
  assert(Math.abs(img.y * 2 + img.height - 24) < 0.01);
});
