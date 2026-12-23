// 못 만나는 사람들을 잇는 것: 냄비의 한 그릇 · 대왕버섯 · 소식판 · 저장
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Server, TICK_HZ } from '../src/server.js';
import { MemoryStore } from '../src/store.js';
import { dayOf, SAVE_EVERY } from '../src/world.js';
import { nameKey, nameOk, cleanName } from '../src/names.js';
import { BOSS } from '../src/data.js';
import { getMap, isSolid } from '../src/map.js';
import { SqlStore } from '../worker/src/store.js';
import { sqlState } from '../testlib/durable.js';
import { seeded, rawPlayer } from '../testlib/fake.js';

const DAY = 86400000, T0 = Date.UTC(2027, 0, 4, 3);   // 한국 1월 4일 낮 12시
function make({ store = new MemoryStore(), at = T0, ...o } = {}) {
  const w = { t: at, store };
  w.server = new Server({ rand: seeded(1), store, wall: () => w.t, idleKick: 0, ...o });
  w.run = (sec) => { for (let i = 0; i < sec * TICK_HZ; i++) { w.t += 50; w.server.update(); } };
  w.in = (name, who = 'who-' + name) => rawPlayer(w.server, name, who);
  return w;
}
const toPot = (w, A) => { const o = getMap('town').pot; w.server.moveTo(A.p(), 'town', { x: o.x, y: o.y + 10 }); };
const pot = (A, what) => A.conn.send({ t: 'pot', do: what });
const board = (A) => A.got.filter((m) => m.t === 'board').at(-1);
// 보스 옆에 세우고 n 발 맞힌다
function shoot(w, A, n) {
  const z = w.server.zone('meadow2'), m = z.mobs.get('boss');
  for (let i = 0; i < n && !m.dead; i++) w.server.hitMob(z, m, A.p(), { vx: 1, vy: 0 });
}
const toBoss = (w, A) => { const b = getMap('meadow2').boss; w.server.moveTo(A.p(), 'meadow2', { x: b.x - 60, y: b.y }); };

test('하루는 한국 새벽 5시에 바뀐다', () => {
  const kst = (d, h, m = 0) => Date.UTC(2027, 0, d, h - 9, m);
  assert.equal(dayOf(kst(5, 4, 59)), dayOf(kst(4, 23)));
  assert.equal(dayOf(kst(5, 5)), dayOf(kst(4, 23)) + 1);
});

test('이름: 세계에서 하나뿐이고, 사칭 · 욕은 막고, 이어 온 사람의 새 이름이 안 되면 쓰던 이름 그대로', () => {
  assert.equal(cleanName('  민\u200b수\u0007 <b> '), '민 수 b');
  assert.equal(nameKey('Min Su'), nameKey('ＭＩＮＳＵ'));
  for (const bad of ['주방장', '주 방 장', '운영자', '시1발'.replace('1', ''), 'FUCK you', '...']) assert.equal(nameOk(bad), false, bad);
  assert.ok(nameOk('민수'));
  const w = make();
  const A = w.in('민수');
  assert.deepEqual(w.in('민 수', '다른').got.at(-1), { t: 'bye', why: 'name' });
  assert.deepEqual(w.in('주방장', '사칭').got.at(-1), { t: 'bye', why: 'badname' });
  A.conn.close();
  assert.deepEqual(w.in('민수', '다른').got.at(-1), { t: 'bye', why: 'name' }, '없는 동안에도 이름은 내 것');
  assert.equal(w.in('주방장', 'who-민수').got[0].name, '민수');
  const B = w.in('영희', 'who-민수');
  assert.equal(B.got[0].name, '영희', '이름 바꾸기');
  assert.equal(w.in('민수', '다른').got[0].name, '민수', '비운 이름은 남이 쓸 수 있다');
  assert.match(w.in('', '이름없음').got[0].name, /^손님\d{3,4}$/);
});

test('냄비: 재료 다섯 개로 하루 한 그릇, 남의 것부터 하루 한 그릇, 냄비 곁에서만. 없으면 주방장의 그릇', () => {
  const w = make();
  const A = w.in('하나'), B = w.in('두리');
  A.p().bag = { jelly: 3, cap: 3 };
  A.p().y += 60;
  pot(A, 'leave');
  assert.equal(w.server.world.bowls.length, 0, '멀리서는 안 됨');
  toPot(w, A); toPot(w, B);
  pot(A, 'leave'); pot(A, 'leave');
  assert.equal(w.server.world.bowls.length, 1);
  assert.equal(A.p().bag.jelly + A.p().bag.cap, 1);
  pot(A, 'eat');
  assert.equal(A.p().bowl.name, '주방장', '내 그릇은 내가 못 먹는다');
  assert.equal(w.server.world.bowls.length, 1);
  pot(B, 'leave');
  assert.equal(w.server.world.bowls.length, 1, '재료가 모자람');
  pot(B, 'eat'); pot(B, 'eat');
  assert.equal(B.p().bowl.name, '하나');
  assert.equal(w.server.world.bowls.length, 0);
  // 쓰러질 순간에 한 번 버틴다
  const z = w.server.zone('town');
  B.p().inv = 0; w.server.hurt(z, B.p(), 9999);
  assert.equal(B.p().down, 0); assert.equal(B.p().hp, Math.ceil(B.p().maxhp / 2)); assert.equal(B.p().bowl, null);
  B.p().inv = 0; w.server.hurt(z, B.p(), 9999);
  assert.ok(B.p().down > 0, '한 번뿐');
  w.t += DAY; w.run(4);
  toPot(w, B); pot(B, 'eat');
  assert.equal(B.p().bowl.name, '주방장', '다음 날 다시');
});

