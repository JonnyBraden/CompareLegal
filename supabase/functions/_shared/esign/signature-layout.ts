// How a typed signature or initials sits in its box. One set of rules, used by
// the signing page (public/sign/index.html draws it on screen) and by the
// sealing code (stamp.ts draws it into the PDF), so the signer sees exactly
// what ends up on the signed document. Keep the numbers in step with
// public/sign/index.html (sigLayout), which copies them for the browser.
//
// All numbers are in the box's own units (PDF points on the server, the same
// points scaled up on screen), measured from the box's bottom-left corner.

/** The font both sides use: a renamed Latin subset of Dancing Script (SIL OFL 1.1). */
export const SIGNATURE_FONT_FAMILY = "Compare Legal Signature";

/** The font's ascent and descent, as fractions of the font size (hhea 920 / -280, 1000 units per em). */
export const SIGNATURE_ASCENT = 0.92;
export const SIGNATURE_DESCENT = 0.28;

/** Gap left of the signature, in points. */
export const SIGNATURE_PAD_X = 2;

/** Ink colour: slate-900 (#0f172a), as rgb fractions. */
export const SIGNATURE_INK = { r: 15 / 255, g: 23 / 255, b: 42 / 255 } as const;

/** Font size as a share of the box height, before shrinking to fit the width. */
const SIZE_OF_HEIGHT = 0.7;
const MIN_SIZE = 6;

export type SignatureTextLayout = {
  /** Font size in points. */
  size: number;
  /** Left edge of the text, from the box's left edge. */
  x: number;
  /** Baseline, from the box's bottom edge. */
  baseline: number;
};

/**
 * Size and place a typed signature in a box `w` x `h`.
 * `widthAtOne` is the text's advance width at font size 1 in the signature font
 * (pdf-lib's widthOfTextAtSize(text, 1), or a canvas measurement / 100).
 * The text shrinks to fit the width; it is never cut off.
 */
export function layoutSignatureText(w: number, h: number, widthAtOne: number): SignatureTextLayout {
  const room = Math.max(1, w - 2 * SIGNATURE_PAD_X);
  let size = h * SIZE_OF_HEIGHT;
  if (widthAtOne > 0 && widthAtOne * size > room) size = room / widthAtOne;
  size = Math.max(MIN_SIZE, size);
  // Centre the font's full height (ascent + descent) in the box.
  const baseline = (h - (SIGNATURE_ASCENT + SIGNATURE_DESCENT) * size) / 2 + SIGNATURE_DESCENT * size;
  return { size: round2(size), x: SIGNATURE_PAD_X, baseline: round2(baseline) };
}

/**
 * Place a drawn signature image (pixel size iw x ih) in a box `w` x `h`:
 * keep its shape, fit it inside, left-aligned and centred top to bottom
 * (the same as the signing page's object-contain, object-left).
 */
export function layoutSignatureImage(w: number, h: number, iw: number, ih: number): { x: number; y: number; width: number; height: number } {
  const scale = Math.min(w / Math.max(1, iw), h / Math.max(1, ih));
  const width = iw * scale;
  const height = ih * scale;
  return { x: 0, y: (h - height) / 2, width, height };
}

const round2 = (n: number) => Math.round(n * 100) / 100;
