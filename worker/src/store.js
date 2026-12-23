// Durable Object 안의 SQLite 에 적는 저장소 (src/store.js 와 같은 네 가지). commit 은 통째로 적히거나 통째로 안 적힌다.
// 한도(무료 하루 100,000줄)를 아끼려고 바뀐 캐릭터만, 이름이 그대로면 찾아보기 표(인덱스)를 건드리지 않게 적는다.
export class SqlStore {
  constructor(storage) {
    this.st = storage;
    this.sql = storage.sql;
    this.names = new Map();   // who → 마지막으로 적은 이름 꼴
    this.sql.exec('CREATE TABLE IF NOT EXISTS chars (who TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, seen INTEGER NOT NULL, data TEXT NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
  }
  load(who) {
    const r = this.sql.exec('SELECT name, seen, data FROM chars WHERE who = ?', who).toArray()[0];
    if (!r) return null;
    this.names.set(who, r.name);
    return { ...JSON.parse(r.data), who, nameKey: r.name, seen: r.seen };
  }
  owner(key) { return this.sql.exec('SELECT who FROM chars WHERE name = ?', key).toArray()[0]?.who ?? null; }
  get(k) { const r = this.sql.exec('SELECT v FROM kv WHERE k = ?', k).toArray()[0]; return r ? JSON.parse(r.v) : null; }
  put(k, v) { this.sql.exec('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v', k, JSON.stringify(v)); }
  world() { return this.get('world'); }
  commit({ chars = [], world = null }) {
    this.st.transactionSync(() => {
      const moved = chars.filter((c) => this.names.get(c.who) !== c.nameKey);
      // 이름을 서로 맞바꾸는 경우까지: 바뀌는 이름을 먼저 비운다 (이름 꼴에는 ~ 가 없다)
      for (const c of moved) this.sql.exec('UPDATE chars SET name = ? WHERE who = ?', '~' + c.who, c.who);
      for (const { who, nameKey, seen, ...rest } of chars) {
        const data = JSON.stringify(rest);
        if (this.names.get(who) === nameKey) this.sql.exec('UPDATE chars SET seen = ?, data = ? WHERE who = ?', seen, data, who);
        else this.sql.exec('INSERT INTO chars (who, name, seen, data) VALUES (?, ?, ?, ?) ON CONFLICT (who) DO UPDATE SET name = excluded.name, seen = excluded.seen, data = excluded.data', who, nameKey, seen, data);
      }
      if (world) this.put('world', world);
    });
    for (const c of chars) this.names.set(c.who, c.nameKey);   // 다 적힌 뒤에만
  }
  // 한 번 들러서 아무것도 안 하고 30일 지난 캐릭터는 지운다 (이름도 비워 준다)
  sweep(now) { this.sql.exec("DELETE FROM chars WHERE seen < ? AND json_extract(data, '$.lvl') = 1 AND json_extract(data, '$.exp') = 0", now - 30 * 86400000); this.names.clear(); }
}
