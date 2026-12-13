// The typed-signature font for sealed PDFs. "Compare Legal Signature" is a
// renamed Latin subset (Basic Latin, Latin-1, Latin Extended-A, quotes, dashes,
// euro) of Dancing Script 500, SIL Open Font License 1.1
// (public/fonts/LICENSE-Signature.txt). The signing page loads the same glyphs
// from public/fonts/signature.woff2.
//
// The TTF is served by the Compare Legal site itself (public/fonts), read from
// APP_URL once per isolate and checked against a pinned SHA-256, so a changed
// or substituted file is never embedded. If it can't be read, the caller falls
// back to plain italic (stamp.ts), so sealing never fails over a font.

export const SIGNATURE_FONT_PATH = "/fonts/signature.ttf";
export const FONT_SHA256 = "d0be27ccf74b31c83a296503b1d8678fbbe08cf280563fd09dfcc3ded4d3a793";

let cached: Promise<Uint8Array> | null = null;

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** Check bytes against the pinned hash; throws if they differ. */
export async function verifySignatureFont(bytes: Uint8Array): Promise<Uint8Array> {
  const got = hex(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
  if (got !== FONT_SHA256) throw new Error(`signature font hash mismatch (${got})`);
  return bytes;
}

/** The font as TTF bytes, fetched from the site once per isolate. */
export function signatureFontBytes(fetchImpl: typeof fetch = fetch): Promise<Uint8Array> {
  if (!cached) {
    cached = (async () => {
      const base = (Deno.env.get("APP_URL") || "https://comparelegal.com").replace(/\/+$/, "");
      const res = await fetchImpl(base + SIGNATURE_FONT_PATH, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`signature font: HTTP ${res.status}`);
      return await verifySignatureFont(new Uint8Array(await res.arrayBuffer()));
    })();
    cached.catch((e) => {
      console.warn("[esign] signature font unavailable, using plain italic:", e instanceof Error ? e.message : e);
      cached = null;
    });
  }
  return cached;
}

/** Tests only: forget the cached font. */
export function _resetSignatureFontCache() { cached = null; }
