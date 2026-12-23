// 예전 나만의 통역 주소(/talk/…)는 새 주소로 넘겨요
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';

const env = { ASSETS: { fetch: async (req) => new Response('asset:' + new URL(req.url).pathname) } };
const go = (path) => worker.fetch(new Request('https://x.dev' + path, { redirect: 'manual' }), env);

test('/talk, /talk/ → 새 주소 첫 화면', async () => {
  for (const p of ['/talk', '/talk/']) {
    const r = await go(p);
    assert.equal(r.status, 302);
    assert.equal(r.headers.get('location'), 'https://dongsitongyeok.premiumjin56.workers.dev/');
  }
});

test('/talk/뒤 경로와 물음표 뒤도 그대로', async () => {
  const r = await go('/talk/app.js?v=2');
  assert.equal(r.headers.get('location'), 'https://dongsitongyeok.premiumjin56.workers.dev/app.js?v=2');
});

test('멀티뷰 화면은 그대로', async () => {
  assert.equal(await (await go('/app.js')).text(), 'asset:/app.js');
  assert.equal(await (await go('/talking')).text(), 'asset:/talking');
});
