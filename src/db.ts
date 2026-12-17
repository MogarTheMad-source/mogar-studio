import type { AudioRecord, Project } from './types';

const DB_NAME = 'mogar-studio';
const DB_VERSION = 1;
const PROJECTS = 'projects';
const AUDIO = 'audio';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('This browser does not support local storage (IndexedDB).'));
      return;
    }
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (err) {
      reject(err);
      return;
    }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(PROJECTS)) {
        db.createObjectStore(PROJECTS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(AUDIO)) {
        db.createObjectStore(AUDIO, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error ?? new Error('Could not open local storage.'));
    req.onblocked = () => reject(new Error('Local storage is blocked by another tab. Close other Mogar Studio tabs and try again.'));
  });
  dbPromise.catch(() => {
    dbPromise = null;
  });
  return dbPromise;
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Storage request failed.'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Storage write failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('Storage write was cancelled.'));
  });
}

export async function getAllProjects(): Promise<Project[]> {
  const db = await openDb();
  const tx = db.transaction(PROJECTS, 'readonly');
  const all = await request(tx.objectStore(PROJECTS).getAll() as IDBRequest<Project[]>);
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getProject(id: string): Promise<Project | undefined> {
  const db = await openDb();
  const tx = db.transaction(PROJECTS, 'readonly');
  return request(tx.objectStore(PROJECTS).get(id) as IDBRequest<Project | undefined>);
}

export async function putProject(project: Project): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(PROJECTS, 'readwrite');
  tx.objectStore(PROJECTS).put(project);
  await txDone(tx);
}

export async function deleteProjectRecord(id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(PROJECTS, 'readwrite');
  tx.objectStore(PROJECTS).delete(id);
  await txDone(tx);
}

export async function getAudioRecord(id: string): Promise<AudioRecord | undefined> {
  const db = await openDb();
  const tx = db.transaction(AUDIO, 'readonly');
  return request(tx.objectStore(AUDIO).get(id) as IDBRequest<AudioRecord | undefined>);
}

export async function putAudioRecord(record: AudioRecord): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(AUDIO, 'readwrite');
  tx.objectStore(AUDIO).put(record);
  await txDone(tx);
}

export async function deleteAudioRecord(id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(AUDIO, 'readwrite');
  tx.objectStore(AUDIO).delete(id);
  await txDone(tx);
}

export async function getAllAudioKeys(): Promise<string[]> {
  const db = await openDb();
  const tx = db.transaction(AUDIO, 'readonly');
  const keys = await request(tx.objectStore(AUDIO).getAllKeys());
  return keys.map(String);
}

/**
 * Deletes audio recordings that are not used by any saved project.
 * Protected ids (for example recordings in the open undo history) are kept.
 */
export async function cleanupUnreferencedAudio(protectedIds: Iterable<string> = []): Promise<number> {
  const projects = await getAllProjects();
  const used = new Set<string>(protectedIds);
  for (const p of projects) {
    for (const t of p.tracks) {
      for (const c of t.clips) used.add(c.audioId);
    }
  }
  const keys = await getAllAudioKeys();
  const db = await openDb();
  let removed = 0;
  for (const id of keys) {
    if (used.has(id)) continue;
    const tx = db.transaction(AUDIO, 'readwrite');
    tx.objectStore(AUDIO).delete(id);
    await txDone(tx);
    removed++;
  }
  return removed;
}

export interface StorageInfo {
  usage: number;
  quota: number;
  supported: boolean;
  persisted: boolean | null;
}

export async function getStorageInfo(): Promise<StorageInfo> {
  let usage = 0;
  let quota = 0;
  let supported = false;
  let persisted: boolean | null = null;
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const est = await navigator.storage.estimate();
      usage = est.usage ?? 0;
      quota = est.quota ?? 0;
      supported = quota > 0;
    }
    if (navigator.storage && navigator.storage.persisted) {
      persisted = await navigator.storage.persisted();
    }
  } catch {
    // Storage estimates are optional.
  }
  return { usage, quota, supported, persisted };
}

export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (navigator.storage && navigator.storage.persist) {
      return await navigator.storage.persist();
    }
  } catch {
    // Not supported.
  }
  return false;
}

export function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; message?: string; code?: number };
  return (
    e.name === 'QuotaExceededError' ||
    e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    e.code === 22 ||
    /quota/i.test(e.message ?? '')
  );
}
