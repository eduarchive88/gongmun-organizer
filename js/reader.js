// 파일 → 글자 조각. 모두 브라우저 안에서 처리한다.
import { unzipSync, strFromU8 } from '../vendor/fflate.js';

export const READABLE = ['pdf', 'hwpx'];
let pdfjs;

async function readPdf(buf) {
  if (!pdfjs) {
    pdfjs = await import('../vendor/pdfjs/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
  }
  const task = pdfjs.getDocument({ data: new Uint8Array(buf), cMapUrl: new URL('../vendor/pdfjs/cmaps/', import.meta.url).href,
    cMapPacked: true, isEvalSupported: false, disableFontFace: true, verbosity: 0 });
  try {
    const pdf = await task.promise, pages = [];
    for (let i = 1; i <= Math.min(pdf.numPages, 30); i++) {
      const { items } = await (await pdf.getPage(i)).getTextContent();
      pages.push(items.filter(t => t.str !== undefined).map(t => ({ x: t.transform[4], y: t.transform[5], w: t.width, h: t.height, s: t.str })));
    }
    return pages;
  } finally { task.destroy(); }
}

// 한글(hwpx)은 좌표가 없으므로 문단은 한 줄, 표는 행마다 한 줄로 놓는다.
function readHwpx(buf) {
  const zip = unzipSync(new Uint8Array(buf), { filter: f => /^Contents\/section\d+\.xml$/.test(f.name) });
  const names = Object.keys(zip).sort((a, b) => a.match(/\d+/)[0] - b.match(/\d+/)[0]);
  const items = [];
  let y = 0;
  const kids = (el, name) => [...el.children].filter(c => c.localName === name);
  const textOf = p => kids(p, 'run').flatMap(r => kids(r, 't')).map(t => t.textContent).join('');
  const put = (x, s) => s.trim() && items.push({ x, y, w: Math.min(s.length * 10, 170), h: 12, s });
  const para = p => {
    y -= 20; put(0, textOf(p));
    for (const tbl of kids(p, 'run').flatMap(r => kids(r, 'tbl'))) for (const tr of kids(tbl, 'tr')) {
      y -= 20;
      kids(tr, 'tc').forEach((tc, i) => {
        const col = +(kids(tc, 'cellAddr')[0]?.getAttribute('colAddr') ?? i);
        put(col * 200, [...tc.getElementsByTagNameNS('*', 'p')].map(textOf).join(' '));
      });
    }
  };
  for (const n of names) {
    const xml = new DOMParser().parseFromString(strFromU8(zip[n]), 'application/xml');
    kids(xml.documentElement, 'p').forEach(para);
  }
  return [items];
}

export async function readPages(file, ext) {
  const buf = await file.arrayBuffer();
  return ext === 'pdf' ? readPdf(buf) : readHwpx(buf);
}
