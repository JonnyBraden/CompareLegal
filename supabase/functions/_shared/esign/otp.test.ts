import { assert, assertEquals } from "jsr:@std/assert@1";
import { codeMatches, hashCode, maskMobile, newCode, normaliseMobile, sendAllowed, MAX_SENDS_PER_HOUR } from "./otp.ts";

Deno.test("UK mobiles are normalised to E.164 and landlines refused", () => {
  assertEquals(normaliseMobile("07700 900123"), "+447700900123");
  assertEquals(normaliseMobile("+44 (0)7700 900123"), "+447700900123");
  assertEquals(normaliseMobile("0044 7700 900123"), "+447700900123");
  assertEquals(normaliseMobile("+353 85 123 4567"), "+353851234567");
  assertEquals(normaliseMobile("020 7946 0000"), null);
  assertEquals(normaliseMobile("+44 20 7946 0000"), null);
  assertEquals(normaliseMobile("nonsense"), null);
});

Deno.test("codes are six digits and checked by HMAC", () => {
  for (let i = 0; i < 50; i++) assert(/^\d{6}$/.test(newCode()));
  const h = hashCode("123456", "rec-1", "s".repeat(32));
  assert(codeMatches("123456", "rec-1", "s".repeat(32), h));
  assert(!codeMatches("123457", "rec-1", "s".repeat(32), h));
  assert(!codeMatches("123456", "rec-2", "s".repeat(32), h), "a code is tied to its recipient");
  assert(!codeMatches("12345", "rec-1", "s".repeat(32), h));
});

Deno.test("sends are limited per hour", () => {
  const now = Date.parse("2026-12-14T10:00:00Z");
  let s = sendAllowed(0, null, now);
  for (let i = 1; i < MAX_SENDS_PER_HOUR; i++) { assert(s.ok); s = sendAllowed(s.sends, s.windowStart, now + i * 1000); }
  assert(s.ok);
  assert(!sendAllowed(s.sends, s.windowStart, now + 60_000).ok);
  assert(sendAllowed(s.sends, s.windowStart, now + 3601_000).ok, "the window resets after an hour");
});

Deno.test("masked mobile shows only the last four digits", () => {
  assertEquals(maskMobile("+447700900123"), "+44 •••• ••0123");
});
