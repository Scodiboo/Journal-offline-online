/**
 * ============================================================================
 * OJT DIGITAL JOURNAL — OFFLINE-FIRST LOCAL DATABASE (IndexedDB + Fallback)
 * ============================================================================
 * Every create, edit, and delete hits this local store first so the app works
 * reliably with zero internet connection. All storage calls are wrapped in
 * try/catch with an automatic localStorage fallback if IndexedDB is blocked.
 */

const DB_NAME = 'ojt_digital_journal_v1';
const DB_VERSION = 1;
const STORES = ['kv', 'entries', 'todos', 'contacts', 'connections', 'sync_queue', 'local_users'];
const LS_PREFIX = 'ojt_fb_';

let dbPromise = null;
let useMemoryFallback = false;
const memoryStore = {};

/**
 * Opens or initializes IndexedDB. Falls back cleanly to localStorage/memory.
 */
function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') {
        resolve(null);
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (event) => {
        const db = event.target.result;
        STORES.forEach((storeName) => {
          if (!db.objectStoreNames.contains(storeName)) {
            const keyPath = storeName === 'kv' ? 'key' : 'id';
            const store = db.createObjectStore(storeName, { keyPath });
            if (storeName === 'entries') {
              store.createIndex('user_id', 'user_id', { unique: false });
              store.createIndex('entry_date', 'entry_date', { unique: false });
            } else if (storeName === 'todos' || storeName === 'contacts') {
              store.createIndex('user_id', 'user_id', { unique: false });
            }
          }
        });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

function lsGetStore(storeName) {
  try {
    if (useMemoryFallback) return memoryStore[storeName] || {};
    const raw = localStorage.getItem(LS_PREFIX + storeName);
    return raw ? JSON.parse(raw) : {};
  } catch {
    useMemoryFallback = true;
    return memoryStore[storeName] || {};
  }
}

function lsSetStore(storeName, obj) {
  try {
    if (useMemoryFallback) {
      memoryStore[storeName] = obj;
      return;
    }
    localStorage.setItem(LS_PREFIX + storeName, JSON.stringify(obj));
  } catch {
    useMemoryFallback = true;
    memoryStore[storeName] = obj;
  }
}

/**
 * Reads all records from a store.
 */
export async function dbGetAll(storeName) {
  try {
    const db = await openDB();
    if (db) {
      return await new Promise((resolve) => {
        try {
          const tx = db.transaction(storeName, 'readonly');
          const req = tx.objectStore(storeName).getAll();
          req.onsuccess = () => resolve(req.result || []);
          req.onerror = () => resolve(Object.values(lsGetStore(storeName)));
        } catch {
          resolve(Object.values(lsGetStore(storeName)));
        }
      });
    }
  } catch {
    // Fallback below
  }
  return Object.values(lsGetStore(storeName));
}

/**
 * Reads one record by key/id.
 */
export async function dbGet(storeName, key) {
  try {
    const db = await openDB();
    if (db) {
      return await new Promise((resolve) => {
        try {
          const tx = db.transaction(storeName, 'readonly');
          const req = tx.objectStore(storeName).get(key);
          req.onsuccess = () => resolve(req.result || null);
          req.onerror = () => resolve(lsGetStore(storeName)[key] || null);
        } catch {
          resolve(lsGetStore(storeName)[key] || null);
        }
      });
    }
  } catch {
    // Fallback below
  }
  return lsGetStore(storeName)[key] || null;
}

/**
 * Inserts or updates a record in a store.
 */
export async function dbPut(storeName, record) {
  const keyField = storeName === 'kv' ? 'key' : 'id';
  const keyVal = record[keyField];
  // Mirror lightweight copy or handle fallback
  try {
    const db = await openDB();
    if (db) {
      await new Promise((resolve, reject) => {
        try {
          const tx = db.transaction(storeName, 'readwrite');
          tx.objectStore(storeName).put(record);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => reject(tx.error);
        } catch (err) {
          reject(err);
        }
      });
      return record;
    }
  } catch {
    // Fallback to localStorage below
  }
  const map = lsGetStore(storeName);
  map[keyVal] = record;
  lsSetStore(storeName, map);
  return record;
}

/**
 * Deletes a record by key/id.
 */
export async function dbDelete(storeName, key) {
  try {
    const db = await openDB();
    if (db) {
      await new Promise((resolve, reject) => {
        try {
          const tx = db.transaction(storeName, 'readwrite');
          tx.objectStore(storeName).delete(key);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => reject(tx.error);
        } catch (err) {
          reject(err);
        }
      });
      return true;
    }
  } catch {
    // Fallback below
  }
  const map = lsGetStore(storeName);
  delete map[key];
  lsSetStore(storeName, map);
  return true;
}

/**
 * Key-value convenience helpers.
 */
export async function kvGet(key, fallback = null) {
  const rec = await dbGet('kv', key);
  return rec ? rec.value : fallback;
}

export async function kvSet(key, value) {
  return dbPut('kv', { key, value, updated_at: new Date().toISOString() });
}

export async function kvDelete(key) {
  return dbDelete('kv', key);
}

/**
 * Generates a collision-resistant UUID v4 string.
 */
export function uid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Hashes a PIN or local password with SHA-256 + salt via Web Crypto API.
 */
export async function hashSecret(secret, salt = 'ojt_salt_v1') {
  const text = `${salt}:${String(secret)}`;
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const enc = new TextEncoder().encode(text);
      const buf = await crypto.subtle.digest('SHA-256', enc);
      return Array.from(new Uint8Array(buf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // Fallback deterministic hash if subtle is unavailable in insecure context
  }
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * Compresses an uploaded image File into a lightweight JPEG data URL.
 * Used for both profile avatars and daily proof photos before saving offline.
 */
export function compressImage(file, maxDimension = 960, quality = 0.72) {
  return new Promise((resolve, reject) => {
    try {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Could not read image file.'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Invalid image format.'));
        img.onload = () => {
          let { width, height } = img;
          if (width > maxDimension || height > maxDimension) {
            if (width >= height) {
              height = Math.round((height * maxDimension) / width);
              width = maxDimension;
            } else {
              width = Math.round((width * maxDimension) / height);
              height = maxDimension;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, width, height);
          resolve(canvas.toDataURL('image/jpeg', quality));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Escapes HTML entities to prevent XSS when formatting strings.
 */
export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Validates that a URL is safe for href/src usage (blocks javascript: XSS).
 */
export function safeImageSrc(src) {
  if (!src || typeof src !== 'string') return '';
  if (src.startsWith('data:image/jpeg;base64,') || src.startsWith('data:image/png;base64,') || src.startsWith('data:image/webp;base64,')) {
    return src;
  }
  try {
    const parsed = new URL(src, window.location.origin);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
  } catch {
    return '';
  }
  return '';
}
