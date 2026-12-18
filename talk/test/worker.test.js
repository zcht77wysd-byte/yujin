import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';

function env(run) {
  const calls = [];
  return {
    calls,
    ASSETS: { fetch: async () => new Response('page') },
    AI: { run: async (model, input) => { calls.push({ model, input }); return run ? run(input) : { translated_text: `[${input.target_lang}] ${input.text}` }; } },
  };
}
const post = (e, body, headers = {}) => worker.fetch(new Request('https://talk.test/api/translate', {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
}), e);

test('한 번에 두 언어로 번역', async () => {
  const e = env();
  const r = await post(e, { text: ' 안녕하세요 ', from: 'ko', to: ['en', 'zh'] });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, out: { en: '[en] 안녕하세요', zh: '[zh] 안녕하세요' } });
  assert.equal(e.calls.length, 2);
  assert.equal(e.calls[0].model, '@cf/meta/m2m100-1.2b');
  assert.deepEqual(e.calls.map((c) => c.input.source_lang), ['ko', 'ko']);
});

test('잘못된 요청', async () => {
  const e = env();
  assert.equal((await post(e, { text: '', from: 'ko', to: ['en'] })).status, 400);
  assert.equal((await post(e, { text: 'x', from: 'ja', to: ['en'] })).status, 400);
  assert.equal((await post(e, { text: 'x', from: 'ko', to: ['ko'] })).status, 400);
  assert.equal((await post(e, { text: 'x'.repeat(601), from: 'ko', to: ['en'] })).status, 413);
  assert.equal((await post(e, { text: 'x', from: 'ko', to: ['en'] }, { origin: 'https://evil.example' })).status, 403);
  const g = await worker.fetch(new Request('https://talk.test/api/translate'), e);
  assert.equal(g.status, 405);
});

test('무료 한도를 넘으면 429, 그 밖의 실패는 502', async () => {
  const q = await post(env(() => { throw new Error('AiError: 4006: you have used up your daily free allocation of 10,000 neurons'); }), { text: '你好', from: 'zh', to: ['en'] });
  assert.equal(q.status, 429);
  assert.equal((await q.json()).error, 'quota');
  const f = await post(env(() => { throw new Error('boom'); }), { text: '你好', from: 'zh', to: ['ko'] });
  assert.equal(f.status, 502);
});

test('화면 파일은 ASSETS로', async () => {
  const r = await worker.fetch(new Request('https://talk.test/'), env());
  assert.equal(await r.text(), 'page');
});

test('코드로 안 되면 언어 이름으로 다시', async () => {
  const seen = [];
  const env = {
    AI: { run: async (m, i) => { seen.push(i.target_lang); if (i.target_lang === 'en') throw new Error('bad lang'); return { translated_text: 'Hello' }; } },
  };
  const r = await worker.fetch(new Request('https://t.dev/api/translate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '안녕', from: 'ko', to: ['en'] }) }), env);
  assert.deepEqual(await r.json(), { ok: true, out: { en: 'Hello' } });
  assert.deepEqual(seen, ['en', 'english']);
});

test('한도 초과는 다시 하지 않고 quota', async () => {
  let n = 0;
  const env = { AI: { run: async () => { n++; throw new Error('4006: you have used up your daily free allocation of 10,000 neurons'); } } };
  const r = await worker.fetch(new Request('https://t.dev/api/translate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '안녕', from: 'ko', to: ['en'] }) }), env);
  assert.equal(r.status, 429);
  assert.equal(n, 1);
});
