// 로컬 시험 서버: 설치할 것 없이 Node 만으로 페이지(8765)와 세계(8787)를 같이 연다. worker/src/index.js 를 그대로 돌린다.
//   node tools/dev-server.mjs [저장 파일]   → http://127.0.0.1:8765/?server=ws://127.0.0.1:8787
// 진짜 Cloudflare 와 다른 점은 testlib/durable.js 위쪽에 적어 뒀다. 올리기 전 마지막 확인은 wrangler dev 로.
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, extname, normalize } from 'node:path';
import { installGlobals, sqlState } from '../testlib/durable.js';

installGlobals();
const { default: worker, Room } = await import('../worker/src/index.js');
const root = new URL('..', import.meta.url).pathname;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

export function servePage() {
  return createServer((req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
    try {
      const body = readFileSync(join(root, path.endsWith('/') ? path + 'index.html' : path));
      res.writeHead(200, { 'content-type': TYPES[extname(path) || '.html'] || 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(body);
    } catch (e) { res.writeHead(404); res.end('not found'); }
  });
}

// file: 저장 파일 (없으면 메모리 — 그래도 crash() 뒤에는 남는다)
export async function serveWorld({ file } = {}) {
  const state = await sqlState(file);
  let room = new Room(state, {});
  const env = { ROOMS: { idFromName: (n) => n, get: () => ({ fetch: (req) => room.fetch(req) }) } };
  const socks = new Set();
  const srv = createServer(async (req, res) => {
    const r = await worker.fetch(new Request('http://x' + req.url, { headers: { ...req.headers } }), env);
    res.writeHead(r.status, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(await r.text());
  });
  srv.on('upgrade', async (req, sock) => {
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (k !== 'connection') headers.set(k, String(v));
    const r = await worker.fetch({ url: 'http://x' + req.url, headers }, env);
    if (r.status !== 101) { sock.end(`HTTP/1.1 ${r.status} No\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); return; }
    const key = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${key}\r\n\r\n`);
    socks.add(sock);
    sock.on('close', () => socks.delete(sock));
    bridge(sock, r.webSocket);
  });
  return {
    srv, get room() { return room; },
    // 서버가 갑자기 꺼졌다 켜진 것처럼 (배포 · 이사): 메모리는 사라지고 연결은 모두 끊긴다
    // 저장할 틈도 주지 않는다: 적힌 데까지만 남는다
    crash() { clearInterval(room.timer); room.timer = null; room.server.store = { commit() { throw new Error('꺼진 서버'); } }; room.store.put = () => {}; for (const s of socks) s.destroy(); room = new Room(state, {}); },
    state,
  };
}

// 진짜 소켓 ↔ 가짜 짝의 바깥쪽 끝
function bridge(sock, side) {
  sock.setNoDelay(true);
  let buf = Buffer.alloc(0), over = false;
  const write = (op, data) => {
    if (sock.destroyed) return;
    const n = data.length;
    const head = n < 126 ? Buffer.from([0x80 | op, n]) : n < 65536 ? Buffer.from([0x80 | op, 126, n >> 8, n & 255]) : Buffer.concat([Buffer.from([0x80 | op, 127, 0, 0, 0, 0]), Buffer.from([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255])]);
    sock.write(Buffer.concat([head, data]));
  };
  side.addEventListener('message', (e) => write(1, Buffer.from(e.data)));
  side.addEventListener('close', (e) => { if (over) return; over = true; const b = Buffer.alloc(2); b.writeUInt16BE(e.code || 1000); write(8, b); sock.end(); });
  const gone = () => { if (over) return; over = true; try { side.close(1006); } catch (e) { /* 이미 닫힘 */ } };
  sock.on('close', gone);
  sock.on('error', gone);
  sock.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      if (buf.length < 2) return;
      const op = buf[0] & 15;
      let n = buf[1] & 127, at = 2;
      if (n === 126) { if (buf.length < 4) return; n = buf.readUInt16BE(2); at = 4; }
      else if (n === 127) { if (buf.length < 10) return; n = Number(buf.readBigUInt64BE(2)); at = 10; }
      if (buf.length < at + 4 + n) return;
      const mask = buf.subarray(at, at + 4), data = Buffer.from(buf.subarray(at + 4, at + 4 + n));
      for (let i = 0; i < n; i++) data[i] ^= mask[i & 3];
      buf = buf.subarray(at + 4 + n);
      if (op === 8) { gone(); sock.end(); return; }
      if (op === 9) write(10, data);
      else if (op === 1 && !over) { try { side.send(data.toString()); } catch (e) { /* 닫힌 뒤 */ } }
    }
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  servePage().listen(8765, '127.0.0.1');
  (await serveWorld({ file: process.argv[2] })).srv.listen(8787, '127.0.0.1');
  console.log('http://127.0.0.1:8765/?server=ws://127.0.0.1:8787');
}
