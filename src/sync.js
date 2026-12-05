/**
 * ============================================================================
 * OJT DIGITAL JOURNAL — OFFLINE-FIRST SYNC ENGINE & SUPABASE CONNECTOR
 * ============================================================================
 * Architecture:
 * 1. Every local mutation (create/edit/delete) persists to IndexedDB first and
 *    adds an operation to `sync_queue`.
 * 2. When online & Supabase is configured + signed in, `flushQueue()` pushes
 *    changes using upsert + last-write-wins (`updated_at`) and retries failed
 *    items with exponential backoff.
 * 3. Realtime Presence + 60-second heartbeat keeps the Community Directory live,
 *    while caching the last-loaded directory locally for offline viewing.
 */

import { createClient } from '@supabase/supabase-js';
import { getSupabaseConfig } from './config.js';
import { dbDelete, dbGetAll, dbPut, kvGet, kvSet, uid } from './db.js';

let supabase = null;
let realtimeChannel = null;
let heartbeatTimer = null;
let retryTimer = null;
let isFlushing = false;
let pendingFlushRequested = false;
let pendingFlushForce = false;

const statusListeners = new Set();
let syncState = {
  mode: 'local', // 'local' | 'offline' | 'syncing' | 'synced' | 'error'
  pendingCount: 0,
  lastSyncedAt: null,
  lastError: ''
};

export function onSyncStatusChange(fn) {
  statusListeners.add(fn);
  fn({ ...syncState });
  return () => statusListeners.delete(fn);
}

function emitSyncState(patch) {
  syncState = { ...syncState, ...patch };
  statusListeners.forEach((fn) => fn({ ...syncState }));
}

export function getSyncState() {
  return { ...syncState };
}

/**
 * Initializes or re-initializes the Supabase client from current config.
 */
export function initSupabaseClient() {
  const cfg = getSupabaseConfig();
  if (!cfg.url || !cfg.anonKey) {
    supabase = null;
    emitSyncState({ mode: navigator.onLine ? 'local' : 'offline', lastError: '' });
    return null;
  }
  try {
    supabase = createClient(cfg.url, cfg.anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true
      }
    });
    return supabase;
  } catch (err) {
    supabase = null;
    emitSyncState({ mode: 'error', lastError: err.message || 'Invalid Supabase configuration.' });
    return null;
  }
}

export function getSupabase() {
  return supabase;
}

export function isCloudConfigured() {
  const cfg = getSupabaseConfig();
  return Boolean(cfg.url && cfg.anonKey);
}

/**
 * Removes any orphaned queue items that don't belong to the active user.
 */
export async function pruneSyncQueue(activeUserId = null) {
  const queue = await dbGetAll('sync_queue');
  for (const item of queue) {
    const owner = item.owner_id || item.payload?.user_id || item.payload?.follower_id || item.payload?.id;
    if (!activeUserId || !owner || owner !== activeUserId) {
      await dbDelete('sync_queue', item.id);
    }
  }
}

/**
 * Clears the entire sync queue (useful for resolving stuck items).
 */
export async function clearSyncQueue() {
  const queue = await dbGetAll('sync_queue');
  for (const item of queue) {
    await dbDelete('sync_queue', item.id);
  }
  emitSyncState({ lastError: '' });
  await refreshQueueMetrics();
}

/**
 * Updates pending count and sync status indicator.
 */
export async function refreshQueueMetrics() {
  const lastSyncedAt = await kvGet('last_synced_at', null);

  if (!supabase || !isCloudConfigured()) {
    emitSyncState({
      mode: navigator.onLine ? 'local' : 'offline',
      pendingCount: 0,
      lastSyncedAt,
      lastError: ''
    });
    return 0;
  }

  let sessionUserId = null;
  try {
    const { data } = await supabase.auth.getSession();
    sessionUserId = data?.session?.user?.id || null;
  } catch {
    sessionUserId = null;
  }

  const queue = await dbGetAll('sync_queue');
  const activeItems = sessionUserId
    ? queue.filter((item) => {
        const owner = item.owner_id || item.payload?.user_id || item.payload?.follower_id || item.payload?.id;
        return owner === sessionUserId;
      })
    : [];
  const pendingCount = activeItems.length;

  if (!navigator.onLine) {
    emitSyncState({ mode: 'offline', pendingCount, lastSyncedAt });
  } else if (!sessionUserId) {
    emitSyncState({ mode: 'local', pendingCount: 0, lastSyncedAt, lastError: '' });
  } else if (isFlushing) {
    emitSyncState({ mode: 'syncing', pendingCount, lastSyncedAt });
  } else if (pendingCount > 0) {
    emitSyncState({
      mode: 'error',
      pendingCount,
      lastSyncedAt
    });
  } else {
    emitSyncState({ mode: 'synced', pendingCount: 0, lastSyncedAt, lastError: '' });
  }
  return pendingCount;
}

