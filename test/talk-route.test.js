// 나만의 통역(/talk/)이 멀티뷰 서버 안에서 제대로 이어지는지
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';

const env = (calls = []) => ({
  ASSETS: { fetch: async (req) => new Response('asset:' + new URL(req.url).pathname) },
  AI: { run: async (model, input) => { calls.push([model, input]); return { translated_text: input.target_lang + ':' + input.text }; } },
});
const post = (path, body, origin = 'https://x.dev') => new Request('https://x.dev' + path, {
  method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(body),
});

test('/talk/api/translate → 통역 서버 번역', async () => {
  const calls = [];
  const r = await worker.fetch(post('/talk/api/translate', { text: '안녕하세요', from: 'ko', to: ['en', 'zh'] }), env(calls));
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, out: { en: 'en:안녕하세요', zh: 'zh:안녕하세요' } });
  assert.equal(calls.length, 2);
  assert.equal(calls[0][0], '@cf/meta/m2m100-1.2b');
});

test('/talk/api/health, 없는 이름', async () => {
  assert.deepEqual(await (await worker.fetch(new Request('https://x.dev/talk/api/health'), env())).json(), { ok: true, ai: true });
  assert.equal((await worker.fetch(new Request('https://x.dev/talk/api/nope'), env())).status, 404);
});

test('다른 사이트에서 부르면 막음', async () => {
  const r = await worker.fetch(post('/talk/api/translate', { text: 'a', from: 'ko', to: ['en'] }, 'https://evil.example'), env());
  assert.equal(r.status, 403);
});

test('/talk/ 화면 파일은 그대로 보냄', async () => {
  assert.equal(await (await worker.fetch(new Request('https://x.dev/talk/app.js'), env())).text(), 'asset:/talk/app.js');
});
