// 파일 → 글자 조각. 모두 브라우저 안에서 처리한다.
import { unzipSync, strFromU8 } from '../vendor/fflate.js';
import { readHwp } from './hwp.js';

export const READABLE = ['pdf', 'hwpx', 'hwp'];
let pdfjs;

/** 표의 칸: 칸마다 글자를 가두는 사각형(clip)이 그려져 있어 그 좌표를 쓴다. → [[x0,y0,x1,y1]] */
async function readCells(page) {
  const { OPS } = pdfjs, { fnArray, argsArray } = await page.getOperatorList(), [vx, vy, vw, vh] = page.view;
  let m = [1, 0, 0, 1, 0, 0];
  const stack = [], out = new Map();
  fnArray.forEach((fn, i) => {
    const a = argsArray[i];
    if (fn === OPS.save) stack.push(m);
    else if (fn === OPS.restore) m = stack.pop() || m;
    else if (fn === OPS.transform) m = [m[0] * a[0] + m[2] * a[1], m[1] * a[0] + m[3] * a[1], m[0] * a[2] + m[2] * a[3], m[1] * a[2] + m[3] * a[3], m[0] * a[4] + m[2] * a[5] + m[4], m[1] * a[4] + m[3] * a[5] + m[5]];
    else if (fn === OPS.constructPath && [OPS.clip, OPS.eoClip].includes(fnArray[i + 1]) && a[2]) {
      const at = (x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
      const [p, q] = [at(a[2][0], a[2][1]), at(a[2][2], a[2][3])];
      const c = [Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1])];
      const w = c[2] - c[0], h = c[3] - c[1];
      if (w > 12 && h > 7 && (w < (vw - vx) * 0.95 || h < (vh - vy) * 0.95)) out.set(c.map(Math.round).join(), c);
    }
  });
  return [...out.values()];
}

async function readPdf(buf, max) {
  if (!pdfjs) {
    pdfjs = await import('../vendor/pdfjs/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
  }
  const task = pdfjs.getDocument({ data: new Uint8Array(buf), cMapUrl: new URL('../vendor/pdfjs/cmaps/', import.meta.url).href,
    cMapPacked: true, isEvalSupported: false, disableFontFace: true, verbosity: 0 });
  try {
    const pdf = await task.promise, pages = [];
    for (let i = 1; i <= Math.min(pdf.numPages, max); i++) {
      const page = await pdf.getPage(i), { items } = await page.getTextContent();
      const out = items.filter(t => t.str !== undefined).map(t => ({ x: t.transform[4], y: t.transform[5], w: t.width, h: t.height, s: t.str }));
      out.links = (await page.getAnnotations().catch(() => [])).filter(a => a.url).map(a => ({ url: a.url, y: a.rect[1] }));
      out.cells = await readCells(page).catch(() => []);
      pages.push(out);
    }
    return pages;
  } finally { task.destroy(); }
}

// 한글(hwpx)은 좌표가 없으므로 문단은 한 줄, 표는 행마다 한 줄로 놓는다.
function readHwpx(buf) {
  const zip = unzipSync(new Uint8Array(buf), { filter: f => /^Contents\/section\d+\.xml$/.test(f.name) });
  const names = Object.keys(zip).sort((a, b) => a.match(/\d+/)[0] - b.match(/\d+/)[0]);
  const items = [];
  items.links = []; items.cells = []; items.whole = true; // whole: 한 줄이 한 문단
  let y = 0;
  const kids = (el, name) => [...el.children].filter(c => c.localName === name);
  const textOf = p => kids(p, 'run').flatMap(r => kids(r, 't')).map(t => t.textContent).join('');
  const put = (x, s) => s.trim() && items.push({ x, y, w: Math.min(s.length * 10, 170), h: 12, s });
  // 한글 하이퍼링크: fieldBegin type="HYPERLINK" 안의 주소. 값에서 ':'는 '\:'로 적힌다
  const links = p => { for (const f of p.getElementsByTagNameNS('*', 'fieldBegin')) if (f.getAttribute('type') === 'HYPERLINK') {
    const m = f.textContent.replace(/\\(.)/g, '$1').match(/https?:\/\/[^\s;"<>]+/);
    if (m && !items.links.some(l => l.url === m[0])) items.links.push({ url: m[0], y });
  } };
  const para = p => {
    y -= 20; put(0, textOf(p));
    if (!p.getElementsByTagNameNS('*', 'tbl').length) links(p);
    for (const tbl of kids(p, 'run').flatMap(r => kids(r, 'tbl'))) for (const tr of kids(tbl, 'tr')) {
      y -= 20;
      kids(tr, 'tc').forEach((tc, i) => {
        const col = +(kids(tc, 'cellAddr')[0]?.getAttribute('colAddr') ?? i);
        const at = (tag, k) => +(kids(tc, tag)[0]?.getAttribute(k) || 1);
        items.cells.push([col * 200 - 5, y + 15 - 20 * at('cellSpan', 'rowSpan'), (col + at('cellSpan', 'colSpan')) * 200 - 5, y + 15]);
        put(col * 200, [...tc.getElementsByTagNameNS('*', 'p')].map(textOf).join(' '));
        links(tc);
      });
    }
  };
  for (const n of names) {
    const xml = new DOMParser().parseFromString(strFromU8(zip[n]), 'application/xml');
    kids(xml.documentElement, 'p').forEach(para);
  }
  return [items];
}

export async function readPages(file, ext, max = 30) {
  const buf = await file.arrayBuffer();
  return ext === 'pdf' ? readPdf(buf, max) : ext === 'hwp' ? readHwp(buf) : readHwpx(buf);
}
