// Run: node --experimental-strip-types --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../supabase/functions/premium-tools/handler.ts';
import { classify } from '../supabase/functions/premium-tools/tracker.ts';

const USERS: Record<string, string> = { 'jwt-premium': 'u1', 'jwt-free': 'u2', 'jwt-nofirm': 'u3', 'jwt-sample': 'u4' };
const TABLES: any = {
  firms: [
    { id: 'premium-firm', name: 'Premium & Co', owner: 'u1', sample: false },
    { id: 'free-firm', name: 'Free LLP', owner: 'u2', sample: false },
    { id: 'sample-firm', name: 'Sample', owner: 'u4', sample: true },
  ],
  firm_tools: [{ firm_id: 'premium-firm', premium: true }, { firm_id: 'sample-firm', premium: true }],
};
function fakeDb() {
  return {
    from(name: string) {
      const filters: [string, unknown][] = [];
      const q: any = {
        select() { return q; },
        eq(k: string, v: unknown) { filters.push([k, v]); return q; },
        async maybeSingle() { return { data: TABLES[name].find((r: any) => filters.every(([k, v]) => r[k] === v)) ?? null, error: null }; },
      };
      return q;
    },
  };
}
const deps = { db: fakeDb(), getUser: async (jwt: string) => (USERS[jwt] ? { id: USERS[jwt] } : null) };
const call = (jwt: string | null, body: unknown) => handle(new Request('https://x/premium-tools', {
  method: 'POST', headers: { 'content-type': 'application/json', ...(jwt ? { authorization: `Bearer ${jwt}` } : {}) }, body: JSON.stringify(body),
}), deps);

test('no token or a bad token is refused', async () => {
  assert.equal((await call(null, { action: 'status' })).status, 401);
  assert.equal((await call('nope', { action: 'status' })).status, 401);
});

test('status tells each firm whether it is Premium', async () => {
  assert.deepEqual(await (await call('jwt-premium', { action: 'status' })).json(), { premium: true });
  assert.deepEqual(await (await call('jwt-free', { action: 'status' })).json(), { premium: false });
});

test('free firms cannot use any Premium action', async () => {
  for (const action of ['pack', 'classify']) {
    const r = await call('jwt-free', { action, input: { name: 'A' }, text: 'searches' });
    assert.equal(r.status, 403);
    const b = await r.json();
    assert.equal(b.premium, false);
    assert.equal(b.text, undefined);
  }
});

test('accounts without a real firm are refused, even if flagged', async () => {
  assert.equal((await call('jwt-nofirm', { action: 'pack' })).status, 403);
  assert.equal((await call('jwt-sample', { action: 'pack' })).status, 403);
});

test('Premium firms get a matter pack with their name', async () => {
  const r = await call('jwt-premium', { action: 'pack', input: { name: 'Ada Lovelace', purchase: true, purchaseAddress: '1 High St', jurisdiction: 'Scotland' } });
  assert.equal(r.status, 200);
  const { text } = await r.json();
  assert.match(text, /MATTER PACK – PURCHASE/);
  assert.match(text, /Generated for Premium & Co/);
  assert.match(text, /JURISDICTION: Scotland/);
  assert.match(text, /PURCHASE ADDRESS:\n1 High St/);
});

test('Premium firms can use the stage tracker', async () => {
  const r = await call('jwt-premium', { action: 'classify', text: 'Searches are back', stage: 0 });
  assert.deepEqual(await r.json(), { stage: 1, message: 'Searches detected – stage advanced.' });
});

test('tracker never goes backwards and clamps bad input', () => {
  assert.equal(classify('search results', 3).stage, 3);
  assert.equal(classify('we exchanged? exchange today', 3).stage, 4);
  assert.equal(classify('completion', 99).stage, 5);
  assert.equal(classify(null, 'x').stage, 0);
});

test('unknown actions and bad JSON are rejected', async () => {
  assert.equal((await call('jwt-premium', { action: 'nope' })).status, 400);
  const r = await handle(new Request('https://x', { method: 'POST', headers: { authorization: 'Bearer jwt-premium' }, body: '{' }), deps);
  assert.equal(r.status, 400);
});
