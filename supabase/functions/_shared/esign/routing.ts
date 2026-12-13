// Who may sign an envelope now — ported from the SignuDoc reference
// (src/lib/routing.ts), with statuses aligned to Scriptum's signing_recipients.
//
// - "any": every signer holds a live link from the moment it is sent and signs
//   whenever they like.
// - "sequential": one after another by sign_order; nobody's turn starts until
//   everyone before them has signed.
//
// Witnesses are recipients with witnessForRecipientId set. Under both orders a
// witness's turn starts only once the signer they witness has signed; in
// "sequential" they sit straight after that signer in sign_order.
//
// The envelope is finished when every signer and witness has signed. "cc"
// recipients never sign and are ignored by the routing.

export type SigningOrder = "any" | "sequential";
export type RecipientStatus = "pending" | "sent" | "viewed" | "signed" | "declined";

export type RoutingRecipient = {
  id: string;
  role: "signer" | "witness" | "cc";
  signOrder: number;
  status: RecipientStatus;
  witnessForRecipientId?: string | null;
};

const SIGNING_ROLES = new Set(["signer", "witness"]);

export function isWitness(recipient: RoutingRecipient): boolean {
  return Boolean(recipient.witnessForRecipientId);
}

/** The recipients that must sign for the envelope to complete (not cc). */
function signingRecipients<T extends RoutingRecipient>(recipients: readonly T[]): T[] {
  return recipients.filter((r) => SIGNING_ROLES.has(r.role));
}

/** Has every signer/witness's turn-dependency been met for this recipient? */
export function turnHasCome(
  recipient: RoutingRecipient,
  recipients: readonly RoutingRecipient[],
  order: SigningOrder,
): boolean {
  const byId = new Map(recipients.map((r) => [r.id, r]));

  if (recipient.witnessForRecipientId) {
    const principal = byId.get(recipient.witnessForRecipientId);
    if (principal?.status !== "signed") return false;
  }

  if (order === "sequential") {
    return signingRecipients(recipients)
      .filter((r) => r.id !== recipient.id && r.signOrder < recipient.signOrder)
      .every((before) => before.status === "signed");
  }

  return true;
}

/**
 * The still-"pending" recipients whose turn has come: issue links to these and
 * email them, then mark them "sent".
 */
export function recipientsToNotify<T extends RoutingRecipient>(
  recipients: readonly T[],
  order: SigningOrder,
): T[] {
  return signingRecipients(recipients)
    .filter((r) => r.status === "pending" && turnHasCome(r, recipients, order))
    .sort((a, b) => a.signOrder - b.signOrder || a.id.localeCompare(b.id));
}

/** May this recipient sign right now (link live and turn arrived)? */
export function canSignNow(
  recipient: RoutingRecipient,
  recipients: readonly RoutingRecipient[],
  order: SigningOrder,
): boolean {
  if (!SIGNING_ROLES.has(recipient.role)) return false;
  if (recipient.status !== "sent" && recipient.status !== "viewed") return false;
  return turnHasCome(recipient, recipients, order);
}

/** True when nobody is left to sign. */
export function everyoneHasSigned(recipients: readonly RoutingRecipient[]): boolean {
  const signing = signingRecipients(recipients);
  return signing.length > 0 && signing.every((r) => r.status === "signed");
}

/** The recipients as they will be once `recipientId` has signed. */
export function withSigned<T extends RoutingRecipient>(
  recipients: readonly T[],
  recipientId: string,
): T[] {
  return recipients.map((r) =>
    r.id === recipientId ? { ...r, status: "signed" as const } : r,
  );
}
