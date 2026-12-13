// End-to-end on the PDF side: stamp a signature, a witness signature and the
// conveyancer's date onto a deed, seal it, and build the audit report.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { PDFDocument } from "npm:pdf-lib@1.17.1";
import forge from "npm:node-forge@1.4.3";
import { buildCertificate, stampAndSeal } from "./stamp.ts";
import { createSelfSignedSealIdentity, sha256Hex } from "./seal.ts";

Deno.test("a deed is stamped, sealed and gets an audit report", async () => {
  const src = await PDFDocument.create();
  src.addPage([595, 842]).drawText("TR1 Transfer of whole of registered title(s)", { x: 50, y: 780 });
  const bytes = await src.save();
  const keys = forge.pki.rsa.generateKeyPair(1024);
  const identity = createSelfSignedSealIdentity({
    commonName: "Acme Law document seal", organization: "Acme Law",
    privateKeyPem: forge.pki.privateKeyToPem(keys.privateKey), publicKeyPem: forge.pki.publicKeyToPem(keys.publicKey),
  });
  // A 1x1 PNG as a drawn signature.
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  const { sealed, sourceHash } = await stampAndSeal(bytes, [
    { type: "signature", page: 1, x: 50, y: 300, w: 150, h: 30, value: png },
    { type: "signature", page: 1, x: 50, y: 200, w: 150, h: 30, value: "Wendy Witness" },
    { type: "deed_date", page: 1, x: 50, y: 700, w: 150, h: 18, value: "14 December 2026" },
  ], identity, { name: "Acme Law", reason: "Deed signed and dated" });
  assertEquals(sourceHash, sha256Hex(bytes));
  const text = new TextDecoder("latin1").decode(sealed);
  assert(text.includes("/ByteRange"), "sealed PDF has a signature dictionary");
  assert(text.includes("ETSI.CAdES.detached"));
  assertEquals((await PDFDocument.load(sealed)).getPageCount(), 1);

  const cert = await buildCertificate({
    envelopeId: "env-1", title: "TR1", firmName: "Acme Law", kind: "hmlr_deed", completedAt: new Date().toISOString(),
    documents: [{ title: "TR1", sourceHash, sealedHash: sha256Hex(sealed) }],
    dated: { by: "Jo Conveyancer", date: "14 December 2026", at: new Date().toISOString() },
    recipients: [{ name: "Sam Seller", email: "sam@example.com", role: "signer", mobileMasked: "+44 xxxx xx0001", signedAt: new Date().toISOString(), codeVerifiedAt: new Date().toISOString(), attestation: "Signed with witness present" }],
    events: [{ sequence: 1, type: "created", occurredAt: new Date().toISOString(), actorEmail: "firm@example.com", ip: "203.0.113.5" }],
  });
  assert((await PDFDocument.load(cert)).getPageCount() >= 1);
});