/**
 * Enqueues a mutation into the offline sync queue and triggers immediate sync if online.
 */
export async function enqueueSync(table, op, recordId, payload) {
  if (!isCloudConfigured() || !supabase) {
    await refreshQueueMetrics();
    return;
  }
  const activeUser = await kvGet('active_session_user', null);
  if (activeUser?.mode !== 'supabase') {
    await refreshQueueMetrics();
    return;
  }
  const queueItem = {
    id: `${table}:${recordId}`,
    owner_id: activeUser.id,
    table,
    op, // 'upsert' | 'delete'
    record_id: recordId,
    payload,
    updated_at: payload?.updated_at || new Date().toISOString(),
    attempts: 0,
    next_retry_at: 0
  };
  await dbPut('sync_queue', queueItem);
  await refreshQueueMetrics();
  if (navigator.onLine && supabase) {
    flushSyncQueue();
  }
}

/**
 * Uploads compressed data URL proof image to Supabase Storage if pending.
 */
async function uploadProofIfNeeded(entry, userId) {
  if (!supabase || !entry.photo_data_url || entry.photo_synced) {
    return entry.photo_path || null;
  }
  try {
    const res = await fetch(entry.photo_data_url);
    const blob = await res.blob();
    const path = `${userId}/${entry.id}.jpg`;
    const { error } = await supabase.storage
      .from('journal-proofs')
      .upload(path, blob, { contentType: 'image/jpeg', upsert: true });
    if (!error) {
      entry.photo_path = path;
      entry.photo_synced = true;
      await dbPut('entries', entry);
      return path;
    }
  } catch {
    // Keep offline photo_data_url; will retry on next sync
  }
  return entry.photo_path || null;
}

function emptyToNull(val) {
  if (val === '' || val === undefined || val === null) return null;
  return val;
}

/**
 * Flushes queued offline mutations to Supabase using last-write-wins (`updated_at`).
 */
