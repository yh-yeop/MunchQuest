// 권위 서버: 세계 하나 = 이 객체 하나 (마을 · 필드 맵 전부). 연결 방식과 무관 —
// 방장 브라우저에서도, Cloudflare Durable Object 안에서도 같은 코드가 돈다.
// 위치 · 피해 · 드롭 · 경험치는 전부 여기서 정한다. 클라이언트는 입력만 보낸다.
// conn = { send(msg), onMessage(fn), onClose(fn), close() }
import { getMap, portalAt, START_MAP, TS, isSolid } from './map.js';
import { step, quant, hitsWall, lineOfSight, newBody } from './sim.js';
import { TICK_HZ, PROTO, PLAYER, MOBS, MOB_TYPES, MOB_RESPAWN, PACK_R, DROP_LIFE, aimY, expToNext, shareBonus } from './data.js';
import { PLAYER_COLORS } from './palette.js';
import { mobAI } from './mobs.js';
import { MemoryStore } from './store.js';
import { bossAI } from './boss.js';
import { worldLife, newWorld, newDay, dayOf } from './world.js';
import { cleanName, nameKey, nameOk } from './names.js';
export { DASH_SPEED, DASH_T } from './mobs.js';

export { TICK_HZ };
const TDT = 1 / TICK_HZ;
// 입력 예산 (속도 · 연사 조작 방지): 클라이언트는 1/60초마다 입력 하나. 예산은 틱 수가 아니라 실제로 흐른 시간만큼
// 초당 60 × 1.02개씩 차서 입력을 아무리 자주 보내도 정상의 1.02배 이상 빨리 걷거나 쏘지 못한다.
// 2% 여유는 클라이언트 시계가 조금 빠른 경우용 (0.1% 빠른 시계로 10분 걸어도 밀리지 않음).
// 시간 기준이라 서버 틱이 늦거나 흔들려도(Durable Object 타이머, 뒤로 간 방장 탭) 정상 입력이 밀리지 않는다.
// 남은 예산은 1초치까지 모아 둔다: 와이파이가 1초까지 끊겼다 한꺼번에 와도 바로 처리 (대기열 최대와 같음)
export const INPUT_RATE = 60 * 1.02;
export const INPUT_BURST = 60;
const MAX_ELAPSED = 1000;   // 틱이 오래 멈췄다 와도(빈 방) 이만큼만 친다
const MAX_QUEUE = 60;
// 클라이언트는 입력 6개(1/10초치)를 한 번에 보낸다. 온 즉시 다 써 버리면 남의 화면에선 한 틱 움직이고 한 틱 멈춰 보이므로
// 한 틱에 3개(1/20초치)씩 쓰고, 조금 밀렸으면 4개씩 써서 따라잡는다. 이보다 많이 밀렸으면(와이파이가 끊겼다 온 것) 한꺼번에.
const SPREAD_MAX = 18;
const takeNow = (n, ms) => (n > SPREAD_MAX ? n : Math.max(n > 7 ? 4 : 3, Math.round(ms * 0.06)));   // ms: 지난 틱부터 흐른 시간 (늦은 틱은 그만큼 더)
export const IDLE_KICK = 600;     // 이만큼(초) 아무 입력이 없으면 내보낸다. 켜 둔 탭이 자리와 무료 한도를 먹지 않게
const NEW_PER_DAY = 300;
const HELLO_WAIT = 10;            // 연결만 하고 이만큼(초) 인사가 없으면 끊는다
const KEYFRAME = TICK_HZ;   // 몬스터는 바뀐 것만 보내다가 1초마다 한 번 전부 (어긋나도 스스로 바로잡게)
const MOB_STATE = { idle: 0, move: 1, wind: 2, dash: 3, rest: 4 };

