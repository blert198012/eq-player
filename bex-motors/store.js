// store.js: IndexedDB storage for Bex Motors. Everything the mechanic adds lives here.
// Database "bex-motors". Stores: cars, jobs, fuses, diagrams (jobs/fuses/diagrams have a carId index).

const DB_NAME = 'bex-motors';
const DB_VERSION = 1;
const CHILD_STORES = ['jobs', 'fuses', 'diagrams'];

let dbPromise = null;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      if (!('indexedDB' in self)) {
        reject(new Error('This browser has no IndexedDB, so records cannot be saved.'));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('cars')) db.createObjectStore('cars', { keyPath: 'id' });
        for (const name of CHILD_STORES) {
          if (!db.objectStoreNames.contains(name)) {
            const s = db.createObjectStore(name, { keyPath: 'id' });
            s.createIndex('carId', 'carId');
          }
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { dbPromise = null; reject(req.error); };
    });
  }
  return dbPromise;
}

function req(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

// Runs fn(tx) in one transaction; resolves when the transaction has committed.
function withTx(names, mode, fn) {
  return open().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(names, mode);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Save was cancelled by the browser.'));
    fn(tx);
  }));
}

export async function getAll(name) {
  const db = await open();
  return req(db.transaction(name, 'readonly').objectStore(name).getAll());
}

export async function get(name, id) {
  const db = await open();
  return req(db.transaction(name, 'readonly').objectStore(name).get(id));
}

export async function byCar(name, carId) {
  const db = await open();
  return req(db.transaction(name, 'readonly').objectStore(name).index('carId').getAll(carId));
}

export async function put(name, rec) {
  await withTx([name], 'readwrite', (tx) => tx.objectStore(name).put(rec));
}

export async function del(name, id) {
  await withTx([name], 'readwrite', (tx) => tx.objectStore(name).delete(id));
}

// Writes several stores in one transaction: putMany({cars: [...], jobs: [...]})
export async function putMany(batches) {
  const names = Object.keys(batches).filter((n) => batches[n].length);
  if (!names.length) return;
  await withTx(names, 'readwrite', (tx) => {
    for (const name of names) {
      const s = tx.objectStore(name);
      for (const rec of batches[name]) s.put(rec);
    }
  });
}

// Removes a car and everything attached to it.
export async function deleteCar(carId) {
  const keys = {};
  const db = await open();
  for (const name of CHILD_STORES) {
    keys[name] = await req(db.transaction(name, 'readonly').objectStore(name).index('carId').getAllKeys(carId));
  }
  await withTx(['cars', ...CHILD_STORES], 'readwrite', (tx) => {
    tx.objectStore('cars').delete(carId);
    for (const name of CHILD_STORES) {
      const s = tx.objectStore(name);
      for (const k of keys[name]) s.delete(k);
    }
  });
}
