// 공문 파일을 문서번호별로 묶어 저장할 폴더로 복사한다. 원본은 건드리지 않는다.
import { parseFileName, parseDocument, safeName, stripCopyMark, findDates, PARSER, fillFromAttachments, needsAttachment, usefulAttachment } from './parser.js';
import { readPages, READABLE } from './reader.js';
import { freeName, writeFile, saveList } from './store.js';

export const TYPES = { submit: '제출', trip: '출장', event: '일정' };
export const SUMMARY = '할일 요약.txt';
const idOf = (name, size) => `${stripCopyMark(name.normalize('NFC'))}|${size}`;

/** 가져올 폴더(하위 폴더 2단계까지)의 파일. 저장할 폴더가 안에 있으면 건너뛴다. */
export async function listSource(src, dest, depth = 0, out = []) {
  for await (const h of src.values()) {
    if (h.kind === 'file') {
      if (!/\.(crdownload|tmp|part|ini|lnk)$/i.test(h.name) && !/^[~.]/.test(h.name)) out.push({ name: h.name, getFile: () => h.getFile() });
    } else if (depth < 2 && !(await h.isSameEntry(dest))) await listSource(h, dest, depth + 1, out);
  }
  return out;
}

const day = s => (s ? `${s.slice(0, 4)}. ${+s.slice(5, 7)}. ${+s.slice(8)}.(${'일월화수목금토'[new Date(s + 'T00:00:00Z').getUTCDay()]})` : '');
export function summaryText(d) {
  const part = (name, rows) => (rows.length ? `\n■ ${name}\n${rows.join('\n')}\n` : '');
  const when = i => (!i.date ? i.dateText || '날짜 확인 필요' : i.type === 'submit' ? `${day(i.end || i.date)}${i.time ? ' ' + i.time : ''}까지` : `${day(i.date)}${i.end ? ' ~ ' + day(i.end) : ''}${i.time ? ' ' + i.time : ''}`);
  const row = i => `${i.type === 'event' ? '-' : i.done ? '[v]' : '[ ]'} ${when(i)}  ${i.type === 'event' ? '' : TYPES[i.type] + ' | '}${i.title}${i.place ? ' | ' + i.place : ''}${i.from ? ' | 첨부에서 찾음' : ''}`;
  const sorted = [...d.items].sort((a, b) => (a.end || a.date || '9').localeCompare(b.end || b.date || '9'));
  const todo = sorted.filter(i => i.type !== 'event'), info = [['보낸 곳', d.sender], ['공문번호', d.docNo], ['시행일', day(d.issued)], ['접수번호', d.recvNo], ['접수일', day(d.received)], ['전화', d.phone], ['업무 표시', d.flags.join(', ')]];
  return '\ufeff' + (`${d.title}\n` + part('할 일', todo.length ? todo.map(row) : ['없음']) +
    (d.missing.length ? `※ ${d.missing.join(', ')}을(를) 찾지 못했습니다. 공문을 확인하세요.\n` : '') +
    part('참고 일정', sorted.filter(i => i.type === 'event').map(row)) +
    part('링크', (d.links || []).map(l => `- ${l.label ? l.label + ': ' : ''}${l.url}`)) +
    part('주요 내용', d.fields.map(f => `- ${f.k}: ${f.v}`)) + part('유의 사항', d.notes.map(n => `- ${n}`)) +
    part('문서 정보', info.filter(x => x[1]).map(([k, v]) => `- ${k}: ${v}`))).replace(/\n/g, '\r\n');
}

export async function writeSummary(dest, d) {
  let dir;
  try { dir = await dest.getDirectoryHandle(d.folder); } catch (e) { if (e.name === 'NotFoundError') return; throw e; }
  await writeFile(dir, SUMMARY, summaryText(d));
}

const EMPTY = { sender: '', docNo: '', issued: '', recvNo: '', received: '', phone: '', open: '', flags: [], fields: [], notes: [], links: [], items: [], missing: [], text: '', v: PARSER };

async function readBody(file, ext, today) {
  if (!READABLE.includes(ext)) return { ...EMPTY, status: 'unread' };
  try {
    const r = parseDocument(await readPages(file, ext), today);
    const { readable, ...rest } = r;
    return { ...rest, items: r.items.map(i => ({ ...i, id: crypto.randomUUID(), done: false })), status: readable ? 'ok' : 'unread' };
  } catch (e) { console.warn('본문 읽기 실패', e); return { ...EMPTY, status: 'unread' }; }
}

