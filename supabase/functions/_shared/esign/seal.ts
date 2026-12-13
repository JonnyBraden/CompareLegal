// PAdES-B-B sealing — ported from the SignuDoc reference (src/lib/services/
// pdf-seal.ts) onto Deno. A detached CAdES-BES CMS signature over the whole
// file, so any PDF reader shows whether the document changed after sealing.
// With a self-signed seal a reader reports the signer as "unknown" but still
// reports the document as unchanged; supply an AATL certificate later for a
// seal Adobe trusts on sight.
//
// Faithful to the original except the RFC-3161 timestamp branch is dropped for
// launch (keeps it B-B, no der.ts dependency); re-add with the AATL cert.
//
// Pure node-forge + node:crypto + pdf-lib + @signpdf — all run on Deno
// (verified: scratchpad/seal-spike).

import { Buffer } from "node:buffer";
import { createHash, createSign, randomBytes } from "node:crypto";
import forge from "npm:node-forge@1.4.3";
import { PDFDocument } from "npm:pdf-lib@1.17.1";
import { SignPdf } from "npm:@signpdf/signpdf@3.3.0";
import { pdflibAddPlaceholder } from "npm:@signpdf/placeholder-pdf-lib@3.3.0";
// Must be the SAME @signpdf/utils that @signpdf/signpdf resolves internally
// (it depends on ^3.3.0 → 3.4.0), or SignPdf's `instanceof Signer` check fails.
import { Signer, SUBFILTER_ETSI_CADES_DETACHED } from "npm:@signpdf/utils@3.4.0";

const asn1 = forge.asn1;
const OID = {
  contentType: "1.2.840.113549.1.9.3",
  data: "1.2.840.113549.1.7.1",
  messageDigest: "1.2.840.113549.1.9.4",
  rsaEncryption: "1.2.840.113549.1.1.1",
  sha256: "2.16.840.1.101.3.4.2.1",
  sha256WithRsa: "1.2.840.113549.1.1.11",
  signedData: "1.2.840.113549.1.7.2",
  signingCertificateV2: "1.2.840.113549.1.9.16.2.47",
} as const;

// Room for the CMS structure and a certificate chain.
const SIGNATURE_PLACEHOLDER_BYTES = 24_576;

export type SealIdentity = {
  /** The signing certificate first, then any chain above it, as PEM. */
  certificateChainPem: string[];
  privateKeyPem: string;
};

export type SealOptions = {
  contactInfo?: string;
  location?: string;
  name: string;
  reason: string;
  signingTime?: Date;
};

export class PdfSealError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "PdfSealError";
  }
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function oid(value: string) {
  return asn1.create(
    asn1.Class.UNIVERSAL,
    asn1.Type.OID,
    false,
    asn1.oidToDer(value).getBytes(),
  );
}
function seq(values: forge.asn1.Asn1[]) {
  return asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SEQUENCE, true, values);
}
function set(values: forge.asn1.Asn1[]) {
  return asn1.create(asn1.Class.UNIVERSAL, asn1.Type.SET, true, values);
}
function octets(binary: string) {
  return asn1.create(asn1.Class.UNIVERSAL, asn1.Type.OCTETSTRING, false, binary);
}
function integer(binary: string) {
  return asn1.create(asn1.Class.UNIVERSAL, asn1.Type.INTEGER, false, binary);
}
function nullValue() {
  return asn1.create(asn1.Class.UNIVERSAL, asn1.Type.NULL, false, "");
}
function contextTag(tag: number, values: forge.asn1.Asn1[]) {
  return asn1.create(asn1.Class.CONTEXT_SPECIFIC, tag, true, values);
}
function attribute(type: string, value: forge.asn1.Asn1) {
  return seq([oid(type), set([value])]);
}
function toBinary(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("binary");
}
function derOf(value: forge.asn1.Asn1): string {
  return asn1.toDer(value).getBytes();
}

