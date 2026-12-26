const tables = ['characters', 'media', 'originals', 'worldbooks', 'sessions', 'history', 'preferences', 'providers'] as const;
type Table = typeof tables[number];
let opening: Promise<IDBDatabase> | undefined;

export function openDatabase() {
  return opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('hasbai-tavern', 1);
    request.onupgradeneeded = () => {
      for (const name of tables) request.result.createObjectStore(name);
    };
    request.onerror = () => {
      opening = undefined;
      reject(Error('无法打开 IndexedDB，请检查本站的存储权限'));
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); opening = undefined; };
      db.onclose = () => { opening = undefined; };
      resolve(db);
    };
  });
}

export async function read<T>(table: Table, key: string): Promise<T | undefined> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction(table).objectStore(table).get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function list<T>(table: Table): Promise<T[]> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction(table).objectStore(table).getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function requireRecord<T>(table: Table, key: string) {
  const record = await read<T>(table, key);
  if (!record) throw Error('本地记录已删除，请刷新页面');
  return record;
}

// Related records (e.g. directory entry and transcript) commit or roll back together.
export type Change = [table: Table, key: string, value?: unknown];
export async function commit(...changes: Change[]) {
  const db = await openDatabase();
  return new Promise<void>((resolve, reject) => {
    const stores = new Set(changes.map(([table]) => table));
    const edited = changes.some(([table, key]) => table === 'characters' || table === 'worldbooks' || table === 'providers'
      || (table === 'preferences' && (key === 'settings' || key === 'prompts')));
    if (edited) stores.add('preferences');
    const tx = db.transaction([...stores], 'readwrite');
    if (edited) tx.objectStore('preferences').put(crypto.randomUUID(), 'configRevision');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error?.name === 'QuotaExceededError' ? Error('本机存储空间不足，保存失败') : tx.error);
    try {
      for (const [table, key, value] of changes) {
        const store = tx.objectStore(table);
        if (value === undefined) store.delete(key);
        else store.put(value, key);
      }
    } catch (error) {
      tx.abort();
      reject(error);
    }
  });
}
