// 못 만나는 사람들을 잇는 것 (서버만): 하루 셈 · 냄비의 한 그릇 · 소식판 · 저장. Server 에 섞어 넣는다 (this = Server).
// 세계(this.world)는 통째로 작은 표 하나다: { boss, bowls, log }. 캐릭터와 같은 순간에 같이 적는다 —
// 재료는 줄었는데 그릇은 없거나, 그릇이 둘로 늘어나는 일이 없게.
import { BOWL, BOSS, ITEMS } from './data.js';
import { COOK } from './names.js';
import { getMap } from './map.js';

export const SAVE_EVERY = 10;      // 초. 사냥하다 서버가 꺼지면 많아야 이만큼 잃는다. 그릇 · 보스 조각은 바로 적는다
const FAIL_OUT = 30;               // 이만큼(초) 못 적으면 모두 내보낸다 (해 놓은 것이 사라질 판에 계속 하게 두지 않는다)
const LOG_MAX = 200, LOG_DAYS = 14, BOWLS_MAX = 100;
const HOUR = 3600000;
// 하루는 한국 새벽 5시에 바뀐다 (밤늦게 하는 사람의 하루가 자정에 끊기지 않게)
export const dayOf = (ms) => Math.floor((ms + 9 * HOUR - 5 * HOUR) / (24 * HOUR));

export const newWorld = () => ({ boss: { n: 1, part: 0, hp: BOSS.hp, by: [], next: 0 }, bowls: [], bid: 0, log: [] });
export const newDay = (k) => ({ k, eat: 0, left: 0, tries: 0, done: 0 });