test('대왕버섯: 첫 발부터 90초 · 하루 두 번, 레벨과 상관없는 피해, 깎은 만큼 남고, 부순 사람 이름과 함께 다음 부위로', () => {
  const w = make();
  const A = w.in('하나'), B = w.in('두리');
  toBoss(w, A); toBoss(w, B);
  A.p().lvl = 30;
  shoot(w, A, 100);
  const got = BOSS.hp - w.server.world.boss.hp;
  assert.ok(got > 950 && got < 1200, `백 발 ${got}`);
  assert.ok(A.p().fight > 89);
  const calm = () => { for (const X of [A, B]) { Object.assign(X.p(), { hp: X.p().maxhp, inv: 1e9 }); } };   // 시험 동안 안 쓰러지게
  calm(); w.run(BOSS.time + 1);
  assert.equal(A.p().fight, 0);
  assert.equal(w.server.world.boss.hp, BOSS.hp - got, '체력이 다시 차지 않는다');
  shoot(w, A, 5);
  assert.equal(w.server.world.boss.hp, BOSS.hp - got, '끝난 직후 10초는 숨 고르기');
  w.run(BOSS.rest); shoot(w, A, 1);
  assert.equal(A.p().day.tries, 2);
  w.run(BOSS.time + BOSS.rest + 1);
  const hp = w.server.world.boss.hp;
  shoot(w, A, 20);
  assert.equal(w.server.world.boss.hp, hp, '하루 두 번까지');
  w.run(0.05);
  assert.ok(A.notes('tired').some((n) => n[1] === 'tries'));
  // 두리가 마저 부순다
  shoot(w, B, 400);
  assert.deepEqual([w.server.world.boss.part, w.server.world.boss.hp, w.server.world.boss.by], [1, BOSS.hp, [['두리']]]);
  assert.equal(B.p().day.done, 1); assert.equal(B.p().parts, 1); assert.equal(B.p().coins, BOSS.coins);
  shoot(w, B, 20);
  assert.equal(w.server.world.boss.hp, BOSS.hp, '부순 날은 거기까지');
  // 다음 날 둘이 같이 갓, 그다음 날 몸 → 다음 버섯
  w.t += DAY; w.run(BOSS.rest + 1);
  shoot(w, A, 30); shoot(w, B, 400);
  assert.deepEqual(w.server.world.boss.by[1].sort(), ['두리', '하나'], '같이 싸우면 둘 다');
  w.t += DAY; w.run(BOSS.rest + 1);
  shoot(w, A, 400);
  assert.deepEqual([w.server.world.boss.n, w.server.world.boss.part, w.server.world.boss.by], [2, 0, []]);
  assert.ok(w.server.zone('meadow2').mobs.get('boss').dead);
  w.run(BOSS.again + 1);
  assert.equal(w.server.zone('meadow2').mobs.get('boss').dead, 0);
  assert.equal(w.server.zone('meadow2').mobs.get('boss').hp, BOSS.hp);
});

test('소식판: 내 그릇을 먹은 사람이 무엇을 했는지 → 세계에 있던 일. 이미 본 것은 다시 안 나온다', () => {
  const w = make();
  const A = w.in('하나');
  assert.equal(A.got[0].back, 0);
  toPot(w, A); A.p().bag = { jelly: 5 }; pot(A, 'leave'); A.conn.close();
  w.t += 3 * 3600000;
  const B = w.in('두리');
  toPot(w, B); pot(B, 'eat'); toBoss(w, B); shoot(w, B, 400);
  w.server.hurt(w.server.zone('meadow2'), Object.assign(B.p(), { inv: 0 }), 9999);
  B.conn.close();
  w.t += 3600000;
  const A2 = w.in('하나'), b = board(A2);
  assert.equal(b.mine.length, 1);
  assert.deepEqual([b.mine[0].name, b.mine[0].broke, b.mine[0].saved], ['두리', [0], 1]);
  assert.deepEqual(b.log.map((e) => [e.k, e.i, e.names]), [['part', 0, ['두리']]]);
  assert.deepEqual([b.boss.part, b.boss.by], [1, [['두리']]]);
  A2.conn.close(); w.t += 60000;
  const c = board(w.in('하나'));
  assert.deepEqual([c.mine, c.log], [[], []]);
});

