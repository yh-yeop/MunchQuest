// worker/ (Cloudflare Worker + Durable Object) 를 가짜 WebSocketPair 로 돌려 본다
import { test } from 'node:test';
import assert from 'node:assert/strict';

class FakeSocket {
  constructor() { this.l = {}; this.sent = []; this.closed = null; }
  accept() { this.accepted = true; }
  addEventListener(t, f) { (this.l[t] ||= []).push(f); }
  send(d) { if (this.closed) throw new Error('closed'); this.sent.push(JSON.parse(d)); }
  close(code, reason) { if (this.closed) throw new Error('already closed'); this.closed = { code, reason }; }
  emit(t, e = {}) { for (const f of this.l[t] || []) f(e); }
  msg(m) { this.emit('message', { data: typeof m === 'string' ? m : JSON.stringify(m) }); }
}
let lastPair = null;
globalThis.WebSocketPair = class { constructor() { this[0] = new FakeSocket(); this[1] = new FakeSocket(); lastPair = this; } };
const { sqlState } = await import('../testlib/durable.js');
const { default: worker, Room, whoOf, DAY_LIMIT } = await import('../worker/src/index.js');

// Node 의 Response 는 101 을 못 만들어서 Room.fetch 동안만 바꿔 끼운다
async function openSocket(room) {
  const Real = globalThis.Response;
  globalThis.Response = class { constructor(body, init) { Object.assign(this, init); } };
  try {
    const res = await room.fetch();
    assert.equal(res.status, 101);
    return lastPair[1];   // 서버 쪽 소켓
  } finally { globalThis.Response = Real; }
}

const settle = () => new Promise((r) => setImmediate(r));
// 인사하고 열쇠 확인(해시)이 끝날 때까지
async function hello(s, name, key = (name + 'AAAAAAAAAAAA').slice(0, 12)) { s.msg({ t: 'hello', name, key }); while (!s.sent.length) await settle(); return s; }

test('Worker: 경로 · 업그레이드 · 출처를 검사하고 누구나 같은 세계 하나로 보낸다', async () => {
  const picked = [];
  const env = { ROOMS: { idFromName: (n) => n, get: (id, opt) => ({ fetch: () => { picked.push([id, opt.locationHint]); return new Response('ok'); } }) } };
  const req = (path, headers = {}) => new Request(`https://w.example${path}`, { headers });
  assert.equal((await worker.fetch(req('/'), env)).status, 200);
  assert.equal((await worker.fetch(req('/room/ABCD', { Upgrade: 'websocket' }), env)).status, 404, '옛 방 주소');
  assert.equal((await worker.fetch(req('/world'), env)).status, 426, '웹소켓만');
  assert.equal((await worker.fetch(req('/world', { Upgrade: 'websocket' }), env)).status, 403, '출처 없음');
  assert.equal((await worker.fetch(req('/world', { Upgrade: 'websocket', Origin: 'https://evil.example' }), env)).status, 403);
  assert.equal((await worker.fetch(req('/world?x=1', { Upgrade: 'websocket', Origin: 'https://yh-yeop.github.io' }), env)).status, 200);
  assert.deepEqual(picked, [['world-1', 'apac-ne']]);
});

test('Room: 들어오면 welcome · 틱마다 스냅샷, 상대가 닫으면 닫기 응답 후 플레이어를 지우고 틱을 멈춘다', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const room = new Room(await sqlState(), {});
  const a = await openSocket(room), b = await openSocket(room);
  assert.ok(a.accepted);
  await hello(a, 'A');
  await hello(b, 'B');
  assert.equal(a.sent[0].t, 'welcome');
  t.mock.timers.tick(50 * 4);
  assert.ok(a.sent.filter((m) => m.t === 'snap').length >= 3);
  // A 가 먼저 닫음 → 서버도 닫기로 답해야 A 쪽 소켓이 '닫는 중'에 멈추지 않는다
  a.emit('close', { code: 1000 });
  assert.equal(a.closed?.code, 1000);
  assert.equal(room.server.players.size, 1);
  assert.deepEqual(b.sent.filter((m) => m.t === 'roster').at(-1).players.map((p) => p.name), ['B']);
  b.emit('close', { code: 1001 });
  assert.equal(room.server.conns.size, 0);
  assert.equal(room.timer, null, '아무도 없으면 틱을 멈춤');
});