/** 접수번호 '예시중학교-123'에서 학교 이름만 */
export const schoolOf = no => no?.match(/^(.+(?:학교|유치원))-\s*\d+$/)?.[1] || '';

/** 본문에 날짜가 모자라면 첨부에서 찾아 채운다. files: [{name, ext, getFile}] */
async function lookInside(r, files, school, today) {
  if (r.status !== 'ok' || !needsAttachment(r)) return;
  const atts = [];
  for (const f of files.filter(f => READABLE.includes(f.ext) && usefulAttachment(f.name)).slice(0, 6)) {
    try { atts.push({ name: f.name, pages: await readPages(await f.getFile(), f.ext, 8) }); } catch (e) { console.warn('첨부 읽기 실패', e); }
  }
  if (!atts.length) return;
  fillFromAttachments(r, atts, school, today);
  for (const i of r.items) { i.id ||= crypto.randomUUID(); i.done ||= false; }
}

/** 본문에는 기관 이름만 크게 적혀 있으므로, 파일 이름에 부서까지 있으면 그것을 쓴다. */
const withDept = (sender, full) => (full && (!sender || (full.startsWith(sender + ' ') && full.split(' ').length === 2)) ? full : sender);

/** 사용자가 고쳤거나 직접 넣은 할 일인지. (표시가 없던 예전 목록은 공문 내용과 견주어 짐작한다) */
const touched = (i, d) => {
  if (i.mine || !i.source) return true;
  if (d.v) return false;
  const all = (d.title + d.text).replace(/\s+/g, '');
  return !findDates(i.source, d.issued || i.date).some(x => x.iso === i.date) || i.title.split(/[\s()]+/).some(w => w.length > 1 && !all.includes(w));
};

/** 해석 방법이 좋아지면, 예전에 정리한 공문도 저장된 본문에서 다시 읽는다. 완료 표시와 직접 고친 내용은 지킨다. */
async function refresh(dest, data, { today, school, newSchool }) {
  // 학교 이름을 고쳤으면 첨부 표에서 우리 학교 줄을 찾던 공문만 다시 읽는다
  const bySchool = d => newSchool && d.files.some(f => f.kind !== 'body') && (d.missing.includes('출장 날짜') || d.dropped?.length || d.items.some(i => i.type === 'trip' && i.from));
  const old = data.docs.filter(d => (d.v || 0) < PARSER || bySchool(d));
  let n = 0;
  for (const d of old) {
    const f = d.files.find(x => x.kind === 'body' && READABLE.includes(x.name.split('.').pop().toLowerCase()));
    if (f && d.status !== 'nobody') try {
      const dir = await dest.getDirectoryHandle(d.folder), open = async name => (await dir.getFileHandle(name)).getFile(), ext = n => n.split('.').pop().toLowerCase();
      const read = await readBody(await open(f.name), ext(f.name), today);
      await lookInside(read, d.files.filter(x => x.kind !== 'body').map(x => ({ name: x.name, ext: ext(x.name), getFile: () => open(x.name) })), school || schoolOf(read.recvNo || d.recvNo), today);
      const { status, items, ...rest } = read;
      if (status === 'ok') {
        const due = i => i.end || i.date, keep = d.items.filter(i => touched(i, d)), auto = d.items.filter(i => !keep.includes(i));
        const fresh = items.filter(i => !keep.some(k => (k.source && k.source === i.source) || (k.type === i.type && due(k) === due(i))) && !(d.dropped || []).includes(i.source));
        for (const i of fresh) i.done = i.type !== 'event' && auto.some(a => a.done && due(a) === due(i));
        for (const k of Object.keys(rest)) if (rest[k] !== '') d[k] = rest[k];
        d.sender = withDept(d.sender, parseFileName(f.orig || '')?.sender);
        d.items = [...keep, ...fresh]; d.status = status;
        n++;
        await writeSummary(dest, d);
      }
    } catch (e) { console.warn('다시 읽기 실패', e); }
    d.v = PARSER; d.links ||= [];
  }
  if (old.length) await saveList(dest, data);
  return n;
}

