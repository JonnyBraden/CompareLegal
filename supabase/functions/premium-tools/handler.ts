// Premium tools for firms: every request must come from a signed-in firm whose
// firm_tools.premium flag is on. Free firms only get { premium: false } back.
import { buildPack, type PackInput } from './pack.ts';
import { classify } from './tracker.ts';

export const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

export type Deps = {
  // deno-lint-ignore no-explicit-any
  db: any;
  getUser: (jwt: string) => Promise<{ id: string } | null>;
};

export async function premiumFirm(req: Request, deps: Deps) {
  const jwt = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!jwt) return { status: 401, error: 'Please sign in again.' } as const;
  const user = await deps.getUser(jwt);
  if (!user) return { status: 401, error: 'Please sign in again.' } as const;
  const { data: firm } = await deps.db.from('firms').select('id, name, sample').eq('owner', user.id).maybeSingle();
  if (!firm || firm.sample) return { status: 403, error: 'No firm is linked to this account.' } as const;
  const { data: tools } = await deps.db.from('firm_tools').select('premium').eq('firm_id', firm.id).maybeSingle();
  return { firm, premium: tools?.premium === true } as const;
}

export async function handle(req: Request, deps: Deps): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: 'Bad request' }, 400); }

  const gate = await premiumFirm(req, deps);
  if ('error' in gate) return json({ error: gate.error }, gate.status);
  if (body.action === 'status') return json({ premium: gate.premium });
  if (!gate.premium) return json({ error: 'This is a Premium tool. It is not switched on for your firm.', premium: false }, 403);

  switch (body.action) {
    case 'pack':
      return json({ text: buildPack((body.input ?? {}) as PackInput, gate.firm.name) });
    case 'classify':
      return json(classify(body.text, body.stage));
    default:
      return json({ error: 'Unknown action' }, 400);
  }
}