/** The issuer Name exactly as encoded in the certificate (RFC 5280 4.1). */
function certificateIssuerAsn1(certificate: forge.asn1.Asn1): forge.asn1.Asn1 {
  const tbs = (certificate.value as forge.asn1.Asn1[])[0]!;
  const fields = tbs.value as forge.asn1.Asn1[];
  const offset =
    fields[0]!.tagClass === forge.asn1.Class.CONTEXT_SPECIFIC ? 1 : 0;
  return fields[offset + 2]!;
}

/** Builds the detached CMS SignedData (CAdES-BES) that goes into the PDF. */
export function buildCadesSignature(
  content: Uint8Array,
  identity: SealIdentity,
): Uint8Array {
  if (identity.certificateChainPem.length === 0) {
    throw new PdfSealError("The seal identity has no certificate.");
  }

  // The certificates as issued, byte for byte. Re-encoding through forge's
  // parsed form can change non-ASCII names, breaking the issuer match.
  const certificateAsn1s = identity.certificateChainPem.map((pem) =>
    forge.asn1.fromDer(forge.pem.decode(pem)[0]!.body),
  );
  const signingCertificateAsn1 = certificateAsn1s[0]!;
  const signingCertificate = forge.pki.certificateFromAsn1(signingCertificateAsn1);
  const signingCertificateDer = derOf(signingCertificateAsn1);
  const contentDigest = createHash("sha256").update(content).digest();
  const certificateDigest = createHash("sha256")
    .update(Buffer.from(signingCertificateDer, "binary"))
    .digest();
  const signedAttributes = [
    attribute(OID.contentType, oid(OID.data)),
    attribute(OID.messageDigest, octets(contentDigest.toString("binary"))),
    // ESSCertIDv2 with the default hash (SHA-256), so no algorithm is named.
    attribute(
      OID.signingCertificateV2,
      seq([seq([seq([octets(certificateDigest.toString("binary"))])])]),
    ),
  ];
  // The signature covers the attributes encoded as a SET (RFC 5652 5.4).
  const signedAttributesDer = derOf(set(signedAttributes));
  const signer = createSign("sha256");
  signer.update(Buffer.from(signedAttributesDer, "binary"));
  const signatureValue = signer.sign(identity.privateKeyPem);

  const issuerAndSerial = seq([
    certificateIssuerAsn1(signingCertificateAsn1),
    integer(forge.util.hexToBytes(signingCertificate.serialNumber)),
  ]);
  const signerInfo = seq([
    integer(String.fromCharCode(1)),
    issuerAndSerial,
    seq([oid(OID.sha256), nullValue()]),
    contextTag(0, signedAttributes),
    seq([oid(OID.sha256WithRsa), nullValue()]),
    octets(signatureValue.toString("binary")),
  ]);
  const signedData = seq([
    integer(String.fromCharCode(1)),
    set([seq([oid(OID.sha256), nullValue()])]),
    seq([oid(OID.data)]),
    contextTag(0, certificateAsn1s),
    set([signerInfo]),
  ]);
  const contentInfo = seq([oid(OID.signedData), contextTag(0, [signedData])]);
  return new Uint8Array(Buffer.from(derOf(contentInfo), "binary"));
}

class CadesSigner extends Signer {
  readonly identity: SealIdentity;
  constructor(identity: SealIdentity) {
    super();
    this.identity = identity;
  }
  // deno-lint-ignore require-await
  override async sign(content: Buffer): Promise<Buffer> {
    return Buffer.from(buildCadesSignature(new Uint8Array(content), this.identity));
  }
}

/**
 * Saves the document with a seal over the whole file. Nothing may change the
 * document after this, or the seal no longer verifies.
 */