export async function flushSyncQueue(force = false) {
  if (isFlushing) {
    pendingFlushRequested = true;
    if (force) pendingFlushForce = true;
    return { synced: 0, failed: 0, lastError: '' };
  }
  if (!navigator.onLine || !supabase) {
    await refreshQueueMetrics();
    return { synced: 0, failed: 0, lastError: '' };
  }

  const { data: sessionData } = await supabase.auth.getSession();
  const sessionUser = sessionData?.session?.user;
  if (!sessionUser) {
    await refreshQueueMetrics();
    return { synced: 0, failed: 0, lastError: '' };
  }

  await pruneSyncQueue(sessionUser.id);
  isFlushing = true;
  emitSyncState({ mode: 'syncing', lastError: '' });

  let synced = 0;
  let failed = 0;
  let lastError = '';

  try {
    let runForce = force;
    do {
      pendingFlushRequested = false;
      pendingFlushForce = false;
      const now = Date.now();
      const queue = (await dbGetAll('sync_queue')).sort((a, b) =>
        a.updated_at > b.updated_at ? 1 : -1
      );

      for (const item of queue) {
        if (!runForce && item.next_retry_at && item.next_retry_at > now) {
          continue;
        }
        try {
          let cleanPayload = { ...item.payload };

          if (item.table === 'journal_entries') {
            const photoPath = await uploadProofIfNeeded(cleanPayload, sessionUser.id);
            delete cleanPayload.photo_data_url;
            delete cleanPayload.photo_synced;
            cleanPayload.photo_path = photoPath;
            cleanPayload.user_id = sessionUser.id;
            cleanPayload.tasks = Array.isArray(cleanPayload.tasks) ? cleanPayload.tasks : [];
            cleanPayload.skills = Array.isArray(cleanPayload.skills) ? cleanPayload.skills : [];
            cleanPayload.tools = Array.isArray(cleanPayload.tools) ? cleanPayload.tools : [];
            cleanPayload.break_minutes = Math.max(0, Number(cleanPayload.break_minutes) || 0);
            cleanPayload.hours_worked = Math.max(0, Number(cleanPayload.hours_worked) || 0);
            cleanPayload.overtime_hours = Math.max(0, Number(cleanPayload.overtime_hours) || 0);
            cleanPayload.undertime_hours = Math.max(0, Number(cleanPayload.undertime_hours) || 0);
            cleanPayload.energy = Math.min(5, Math.max(1, Number(cleanPayload.energy) || 3));
            cleanPayload.deleted_at = emptyToNull(cleanPayload.deleted_at);
          } else if (item.table === 'ojt_settings') {
            delete cleanPayload.pin_hash; // Keep PIN lock strictly device-local
            cleanPayload.user_id = sessionUser.id;
            cleanPayload.start_date = emptyToNull(cleanPayload.start_date);
            cleanPayload.target_end_date = emptyToNull(cleanPayload.target_end_date);
          } else if (item.table === 'todos') {
            cleanPayload.user_id = sessionUser.id;
            cleanPayload.due_date = emptyToNull(cleanPayload.due_date);
            cleanPayload.deleted_at = emptyToNull(cleanPayload.deleted_at);
          } else if (item.table === 'contacts') {
            cleanPayload.user_id = sessionUser.id;
            cleanPayload.deleted_at = emptyToNull(cleanPayload.deleted_at);
          } else if (item.table === 'connections') {
            cleanPayload.follower_id = sessionUser.id;
            cleanPayload.deleted_at = emptyToNull(cleanPayload.deleted_at);
          } else if (item.table === 'profiles') {
            cleanPayload.id = sessionUser.id;
            cleanPayload.start_date = emptyToNull(cleanPayload.start_date);
          }

          let { error } = await supabase.from(item.table).upsert(cleanPayload);

          // Recover automatically if a duplicate active entry exists for the same date
          if (error && error.code === '23505' && item.table === 'journal_entries' && !cleanPayload.deleted_at) {
            await supabase
              .from('journal_entries')
              .update({ deleted_at: new Date().toISOString(), updated_at: new Date().toISOString() })
              .eq('user_id', sessionUser.id)
              .eq('entry_date', cleanPayload.entry_date)
              .neq('id', cleanPayload.id)
              .is('deleted_at', null);
            const retryRes = await supabase.from(item.table).upsert(cleanPayload);
            error = retryRes.error;
          }

          if (error) throw error;

          await dbDelete('sync_queue', item.id);
          synced += 1;
        } catch (err) {
          failed += 1;
          lastError = err.message || 'Sync error';
          const attempts = (item.attempts || 0) + 1;
          const backoffMs = Math.min(60000, 2000 * Math.pow(2, attempts - 1));
          await dbPut('sync_queue', {
            ...item,
            attempts,
            next_retry_at: Date.now() + backoffMs
          });
          emitSyncState({ lastError });
        }
      }
      runForce = pendingFlushForce;
    } while (pendingFlushRequested && navigator.onLine);
  } finally {
    isFlushing = false;
  }

  if (synced > 0) {
    await kvSet('last_synced_at', new Date().toISOString());
  }
  const remaining = await refreshQueueMetrics();
  if (failed > 0 && navigator.onLine) {
    emitSyncState({ mode: 'error', pendingCount: remaining, lastError });
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => flushSyncQueue(), 5000);
  } else if (remaining === 0 && navigator.onLine && supabase) {
    emitSyncState({ mode: 'synced', pendingCount: 0, lastError: '' });
  }
  return { synced, failed, lastError };
}

/**
 * Pulls latest remote records and merges with local IndexedDB via last-write-wins.
 */
