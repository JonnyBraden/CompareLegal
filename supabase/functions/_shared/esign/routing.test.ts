import { assertEquals } from "jsr:@std/assert@1";
import {
  canSignNow,
  everyoneHasSigned,
  recipientsToNotify,
  turnHasCome,
  type RoutingRecipient,
} from "./routing.ts";

function r(p: Partial<RoutingRecipient> & { id: string }): RoutingRecipient {
  return { role: "signer", signOrder: 1, status: "pending", witnessForRecipientId: null, ...p };
}

Deno.test("any-order: every signer is notified at once; a cc never signs", () => {
  const rs = [r({ id: "a" }), r({ id: "b" }), r({ id: "c", role: "cc" })];
  assertEquals(recipientsToNotify(rs, "any").map((x) => x.id), ["a", "b"]);
  assertEquals(canSignNow({ ...rs[2], status: "sent" }, rs, "any"), false);
});

Deno.test("sequential: only the first is notified; the second waits", () => {
  const rs = [r({ id: "a", signOrder: 1 }), r({ id: "b", signOrder: 2 })];
  assertEquals(recipientsToNotify(rs, "sequential").map((x) => x.id), ["a"]);
  // Once a has signed, b's turn comes.
  const after = [{ ...rs[0], status: "signed" as const }, rs[1]];
  assertEquals(recipientsToNotify(after, "sequential").map((x) => x.id), ["b"]);
});

Deno.test("witness waits for its principal under both orders", () => {
  const principal = r({ id: "p", signOrder: 1 });
  const witness = r({ id: "w", role: "witness", signOrder: 2, witnessForRecipientId: "p" });
  const rs = [principal, witness];
  // Before the principal signs, the witness's turn has not come.
  assertEquals(turnHasCome(witness, rs, "any"), false);
  // After the principal signs, it has.
  const after = [{ ...principal, status: "signed" as const }, witness];
  assertEquals(turnHasCome(after[1], after, "any"), true);
  assertEquals(turnHasCome(after[1], after, "sequential"), true);
});

Deno.test("everyoneHasSigned ignores cc and needs ≥1 signer", () => {
  assertEquals(everyoneHasSigned([r({ id: "c", role: "cc" })]), false);
  assertEquals(
    everyoneHasSigned([
      r({ id: "a", status: "signed" }),
      r({ id: "w", role: "witness", status: "signed", witnessForRecipientId: "a" }),
      r({ id: "c", role: "cc", status: "sent" }),
    ]),
    true,
  );
  assertEquals(everyoneHasSigned([r({ id: "a", status: "signed" }), r({ id: "b" })]), false);
});

Deno.test("canSignNow needs a live link and the turn arrived", () => {
  const rs = [r({ id: "a", signOrder: 1, status: "sent" }), r({ id: "b", signOrder: 2, status: "sent" })];
  assertEquals(canSignNow(rs[0], rs, "sequential"), true);
  assertEquals(canSignNow(rs[1], rs, "sequential"), false); // waits for a
  assertEquals(canSignNow({ ...rs[0], status: "pending" }, rs, "any"), false); // no link yet
});
