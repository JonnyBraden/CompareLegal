// Run: node --test tests/calc.test.mjs
// Checks site/calc.js against the official-rate test vectors in tests/calc_vectors.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const C = require('../site/calc.js');
const R = JSON.parse(readFileSync(new URL('../site/rates.json', import.meta.url)));
const vectors = JSON.parse(readFileSync(new URL('./calc_vectors.json', import.meta.url)));

for (const v of vectors) {
  test(v.case, () => {
    const out = C[v.fn](R, v.price, v.opts);
    const got = typeof out === 'number' ? out : out.tax;
    assert.equal(got, v.expect);
  });
}

test('band edges never go backwards', () => {
  for (const fn of ['sdlt', 'lbtt', 'ltt']) {
    let prev = -1;
    for (let p = 0; p <= 2000000; p += 1000) {
      const t = C[fn](R, p, { buyer: 'moving' }).tax;
      assert.ok(t >= prev, `${fn} at ${p}`);
      prev = t;
    }
  }
});