export async function pullRemoteState(userId) {
  if (!supabase || !navigator.onLine || !userId) return;

  try {
    emitSyncState({ mode: 'syncing' });
    const [profileRes, settingsRes, entriesRes, todosRes, contactsRes, connRes] = await Promise.all([
      supabase.from('profiles').select('*').eq('id', userId).maybeSingle(),
      supabase.from('ojt_settings').select('*').eq('user_id', userId).maybeSingle(),
      supabase.from('journal_entries').select('*').eq('user_id', userId),
      supabase.from('todos').select('*').eq('user_id', userId),
      supabase.from('contacts').select('*').eq('user_id', userId),
      supabase.from('connections').select('*').eq('follower_id', userId)
    ]);

    if (profileRes.data) {
      const localProfile = await kvGet(`profile:${userId}`, null);
      if (!localProfile || profileRes.data.updated_at >= (localProfile.updated_at || '')) {
        await kvSet(`profile:${userId}`, profileRes.data);
      }
    }

    if (settingsRes.data) {
      const localSettings = await kvGet(`settings:${userId}`, null);
      if (!localSettings || settingsRes.data.updated_at >= (localSettings.updated_at || '')) {
        await kvSet(`settings:${userId}`, {
          ...settingsRes.data,
          pin_hash: localSettings?.pin_hash || null
        });
      }
    }

    const mergeStore = async (storeName, remoteRows) => {
      if (!Array.isArray(remoteRows)) return;
      const localRows = (await dbGetAll(storeName)).filter((r) => (r.user_id || r.follower_id) === userId);
      const localMap = new Map(localRows.map((r) => [r.id, r]));
      for (const remote of remoteRows) {
        const local = localMap.get(remote.id);
        if (!local || (remote.updated_at || '') >= (local.updated_at || '')) {
          await dbPut(storeName, {
            ...remote,
            photo_data_url: local?.photo_data_url || null,
            photo_synced: Boolean(remote.photo_path)
          });
        }
      }
    };

    await Promise.all([
      mergeStore('entries', entriesRes.data),
      mergeStore('todos', todosRes.data),
      mergeStore('contacts', contactsRes.data),
      mergeStore('connections', connRes.data)
    ]);

    await kvSet('last_synced_at', new Date().toISOString());
    await refreshQueueMetrics();
  } catch (err) {
    emitSyncState({ mode: navigator.onLine ? 'error' : 'offline', lastError: err.message || 'Pull sync failed.' });
  }
}

/**
 * Fetches community directory via privacy-enforcing Postgres RPC and caches offline.
 */
export async function fetchCommunityDirectory(localOwnProfile) {
  const cached = await kvGet('community_cache', { students: [], updatedAt: null });

  if (!supabase || !navigator.onLine) {
    // Include current local profile in directory so offline preview feels populated
    const merged = mergeOwnProfileIntoList(cached.students || [], localOwnProfile);
    return { students: merged, updatedAt: cached.updatedAt, fromCache: true };
  }

  try {
    const { data, error } = await supabase.rpc('get_student_directory');
    if (error) throw error;
    const updatedAt = new Date().toISOString();
    const list = Array.isArray(data) ? data : [];
    await kvSet('community_cache', { students: list, updatedAt });
    return { students: list, updatedAt, fromCache: false };
  } catch {
    const merged = mergeOwnProfileIntoList(cached.students || [], localOwnProfile);
    return { students: merged, updatedAt: cached.updatedAt, fromCache: true };
  }
}

/**
 * Fetches shared classmate journal entries (is_shared = true) and caches offline.
 */
export async function fetchSharedJournals() {
  const cached = await kvGet('shared_journals_cache', { entries: [], updatedAt: null });
  if (!supabase || !navigator.onLine) {
    return { entries: cached.entries || [], updatedAt: cached.updatedAt, fromCache: true };
  }
  try {
    const { data, error } = await supabase
      .from('journal_entries')
      .select('id, user_id, entry_date, time_in, time_out, break_minutes, hours_worked, attendance_type, learnings, tasks, mood, supervisor_remarks, is_shared, created_at, updated_at')
      .eq('is_shared', true)
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .limit(30);
    if (error) throw error;
    const list = Array.isArray(data) ? data : [];
    const updatedAt = new Date().toISOString();
    await kvSet('shared_journals_cache', { entries: list, updatedAt });
    return { entries: list, updatedAt, fromCache: false };
  } catch {
    return { entries: cached.entries || [], updatedAt: cached.updatedAt, fromCache: true };
  }
}

function mergeOwnProfileIntoList(list, ownProfile) {
  if (!ownProfile) return list;
  const idx = list.findIndex((s) => s.id === ownProfile.id || s.username === ownProfile.username);
  const copy = [...list];
  if (idx >= 0) {
    copy[idx] = { ...copy[idx], ...ownProfile };
  } else {
    copy.unshift(ownProfile);
  }
  return copy;
}

/**
 * Starts Realtime Presence + 60-second heartbeat for online/last_seen status.
 */
