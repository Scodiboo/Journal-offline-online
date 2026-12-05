/**
 * ============================================================================
 * OJT DIGITAL JOURNAL — SERVICE WORKER (OFFLINE APP SHELL + ASSET CACHE)
 * ============================================================================
 */

const CACHE_NAME = 'ojt-journal-shell-v6';
const APP_SHELL_URLS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/icon.svg',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Never cache Supabase REST/Auth/Realtime/Storage requests in HTTP SW cache
  if (url.hostname.endsWith('.supabase.co') || url.pathname.startsWith('/rest/') || url.pathname.startsWith('/auth/')) {
    return;
  }

  // Navigation requests: network-first, fall back to cached index.html offline
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', copy));
          return res;
        })
        .catch(() => caches.match('/index.html'))
    );
    return;
  }

  // Same-origin assets & fonts: stale-while-revalidate for instant offline startup
  if (url.origin === self.location.origin || url.hostname.includes('fonts.g')) {
    event.respondWith(
      caches.match(request).then((cached) => {
        const networkFetch = fetch(request)
          .then((res) => {
            if (res && res.status === 200) {
              const copy = res.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
            }
            return res;
          })
          .catch(() => cached);
        return cached || networkFetch;
      })
    );
  }
});

self.addEventListener('notificationclick', (event) => {
  const action = event.action || '';
  const data = event.notification.data || {};
  event.notification.close();

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      clients.forEach((client) => {
        client.postMessage({ type: 'ALARM_ACTION', action, data });
      });
      if (action === 'dismiss' || action === 'snooze') {
        return;
      }
      for (const client of clients) {
        if ('focus' in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow('/');
    })
  );
});

function readKvFromIndexedDb(key) {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open('ojt_digital_journal_v1', 1);
      req.onerror = () => resolve(null);
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('kv')) {
          resolve(null);
          return;
        }
        const tx = db.transaction('kv', 'readonly');
        const getReq = tx.objectStore('kv').get(key);
        getReq.onerror = () => resolve(null);
        getReq.onsuccess = () => resolve(getReq.result ? getReq.result.value : null);
      };
    } catch {
      resolve(null);
    }
  });
}

function writeKvToIndexedDb(key, value) {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open('ojt_digital_journal_v1', 1);
      req.onerror = () => resolve(false);
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('kv')) {
          resolve(false);
          return;
        }
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put({ key, value, updated_at: new Date().toISOString() });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      };
    } catch {
      resolve(false);
    }
  });
}

function swTodayIso() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

async function runSwAlarmCheck() {
  const user = await readKvFromIndexedDb('active_session_user');
  if (!user || !user.id) return;

  const [alarms, settings, firedMapRaw] = await Promise.all([
    readKvFromIndexedDb(`alarms:${user.id}`),
    readKvFromIndexedDb(`settings:${user.id}`),
    readKvFromIndexedDb(`alarm_sw_notified:${user.id}`)
  ]);
  if (!alarms) return;

  const today = swTodayIso();
  const now = new Date();
  const nowTotalMin = now.getHours() * 60 + now.getMinutes();

  if (alarms.working_days_only && settings) {
    const workingDays = Array.isArray(settings.working_days) && settings.working_days.length
      ? settings.working_days
      : [1, 2, 3, 4, 5];
    if (!workingDays.includes(now.getDay())) return;
    const holidays = Array.isArray(settings.holidays) ? settings.holidays : [];
    if (holidays.some((h) => (typeof h === 'string' ? h : h.date) === today)) return;
  }

  const firedMap = firedMapRaw && typeof firedMapRaw === 'object' ? { ...firedMapRaw } : {};
  const candidates = [];
  if (alarms.break_enabled && alarms.break_time) {
    candidates.push({ kind: 'break', time: alarms.break_time, title: 'Break Time!', body: `Time for your ${alarms.break_minutes || 15}-minute break.` });
  }
  if (alarms.lunch_enabled && alarms.lunch_time) {
    candidates.push({ kind: 'lunch', time: alarms.lunch_time, title: 'Lunch Break!', body: `Time for your ${(settings && settings.lunch_minutes) || 60}-minute lunch break.` });
  }
  if (alarms.afternoon_enabled && alarms.afternoon_time) {
    candidates.push({ kind: 'afternoon', time: alarms.afternoon_time, title: 'Afternoon Break!', body: `Time for your ${alarms.afternoon_minutes || 15}-minute afternoon break.` });
  }

  let changed = false;
  for (const c of candidates) {
    const parts = String(c.time).split(':').map(Number);
    if (parts.length < 2) continue;
    const targetMin = parts[0] * 60 + parts[1];
    const key = `${today}:${c.kind}:${c.time}`;
    if (firedMap[key]) continue;
    if (nowTotalMin >= targetMin && nowTotalMin <= targetMin + 15) {
      firedMap[key] = new Date().toISOString();
      changed = true;
      await self.registration.showNotification(c.title, {
        body: c.body,
        icon: '/pwa-192x192.png',
        badge: '/pwa-192x192.png',
        tag: `ojt-alarm-${c.kind}`,
        renotify: true,
        requireInteraction: true,
        vibrate: [500, 150, 500, 150, 500, 150, 500],
        actions: [
          { action: 'snooze', title: 'Snooze 5 min' },
          { action: 'dismiss', title: 'Dismiss' }
        ],
        data: { url: '/', title: c.title, body: c.body }
      });
    }
  }
  if (changed) {
    await writeKvToIndexedDb(`alarm_sw_notified:${user.id}`, firedMap);
  }
}

self.addEventListener('periodicsync', (event) => {
  if (event.tag === 'ojt-break-lunch-check') {
    event.waitUntil(runSwAlarmCheck());
  }
});

self.addEventListener('message', (event) => {
  if (event.data && (event.data.type === 'CHECK_ALARMS' || event.data.type === 'SYNC_ALARMS')) {
    event.waitUntil(runSwAlarmCheck());
  }
});
