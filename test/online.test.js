// 끊기면 저절로 다시 붙기: 가짜 시계로 규칙을, 진짜 소켓(tools/dev-server.mjs)으로 처음부터 끝까지를 본다
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Online, GIVE_UP_MS } from '../src/net/online.js';
import { Client } from '../src/client.js';
import { Server } from '../src/server.js';
import { localPair } from '../src/net/local.js';
import { fakeClock, seeded } from '../testlib/fake.js';
import { serveWorld } from '../tools/dev-server.mjs';

const flush = async () => { for (let i = 0; i < 6; i++) await null; };

function setup() {
  const k = fakeClock();
  let timerId = 0; const dead = new Set();
  const w = { k, net: true, silent: false, server: new Server({ rand: seeded(1), now: k.now }), conns: [], log: [], tries: 0 };
  w.link = new Online({
    now: k.now, cancel: (t) => dead.add(t),
    schedule: (f, ms) => { const id = ++timerId; k.setTimeout(() => { if (!dead.has(id)) f(); }, ms); return id; },
    connect: async () => {
      w.tries++;
      if (!w.net) throw new Error('closed');
      const [a, b] = localPair({ schedule: (f) => f() });
      a.who = 'me';
      w.server.connect(a);
      w.conns.push(b);
      return b;
    },
    client: (conn, onEvent) => new Client(conn, { name: '나', now: k.now, onEvent }),
    onState: (s) => w.log.push(s.why ? `${s.s}:${s.why}` : s.s),
  });
  // 시간을 흘린다 (0.05초마다 서버 틱 · 소식 확인)
  w.run = async (ms) => { for (let t = 0; t < ms; t += 50) { k.advance(50); if (!w.silent) w.server.update(); await flush(); w.link.watch(); } };
  return w;
}

test('끊기면 0.5초 뒤부터 점점 늘려 가며 다시 붙고, 하던 데서 이어진다', async () => {
  const w = setup();
  w.link.start(); await flush();
  assert.deepEqual(w.log, ['joining', 'on']);
  await w.run(500);
  [...w.server.players.values()][0].coins = 9;
  w.net = false; w.conns.at(-1).close();
  assert.equal(w.link.s, 'again');
  assert.ok(w.link.client, '끊긴 동안에도 마지막 화면은 남아 있다');
  const before = w.tries;
  await w.run(20000);
  assert.ok(w.tries - before >= 4 && w.tries - before <= 6, `20초 동안 ${w.tries - before}번 시도`);
  w.net = true;
  await w.run(15000);
  assert.equal(w.link.s, 'on');
  assert.equal(w.server.players.size, 1, '유령이 남지 않는다');
  await w.run(200);
  assert.equal(w.link.client.stats.coins, 9);
  assert.equal(w.link.tries, 0);
});

test('소식이 5초 없으면 끊긴 것으로 보고 다시 붙는다. "지금 다시"는 기다리지 않는다', async () => {
  const w = setup();
  w.link.start(); await flush();
  await w.run(300);
  w.silent = true;
  await w.run(5200);
  assert.equal(w.link.s, 'again');
  const n = w.tries;
  w.link.retryNow(); await flush();
  assert.equal(w.tries, n + 1);
  assert.equal(w.link.s, 'on');
  w.silent = false;
  await w.run(300);
  assert.equal(w.server.players.size, 1);
});

test('다시 붙지 않는 경우: 서버가 이유를 말하고 내보냄 · 스스로 나감 · 2분 동안 안 붙음 · 처음부터 안 됨', async () => {
  const w = setup();
  w.link.start(); await flush();
  const [a] = localPair({ schedule: (f) => f() }); a.who = 'me';
  w.server.enter(w.server.connect(a), a, '다른 탭');
  assert.equal(w.log.at(-1), 'off:replaced');
  const n = w.tries;
  await w.run(30000);
  assert.equal(w.tries, n, '두 탭이 서로 밀어내지 않는다');

  const b = setup();
  b.link.start(); await flush(); b.link.stop();
  await b.run(5000);
  assert.deepEqual([b.log.at(-1), b.tries, b.server.players.size], ['off:left', 1, 0]);

  const c = setup();
  c.link.start(); await flush();
  c.net = false; c.conns[0].close();
  await c.run(GIVE_UP_MS + 20000);
  assert.equal(c.log.at(-1), 'off:lost');

  const d = setup();
  d.net = false; d.link.start();
  await d.run(3000);
  assert.deepEqual([d.log.at(-1), d.tries], ['off:noserver', 2]);
});

test('진짜 소켓: 두 사람이 같은 세계에서 만나고, 서버가 갑자기 꺼졌다 켜져도 저절로 다시 붙는다', { timeout: 20000 }, async () => {
  const world = await serveWorld();
  await new Promise((r) => world.srv.listen(0, '127.0.0.1', r));
  const url = `ws://127.0.0.1:${world.srv.address().port}`;
  const Real = globalThis.WebSocket;
  globalThis.WebSocket = class extends Real { constructor(u) { super(u, { headers: { origin: 'http://127.0.0.1:8765' } }); } };
  const { connectWS } = await import('../src/net/ws.js');
  const until = async (f, what) => { for (let i = 0; i < 400; i++) { if (f()) return; await new Promise((r) => setTimeout(r, 20)); } throw new Error('안 됨: ' + what); };
  const mk = (name, key) => { const l = new Online({ connect: () => connectWS(url), client: (c, onEvent) => new Client(c, { name, key, onEvent }) }); l.start(); return l; };
  const A = mk('가', 'AAAAAAAAAAAA'), B = mk('나', 'BBBBBBBBBBBB');
  try {
    await until(() => A.client?.others.size === 1 && B.client?.others.size === 1, '서로 보임');
    const first = A.client;
    [...world.room.server.players.values()].find((p) => p.name === '가').coins = 31;
    world.room.server.commit();
    world.crash();
    await until(() => A.s === 'again' && B.s === 'again', '끊긴 것을 앎');
    await until(() => A.s === 'on' && B.s === 'on' && A.client.others.size === 1, '다시 만남');
    assert.notEqual(A.client, first);
    assert.equal(world.room.server.players.size, 2);
    await until(() => A.client.stats.coins === 31, '적어 둔 것은 서버가 꺼져도 남는다');
    // 같은 열쇠로 다른 곳에서
    const C = mk('가', 'AAAAAAAAAAAA');
    await until(() => C.s === 'on' && A.s === 'off', '먼저 접속은 나감');
    C.stop();
  } finally {
    A.stop(); B.stop();
    await until(() => world.room.server.conns.size === 0, '모두 나감');
    assert.equal(world.room.timer, null, '아무도 없으면 멈춘다');
    globalThis.WebSocket = Real;
    world.srv.closeAllConnections?.(); world.srv.close();
  }
});