export function startPresenceHeartbeat(userId, getHideOnlineFn, onDirectoryPulse) {
  stopPresenceHeartbeat();
  if (!supabase || !userId) return;

  const pushHeartbeat = async (online) => {
    if (!supabase || !navigator.onLine) return;
    const hide = Boolean(getHideOnlineFn());
    try {
      await supabase
        .from('profiles')
        .update({
          is_online: hide ? false : online,
          last_seen_at: new Date().toISOString()
        })
        .eq('id', userId);
    } catch {
      // Ignore heartbeat transient errors
    }
  };

  pushHeartbeat(true);
  heartbeatTimer = setInterval(() => {
    if (document.visibilityState === 'visible') {
      pushHeartbeat(true);
    }
  }, 60000);

  try {
    realtimeChannel = supabase
      .channel('ojt-community-presence', {
        config: { presence: { key: userId } }
      })
      .on('presence', { event: 'sync' }, () => {
        if (onDirectoryPulse) onDirectoryPulse();
      })
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'profiles' },
        () => {
          if (onDirectoryPulse) onDirectoryPulse();
        }
      )
      .subscribe(async (status) => {
        if (status === 'SUBSCRIBED' && !getHideOnlineFn()) {
          await realtimeChannel.track({ user_id: userId, online_at: new Date().toISOString() });
        }
      });
  } catch {
    // Graceful fallback to heartbeat polling
  }

  const handleClose = () => {
    pushHeartbeat(false);
  };
  window.addEventListener('pagehide', handleClose);
  window._ojtPresenceClose = handleClose;
}

export function stopPresenceHeartbeat() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (realtimeChannel && supabase) {
    try {
      supabase.removeChannel(realtimeChannel);
    } catch {
      // ignore
    }
    realtimeChannel = null;
  }
  if (window._ojtPresenceClose) {
    window.removeEventListener('pagehide', window._ojtPresenceClose);
    delete window._ojtPresenceClose;
  }
}

/**
 * Formats "Online", "Last seen X min/hours/days ago", or "Offline".
 */
export function formatPresenceStatus(student) {
  if (student?.privacy_settings?.hide_online) {
    return { label: 'Offline', online: false };
  }
  if (!student?.last_seen_at) {
    return { label: 'Offline', online: false };
  }
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(student.last_seen_at).getTime()) / 1000));
  if (student.is_online && diffSec < 150) {
    return { label: 'Online', online: true };
  }
  if (diffSec < 60) return { label: 'Last seen just now', online: false };
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return { label: `Last seen ${mins}m ago`, online: false };
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return { label: `Last seen ${hrs}h ago`, online: false };
  const days = Math.floor(hrs / 24);
  return { label: `Last seen ${days}d ago`, online: false };
}

/**
 * Exports all local user data as a clean JSON object for backup.
 */
export async function exportLocalBackup(userId) {
  const [profile, settings, entries, todos, contacts] = await Promise.all([
    kvGet(`profile:${userId}`, null),
    kvGet(`settings:${userId}`, null),
    dbGetAll('entries'),
    dbGetAll('todos'),
    dbGetAll('contacts')
  ]);
  return {
    app: 'OJT Digital Journal',
    version: 1,
    exported_at: new Date().toISOString(),
    profile,
    settings,
    entries: entries.filter((e) => e.user_id === userId && !e.deleted_at),
    todos: todos.filter((t) => t.user_id === userId && !t.deleted_at),
    contacts: contacts.filter((c) => c.user_id === userId && !c.deleted_at)
  };
}

/**
 * Restores a JSON backup safely into IndexedDB and queues sync.
 */
export async function importLocalBackup(userId, backup) {
  if (!backup || backup.app !== 'OJT Digital Journal') {
    throw new Error('Invalid OJT Digital Journal backup file.');
  }
  const now = new Date().toISOString();
  if (backup.settings) {
    const mergedSettings = { ...backup.settings, user_id: userId, updated_at: now };
    await kvSet(`settings:${userId}`, mergedSettings);
    await enqueueSync('ojt_settings', 'upsert', userId, mergedSettings);
  }
  for (const e of backup.entries || []) {
    const rec = { ...e, id: e.id || uid(), user_id: userId, updated_at: now, deleted_at: null };
    await dbPut('entries', rec);
    await enqueueSync('journal_entries', 'upsert', rec.id, rec);
  }
  for (const t of backup.todos || []) {
    const rec = { ...t, id: t.id || uid(), user_id: userId, updated_at: now, deleted_at: null };
    await dbPut('todos', rec);
    await enqueueSync('todos', 'upsert', rec.id, rec);
  }
  for (const c of backup.contacts || []) {
    const rec = { ...c, id: c.id || uid(), user_id: userId, updated_at: now, deleted_at: null };
    await dbPut('contacts', rec);
    await enqueueSync('contacts', 'upsert', rec.id, rec);
  }
}
