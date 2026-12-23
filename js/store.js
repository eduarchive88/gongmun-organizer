// 폴더 연결(IndexedDB)과 정리 결과(저장할 폴더 안의 공문목록.json)
export const LIST_FILE = '공문목록.json';

const db = new Promise((ok, no) => {
  const r = indexedDB.open('gongmun', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
const tx = async (mode, fn) => {
  const t = (await db).transaction('kv', mode), req = fn(t.objectStore('kv'));
  return new Promise((ok, no) => { t.oncomplete = () => ok(req.result); t.onerror = t.onabort = () => no(t.error); });
};
export const kvGet = k => tx('readonly', s => s.get(k));
export const kvSet = (k, v) => tx('readwrite', s => s.put(v, k));

/** 이 브라우저에 저장한 연결과 설정만 지운다. 폴더 안의 파일은 건드리지 않는다. */
export const kvClear = () => tx('readwrite', s => s.clear());

export const allowed = async (h, mode) => !!h && (await h.queryPermission({ mode })) === 'granted';
export const ask = async (h, mode) => (await allowed(h, mode)) || (await h.requestPermission({ mode })) === 'granted';

export async function writeFile(dir, name, data) {
  const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
  try { await w.write(data); } catch (e) { await w.abort().catch(() => {}); throw e; }
  await w.close();
}

const exists = async (dir, name) => {
  try { await dir.getFileHandle(name); return true; }
  catch (e) { if (e.name === 'NotFoundError') return false; if (e.name === 'TypeMismatchError') return true; throw e; }
};
const dirExists = async (dir, name) => {
  try { await dir.getDirectoryHandle(name); return true; }
  catch (e) { if (e.name === 'NotFoundError') return false; if (e.name === 'TypeMismatchError') return true; throw e; }
};
/** 이미 있으면 (2), (3)… 을 붙인 이름 */
export async function freeName(dir, name, isDir) {
  const dot = isDir ? -1 : name.lastIndexOf('.');
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let i = 1; ; i++) {
    const n = i === 1 ? name : `${base} (${i})${ext}`;
    if (!(await (isDir ? dirExists : exists)(dir, n))) return n;
  }
}

export async function loadList(dest) {
  let text;
  try { text = await (await (await dest.getFileHandle(LIST_FILE)).getFile()).text(); }
  catch (e) { if (e.name === 'NotFoundError') return { version: 1, docs: [], removed: [] }; throw e; }
  let data;
  try { data = JSON.parse(text); } catch { /* 아래에서 처리 */ }
  if (!Array.isArray(data?.docs)) throw new Error(`저장할 폴더의 ${LIST_FILE} 파일이 손상되어 읽을 수 없습니다. 파일 이름을 바꿔 두고 다시 정리하세요.`);
  data.removed ||= [];
  return data;
}
export const saveList = (dest, data) => Promise.all([
  writeFile(dest, LIST_FILE, JSON.stringify(data, null, 1)), kvSet('cache', data)]);
