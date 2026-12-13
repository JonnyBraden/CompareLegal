// Shared bits for the esign-* edge functions: CORS, JSON replies, the service
// client, the caller's IP and user agent, and the firm gate.
import { createClient } from "npm:@supabase/supabase-js@2";

export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

// deno-lint-ignore no-explicit-any
export type Svc = any;

export function serviceClient(): Svc {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function clientMeta(req: Request): { ip: string | null; ua: string | null } {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
  const ua = req.headers.get("user-agent")?.slice(0, 300) || null;
  return { ip, ua };
}

export type Firm = { id: string; name: string; email: string; phone: string; logo_url: string | null; reg_no: string };
export type FirmGate =
  | { ok: true; uid: string; email: string; firm: Firm }
  | { ok: false; status: number; error: string };

/**
 * The signed-in firm behind this request, with e-signing switched on for it.
 * One Compare Legal account is one firm (firms.owner).
 */
export async function requireEsignFirm(req: Request, svc: Svc): Promise<FirmGate> {
  const auth = req.headers.get("authorization") ?? "";
  const jwt = auth.replace(/^Bearer\s+/i, "");
  if (!jwt) return { ok: false, status: 401, error: "Please sign in again." };
  const { data: u, error } = await svc.auth.getUser(jwt);
  if (error || !u?.user) return { ok: false, status: 401, error: "Please sign in again." };
  const { data: firm } = await svc.from("firms").select("id, name, email, phone, logo_url, reg_no, sample")
    .eq("owner", u.user.id).maybeSingle();
  if (!firm || firm.sample) return { ok: false, status: 403, error: "No firm is linked to this account." };
  const { data: tools } = await svc.from("firm_tools").select("premium").eq("firm_id", firm.id).maybeSingle();
  if (!tools?.premium) return { ok: false, status: 403, error: "E-signing isn't switched on for your firm yet." };
  return { ok: true, uid: u.user.id, email: u.user.email ?? "", firm };
}

export async function audit(
  svc: Svc, envelopeId: string, type: string,
  extra: { recipientId?: string | null; actorEmail?: string | null; ip?: string | null; ua?: string | null; data?: Record<string, unknown> } = {},
): Promise<void> {
  const { error } = await svc.rpc("esign_append_audit", {
    p_envelope_id: envelopeId, p_type: type, p_recipient_id: extra.recipientId ?? null,
    p_actor_email: extra.actorEmail ?? null, p_ip: extra.ip ?? null, p_ua: extra.ua ?? null, p_data: extra.data ?? {},
  });
  if (error) throw new Error(`audit failed: ${error.message}`);
}

export const BUCKET = "esign";