export const worldLife = {
  // 오늘 셈. 날이 바뀌었으면 새로
  today(p) {
    const k = dayOf(this.wall());
    if (p.day.k !== k) { p.day = newDay(k); p.ate = null; p.dirty = true; }
    return p.day;
  },

  note(e) {
    const at = this.wall();
    this.world.log.push({ at, ...e });
    this.world.log = this.world.log.filter((x) => at - x.at < LOG_DAYS * 24 * HOUR).slice(-LOG_MAX);
    this.worldDirty = true;
  },

  // ---------- 냄비 ----------
  nearPot(p) { const o = getMap(p.mapId).pot; return !!o && !p.down && Math.hypot(p.x - o.x, p.y - o.y) <= BOWL.near; },
  nextBowl(p) { return this.world.bowls.find((b) => b.who !== p.cid) || null; },

  pot(p, what) {
    if (!this.nearPot(p)) return;
    const day = this.today(p);
    if (what === 'eat') {
      if (day.eat || p.bowl) return;
      const b = this.nextBowl(p);
      if (b) { this.world.bowls = this.world.bowls.filter((x) => x !== b); this.note({ to: b.who, k: 'ate', name: p.name }); }
      day.eat = 1;
      p.bowl = b ? { who: b.who, name: b.name } : { who: null, name: COOK };
      p.ate = p.bowl;
      p.notes.push(['ate', p.bowl.name]);
    } else if (what === 'leave') {
      if (day.left || !this.pay(p)) return;
      day.left = 1;
      this.world.bowls.push({ id: ++this.world.bid, who: p.cid, name: p.name, at: this.wall() });
      if (this.world.bowls.length > BOWLS_MAX) this.world.bowls.shift();
      this.note({ k: 'left', name: p.name });
      p.notes.push(['left']);
      this.tell({ k: 'left', name: p.name }, (q) => q === p);
    } else return;
    this.worldDirty = true;
    for (const q of this.players.values()) q.dirty = true;   // 냄비에 남은 것이 바뀌었다
    this.commit();
  },
  // 몬스터에게서 나온 것 아무거나 다섯 개 (많은 것부터)
  pay(p) {
    const have = Object.keys(ITEMS).filter((k) => k !== 'coin').map((k) => [k, p.bag[k] || 0]).sort((a, b) => b[1] - a[1]);
    if (have.reduce((s, [, n]) => s + n, 0) < BOWL.cost) return false;
    const n = Object.fromEntries(have);
    for (let i = 0; i < BOWL.cost; i++) { const k = Object.keys(n).reduce((a, b) => (n[b] > n[a] ? b : a)); n[k]--; }
    for (const [k] of have) p.bag[k] = n[k];
    return true;
  },
  // 쓰러질 순간에 그릇이 한 번 살린다
  bowlSaves(z, p) {
    if (!p.bowl) return false;
    const b = p.bowl;
    p.bowl = null;
    p.hp = Math.ceil(p.maxhp * BOWL.heal); p.inv = 2; p.dirty = true;
    z.ev.push(['saved', p.id, b.name]);
    if (b.who) this.note({ to: b.who, k: 'saved', name: p.name });
    return true;
  },

  // ---------- 소식 ----------
  tell(e, skip = () => false) { for (const p of this.players.values()) if (!skip(p)) this.conns.get(p.id)?.send({ t: 'news', ...e }); },
  // 내가 없는 동안(since 뒤): 내 그릇을 누가 먹고 무엇을 했는지 → 세계에 있던 일 → 지금 보스
  sendBoard(p, since) {
    const mine = new Map(), log = [];
    for (const e of this.world.log) {
      if (e.at <= since) continue;
      if (e.to === p.cid) {
        const o = mine.get(e.name) || { name: e.name, at: 0, saved: 0, broke: [] };
        o.at = e.at;
        if (e.k === 'saved') o.saved = 1;
        if (e.k === 'broke') o.broke.push(e.i);
        mine.set(e.name, o);
      } else if (!e.to && !(e.k === 'left' && e.name === p.name) && !(e.names?.length === 1 && e.names[0] === p.name)) log.push(e);
    }
    const { n, part, hp, by } = this.world.boss;
    this.conns.get(p.id)?.send({ t: 'board', ...(p.fresh ? { first: 1 } : {}), now: this.wall(), since, mine: [...mine.values()].slice(-5), log: log.slice(-5), more: Math.max(0, log.length - 5), boss: { n, part, hp, by } });
  },
  // 나만 보는 오늘 상태 (me 메시지에 붙는다)
  dayFor(p) {
    const d = this.today(p), b = this.nextBowl(p);
    return { eat: d.eat, left: d.left, tries: BOSS.tries - d.tries, done: d.done, bowl: p.bowl ? p.bowl.name : 0, pot: b ? b.name : COOK, fight: Math.round(p.fight * 10) / 10 };
  },

  // ---------- 저장 ----------
  charOf(p) {
    const town = p.down > 0 ? getMap('town') : null;   // 쓰러진 채로 나가면 마을에서 다시
    return { who: p.who, name: p.name, nameKey: p.nameKey, color: p.colorNo, map: town ? town.id : p.mapId,
      x: town ? town.start.x : p.x, y: town ? town.start.y : p.y, hp: town ? p.maxhp : p.hp, lvl: p.lvl, exp: p.exp, coins: p.coins, bag: p.bag,
      day: p.day, bowl: p.bowl, ate: p.ate, parts: p.parts, fight: p.fight, dealt: p.dealt };
  },
  // 바뀐 캐릭터와 세계를 한 번에. 적힌 뒤에만 "적었다"고 표시한다 — 실패하면 다음에 다시
  commit() {
    const chars = [], marks = [], seen = this.wall();
    for (const p of this.players.values()) {
      if (!p.who) continue;
      const c = this.charOf(p), s = JSON.stringify(c);
      if (s !== p.saved) { chars.push({ ...c, seen }); marks.push([p, s]); }
    }
    for (const c of this.gone.values()) chars.push(c);
    if (!chars.length && !this.worldDirty) { this.failing = 0; return true; }
    try { this.store.commit({ chars, world: this.worldDirty ? this.world : null }); }
    catch (e) { this.failing ||= this.wall(); this.lastError = String(e?.message || e); return false; }
    for (const [p, s] of marks) p.saved = s;
    this.gone.clear();
    this.worldDirty = false;
    this.failing = 0;
    return true;
  },
  savePulse() {
    this.saveT += this.elapsed / 1000;
    if (this.saveT < SAVE_EVERY && !(this.failing && this.saveT >= 2)) return;
    this.saveT = 0;
    for (const p of this.players.values()) this.today(p);   // 새벽 5시를 넘겼으면 화면의 할 일도 새로
    this.commit();
    if (this.failing && this.wall() - this.failing > FAIL_OUT * 1000) for (const id of [...this.conns.keys()]) this.kick(id, 'save');
  },
};
