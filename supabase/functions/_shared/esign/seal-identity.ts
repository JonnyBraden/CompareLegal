// The per-firm document seal: an RSA key made on first use, its private half
// encrypted at rest with ESIGN_SECRET, and a self-signed certificate in the
// firm's name. A PDF reader reports the document as unchanged since sealing
// (the signer shows as "unknown" until a trusted certificate is added).
// Ported from Scriptum.

import forge from "npm:node-forge@1.4.3";
import { createSelfSignedSealIdentity, type SealIdentity } from "./seal.ts";
import { decryptSecret, encryptSecret } from "./crypto.ts";
import type { Svc } from "./http.ts";

export function esignSecret(): string {
  const s = Deno.env.get("ESIGN_SECRET");
  if (!s || s.length < 32) throw new Error("ESIGN_SECRET not configured (needs at least 32 characters).");
  return s;
}

export async function getOrCreateSealIdentity(svc: Svc, firmId: string, firmName: string): Promise<SealIdentity> {
  const read = async () => (await svc.from("esign_seal_keys")
    .select("certificate_chain_pem, encrypted_private_key")
    .eq("firm_id", firmId).is("retired_at", null).maybeSingle()).data;
  const existing = await read();
  if (existing?.encrypted_private_key) {
    return { certificateChainPem: existing.certificate_chain_pem, privateKeyPem: await decryptSecret(existing.encrypted_private_key, esignSecret()) };
  }
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const privateKeyPem = forge.pki.privateKeyToPem(keys.privateKey);
  const commonName = `${firmName} document seal`.slice(0, 64);
  const identity = createSelfSignedSealIdentity({
    commonName, organization: firmName, privateKeyPem, publicKeyPem: forge.pki.publicKeyToPem(keys.publicKey),
  });
  const { error } = await svc.from("esign_seal_keys").insert({
    firm_id: firmId, certificate_chain_pem: identity.certificateChainPem, common_name: commonName,
    encrypted_private_key: await encryptSecret(privateKeyPem, esignSecret()),
  });
  if (error) {
    // Another request made the key first: use that one.
    const raced = await read();
    if (raced?.encrypted_private_key) {
      return { certificateChainPem: raced.certificate_chain_pem, privateKeyPem: await decryptSecret(raced.encrypted_private_key, esignSecret()) };
    }
    throw error;
  }
  return { certificateChainPem: identity.certificateChainPem, privateKeyPem };
}