const r1 = (v) => Math.round(v * 10) / 10;
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export class Server {
  // now: 입력 예산에 쓰는 시계(ms). 실제 서버는 진짜 시계를 넘긴다. 없으면 틱마다 1/20초씩 가는 가짜 시계 (테스트 · 결정적)
  constructor({ maxPlayers = 50, rand = Math.random, now = null, deltaMobs = true, store = new MemoryStore(), idleKick = IDLE_KICK, wall = Date.now, needWho = false } = {}) {
    this.players = new Map();   // id → 플레이어
    this.conns = new Map();
    this.byWho = new Map();     // 캐릭터 주인(who) → 지금 접속한 id. 캐릭터 하나에 접속 하나
    this.waiting = new Map();   // 아직 인사(hello) 안 한 연결 id → 기다린 시간(초)
    this.store = store;
    this.wall = wall;           // 진짜 날짜 · 시각 (하루 셈, 소식 시각)
    this.needWho = needWho;     // 주인을 모르는 접속은 받지 않는다 (진짜 서버)
    this.world = store.world() || newWorld();
    this.worldDirty = false;
    this.gone = new Map();      // 나갔는데 아직 못 적은 캐릭터 who → 저장본
    this.failing = 0;           // 저장이 안 되기 시작한 시각 (0: 잘 되는 중)
    this.saveT = 0;
    this.newbies = { k: 0, n: 0 };
    this.idleKick = idleKick;   // 0: 내보내지 않음 (방장 브라우저 · 혼자 연습)
    this.zones = new Map();     // 맵 id → { map, mobs, bullets, spores, ev }
    this.tick = 0;
    this.joined = 0;
    this.nid = 0;
    this.pid = 0;
    this.maxPlayers = maxPlayers;
    this.deltaMobs = deltaMobs;   // false: 몬스터를 늘 전부 보냄 (비교 측정용, 사람 줄도)
    this.rand = rand;
    this.now = now || (() => this.tick * 1000 / TICK_HZ);
    this.lastT = this.now();
    this.elapsed = 0;
  }

  zone(id) {
    let z = this.zones.get(id);
    if (!z) {
      const map = getMap(id);
      z = { id: map.id, map, mobs: new Map(), bullets: [], spores: [], ev: [] };
      for (const s of map.spawns) {
        const def = MOBS[s.type];
        const mid = 'm' + (++this.nid).toString(36);
        z.mobs.set(mid, { id: mid, type: s.type, def, hx: s.x, hy: s.y, x: s.x, y: s.y, hp: def.hp, vx: 0, vy: 0, kx: 0, ky: 0, fx: 1,
          state: 'idle', t: this.rand() * 2, stun: 0, target: null, dmgBy: new Map(), dead: 0, calm: 0, ax: 0, ay: 0, shotT: 1 + this.rand() * 2 });
      }
      if (map.boss) z.mobs.set('boss', this.makeBoss(map.boss));
      this.zones.set(map.id, z);
    }
    return z;
  }

  connect(conn) {
    const id = 'p' + (++this.pid).toString(36) + Math.random().toString(36).slice(2, 5);   // 번호는 다시 쓰지 않는다 (겹치면 남의 연결을 덮어씀)
    this.conns.set(id, conn);
    this.waiting.set(id, 0);
    conn.onMessage((m) => this.onMessage(id, m));
    conn.onClose(() => this.leave(id));
    return id;
  }

  onMessage(id, m) {
    const conn = this.conns.get(id);
    if (!conn || !m || typeof m !== 'object') return;
    if (m.t === 'hello') {
      if (this.players.has(id)) return;
      if (m.v !== undefined && m.v !== PROTO) { this.kick(id, 'old'); return; }
      // conn.who: 캐릭터 주인. 연결을 받은 쪽(Worker)이 기기 열쇠를 확인해 붙인다 — 메시지에 적힌 값은 믿지 않는다. 없으면 손님(저장 안 함)
      if (this.players.size >= this.maxPlayers && !this.byWho.has(conn.who)) { conn.send({ t: 'full' }); conn.close(); return; }
      if (this.needWho && !conn.who) { this.kick(id, 'old'); return; }
      if (this.failing) { this.kick(id, 'save'); return; }
      this.enter(id, conn, cleanName(m.name));
    } else if (m.t === 'input' && Array.isArray(m.inputs)) {
      const p = this.players.get(id);
      if (!p) return;
      p.idle = 0;
      for (const i of m.inputs.length > MAX_QUEUE ? m.inputs.slice(-MAX_QUEUE) : m.inputs) {   // 어차피 뒤 60개만 남는다 (방장 모드엔 메시지 크기 제한이 없음)
        if (!i || !Number.isFinite(i.seq) || i.seq <= p.last) continue;
        p.queue.push({ seq: i.seq, dx: quant(i.dx), dy: quant(i.dy), a: i.a ? 1 : 0, r: i.r ? 1 : 0, tg: typeof i.tg === 'string' ? i.tg.slice(0, 10) : null });
      }
      if (p.queue.length > MAX_QUEUE) p.queue.splice(0, p.queue.length - MAX_QUEUE);
    } else if (m.t === 'pot') {
      const p = this.players.get(id);
      if (p) { p.idle = 0; this.pot(p, m.do); }
    } else if (m.t === 'board') {
      const p = this.players.get(id);
      if (p && !(p.boardT > 0)) { p.boardT = 1; this.sendBoard(p, p.since); }
    } else if (m.t === 'ping') {
      conn.send({ t: 'pong', c: m.c });
    }
  }

  // 들어오기: 저장된 캐릭터가 있으면 그 자리 그대로, 없으면 마을에서 새로
  enter(id, conn, asked) {
    this.waiting.delete(id);
    const who = conn.who || null;
    // 같은 캐릭터가 다른 곳에 접속해 있으면 그쪽을 내보낸다 (먼저 저장하고 나서 읽는다)
    if (who && this.byWho.has(who)) this.kick(this.byWho.get(who), 'replaced');
    const c = who && (this.gone.get(who) || this.store.load(who));
    const named = this.nameFor(who, asked, c);
    if (named.why) { this.kick(id, named.why); return; }
    if (who && !c && !this.roomForNew()) { this.kick(id, 'full'); return; }
    const map = getMap(c ? c.map : START_MAP), wall = this.wall();
    const at = c && c.map === map.id && !hitsWall(map, c.x, c.y) ? { x: c.x, y: c.y } : this.spawnPoint(map);
    const lvl = c ? c.lvl : 1, maxhp = PLAYER.hp + PLAYER.hpPerLvl * (lvl - 1);
    const colorNo = c ? c.color : this.joined++ % PLAYER_COLORS.length;
    // cid: 날이 지나도 같은 사람을 가리키는 번호 (손님은 접속 번호)
    const p = { ...newBody(at.x, at.y), id, who, cid: who || id, name: named.name, nameKey: nameKey(named.name), colorNo, color: PLAYER_COLORS[colorNo] || PLAYER_COLORS[0],
      mapId: map.id, last: 0, queue: [], budget: INPUT_BURST, hp: c ? Math.min(maxhp, Math.max(1, c.hp)) : maxhp, maxhp, lvl, exp: c ? c.exp : 0, coins: c ? c.coins : 0, bag: c ? { ...c.bag } : {},
      day: c?.day || newDay(dayOf(wall)), bowl: c?.bowl || null, ate: c?.ate || null, parts: c?.parts || 0, fight: c?.fight || 0, dealt: c?.dealt || 0,
      inv: c ? 1.5 : 0, calm: 0, down: 0, idle: 0, rest: 0, tired: 0, boardT: 0, since: c ? c.seen : wall, fresh: !c, drops: new Map(), dirty: true, notes: [], needFull: true };
    this.players.set(id, p);
    if (who) this.byWho.set(who, id);
    this.zone(map.id);
    conn.send({ t: 'welcome', id, map: map.id, body: this.body(p), last: 0, back: c ? 1 : 0, name: p.name });
    this.sendBoard(p, p.since);
    this.broadcast({ t: 'roster', players: this.roster() });
    this.commit();
  }

  // 이름은 세계에서 하나. 주인이 있는 캐릭터만 따진다 (손님은 겹쳐도 됨 — 방장 브라우저 · 봇)
  nameFor(who, asked, c) {
    if (!who) return { name: asked || '손님' };
    const free = (n) => { const k = nameKey(n), o = this.ownerOf(k); return nameOk(n) && (o === null || o === who); };
    if (c) return { name: asked && asked !== c.name && free(asked) ? asked : c.name };   // 새 이름이 안 되면 쓰던 이름 그대로
    if (asked) return nameOk(asked) ? (free(asked) ? { name: asked } : { why: 'name' }) : { why: 'badname' };
    for (;;) { const n = `손님${100 + Math.floor(this.rand() * 9900)}`; if (free(n)) return { name: n }; }
  }
  ownerOf(key) {
    for (const p of this.players.values()) if (p.who && p.nameKey === key) return p.who;
    for (const c of this.gone.values()) if (c.nameKey === key) return c.who;
    const o = this.store.owner(key);
    if (o && (this.byWho.has(o) || this.gone.has(o))) return null;   // 방금 이름을 바꿔서 비었다
    return o;
  }
  // 하루에 새로 생기는 캐릭터 수를 막아 둔다 (장난으로 저장소를 채우지 못하게)
  roomForNew() {
    const k = dayOf(this.wall());
    if (this.newbies.k !== k) this.newbies = { k, n: 0 };
    return this.newbies.n++ < NEW_PER_DAY;
  }

  leave(id) {
    this.conns.delete(id);
    this.waiting.delete(id);
    const p = this.players.get(id);
    if (!p) return;
    if (p.who) this.gone.set(p.who, { ...this.charOf(p), seen: this.wall() });
    if (p.who && this.byWho.get(p.who) === id) this.byWho.delete(p.who);
    this.players.delete(id);
    this.commit();
    this.broadcast({ t: 'roster', players: this.roster() });
  }

  // 이유를 알려 주고 내보낸다. 클라이언트는 bye 를 받으면 저절로 다시 붙지 않는다 (두 탭이 서로 끝없이 밀어내지 않게)
  kick(id, why) {
    const conn = this.conns.get(id);
    this.leave(id);
    if (conn) { conn.send({ t: 'bye', why }); conn.close(); }
  }

  body(p) { return { x: p.x, y: p.y, fx: p.fx, cd: p.cd, roll: p.roll, rcd: p.rcd, rdx: p.rdx, rdy: p.rdy }; }

  // 다른 맵으로 (포털 · 쓰러진 뒤 마을로). 아직 처리 안 한 입력은 새 맵에서 이어서 처리 — 클라이언트도 똑같이 다시 돌린다
  moveTo(p, mapId, at) {
    p.mapId = mapId;
    p.x = at.x; p.y = at.y; p.roll = 0;
    p.drops.clear();
    p.needFull = true;
    p.sent = null;   // 새 맵의 사람들에겐 처음 보이는 사람
    this.zone(mapId);
    this.conns.get(p.id)?.send({ t: 'map', map: mapId, body: this.body(p), last: p.last });
    this.broadcast({ t: 'roster', players: this.roster() });
  }

  update() {
    this.tick++;
    const t = this.now();
    this.elapsed = Math.min(MAX_ELAPSED, Math.max(0, t - this.lastT));
    this.lastT = t;
    for (const [id, w] of this.waiting) { if (w >= HELLO_WAIT) this.kick(id, 'idle'); else this.waiting.set(id, w + this.elapsed / 1000); }
    for (const p of [...this.players.values()]) { p.idle += this.elapsed / 1000; if (this.idleKick && p.idle >= this.idleKick) this.kick(p.id, 'idle'); }
    for (const p of this.players.values()) this.updatePlayer(p);
    const active = new Set();
    for (const p of this.players.values()) active.add(p.mapId);
    for (const id of active) this.updateZone(this.zone(id));
    for (const id of active) this.sendSnapshot(this.zone(id));
    // 아무도 없는 맵은 멈춘다. 마지막 사람이 떠나며 남긴 사건 · 탄은 버린다 (나중에 들어온 사람에게 지난 사건이 가지 않게)
    for (const z of this.zones.values()) if (!active.has(z.id) && (z.ev.length || z.bullets.length || z.spores.length)) { z.ev = []; z.bullets = []; z.spores = []; }
    for (const p of this.players.values()) {
      if (!p.dirty && !p.notes.length) continue;
      this.conns.get(p.id)?.send({ t: 'me', lvl: p.lvl, exp: p.exp, need: expToNext(p.lvl), coins: p.coins, bag: p.bag, notes: p.notes, day: this.dayFor(p) });
      p.dirty = false; p.notes = [];
    }
    this.savePulse();
  }

  updatePlayer(p) {
    p.budget = Math.min(INPUT_BURST, p.budget + this.elapsed / 1000 * INPUT_RATE);
    if (p.boardT > 0) p.boardT -= TDT;
    if (p.tired > 0) p.tired -= TDT;
    if (p.rest > 0) p.rest -= TDT;
    if (p.fight > 0 && (p.fight -= TDT) <= 0) { p.fight = TDT; this.endFight(p, this.zone(p.mapId)); }
    if (p.down > 0) {
      // 쓰러진 동안 온 입력은 확인만 하고 버린다
      for (const i of p.queue) p.last = Math.max(p.last, i.seq);
      p.queue.length = 0;
      p.down -= TDT;
      if (p.down <= 0) {
        p.down = 0; p.hp = p.maxhp; p.inv = 1.5;
        const town = getMap(START_MAP);
        this.moveTo(p, town.id, this.spawnPoint(town));
      }
      return;
    }
    const map = getMap(p.mapId);
    const keep = p.queue.length - takeNow(p.queue.length, this.elapsed);
    while (p.queue.length > Math.max(0, keep) && p.budget >= 1) {
      const i = p.queue.shift();
      if (i.seq <= p.last) continue;
      const fired = step(map, p, i);
      p.last = i.seq;
      p.budget--;
      if (fired) this.fire(p, i.tg);
      const portal = portalAt(map, p.x, p.y);
      if (portal) { this.moveTo(p, portal.to, getMap(portal.to).entries[portal.entry]); break; }
    }
    p.inv = Math.max(0, p.inv - TDT);
    p.calm += TDT;
    if (p.calm > PLAYER.regenDelay && p.hp < p.maxhp) { p.hp = Math.min(p.maxhp, p.hp + PLAYER.regen * TDT); }
  }

  // ---------- 공격 ----------
  findTarget(z, p, tg) {
    const ox = p.x, oy = p.y - 8;
    const ok = (m) => m && !m.dead && Math.hypot(m.x - ox, m.y - aimY(m.type) - oy) <= PLAYER.range && lineOfSight(z.map, ox, oy, m.x, m.y - aimY(m.type));
    const want = tg && z.mobs.get(tg);
    if (ok(want)) return want;
    let best = null, bd = Infinity;
    for (const m of z.mobs.values()) {
      if (!ok(m)) continue;
      const d = Math.hypot(m.x - ox, m.y - oy);
      if (d < bd) { bd = d; best = m; }
    }
    return best;
  }

  fire(p, tg) {
    const z = this.zone(p.mapId);
    const m = this.findTarget(z, p, tg);
    const ox = p.x + p.fx * 5, oy = p.y - 9;
    let vx = p.fx * PLAYER.bulletSpeed, vy = 0;
    if (m) {
      // 앞질러 겨냥: 날아가는 시간만큼 움직일 곳의 80%
      const h = aimY(m.type), t = Math.hypot(m.x - ox, m.y - h - oy) / PLAYER.bulletSpeed;
      const ax = m.x + m.vx * t * 0.8 - ox, ay = m.y - h + m.vy * t * 0.8 - oy, d = Math.hypot(ax, ay) || 1;
      vx = ax / d * PLAYER.bulletSpeed; vy = ay / d * PLAYER.bulletSpeed;
    }
    // 몸 방향(p.fx)은 바꾸지 않는다 — 예측과 어긋나지 않게 (보이는 방향은 클라이언트가 탄 방향으로)
    z.bullets.push({ owner: p.id, x: ox, y: oy, vx, vy, life: PLAYER.bulletLife });
    z.ev.push(['shot', p.id, r1(ox), r1(oy), r1(vx), r1(vy)]);
  }

  hitMob(z, m, p, b) {
    if (m.def.ai === 'boss') { this.hitBoss(z, m, p); return; }
    const base = PLAYER.dmg + (p.lvl - 1) * PLAYER.dmgPerLvl;
    const crit = this.rand() < PLAYER.crit;
    const dmg = Math.max(1, Math.round(base * (1 + (this.rand() * 2 - 1) * PLAYER.spread) * (crit ? PLAYER.critMul : 1)));
    m.hp -= dmg;
    m.dmgBy.set(p.id, (m.dmgBy.get(p.id) || 0) + dmg);
    const d = Math.hypot(b.vx, b.vy) || 1;
    m.kx = b.vx / d * 110; m.ky = b.vy / d * 110;
    m.stun = 0.14;
    m.target = p.id;
    m.calm = 0;
    // 슬라임은 무리 지어 산다: 하나가 맞으면 가까운 슬라임도 같은 사람을 쫓는다
    if (m.def.ai === 'hop') {
      for (const o of z.mobs.values()) {
        if (o !== m && !o.dead && o.def.ai === 'hop' && !o.target && dist(o, m) < PACK_R) { o.target = p.id; o.calm = 0; o.state = 'rest'; o.t = 0.15 + this.rand() * 0.2; }
      }
    }
    if (m.state === 'wind' && m.def.ai === 'charge') { m.state = 'rest'; m.t = 0.4; }   // 맞으면 돌진 준비가 끊긴다
    z.ev.push(['hit', m.id, dmg, p.id, crit ? 1 : 0]);
    if (m.hp <= 0) this.killMob(z, m);
  }

  killMob(z, m) {
    m.dead = MOB_RESPAWN;
    m.sent = null;   // 다시 태어나면 (같은 자리 · 같은 체력이라도) 꼭 보낸다
    z.ev.push(['die', m.id, r1(m.x), r1(m.y)]);
    // 피해를 준 사람 모두가 각자 보상 (막타 · 자리 싸움이 없게)
    const who = [...m.dmgBy.keys()].map((id) => this.players.get(id)).filter((p) => p && p.mapId === z.id);
    const exp = Math.round(m.def.exp * shareBonus(who.length));
    for (const p of who) {
      this.gainExp(p, exp, z);
      for (const [k, chance, lo, hi] of m.def.drops) {
        if (this.rand() >= chance) continue;
        const n = lo + Math.floor(this.rand() * (hi - lo + 1));
        const id = 'd' + (++this.nid).toString(36);
        const x = m.x + (this.rand() * 2 - 1) * 10, y = m.y + (this.rand() * 2 - 1) * 6;
        p.drops.set(id, { id, k, n, x, y, t: DROP_LIFE });
        p.notes.push(['drop', id, k, r1(x), r1(y), r1(m.x), r1(m.y)]);
      }
    }
    m.dmgBy.clear();
  }

  gainExp(p, e, z) {
    p.exp += e;
    p.notes.push(['exp', e]);
    p.dirty = true;
    while (p.exp >= expToNext(p.lvl)) {
      p.exp -= expToNext(p.lvl);
      p.lvl++;
      p.maxhp += PLAYER.hpPerLvl;
      p.hp = p.maxhp;
      z.ev.push(['lvl', p.id, p.lvl]);
    }
  }

  hurt(z, p, dmg) {
    if (p.down || p.inv > 0 || p.roll) return false;
    p.hp = Math.max(0, p.hp - dmg);
    p.inv = PLAYER.inv;
    p.calm = 0;
    z.ev.push(['hurt', p.id, dmg]);
    if (p.hp <= 0 && this.bowlSaves(z, p)) return true;
    if (p.hp <= 0) { this.endFight(p, z); p.down = PLAYER.respawn; z.ev.push(['down', p.id]); }
    return true;
  }

  // ---------- 맵 한 개 진행 ----------
  updateZone(z) {
    const here = [...this.players.values()].filter((p) => p.mapId === z.id);
    for (const m of z.mobs.values()) this.updateMob(z, m, here);
    // 탄: 한 틱을 세 번 나눠 움직여 얇은 몬스터도 뚫고 지나가지 않게
    for (const b of z.bullets) {
      for (let s = 0; s < 3 && b.life > 0; s++) {
        b.x += b.vx * TDT / 3; b.y += b.vy * TDT / 3;
        if (isSolid(z.map, Math.floor(b.x / TS), Math.floor(b.y / TS))) { b.life = 0; break; }
        for (const m of z.mobs.values()) {
          if (m.dead || Math.hypot(m.x - b.x, m.y - aimY(m.type) - b.y) > m.def.r + 3) continue;
          const p = this.players.get(b.owner);
          if (p && p.mapId === z.id) this.hitMob(z, m, p, b);
          b.life = 0;
          break;
        }
      }
      b.life -= TDT;
    }
    z.bullets = z.bullets.filter((b) => b.life > 0);
    for (const s of z.spores) {
      s.x += s.vx * TDT; s.y += s.vy * TDT; s.life -= TDT;
      if (isSolid(z.map, Math.floor(s.x / TS), Math.floor(s.y / TS))) { s.life = 0; continue; }
      for (const p of here) if (Math.hypot(p.x - s.x, p.y - 8 - s.y) < 8 && this.hurt(z, p, s.bite ? this.bossBite(p) : s.dmg)) { s.life = 0; break; }
    }
    z.spores = z.spores.filter((s) => s.life > 0);
    // 개인 드롭 줍기
    for (const p of here) {
      for (const d of p.drops.values()) {
        d.t -= TDT;
        if (d.t <= 0) { p.drops.delete(d.id); p.notes.push(['gone', d.id]); continue; }
        if (p.down || Math.hypot(p.x - d.x, p.y - d.y) > PLAYER.pickR) continue;
        p.drops.delete(d.id);
        if (d.k === 'coin') p.coins += d.n; else p.bag[d.k] = (p.bag[d.k] || 0) + d.n;
        p.dirty = true;
        p.notes.push(['pick', d.id, d.k, d.n]);
      }
    }
  }

  // 스냅샷: 모두에게 같은 부분(다른 사람은 보간용 반올림 좌표 · 보이는 상태만) + 받는 사람마다 자기 몸 상태(you, 되맞춤용 정확한 값)
  // mobs: [id, 종류 번호(MOB_TYPES), x, y, hp, 상태, 방향, (토끼가 움찔하는 동안만) 돌진 각도]
  // players: [id, x, y, 방향, 구르는 중, hp, 최대 hp, 레벨, 쓰러짐, 무적]
  // you: [x, y, 마지막 입력, 방향, 공격 대기, 구르기, 구르기 대기, 구르기 방향 x, y]
  sendSnapshot(z) {
    const players = [], pdelta = [], full = [], delta = [], here = [];
    for (const p of this.players.values()) {
      if (p.mapId !== z.id) continue;
      here.push(p);
      const row = [p.id, r1(p.x), r1(p.y), p.fx, p.roll ? 1 : 0, Math.ceil(p.hp), p.maxhp, p.lvl, p.down ? 1 : 0, p.inv > 0 ? 1 : 0];
      players.push(row);
      if (!p.sent || row.some((v, k) => k > 0 && v !== p.sent[k])) pdelta.push(row);
      p.sent = row;
    }
    for (const m of z.mobs.values()) {
      if (m.dead) continue;
      const row = [m.id, MOB_TYPES.indexOf(m.type), r1(m.x), r1(m.y), m.hp, MOB_STATE[m.state] || 0, m.fx];
      if (m.state === 'wind' && m.def.ai === 'charge') row.push(Math.round(Math.atan2(m.dy, m.dx) * 100) / 100);   // 돌진할 방향 (경고선)
      if (m.def.ai === 'boss') row.push(m.state === 'wind' && m.dir !== null ? Math.round(m.dir * 100) / 100 : null, m.part);   // 돌진 방향 · 지금 부위
      full.push(row);
      const prev = m.sent;
      if (!prev || prev.length !== row.length || row.some((v, k) => k > 1 && v !== prev[k])) delta.push(row);
      m.sent = row;
    }
    // full: 1 이면 players · mobs 가 이 맵의 전부 (빠진 것은 없어진 것). 없으면 바뀐 것만 (빠진 것은 그대로).
    // 바이트를 아끼려고 빈 목록 · 빈 사건 · full 0 은 아예 빼고 보낸다 (클라이언트는 없는 것을 빈 것으로 본다)
    const key = this.tick % KEYFRAME === 0 || !this.deltaMobs;
    const base = { t: 'snap', map: z.id };
    if (z.ev.length) base.ev = z.ev;
    z.ev = [];
    for (const p of here) {
      const whole = key || p.needFull;
      p.needFull = false;
      const msg = { ...base, you: [p.x, p.y, p.last, p.fx, p.cd, p.roll, p.rcd, p.rdx, p.rdy] };
      if (whole) Object.assign(msg, { full: 1, players, mobs: full });
      else {
        if (pdelta.length) msg.players = pdelta;
        if (delta.length) msg.mobs = delta;
      }
      this.conns.get(p.id)?.send(msg);
    }
  }

  roster() { return [...this.players.values()].map(({ id, name, color, mapId }) => ({ id, name, color, map: mapId })); }
  broadcast(msg) { for (const [id, c] of this.conns) if (this.players.has(id)) c.send(msg); }

  spawnPoint(map) {
    const s = map.start, n = this.players.size;
    for (let k = 0; k < 24; k++) {
      const a = (n + k) * 2.4, r = 6 + ((n + k) % 4) * 6;
      const x = s.x + Math.round(Math.cos(a) * r), y = s.y + Math.round(Math.sin(a) * r);
      if (!hitsWall(map, x, y)) return { x, y };
    }
    return { x: s.x, y: s.y };
  }
}

Object.assign(Server.prototype, mobAI, bossAI, worldLife);   // 몬스터 움직임 · 대왕버섯 · 냄비와 소식과 저장
