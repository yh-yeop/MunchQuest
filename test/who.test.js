// 기기 열쇠(이어하기 코드): 모양 · 손으로 친 것 읽기 · 같이 쓰는 PC
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newKey, parseKey, showKey, createWho } from '../src/who.js';

const area = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k), m }; };

test('열쇠: 12글자이고 모든 글자가 고르게 나온다. 보기 좋게 끊어 쓰고, 대충 쳐도 읽는다', () => {
  const n = {};
  for (let i = 0; i < 3000; i++) { const k = newKey(); assert.equal(parseKey(k), k); for (const c of k) n[c] = (n[c] || 0) + 1; }
  const v = Object.values(n);
  assert.equal(v.length, 31);
  assert.ok(Math.max(...v) / Math.min(...v) < 1.35, `${Math.min(...v)}~${Math.max(...v)}`);
  assert.equal(showKey('ABCDEFGHJKMN'), 'ABCD-EFGH-JKMN');
  assert.equal(parseKey(' abcd-efgh jkmn '), 'ABCDEFGHJKMN');
  for (const bad of ['', null, 'ABCD', 'ABCDEFGHJKM0', 'ABCDEFGHJKMNP', '<script>']) assert.equal(parseKey(bad), null);
});

test('보통은 이 기기에 남고, 같이 쓰는 PC면 탭에만 남는다. 코드를 넣으면 그 캐릭터가 된다', () => {
  const local = area(), session = area();
  const w = createWho({ local, session });
  assert.equal(w.known, false);
  const k = w.key;
  assert.equal(local.getItem('munch:key'), k);
  assert.equal(createWho({ local, session }).key, k);
  w.setShared(true);
  assert.equal(local.getItem('munch:key'), null);
  assert.equal(createWho({ local, session }).key, k, '새로 고침해도 이 탭에선 그대로');
  assert.equal(createWho({ local, session: area() }).known, false, '탭을 닫으면 없다');
  assert.equal(w.use('엉터리'), false);
  assert.equal(w.key, k);
  assert.equal(w.use('zzzz-zzzz-zzzz'), true);
  assert.equal(session.getItem('munch:key'), 'ZZZZZZZZZZZZ');
  // 저장이 막힌 브라우저에서도 이 탭 동안은 같은 열쇠
  const no = { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); }, removeItem() { throw new Error('x'); } };
  const b = createWho({ local: no, session: no });
  assert.equal(b.key, b.key);
});
