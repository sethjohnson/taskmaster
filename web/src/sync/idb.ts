import type { TaskView } from '../../../src/shared/types.ts';

export interface OutboxMutation {
  client_mutation_id: string;
  method: 'POST' | 'PATCH' | 'DELETE';
  route: string;
  body?: Record<string, unknown>;
  created_at: string;
}

const DB_NAME = 'taskmaster-v1';
const DB_VERSION = 1;

function openIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('tasks')) {
        db.createObjectStore('tasks', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('outbox')) {
        const outbox = db.createObjectStore('outbox', { keyPath: 'client_mutation_id' });
        outbox.createIndex('created_at', 'created_at', { unique: false });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore<T>(
  storeName: 'tasks' | 'outbox' | 'meta',
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T> {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    const req = fn(store);
    let result: T;
    if (req) {
      req.onsuccess = () => {
        result = req.result;
      };
    }
    tx.oncomplete = () => {
      db.close();
      resolve(result);
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export async function idbGetAllTasks(): Promise<TaskView[]> {
  return withStore('tasks', 'readonly', (s) => s.getAll() as IDBRequest<TaskView[]>);
}

export async function idbReplaceTasks(tasks: TaskView[]): Promise<void> {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('tasks', 'readwrite');
    const store = tx.objectStore('tasks');
    store.clear();
    for (const t of tasks) store.put(t);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

export async function idbUpsertTask(task: TaskView): Promise<void> {
  await withStore('tasks', 'readwrite', (s) => s.put(task));
}

export async function idbDeleteTask(id: string): Promise<void> {
  await withStore('tasks', 'readwrite', (s) => s.delete(id));
}

export async function idbGetOutbox(): Promise<OutboxMutation[]> {
  const items = await withStore('outbox', 'readonly', (s) => s.getAll() as IDBRequest<OutboxMutation[]>);
  return items.sort((a, b) => a.created_at.localeCompare(b.created_at));
}

export async function idbEnqueueOutbox(item: OutboxMutation): Promise<void> {
  await withStore('outbox', 'readwrite', (s) => s.put(item));
}

export async function idbRemoveOutbox(clientMutationId: string): Promise<void> {
  await withStore('outbox', 'readwrite', (s) => s.delete(clientMutationId));
}

export async function idbGetMeta<T = unknown>(key: string): Promise<T | null> {
  const row = await withStore('meta', 'readonly', (s) => s.get(key) as IDBRequest<{ key: string; value: T } | undefined>);
  return row ? row.value : null;
}

export async function idbSetMeta<T = unknown>(key: string, value: T): Promise<void> {
  await withStore('meta', 'readwrite', (s) => s.put({ key, value }));
}