/**
 * @param entries [{name, getFile}]  @param opt {keepNumber, school(직접 적은 학교), newSchool(학교를 고친 뒤 처음), include:Set(공문 형식이 아니어도 넣을 이름), today, onProgress}
 * @returns {{added:number, files:number, reread:number, others:string[], failed:string[]}}
 */
export async function organize(dest, data, entries, opt) {
  const reread = await refresh(dest, data, opt);
  const known = new Set([...data.removed, ...data.docs.flatMap(d => d.files.map(f => f.id))]);
  const groups = new Map(), others = [], failed = [];
  for (const e of entries) {
    let p = parseFileName(e.name);
    if (!p && !opt.include?.has(e.name)) { others.push(e.name); continue; }
    if (!p) {
      const n = stripCopyMark(e.name.normalize('NFC')), dot = n.lastIndexOf('.');
      p = { key: '', kind: 'body', sender: '', title: dot > 0 ? n.slice(0, dot) : n, ext: dot > 0 ? n.slice(dot + 1).toLowerCase() : '' };
    }
    let file;
    try { file = await e.getFile(); } catch { failed.push(e.name); continue; }
    const id = idOf(e.name, file.size);
    if (known.has(id)) continue;
    known.add(id);
    const g = p.key || id;
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push({ ...p, id, file, orig: stripCopyMark(e.name.normalize('NFC')) });
  }

  let added = 0, files = 0, n = 0;
  for (const list of groups.values()) {
    opt.onProgress?.(++n, groups.size);
    const rank = f => (f.ext === 'pdf' ? 0 : f.ext === 'hwpx' ? 1 : 2);
    const body = list.filter(f => f.kind === 'body').sort((a, b) => rank(a) - rank(b))[0];
    const main = body || list[0];
    // 문서번호는 해마다 다시 시작하므로, 본문 제목까지 같아야 같은 공문으로 본다
    let doc = main.key && data.docs.find(d => d.key === main.key && (!body || d.status === 'nobody' || d.fileTitle === body.title));
    const isNew = !doc;
    let folder, saved = [];
    try {
      const info = body && (isNew || doc.status !== 'ok') ? await readBody(body.file, body.ext, opt.today) : null;
      const atts = list.filter(f => f.kind !== 'body').map(f => ({ name: (f.mark ? `(${f.mark}) ` : '') + f.title, ext: f.ext, getFile: async () => f.file }));
      if (info) await lookInside(info, atts, opt.school || schoolOf(info.recvNo || main.key), opt.today);
      else if (!isNew && !doc.checked) await lookInside(doc, atts, opt.school || schoolOf(doc.recvNo || main.key), opt.today); // 첨부를 나중에 받은 공문
      if (isNew) {
        doc = { ...EMPTY, status: 'nobody', ...info, id: crypto.randomUUID(), key: main.key, fileTitle: main.title, files: [], addedAt: new Date().toISOString() };
        doc.folder = await freeName(dest, safeName(info?.title || main.title, 70), true);
      } else if (info) {
        const mine = doc.items;
        Object.assign(doc, info, { fileTitle: main.title, items: [...mine, ...info.items] });
      }
      doc.title ||= main.title; doc.sender = withDept(doc.sender, main.sender); doc.recvNo ||= main.key;
      folder = await dest.getDirectoryHandle(doc.folder, { create: true });
    } catch (e) { console.warn(e); failed.push(...list.map(f => f.orig)); continue; }
    for (const f of list) {
      try {
        const base = opt.keepNumber ? f.orig.slice(0, f.ext ? -f.ext.length - 1 : undefined) : (f.mark ? `(${f.mark}) ` : '') + f.title;
        const name = await freeName(folder, safeName(base, 100) + (f.ext ? '.' + f.ext : ''));
        await writeFile(folder, name, f.file);
        saved.push({ id: f.id, name, orig: f.orig, kind: f.kind });
      } catch (e) { console.warn(e); failed.push(f.orig); }
    }
    if (!saved.length) continue;
    doc.files.push(...saved);
    doc.files.sort((a, b) => (b.kind === 'body') - (a.kind === 'body') || a.name.localeCompare(b.name, 'ko', { numeric: true }));
    files += saved.length;
    if (isNew) { data.docs.push(doc); added++; }
    await writeSummary(dest, doc);
    await saveList(dest, data);
  }
  return { added, files, others, failed, reread };
}