export async function saveSealedPdf(
  pdfDocument: PDFDocument,
  identity: SealIdentity,
  options: SealOptions,
): Promise<Uint8Array> {
  const signingTime = options.signingTime ?? new Date();
  pdflibAddPlaceholder({
    appName: "Compare Legal",
    contactInfo: options.contactInfo ?? "",
    location: options.location ?? "",
    name: options.name,
    pdfDoc: pdfDocument,
    reason: options.reason,
    signatureLength: SIGNATURE_PLACEHOLDER_BYTES,
    signingTime,
    subFilter: SUBFILTER_ETSI_CADES_DETACHED,
  });
  const unsigned = await pdfDocument.save({ useObjectStreams: false });
  const signed = await new SignPdf().sign(
    Buffer.from(unsigned),
    new CadesSigner(identity),
    signingTime,
  );
  return new Uint8Array(signed);
}

export type GeneratedSealIdentity = SealIdentity & { certificatePem: string };

/**
 * A certificate made and signed by the firm's own key. It proves only that the
 * holder of this key sealed the file, which is what tamper evidence needs.
 */
export function createSelfSignedSealIdentity({
  commonName,
  organization,
  privateKeyPem,
  publicKeyPem,
  validYears = 20,
}: {
  commonName: string;
  organization?: string | null;
  privateKeyPem: string;
  publicKeyPem: string;
  validYears?: number;
}): GeneratedSealIdentity {
  const certificate = forge.pki.createCertificate();
  const now = new Date();
  const notAfter = new Date(now);
  notAfter.setUTCFullYear(notAfter.getUTCFullYear() + validYears);
  const serial = randomBytes(16);
  serial[0] = serial[0]! & 0x7f;
  certificate.serialNumber = serial.toString("hex");
  certificate.publicKey = forge.pki.publicKeyFromPem(publicKeyPem);
  certificate.validity.notBefore = now;
  certificate.validity.notAfter = notAfter;
  const subject = [
    { name: "commonName", value: commonName.slice(0, 64) },
    ...(organization
      ? [{ name: "organizationName", value: organization.slice(0, 64) }]
      : []),
  ];
  certificate.setSubject(subject);
  certificate.setIssuer(subject);
  certificate.setExtensions([
    { cA: false, critical: true, name: "basicConstraints" },
    { critical: true, digitalSignature: true, name: "keyUsage", nonRepudiation: true },
    { name: "subjectKeyIdentifier" },
  ]);
  certificate.sign(forge.pki.privateKeyFromPem(privateKeyPem), forge.md.sha256.create());
  const certificatePem = forge.pki.certificateToPem(certificate);
  return { certificateChainPem: [certificatePem], certificatePem, privateKeyPem };
}

/** Reads a PKCS#12 bundle (an AATL certificate) into a seal identity. */
export function sealIdentityFromPkcs12(
  p12: Uint8Array,
  passphrase: string,
): SealIdentity {
  const parsed = forge.pkcs12.pkcs12FromAsn1(asn1.fromDer(toBinary(p12)), false, passphrase);
  const keyBag =
    parsed.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag]?.[0] ??
    parsed.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag]?.[0];
  const certBags = (parsed.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ??
    []) as Array<{ cert?: forge.pki.Certificate }>;
  const certificates = certBags
    .map((bag) => bag.cert)
    .filter((cert): cert is forge.pki.Certificate => Boolean(cert));
  const privateKey = keyBag?.key as forge.pki.rsa.PrivateKey | undefined;
  if (!privateKey || certificates.length === 0) {
    throw new PdfSealError("The seal PKCS#12 must hold one private key and its certificate.");
  }
  const matching = certificates.find((certificate) => {
    const publicKey = certificate.publicKey as forge.pki.rsa.PublicKey;
    return publicKey.n.compareTo(privateKey.n) === 0 && publicKey.e.compareTo(privateKey.e) === 0;
  });
  if (!matching) {
    throw new PdfSealError("No certificate in the seal PKCS#12 matches its private key.");
  }
  return {
    certificateChainPem: [matching, ...certificates.filter((c) => c !== matching)].map((c) =>
      forge.pki.certificateToPem(c),
    ),
    privateKeyPem: forge.pki.privateKeyToPem(privateKey),
  };
}
