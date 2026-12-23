// 옛 한글 파일(hwp 5.0)의 글자와 표를 읽는다. 결과 모양은 hwpx를 읽을 때와 같다.
import { inflateSync } from '../vendor/fflate.js';

/** 복합 문서(OLE) 안의 파일 꺼내기 → 이름 경로로 찾는 함수 */
function openOle(u8) {
  const v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), u32 = p => v.getUint32(p, true);
  if (u32(0) !== 0xe011cfd0) throw new Error('hwp 5.0 형식이 아닙니다');
  const size = 1 << v.getUint16(30, true), mini = 1 << v.getUint16(32, true), END = 0xfffffffa, limit = u8.length / 64;
  const at = s => (s + 1) * size, fat = [], fatSecs = [];
  for (let i = 0; i < 109; i++) fatSecs.push(u32(76 + i * 4));
  for (let s = u32(68), n = 0; s < END && n < limit; n++) { const p = at(s); for (let i = 0; i < size / 4 - 1; i++) fatSecs.push(u32(p + i * 4)); s = u32(p + size - 4); }
  for (const s of fatSecs) if (s < END) for (let i = 0; i < size / 4; i++) fat.push(u32(at(s) + i * 4));
  const join = (start, table, cut) => { const out = []; for (let s = start, n = 0; s < END && n < limit; n++) { out.push(cut(s)); s = table[s] ?? END; }
    const all = new Uint8Array(out.reduce((n, a) => n + a.length, 0)); let p = 0; for (const a of out) { all.set(a, p); p += a.length; } return all; };
  const chain = s => join(s, fat, x => u8.subarray(at(x), at(x) + size));
  const dir = chain(u32(48)), dv = new DataView(dir.buffer), miniFat = [...new Uint32Array(chain(u32(60)).buffer)];
  const entry = i => { const p = i * 128; return { name: new TextDecoder('utf-16le').decode(dir.subarray(p, p + Math.max(0, dv.getUint16(p + 64, true) - 2))), left: dv.getUint32(p + 68, true), right: dv.getUint32(p + 72, true), child: dv.getUint32(p + 76, true), start: dv.getUint32(p + 116, true), size: dv.getUint32(p + 120, true) }; };
  const root = entry(0), small = chain(root.start);
  const kids = e => { const out = [], seen = new Set(), walk = i => { if (i >= dir.length / 128 || seen.has(i)) return; seen.add(i); const x = entry(i); walk(x.left); out.push(x); walk(x.right); }; walk(e.child); return out; };
  const read = e => (e.size < u32(56) ? join(e.start, miniFat, s => small.subarray(s * mini, (s + 1) * mini)) : chain(e.start)).subarray(0, e.size);
  return { root: kids(root), kids, read };
}

const text = (u8, from, to) => {
  const v = new DataView(u8.buffer, u8.byteOffset + from, to - from);
  let s = '';
  for (let p = 0; p + 1 < to - from; p += 2) {
    const c = v.getUint16(p, true);
    if (c >= 32) s += String.fromCharCode(c);
    else { if (c === 9 || c === 10 || c > 24) s += ' '; if (![0, 10, 13].includes(c) && c < 24) p += 14; } // 나머지 조절 문자는 8글자 자리를 차지한다
  }
  return s;
};

export function readHwp(buf) {
  const ole = openOle(new Uint8Array(buf)), head = ole.read(ole.root.find(e => e.name === 'FileHeader'));
  const flags = new DataView(head.buffer, head.byteOffset).getUint32(36, true);
  if (flags & 6) throw new Error('암호나 배포용으로 잠긴 한글 파일');
  const items = [];
  items.links = []; items.cells = []; items.whole = true;
  let y = 0;
  const put = (x, at, s) => s.trim() && items.push({ x, y: at, w: Math.min(s.length * 10, 170), h: 12, s: s.trim() });
  const sections = ole.kids(ole.root.find(e => e.name === 'BodyText')).sort((a, b) => a.name.match(/\d+/) - b.name.match(/\d+/));
  for (const sec of sections) {
    const raw = ole.read(sec), u8 = flags & 1 ? inflateSync(raw) : raw, v = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let table = null; // 바깥 표만 칸으로 나누고, 칸 안의 표는 그 칸의 글로 본다
    const close = () => { if (!table) return; for (const c of table.cells) put(c.col * 200, table.y - 20 * (c.row + 1), c.text.join(' ')); y = table.y - 20 * (table.rows + 1); table = null; };
    for (let p = 0; p + 4 <= u8.length;) {
      const h = v.getUint32(p, true), tag = h & 1023, level = (h >> 10) & 1023;
      let size = h >>> 20; p += 4;
      if (size === 4095) { size = v.getUint32(p, true); p += 4; }
      if (table && level <= table.level) close();
      if (tag === 71 && !table && v.getUint32(p, true) === 0x74626c20) table = { level, y, rows: 0, cells: [] };
      else if (tag === 77 && table && level === table.level + 1) table.rows = v.getUint16(p + 4, true);
      else if (tag === 72 && table?.rows && level === table.level + 1 && size >= 16) {
        const [col, row, cs, rs] = [8, 10, 12, 14].map(k => v.getUint16(p + k, true)), top = table.y - 20 * (row + 1) + 15;
        items.cells.push([col * 200 - 5, top - 20 * rs, (col + cs) * 200 - 5, top]);
        table.cells.push({ col, row, text: [] });
      } else if (tag === 67) {
        const s = text(u8, p, p + size);
        if (table?.cells.length) table.cells.at(-1).text.push(s.trim()); else { y -= 20; put(0, y, s); if (table) table.y = y; }
      }
      p += size;
    }
    close();
  }
  return [items];
}
