// Pages 서버 기능: /api/translate, /api/health → talk/src/worker.js
import { talkApi } from '../../src/worker.js';

export function onRequest({ request, env, params }) {
  const sub = [].concat(params.path || []).join('/');
  return talkApi(request, env, sub);
}
