// 세계 하나: 들어오고 · 나가고 · 다시 붙기, 같은 캐릭터 두 접속, 가만히 있는 사람 내보내기, 10Hz 입력
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Server, TICK_HZ, IDLE_KICK } from '../src/server.js';
import { Client } from '../src/client.js';
import { getMap } from '../src/map.js';
import { MemoryStore } from '../src/store.js';
import { localPair } from '../src/net/local.js';
import { withLatency } from '../src/net/latency.js';
import { fakeClock, seeded, rawPlayer } from '../testlib/fake.js';

test('나갔다 다시 오면 레벨 · 가방 · 자리가 그대로다 (캐릭터 주인을 아는 접속만)', () => {
  const server = new Server({ rand: seeded(1) });
  const A = rawPlayer(server, '가', 'who-a');
  assert.equal(A.got[0].back, 0, '처음');
  const at = getMap('meadow1').entries.west;
  server.moveTo(A.p(), 'meadow1', at);
  Object.assign(A.p(), { lvl: 4, exp: 7, coins: 30, bag: { jelly: 5 }, maxhp: 84, hp: 50 });
  A.conn.close();
  assert.equal(server.players.size, 0);
  const B = rawPlayer(server, '가', 'who-a');
  const p = B.p();
  assert.deepEqual([p.lvl, p.exp, p.coins, p.bag, p.maxhp, p.hp, p.mapId, p.x, p.y], [4, 7, 30, { jelly: 5 }, 84, 50, 'meadow1', at.x, at.y]);
  assert.equal(B.got[0].back, 1);
  assert.ok(p.inv > 0, '돌아온 직후 잠깐 무적');
  // 손님(주인 모름)은 저장하지 않는다
  const G = rawPlayer(server, '손님');
  G.p().coins = 99; G.conn.close();
  assert.equal(rawPlayer(server, '손님').p().coins, 0);
});

test('쓰러진 채로 끊기면 마을에서 온전한 체력으로 다시 시작한다', () => {
  const server = new Server({ rand: seeded(1) });
  const A = rawPlayer(server, '가', 'who-a');
  server.moveTo(A.p(), 'meadow1', getMap('meadow1').entries.west);
  Object.assign(A.p(), { hp: 0, down: 2 });
  A.conn.close();
  const p = rawPlayer(server, '가', 'who-a').p();
  assert.equal(p.mapId, 'town'); assert.equal(p.hp, p.maxhp); assert.equal(p.down, 0);
});

test('같은 캐릭터로 다른 곳에서 들어오면 먼저 접속이 이유를 듣고 나가고, 이어서 한다', () => {
  const server = new Server({ rand: seeded(1), maxPlayers: 1 });
  const A = rawPlayer(server, '가', 'who-a');
  A.p().coins = 12;
  const B = rawPlayer(server, '가', 'who-a');   // 꽉 찬 세계라도 자기 자리는 이어받는다
  assert.deepEqual(A.got.at(-1), { t: 'bye', why: 'replaced' });
  assert.equal(server.players.size, 1); assert.equal(server.conns.size, 1);
  assert.equal(B.p().coins, 12);
  A.conn.close();   // 늦게 닫혀도 새 접속을 건드리지 않는다
  assert.equal(server.byWho.get('who-a'), B.id);
  assert.equal(server.players.size, 1);
});

test('10분 동안 입력이 없으면 내보내고, 인사 없는 연결은 10초 뒤 끊는다. 움직이는 사람은 그대로', () => {
  const server = new Server({ rand: seeded(1) });
  const A = rawPlayer(server, '가', 'a'), B = rawPlayer(server, '나', 'b');
  const [x, y] = localPair({ schedule: (f) => f() });
  let closed = false; y.onClose(() => { closed = true; });
  server.connect(x);
  for (let t = 0; t < TICK_HZ * (IDLE_KICK + 1); t++) {
    if (t % TICK_HZ === 0) B.send([{ dx: t % 40 ? 1 : -1 }]);
    server.update();
    if (t === TICK_HZ * 11) assert.ok(closed, '인사 없는 연결');
  }
  assert.deepEqual(A.got.at(-1), { t: 'bye', why: 'idle' });
  assert.deepEqual([...server.players.keys()], [B.id]);
  assert.equal(server.waiting.size, 0);
});

test('저장본은 꺼낸 뒤 고쳐도 그대로다', () => {
  const s = new MemoryStore();
  s.commit({ chars: [{ who: 'a', nameKey: 'a', bag: { jelly: 1 } }] });
  s.load('a').bag.jelly = 9;
  assert.equal(s.load('a').bag.jelly, 1);
});

for (const hz of [20, 10]) for (const lag of [40, 100, 160]) {
  test(`입력 ${hz}Hz · 지연 ${lag}ms: 남이 보기에 걸음이 끊기지 않고, 내 예측도 어긋나지 않는다`, () => {
    const k = fakeClock(), rand = seeded(4);
    const server = new Server({ rand: seeded(1), now: k.now });
    const mk = (name) => {
      const [a, b] = localPair({ schedule: (f) => k.setTimeout(f, 0) });
      server.connect(a);
      return new Client(withLatency(b, () => lag, { schedule: (f, ms) => k.setTimeout(f, ms), now: k.now, rand }), { name, now: k.now });
    };
    const A = mk('A'), B = mk('B');
    let last = null, frozen = 0, frames = 0;
    for (let f = 0; f < 60 * 30; f++) {
      A.input(Math.floor(f / 90) % 2 ? 1 : -1, 0);
      if (f % (60 / hz) === 0) A.flush();
      if (f % 3 === 0) server.update();
      k.advance(1000 / 60);
      const o = f > 300 && B.view().players.find((p) => !p.mine);
      if (!o) continue;
      frames++;
      if (last !== null && Math.abs(o.x - last) < 0.02) frozen++;
      last = o.x;
    }
    assert.ok(frozen / frames < 0.03, `멈춘 프레임 ${(100 * frozen / frames).toFixed(1)}%`);
    assert.equal(A.corrections, 0);
  });
}