test('저장: 서버가 꺼졌다 켜져도 캐릭터 · 그릇 · 보스 · 도전 횟수가 그대로고, 저장이 실패하면 적었다고 하지 않는다', async () => {
  const state = await sqlState();
  const w = make({ store: new SqlStore(state.storage) });
  const A = w.in('하나'), B = w.in('두리');
  A.p().bag = { fluff: 6 }; toPot(w, A); pot(A, 'leave');
  toBoss(w, B); shoot(w, B, 50);
  B.p().inv = 1e9;
  const hp = w.server.world.boss.hp;
  w.run(SAVE_EVERY + 0.1);
  const n = state.stat.rows;
  w.run(SAVE_EVERY);   // 가만히 있는 하나는 적지 않는다 (두리는 남은 시간이 흐른다)
  assert.ok(state.stat.rows - n <= 2, `적은 줄 ${state.stat.rows - n}`);
  // 갑자기 꺼짐
  const v = make({ store: new SqlStore(state.storage), at: w.t });
  const A2 = v.in('하나'), B2 = v.in('두리');
  assert.equal(A2.p().bag.fluff, 1); assert.equal(A2.p().day.left, 1);
  assert.equal(v.server.world.bowls[0].name, '하나');
  assert.equal(v.server.world.boss.hp, hp);
  assert.equal(B2.p().day.tries, 1);
  assert.ok(B2.p().fight > 60 && B2.p().fight < 81, '도전 시간도 이어진다');
  // 디스크가 말을 안 들음: 그릇을 뒀는데 못 적었다 → 둘 다 안 적힌 채로 남고, 30초 지나면 모두 내보낸다
  const real = state.storage.transactionSync;
  state.storage.transactionSync = (f) => real(() => { f(); throw new Error('disk'); });
  B2.p().bag = { cap: 5 }; toPot(v, B2); pot(B2, 'leave');
  assert.ok(v.server.failing);
  const s = new SqlStore({ sql: state.storage.sql, transactionSync: real });
  assert.equal(s.world().bowls.length, 1); assert.equal(s.load('who-두리').day.left, 0);
  assert.deepEqual(v.in('세찌').got.at(-1), { t: 'bye', why: 'save' }, '그동안 새로 들어오지 못한다');
  v.run(5);
  assert.equal(v.server.players.size, 2);
  v.run(30);
  assert.deepEqual(B2.got.at(-1), { t: 'bye', why: 'save' });
  assert.equal(v.server.players.size, 0);
  // 되살아나면 밀린 것을 적는다
  state.storage.transactionSync = real;
  v.server.commit();
  assert.equal(s.load('who-두리').day.left, 1); assert.equal(s.world().bowls.length, 2);
});

test('저장소: 메모리와 SQLite 가 같은 답을 하고, 이름을 맞바꿔도 되고, 버려진 캐릭터만 치운다', async () => {
  const state = await sqlState();
  const c = (who, key, o = {}) => ({ who, nameKey: key, name: key, lvl: 1, exp: 0, seen: 1000, ...o });
  for (const s of [new MemoryStore(), new SqlStore(state.storage)]) {
    assert.equal(s.load('a'), null); assert.equal(s.owner('x'), null); assert.equal(s.world(), null);
    s.commit({ chars: [c('a', 'x'), c('b', 'y')], world: { z: 1 } });
    s.commit({ chars: [c('a', 'y'), c('b', 'x', { exp: 5 })] });
    assert.deepEqual([s.owner('x'), s.owner('y'), s.world().z, s.load('b')], ['b', 'a', 1, c('b', 'x', { exp: 5 })]);
  }
  const s = new SqlStore(state.storage);
  s.sweep(1000 + 31 * DAY);
  assert.deepEqual([s.load('a'), s.load('b')?.exp], [null, 5]);
});

test('보스 자리는 비어 있고 (몸이 걸리지 않게), 냄비 곁에 설 수 있다', () => {
  const m = getMap('meadow2'), { x, y } = m.boss;
  for (let dy = -56; dy <= 56; dy += 8) for (let dx = -88; dx <= 80; dx += 8) if ((dx / 100) ** 2 + (dy / 72) ** 2 < 1) assert.ok(!isSolid(m, Math.floor((x + dx) / 16), Math.floor((y + dy) / 16)), `${dx},${dy}`);
  for (const s of m.spawns) assert.ok(Math.hypot(s.x - x, s.y - y) > 160);
  assert.equal(m.spawns.length, 10);
  const p = getMap('town').pot;
  assert.ok(!isSolid(getMap('town'), Math.floor(p.x / 16), Math.floor((p.y + 8) / 16)));
});
