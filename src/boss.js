// 대왕버섯 (서버만): 말랑 초원 · 버섯 언덕 동쪽 끝. 세 부위를 차례로(뿔 → 갓 → 몸) 부수고, 깎은 만큼 다음 사람에게 남는다.
// 부위가 부서지면 싸우는 법이 바뀐다 — 뿔이 없으면 돌진을 못 하고, 갓이 없으면 포자를 못 쏘는 대신 쫓아온다.
// Server 에 섞어 넣는다 (this = Server). 수치는 data.js 의 BOSS. 진짜 상태는 this.world.boss 에 있고 몬스터(m)는 그 몸.
import { BOSS, MOBS, TICK_HZ } from './data.js';

const TDT = 1 / TICK_HZ;
const r1 = (v) => Math.round(v * 10) / 10;
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

export const bossAI = {
  makeBoss(at) {
    const b = this.world.boss;
    return { id: 'boss', type: 'king', def: MOBS.king, hx: at.x, hy: at.y, x: at.x, y: at.y, hp: b.hp, part: b.part, vx: 0, vy: 0, kx: 0, ky: 0, fx: -1, dmgBy: new Map(),
      state: 'idle', t: 1, act: 0, dir: null, dead: b.next > this.wall() ? 1 : 0 };
  },

  updateBoss(z, m, here) {
    const b = this.world.boss;
    if (m.dead) {
      if (this.wall() < b.next) return;
      Object.assign(m, this.makeBoss({ x: m.hx, y: m.hy }), { sent: null });
      z.ev.push(['born', b.n]);
      return;
    }
    m.hp = b.hp; m.part = b.part;
    const x0 = m.x, y0 = m.y;
    let tgt = null, bd = Infinity;
    for (const p of here) { const d = dist(p, m); if (!p.down && dist(p, { x: m.hx, y: m.hy }) < BOSS.arena && d < bd) { bd = d; tgt = p; } }
    m.t -= TDT;
    const go = (tx, ty, sp) => {
      const dx = tx - m.x, dy = ty - m.y, d = Math.hypot(dx, dy);
      if (d < 2) return false;
      if (Math.abs(dx) > 4) m.fx = dx > 0 ? 1 : -1;
      const s = Math.min(d, sp * TDT);
      return this.moveMob(z, m, this.leash(m.hx, m.x + dx / d * s, 66) - m.x, this.leash(m.hy, m.y + dy / d * s, 44) - m.y);
    };
    if (m.state === 'dash') {
      if (m.t <= 0 || !go(m.x + Math.cos(m.dir) * 100, m.y + Math.sin(m.dir) * 100, BOSS.dash)) { m.state = 'rest'; m.t = 1; m.dir = null; }
    } else if (m.state === 'wind') {
      if (m.t <= 0) this.bossAct(z, m, tgt, here);
    } else if (m.state === 'rest') {
      if (m.t <= 0) { m.state = 'move'; m.t = BOSS.gap[b.part]; }
    } else if (!tgt) {
      m.state = go(m.hx, m.hy, 30) ? 'move' : 'idle'; m.t = 0.8;
    } else {
      m.state = 'move';
      go(tgt.x, tgt.y, BOSS.speed[b.part]);
      if (b.part === 2 ? bd < BOSS.stomp - 8 : m.t <= 0) {
        // 준비 동작: 무엇을 할지 먼저 보인다 (뿔: 번갈아 돌진 · 포자, 갓: 포자, 몸: 쿵)
        m.act = b.part === 0 ? (m.act === 1 ? 2 : 1) : b.part === 1 ? 2 : 3;
        m.state = 'wind'; m.t = BOSS.wind[m.act];
        m.dir = m.act === 1 ? Math.atan2(tgt.y - m.y, tgt.x - m.x) : null;
        m.fx = tgt.x >= m.x ? 1 : -1;
      }
    }
    for (const p of here) if (dist(p, m) < m.def.r + 4) this.hurt(z, p, this.bossBite(p, m.state === 'dash' ? 1.2 : 1));
    m.vx = (m.x - x0) / TDT; m.vy = (m.y - y0) / TDT;
  },
  leash: (home, v, r) => Math.max(home - r, Math.min(home + r, v)),
  // 레벨이 올라도 너덧 번 맞으면 쓰러진다 (숫자가 아니라 피하는 솜씨로 이기게)
  bossBite: (p, k = 1) => Math.ceil(p.maxhp * BOSS.bite * k),

  bossAct(z, m, tgt, here) {
    if (m.act === 1) { m.state = 'dash'; m.t = BOSS.dashT; return; }
    m.state = 'rest'; m.t = 0.7;
    if (m.act === 2 && tgt) {
      const n = BOSS.spores[this.world.boss.part], a = Math.atan2(tgt.y - 8 - (m.y - 14), tgt.x - m.x);
      for (let i = 0; i < n; i++) {
        const t = a + (i - (n - 1) / 2) * 0.34, vx = Math.cos(t) * BOSS.sporeV, vy = Math.sin(t) * BOSS.sporeV;
        z.spores.push({ x: m.x, y: m.y - 14, vx, vy, life: 2.6, bite: 1 });
        z.ev.push(['spore', r1(m.x), r1(m.y - 14), r1(vx), r1(vy)]);
      }
    } else if (m.act === 3) {
      m.t = 0.9;
      z.ev.push(['stomp', r1(m.x), r1(m.y)]);
      for (const p of here) if (dist(p, m) < BOSS.stomp) this.hurt(z, p, this.bossBite(p, 1.2));
    }
  },

  // 도전: 첫 발이 맞는 순간부터 90초, 하루 두 번. 부위를 부순 날은 거기까지 — 나머지는 다음 사람 몫
  canFight(p) {
    if (p.fight > 0) return true;
    const d = this.today(p);
    if (d.done || d.tries >= BOSS.tries || p.rest > 0) return false;
    d.tries++;
    p.fight = BOSS.time; p.dealt = 0; p.dirty = true;
    p.notes.push(['fight', BOSS.time]);
    return true;
  },
  endFight(p, z) {
    if (!(p.fight > 0)) return;
    p.fight = 0; p.rest = BOSS.rest; p.dirty = true;
    const d = this.today(p);
    p.notes.push(['end', p.dealt, d.done ? 0 : BOSS.tries - d.tries]);
    if (p.dealt) this.gainExp(p, Math.max(1, Math.round(p.dealt / BOSS.expPer)), z);
  },

  hitBoss(z, m, p) {
    if (!this.canFight(p)) {
      z.ev.push(['hit', m.id, 0, p.id, 0]);
      if (!(p.tired > 0)) { p.tired = 4; const d = this.today(p); p.notes.push(['tired', d.done ? 'done' : d.tries >= BOSS.tries ? 'tries' : 'rest']); }
      return;
    }
    const b = this.world.boss, crit = this.rand() < 0.12;
    const dmg = Math.min(b.hp, Math.max(1, Math.round(BOSS.dmg * (1 + (this.rand() * 2 - 1) * 0.15) * (crit ? 1.6 : 1))));
    b.hp -= dmg; m.hp = b.hp; p.dealt += dmg;
    this.worldDirty = true;
    z.ev.push(['hit', m.id, dmg, p.id, crit ? 1 : 0]);
    if (b.hp <= 0) this.breakPart(z, m);
  },

  breakPart(z, m) {
    const b = this.world.boss, i = b.part;
    const who = [...this.players.values()].filter((p) => p.mapId === z.id && p.fight > 0 && p.dealt > 0);
    const names = who.map((p) => p.name);
    this.note({ k: 'part', i, n: b.n, names });
    z.ev.push(['part', i, names, r1(m.x), r1(m.y)]);
    b.by.push(names);
    if (i === 2) Object.assign(b, { n: b.n + 1, part: 0, hp: BOSS.hp, by: [], next: this.wall() + BOSS.again * 1000 });
    else Object.assign(b, { part: i + 1, hp: BOSS.hp });
    if (i === 2) { m.dead = 1; m.sent = null; }
    Object.assign(m, { state: 'rest', t: 1.4, dir: null, hp: b.hp, part: b.part, act: 0 });
    z.spores = z.spores.filter((s) => !s.bite);
    for (const p of who) {
      this.today(p).done = 1;
      p.tired = 4;   // 바로 뒤에 날아가던 탄이 '오늘 몫은 끝'을 겹쳐 띄우지 않게
      p.parts++;
      p.coins += BOSS.coins; p.bag.cap = (p.bag.cap || 0) + BOSS.caps;
      this.endFight(p, z);
      p.notes.push(['prize', BOSS.coins, BOSS.caps]);
      if (p.ate?.who) this.note({ to: p.ate.who, k: 'broke', name: p.name, i });
    }
    this.tell({ k: 'part', i, names }, (p) => p.mapId === z.id);   // 그 자리에 있던 사람은 이미 봤다
    this.commit();
  },
};
