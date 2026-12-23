// 공문 파일을 문서번호별로 묶어 저장할 폴더로 복사한다. 원본은 건드리지 않는다.
import { parseFileName, parseDocument, safeName, stripCopyMark } from './parser.js';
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

export function summaryText(d) {
  const line = (k, v) => (v ? `${k}: ${v}\n` : '');
  const items = d.items.map(i => `[${i.done ? 'v' : ' '}] ${TYPES[i.type]} | ${i.date || '날짜 확인 필요'}${i.end ? ' ~ ' + i.end : ''}${i.time ? ' ' + i.time : ''} | ${i.title}${i.place ? ' | ' + i.place : ''}`);
  return '\ufeff' + (`${d.title}\n\n` + line('보낸 곳', d.sender) + line('공문번호', d.docNo) + line('시행일', d.issued) +
    line('접수번호', d.recvNo) + line('접수일', d.received) + line('전화', d.phone) + line('업무 표시', d.flags.join(', ')) +
    `\n■ 할 일과 일정\n${items.join('\n') || '없음'}\n` + (d.missing.length ? `※ ${d.missing.join(', ')}을(를) 찾지 못했습니다. 공문을 확인하세요.\n` : '') +
    (d.fields.length ? `\n■ 주요 내용\n${d.fields.map(f => `- ${f.k}: ${f.v}`).join('\n')}\n` : '') +
    (d.links?.length ? `\n■ 링크\n${d.links.map(l => `- ${l.label ? l.label + ': ' : ''}${l.url}`).join('\n')}\n` : '') +
    (d.notes.length ? `\n■ 유의 사항\n${d.notes.map(n => `- ${n}`).join('\n')}\n` : '')).replace(/\n/g, '\r\n');
}

export async function writeSummary(dest, d) {
  let dir;
  try { dir = await dest.getDirectoryHandle(d.folder); } catch (e) { if (e.name === 'NotFoundError') return; throw e; }
  await writeFile(dir, SUMMARY, summaryText(d));
}

const EMPTY = { sender: '', docNo: '', issued: '', recvNo: '', received: '', phone: '', open: '', flags: [], fields: [], notes: [], links: [], items: [], missing: [], text: '' };

async function readBody(file, ext, today) {
  if (!READABLE.includes(ext)) return { ...EMPTY, status: 'unread' };
  try {
    const r = parseDocument(await readPages(file, ext), today);
    const { readable, ...rest } = r;
    return { ...rest, items: r.items.map(i => ({ ...i, id: crypto.randomUUID(), done: false })), status: readable ? 'ok' : 'unread' };
  } catch (e) { console.warn('본문 읽기 실패', e); return { ...EMPTY, status: 'unread' }; }
}

/** 링크 기능이 생기기 전에 정리한 공문은 저장된 본문에서 링크만 다시 읽는다. */
async function fillLinks(dest, data, today) {
  const old = data.docs.filter(d => !d.links);
  for (const d of old) {
    d.links = [];
    const f = d.files.find(x => x.kind === 'body' && READABLE.includes(x.name.split('.').pop().toLowerCase()));
    if (!f || d.status !== 'ok') continue;
    try {
      const file = await (await (await dest.getDirectoryHandle(d.folder)).getFileHandle(f.name)).getFile();
      d.links = parseDocument(await readPages(file, f.name.split('.').pop().toLowerCase()), today).links;
      if (d.links.length) await writeSummary(dest, d);
    } catch (e) { console.warn('링크 다시 읽기 실패', e); }
  }
  if (old.length) await saveList(dest, data);
}

/**
 * @param entries [{name, getFile}]  @param opt {keepNumber, include:Set(공문 형식이 아니어도 넣을 이름), today, onProgress}
 * @returns {{added:number, files:number, others:string[], failed:string[]}}
 */
export async function organize(dest, data, entries, opt) {
  await fillLinks(dest, data, opt.today);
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
      if (isNew) {
        doc = { ...EMPTY, status: 'nobody', ...info, id: crypto.randomUUID(), key: main.key, fileTitle: main.title, files: [], addedAt: new Date().toISOString() };
        doc.folder = await freeName(dest, safeName(info?.title || main.title, 70), true);
      } else if (info) {
        const mine = doc.items;
        Object.assign(doc, info, { fileTitle: main.title, items: [...mine, ...info.items] });
      }
      doc.title ||= main.title; doc.sender ||= main.sender; doc.recvNo ||= main.key;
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
  return { added, files, others, failed };
}