test('Room: 초당 메시지가 너무 많거나 · 너무 크거나 · 문자열이 아니면 끊고, 깨진 JSON 은 무시한다', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] });
  const room = new Room(await sqlState(), {});
  const a = await openSocket(room);
  await hello(a, 'A');
  a.msg('{깨짐');
  assert.equal(a.closed, null, '깨진 JSON 은 무시');
  for (let n = 0; n < 28; n++) a.msg({ t: 'ping', c: n });   // hello · 깨진 JSON 까지 30개
  assert.equal(a.closed, null, '1초에 30개까지는 괜찮음');
  t.mock.timers.tick(1000);
  for (let n = 0; n < 31; n++) a.msg({ t: 'ping', c: n });
  assert.equal(a.closed?.code, 1008);
  assert.equal(room.server.players.size, 0);

  const b = await openSocket(room);
  b.msg('x'.repeat(9000));
  assert.equal(b.closed?.code, 1008, '너무 큼');
  const c = await openSocket(room);
  c.emit('message', { data: new ArrayBuffer(4) });
  assert.equal(c.closed?.code, 1008, '문자열 아님');
  assert.equal(room.server.conns.size, 0);
  assert.equal(room.timer, null);
});

test('Room: 기기 열쇠는 해시로만 남고, 해시하는 동안 온 메시지는 순서대로 처리되고, 다시 오면 이어진다', async () => {
  const room = new Room(await sqlState(), {});
  try {
    const a = await openSocket(room);
    a.msg({ t: 'hello', name: 'A', key: 'ABCDEFGHJKMN', who: '속임수' });
    a.msg({ t: 'input', inputs: [{ seq: 1, dx: 1, dy: 0 }] });
    a.msg({ t: 'ping', c: 5 });
    assert.equal(a.sent.length, 0, '아직');
    while (!a.sent.length) await settle();
    assert.deepEqual(a.sent.map((m) => m.t), ['welcome', 'board', 'roster', 'pong']);
    const p = [...room.server.players.values()][0];
    assert.equal(p.who, await whoOf('ABCDEFGHJKMN'));
    assert.match(p.who, /^[0-9a-f]{32}$/);
    assert.equal(p.queue.length, 1);
    p.coins = 7;
    a.emit('close', { code: 1006 });
    const saved = room.store.sql.exec('SELECT * FROM chars').toArray();
    assert.equal(saved.length, 1);
    assert.ok(!JSON.stringify(saved).includes('ABCDEFGHJKMN'), '저장본에 열쇠가 없다');
    const b = await openSocket(room);
    b.msg({ t: 'hello', name: 'A', key: 'ABCDEFGHJKMN' });
    while (!b.sent.length) await settle();
    assert.equal(b.sent[0].back, 1);
    assert.equal([...room.server.players.values()][0].coins, 7);
    // 열쇠를 확인하는 사이에 끊기면 유령이 남지 않는다
    const c = await openSocket(room);
    c.msg({ t: 'hello', name: 'C', key: 'CCCCCCCCCCCC' });
    c.emit('close', { code: 1006 });
    for (let i = 0; i < 20; i++) await settle();
    assert.equal(room.server.players.size, 1);
    b.emit('close', { code: 1000 });
  } finally { room.stop(); }
});

test('Room: 하루 한도에 가까우면 새로 들어오는 것만 막고, 아침 9시(UTC 0시)에 다시 연다. 옛 화면은 새로 고침하라고 알린다', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.UTC(2027, 0, 5, 23, 59) });
  const room = new Room(await sqlState(), {});
  const a = await openSocket(room);
  await hello(a, 'A');
  room.usage.msgs = DAY_LIMIT * 20;
  const b = await openSocket(room);
  assert.deepEqual(b.sent, [{ t: 'bye', why: 'quota' }]);
  assert.equal(b.closed?.code, 1000);
  assert.equal(a.closed, null, '하던 사람은 그대로');
  t.mock.timers.tick(61000);
  const c = await openSocket(room);
  assert.deepEqual(c.sent, []);
  c.msg({ t: 'hello', name: 'C', v: 1 });
  assert.deepEqual(c.sent, [{ t: 'bye', why: 'old' }]);
  const d = await openSocket(room);
  d.msg({ t: 'hello', name: 'D' });
  assert.deepEqual(d.sent, [{ t: 'bye', why: 'old' }], '열쇠 없는 접속은 받지 않는다');
  room.stop();
});
