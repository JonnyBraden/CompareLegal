import { assert, assertEquals } from "jsr:@std/assert@1";
import { validateEnvelope } from "./validate.ts";
import { normaliseMobile } from "./otp.ts";

const A4 = [[{ x0: 0, y0: 0, x1: 595, y1: 842 }, { x0: 0, y0: 0, x1: 595, y1: 842 }]];
const sig = (y = 100) => ({ type: "signature", page: 1, x: 50, y, w: 150, h: 30 });
const deed = () => ({
  kind: "hmlr_deed", title: "TR1 - 1 Acacia Avenue", represented_confirmed: true,
  documents: [{ title: "TR1", path: "u/uploads/a.pdf" }],
  recipients: [
    { key: "s1", name: "Sam Seller", email: "sam@example.com", mobile: "07700 900001", role: "signer", fields: [sig()] },
    { key: "w1", name: "Wendy Witness", email: "wendy@example.com", mobile: "+44 7700 900002", role: "witness", witness_for: "s1", fields: [sig(200)] },
  ],
  deed_date_field: { page: 2, x: 50, y: 700, w: 150, h: 20 },
});
const check = (b: unknown) => validateEnvelope(b, A4, normaliseMobile);
const err = (b: unknown) => { const r = check(b); assert(!r.ok, "expected an error"); return (r as { error: string }).error; };

Deno.test("a complete PG82 deed passes, with mobiles normalised", () => {
  const r = check(deed());
  assert(r.ok);
  assertEquals(r.envelope.kind, "hmlr_deed");
  assertEquals(r.envelope.needsCodes, true);
  assertEquals(r.envelope.recipients.map((x) => x.mobile), ["+447700900001", "+447700900002"]);
  assertEquals(r.envelope.deedDate?.page, 2);
});

Deno.test("deed: the firm must confirm every party has a conveyancer", () => {
  assert(/represented by a conveyancer/.test(err({ ...deed(), represented_confirmed: false })));
});

Deno.test("deed: every signatory and witness needs a mobile", () => {
  const b = deed(); b.recipients[1].mobile = "";
  assert(/mobile number for Wendy/.test(err(b)));
  const c = deed(); c.recipients[0].mobile = "0113 496 0000"; // a landline can't get texts
  assert(/Check the mobile number/.test(err(c)));
});

Deno.test("deed: every signatory needs their own witness", () => {
  const b = deed(); b.recipients.pop();
  assert(/Add a witness for Sam/.test(err(b)));
});

Deno.test("deed: a witness can't share the signatory's phone or email", () => {
  const b = deed(); b.recipients[1].mobile = "07700900001";
  assert(/same mobile number/.test(err(b)));
  const c = deed(); c.recipients[1].email = "sam@example.com";
  assert(/own email/.test(err(c)));
});

Deno.test("deed: the conveyancer's date box is required and signers can't date it", () => {
  const b = deed(); delete (b as Record<string, unknown>).deed_date_field;
  assert(/Place the date box/.test(err(b)));
  const c = deed(); c.recipients[0].fields.push({ type: "date_signed", page: 1, x: 300, y: 100, w: 80, h: 14 });
  assert(/only the conveyancer dates it/.test(err(c)));
});

Deno.test("deed: one deed per envelope", () => {
  const b = deed(); b.documents.push({ title: "Other", path: "u/uploads/b.pdf" });
  assert(/one deed per envelope/.test(validateEnvelope(b, [...A4, ...A4], normaliseMobile).ok ? "" : (validateEnvelope(b, [...A4, ...A4], normaliseMobile) as { error: string }).error));
});

Deno.test("deed: company with two authorised signatories needs no witness", () => {
  const b = { ...deed(), witness_exempt: "company_two_signatories", recipients: [
    { key: "d1", name: "Director One", email: "d1@example.com", mobile: "07700900011", role: "signer", fields: [sig()] },
    { key: "d2", name: "Director Two", email: "d2@example.com", mobile: "07700900012", role: "signer", fields: [sig(200)] },
  ] };
  assert(check(b).ok);
  assert(/two authorised signatories/.test(err({ ...b, recipients: [b.recipients[0]] })));
});

Deno.test("boxes must sit on a real page", () => {
  const b = deed(); b.recipients[0].fields[0] = { ...sig(), page: 3 };
  assert(/page the document doesn't have/.test(err(b)));
  const c = deed(); c.recipients[0].fields[0] = { ...sig(), x: 500 };
  assert(/runs off page/.test(err(c)));
});

Deno.test("standard envelope: no mobile needed unless codes are asked for", () => {
  const b = { kind: "standard", title: "Client care letter", documents: [{ title: "Letter" }],
    recipients: [{ name: "Cara Client", email: "cara@example.com", role: "signer", fields: [sig()] }] };
  const r = check(b);
  assert(r.ok && !r.envelope.needsCodes && r.envelope.deedDate === null);
  assert(/Add a mobile number/.test(err({ ...b, require_code: true })));
});

Deno.test("sequential order puts each witness straight after their signatory", () => {
  const b = deed(); (b as Record<string, unknown>).signing_order = "sequential";
  b.recipients.push({ key: "s2", name: "Sue Seller", email: "sue@example.com", mobile: "07700900003", role: "signer", fields: [sig(300)] });
  b.recipients.push({ key: "w2", name: "Will Witness", email: "will@example.com", mobile: "07700900004", role: "witness", witness_for: "s2", fields: [sig(400)] });
  const r = check(b);
  assert(r.ok);
  assertEquals(r.envelope.recipients.map((x) => [x.key, x.signOrder]), [["s1", 1], ["w1", 2], ["s2", 3], ["w2", 4]]);
});
