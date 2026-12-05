/**
 * ============================================================================
 * OJT DIGITAL JOURNAL — LOUD & PERSISTENT BUILT-IN ALARM ENGINE
 * ============================================================================
 * Features:
 * 1. Loud, noisy alarm clock & siren tones boosted via DynamicsCompressorNode
 * 2. Background persistence via silent MediaSession <audio loop> + inline
 *    Web Worker ticker so background tabs keep firing on the exact second
 * 3. Auto-arms on first user tap when enabled + Dismiss / 5-min Snooze
 * 4. Service Worker OS notifications + TimestampTrigger where supported
 */

import { kvGet, kvSet } from './db.js';
import { todayISO } from './quota.js';

let audioCtx = null;
let masterCompressor = null;
let chimeLoopTimer = null;
let chimeStopTimer = null;
let scheduledTimeouts = [];
let snoozeTimeoutId = null;
let activeSnoozeTarget = null; // { timeMs, title, body, kind }
let pollInterval = null;
let bgWorker = null;
let visibilityHandler = null;
let gestureHandler = null;
let keepAliveAudio = null;
let keepAliveBlobUrl = null;
let keepAliveRunning = false;

export function defaultAlarmsForUser(userId) {
  return {
    user_id: userId,
    break_enabled: false,
    break_time: '10:00',
    break_minutes: 15,
    lunch_enabled: false,
    lunch_time: '12:00',
    afternoon_enabled: false,
    afternoon_time: '15:00',
    afternoon_minutes: 15,
    working_days_only: true,
    sound_enabled: true,
    sound_tone: 'loud_ring', // 'loud_ring' | 'digital' | 'classic' | 'chime'
    keep_alive: true,
    updated_at: new Date().toISOString()
  };
}

function getAudioContext() {
  const Ctx = window.AudioContext || /** @type {any} */ (window).webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    audioCtx = new Ctx();
    masterCompressor = audioCtx.createDynamicsCompressor();
    masterCompressor.threshold.setValueAtTime(-16, audioCtx.currentTime);
    masterCompressor.knee.setValueAtTime(10, audioCtx.currentTime);
    masterCompressor.ratio.setValueAtTime(12, audioCtx.currentTime);
    masterCompressor.attack.setValueAtTime(0.002, audioCtx.currentTime);
    masterCompressor.release.setValueAtTime(0.12, audioCtx.currentTime);
    const outGain = audioCtx.createGain();
    outGain.gain.setValueAtTime(1.0, audioCtx.currentTime);
    masterCompressor.connect(outGain);
    outGain.connect(audioCtx.destination);
  }
  return audioCtx;
}

function getMasterDestination() {
  const ctx = getAudioContext();
  if (!ctx) return null;
  return masterCompressor || ctx.destination;
}

/**
 * Generates a tiny 1-second ultra-low PCM WAV Blob URL so mobile/desktop browsers
 * treat the app as an active MediaSession and keep background timers awake.
 */
function createKeepAliveWavUrl() {
  if (keepAliveBlobUrl) return keepAliveBlobUrl;
  const sampleRate = 8000;
  const numSamples = sampleRate; // 1 second
  const buffer = new ArrayBuffer(44 + numSamples);
  const view = new DataView(buffer);
  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numSamples, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  writeStr(36, 'data');
  view.setUint32(40, numSamples, true);
  for (let i = 0; i < numSamples; i++) {
    // Minimal alternating 1-LSB signal prevents OS silence culling while staying inaudible
    view.setUint8(44 + i, i % 2 === 0 ? 128 : 129);
  }
  const blob = new Blob([buffer], { type: 'audio/wav' });
  keepAliveBlobUrl = URL.createObjectURL(blob);
  return keepAliveBlobUrl;
}

export function unlockAlarmAudio() {
  try {
    const ctx = getAudioContext();
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
  } catch {
    // Ignore audio context errors on restricted devices
  }
}

/**
 * Keeps the app persistent in background tabs/apps via MediaSession + low-power audio loop.
 */
export async function startBackgroundKeepAlive() {
  unlockAlarmAudio();
  try {
    if (!keepAliveAudio) {
      keepAliveAudio = document.createElement('audio');
      keepAliveAudio.src = createKeepAliveWavUrl();
      keepAliveAudio.loop = true;
      keepAliveAudio.volume = 0.008;
      keepAliveAudio.setAttribute('playsinline', '');
    }
    await keepAliveAudio.play();
    keepAliveRunning = true;

    const navAny = /** @type {any} */ (navigator);
    const MetaCtor = /** @type {any} */ (window).MediaMetadata;
    if (navAny.mediaSession) {
      if (MetaCtor) {
        navAny.mediaSession.metadata = new MetaCtor({
          title: 'OJT Break & Lunch Alarm Armed',
          artist: 'OJT Digital Journal',
          album: 'Background Alarm Active'
        });
      }
      navAny.mediaSession.playbackState = 'playing';
    }
    return true;
  } catch {
    keepAliveRunning = false;
    return false;
  }
}

export function stopBackgroundKeepAlive() {
  if (keepAliveAudio) {
    try {
      keepAliveAudio.pause();
    } catch {
      // ignore
    }
  }
  const navAny = /** @type {any} */ (navigator);
  if (navAny.mediaSession) {
    try {
      navAny.mediaSession.playbackState = 'none';
    } catch {
      // ignore
    }
  }
  keepAliveRunning = false;
}

export function isBackgroundKeepAliveActive() {
  return Boolean(keepAliveRunning && keepAliveAudio && !keepAliveAudio.paused);
}

function playTonePattern(tone = 'loud_ring') {
  try {
    const ctx = getAudioContext();
    const dest = getMasterDestination();
    if (!ctx || !dest) return;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    const now = ctx.currentTime;

    if (tone === 'digital') {
      // Piercing fast piezo digital alarm beeps
      [0, 0.14, 0.28, 0.42, 0.64, 0.78].forEach((offset) => {
        const start = now + offset;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'square';
        osc.frequency.setValueAtTime(2093, start);
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.exponentialRampToValueAtTime(0.6, start + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.1);
        osc.connect(gain);
        gain.connect(dest);
        osc.start(start);
        osc.stop(start + 0.11);
      });
      return;
    }

    if (tone === 'chime') {
      [523.25, 659.25, 783.99, 1046.5].forEach((freq, idx) => {
        const start = now + idx * 0.14;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, start);
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.exponentialRampToValueAtTime(0.45, start + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.44);
        osc.connect(gain);
        gain.connect(dest);
        osc.start(start);
        osc.stop(start + 0.46);
      });
      return;
    }

    if (tone === 'classic') {
      [
        [880, 0],
        [698.46, 0.18],
        [880, 0.36],
        [698.46, 0.54]
      ].forEach(([freq, offset]) => {
        const start = now + offset;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(freq, start);
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.exponentialRampToValueAtTime(0.55, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.16);
        osc.connect(gain);
        gain.connect(dest);
        osc.start(start);
        osc.stop(start + 0.17);
      });
      return;
    }

    // Default 'loud_ring': high-energy noisy dual-oscillator alarm clock ring
    const bursts = [
      [1046.5, 1396.9, 0],
      [1396.9, 1760.0, 0.11],
      [1046.5, 1396.9, 0.22],
      [1396.9, 1760.0, 0.33],
      [1046.5, 1396.9, 0.44],
      [1396.9, 1760.0, 0.55],
      [1046.5, 1396.9, 0.66],
      [1396.9, 1760.0, 0.77]
    ];
    bursts.forEach(([f1, f2, offset]) => {
      const start = now + offset;
      const osc1 = ctx.createOscillator();
      const osc2 = ctx.createOscillator();
      const gain = ctx.createGain();
      osc1.type = 'sawtooth';
      osc2.type = 'square';
      osc1.frequency.setValueAtTime(f1, start);
      osc2.frequency.setValueAtTime(f2, start);
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.68, start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.095);
      osc1.connect(gain);
      osc2.connect(gain);
      gain.connect(dest);
      osc1.start(start);
      osc2.start(start);
      osc1.stop(start + 0.1);
      osc2.stop(start + 0.1);
    });
  } catch {
    // Ignore audio playback errors
  }
}

export function stopAlarmChime() {
  if (chimeLoopTimer) {
    clearInterval(chimeLoopTimer);
    chimeLoopTimer = null;
  }
  if (chimeStopTimer) {
    clearTimeout(chimeStopTimer);
    chimeStopTimer = null;
  }
}

/**
 * Rings loudly and continuously (default up to 5 minutes) until dismissed or snoozed.
 */
export function playAlarmChime(durationMs = 300000, tone = 'loud_ring') {
  stopAlarmChime();
  playTonePattern(tone);
  chimeLoopTimer = setInterval(() => {
    playTonePattern(tone);
  }, 1050);
  chimeStopTimer = setTimeout(() => {
    stopAlarmChime();
  }, durationMs);
}

export async function showOsAlarmNotification(title, body, tag = 'ojt-alarm') {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') {
    return false;
  }
  const options = {
    body,
    icon: '/pwa-192x192.png',
    badge: '/pwa-192x192.png',
    tag,
    renotify: true,
    requireInteraction: true,
    vibrate: [500, 150, 500, 150, 500, 150, 500],
    actions: [
      { action: 'snooze', title: 'Snooze 5 min' },
      { action: 'dismiss', title: 'Dismiss' }
    ],
    data: { url: '/', title, body }
  };

  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && reg.showNotification) {
        await reg.showNotification(title, /** @type {NotificationOptions} */ (options));
        return true;
      }
    }
  } catch {
    // Fall back to standard Notification API below
  }

  try {
    new Notification(title, {
      body,
      icon: '/pwa-192x192.png',
      tag
    });
    return true;
  } catch {
    return false;
  }
}

function parseHHMM(hhmm) {
  if (!hhmm || !/^\d{2}:\d{2}$/.test(hhmm)) return null;
  const [h, m] = hhmm.split(':').map(Number);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return { h, m, totalMinutes: h * 60 + m };
}

function format12h(hhmm) {
  const p = parseHHMM(hhmm);
  if (!p) return hhmm || '';
  const ampm = p.h >= 12 ? 'PM' : 'AM';
  const hr12 = p.h % 12 || 12;
  return `${hr12}:${String(p.m).padStart(2, '0')} ${ampm}`;
}

export function isTodayWorkingSchedule(settings, todayIso) {
  const [y, m, d] = todayIso.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const workingDays = Array.isArray(settings?.working_days) && settings.working_days.length
    ? settings.working_days
    : [1, 2, 3, 4, 5];
  if (!workingDays.includes(wd)) return false;
  const holidays = Array.isArray(settings?.holidays) ? settings.holidays : [];
  if (holidays.some((h) => (typeof h === 'string' ? h : h.date) === todayIso)) return false;
  return true;
}

export function buildActiveAlarmList(alarms, settings, entries, todayIso) {
  const list = [];
  if (!alarms) return list;
  const ignoreWorkdayCheck = !alarms.working_days_only;
  const isWorkday = ignoreWorkdayCheck || isTodayWorkingSchedule(settings, todayIso);

  if (isWorkday) {
    if (alarms.break_enabled && alarms.break_time) {
      const mins = Math.max(1, Number(alarms.break_minutes) || 15);
      list.push({
        kind: 'break',
        time: alarms.break_time,
        title: 'Break Time!',
        body: `It is ${format12h(alarms.break_time)} — take your ${mins}-minute break.`
      });
    }
    if (alarms.lunch_enabled && alarms.lunch_time) {
      const lunchMins = Math.max(1, Number(settings?.lunch_minutes) || 60);
      list.push({
        kind: 'lunch',
        time: alarms.lunch_time,
        title: 'Lunch Break!',
        body: `It is ${format12h(alarms.lunch_time)} — enjoy your ${lunchMins}-minute lunch break.`
      });
    }
    if (alarms.afternoon_enabled && alarms.afternoon_time) {
      const mins = Math.max(1, Number(alarms.afternoon_minutes) || 15);
      list.push({
        kind: 'afternoon',
        time: alarms.afternoon_time,
        title: 'Afternoon Break!',
        body: `It is ${format12h(alarms.afternoon_time)} — take your ${mins}-minute afternoon break.`
      });
    }
  }

  if (settings?.reminder_enabled && settings?.reminder_time) {
    const loggedToday = (entries || []).some((e) => e.entry_date === todayIso);
    if (!loggedToday) {
      list.push({
        kind: 'reminder',
        time: settings.reminder_time,
        title: 'OJT Journal Reminder',
        body: "Don't forget to log today's OJT hours and journal before heading out!"
      });
    }
  }
  return list;
}

export function getNextAlarmInfo(alarms, settings, entries) {
  const now = new Date();
  const nowMs = now.getTime();
  let best = null;

  if (activeSnoozeTarget && activeSnoozeTarget.timeMs > nowMs) {
    best = {
      kind: activeSnoozeTarget.kind || 'snooze',
      title: `${activeSnoozeTarget.title} (Snoozed)`,
      timeLabel: new Date(activeSnoozeTarget.timeMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }),
      targetMs: activeSnoozeTarget.timeMs,
      remainingMs: activeSnoozeTarget.timeMs - nowMs
    };
  }

  const todayIso = todayISO();
  const list = buildActiveAlarmList(alarms, settings, entries, todayIso);
  for (const item of list) {
    const p = parseHHMM(item.time);
    if (!p) continue;
    const fireAt = new Date(now.getFullYear(), now.getMonth(), now.getDate(), p.h, p.m, 0, 0).getTime();
    if (fireAt > nowMs && (!best || fireAt < best.targetMs)) {
      best = {
        kind: item.kind,
        title: item.title.replace(/!$/, ''),
        timeLabel: format12h(item.time),
        targetMs: fireAt,
        remainingMs: fireAt - nowMs
      };
    }
  }

  return best;
}

export function formatCountdownHMS(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

export function scheduleSnoozeAlarm(item, minutes = 5, alarms, onTrigger) {
  if (snoozeTimeoutId) {
    clearTimeout(snoozeTimeoutId);
    snoozeTimeoutId = null;
  }
  stopAlarmChime();
  const delayMs = Math.max(1, minutes) * 60 * 1000;
  const targetMs = Date.now() + delayMs;
  const snoozedItem = {
    kind: item?.kind || 'snooze',
    title: item?.title || 'OJT Break Alarm',
    body: item?.body || 'Snoozed OJT alarm is ringing!'
  };
  activeSnoozeTarget = { ...snoozedItem, timeMs: targetMs };

  snoozeTimeoutId = setTimeout(async () => {
    activeSnoozeTarget = null;
    snoozeTimeoutId = null;
    if (alarms?.sound_enabled !== false) {
      playAlarmChime(300000, alarms?.sound_tone || 'loud_ring');
      try {
        navigator.vibrate?.([500, 150, 500, 150, 500, 150, 500]);
      } catch {
        // ignore
      }
    }
    await showOsAlarmNotification(snoozedItem.title, snoozedItem.body, `ojt-alarm-snooze-${Date.now()}`);
    if (onTrigger) onTrigger(snoozedItem);
  }, delayMs);

  return targetMs;
}

export function clearSnoozeAlarm() {
  if (snoozeTimeoutId) {
    clearTimeout(snoozeTimeoutId);
    snoozeTimeoutId = null;
  }
  activeSnoozeTarget = null;
}

export async function syncAlarmsWithServiceWorker(alarms, settings) {
  if (!('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) return;

    reg.active?.postMessage({ type: 'SYNC_ALARMS', alarms, settings });

    const periodicSync = /** @type {any} */ (reg).periodicSync;
    if (periodicSync && typeof periodicSync.register === 'function') {
      periodicSync.register('ojt-break-lunch-check', { minInterval: 15 * 60 * 1000 }).catch(() => {});
    }

    const TriggerCtor = /** @type {any} */ (window).TimestampTrigger;
    if (
      TriggerCtor &&
      typeof Notification !== 'undefined' &&
      Notification.permission === 'granted' &&
      'showTrigger' in Notification.prototype
    ) {
      const existing = await reg.getNotifications({ includeTriggered: false });
      existing.forEach((n) => {
        if (String(n.tag || '').startsWith('ojt-scheduled-')) {
          n.close();
        }
      });

      const now = new Date();
      const todayIso = todayISO();
      const activeList = buildActiveAlarmList(alarms, settings, [], todayIso);
      for (const item of activeList) {
        if (item.kind === 'reminder') continue;
        const parsed = parseHHMM(item.time);
        if (!parsed) continue;
        const targetDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), parsed.h, parsed.m, 0, 0);
        if (targetDate.getTime() > Date.now() + 5000) {
          await reg.showNotification(
            item.title,
            /** @type {any} */ ({
              body: item.body,
              icon: '/pwa-192x192.png',
              badge: '/pwa-192x192.png',
              tag: `ojt-scheduled-${item.kind}-${todayIso}`,
              requireInteraction: true,
              vibrate: [500, 150, 500, 150, 500, 150, 500],
              showTrigger: new TriggerCtor(targetDate.getTime()),
              data: { url: '/', title: item.title, body: item.body }
            })
          );
        }
      }
    }
  } catch {
    // Graceful noop if SW background APIs are unavailable
  }
}

function clearSchedulerTimers() {
  scheduledTimeouts.forEach((id) => clearTimeout(id));
  scheduledTimeouts = [];
  if (pollInterval) {
    clearInterval(pollInterval);
    pollInterval = null;
  }
  if (bgWorker) {
    try {
      bgWorker.terminate();
    } catch {
      // ignore
    }
    bgWorker = null;
  }
  if (visibilityHandler) {
    document.removeEventListener('visibilitychange', visibilityHandler);
    visibilityHandler = null;
  }
  if (gestureHandler) {
    document.removeEventListener('pointerdown', gestureHandler);
    gestureHandler = null;
  }
}

/**
 * Starts exact timers + background Web Worker ticker + auto-arm on first tap.
 */
export function startAlarmScheduler({ getUserId, getAlarms, getSettings, getEntries, onTrigger, onArmedChange }) {
  clearSchedulerTimers();
  const userId = getUserId();
  if (!userId) return;

  const checkAndFire = async () => {
    const uidNow = getUserId();
    const alarms = getAlarms();
    const settings = getSettings();
    if (!uidNow || !alarms || !settings) return;

    const todayIso = todayISO();
    const now = new Date();
    const nowTotalMin = now.getHours() * 60 + now.getMinutes();
    const list = buildActiveAlarmList(alarms, settings, getEntries(), todayIso);
    if (!list.length) return;

    const firedMap = await kvGet(`alarm_fired:${uidNow}`, {});
    let mapChanged = false;

    for (const item of list) {
      const parsed = parseHHMM(item.time);
      if (!parsed) continue;
      const fireKey = `${todayIso}:${item.kind}:${item.time}`;
      if (firedMap[fireKey]) continue;

      if (nowTotalMin >= parsed.totalMinutes && nowTotalMin <= parsed.totalMinutes + 2) {
        firedMap[fireKey] = new Date().toISOString();
        mapChanged = true;

        if (alarms.sound_enabled !== false) {
          playAlarmChime(300000, alarms.sound_tone || 'loud_ring');
          try {
            navigator.vibrate?.([500, 150, 500, 150, 500, 150, 500]);
          } catch {
            // ignore
          }
        }
        await showOsAlarmNotification(item.title, item.body, `ojt-alarm-${item.kind}`);
        if (onTrigger) onTrigger(item);
      }
    }

    if (mapChanged) {
      const keys = Object.keys(firedMap).slice(-14);
      const trimmed = {};
      keys.forEach((k) => {
        trimmed[k] = firedMap[k];
      });
      await kvSet(`alarm_fired:${uidNow}`, trimmed);
    }
  };

  const scheduleExactTimers = () => {
    scheduledTimeouts.forEach((id) => clearTimeout(id));
    scheduledTimeouts = [];
    const todayIso = todayISO();
    const now = new Date();
    const list = buildActiveAlarmList(getAlarms(), getSettings(), getEntries(), todayIso);

    for (const item of list) {
      const parsed = parseHHMM(item.time);
      if (!parsed) continue;
      const fireAt = new Date(now.getFullYear(), now.getMonth(), now.getDate(), parsed.h, parsed.m, 0, 0);
      const delay = fireAt.getTime() - now.getTime();
      if (delay > 0 && delay <= 24 * 60 * 60 * 1000) {
        const id = setTimeout(() => {
          checkAndFire();
        }, delay + 150);
        scheduledTimeouts.push(id);
      }
    }
  };

  scheduleExactTimers();
  checkAndFire();
  syncAlarmsWithServiceWorker(getAlarms(), getSettings());

  // Inline Web Worker keeps ticking smoothly even when browser throttles background tabs
  if (typeof Worker !== 'undefined') {
    try {
      const workerCode = 'setInterval(() => postMessage("tick"), 3000);';
      const blob = new Blob([workerCode], { type: 'application/javascript' });
      const workerUrl = URL.createObjectURL(blob);
      bgWorker = new Worker(workerUrl);
      URL.revokeObjectURL(workerUrl);
      bgWorker.onmessage = () => {
        checkAndFire();
      };
    } catch {
      bgWorker = null;
    }
  }

  pollInterval = setInterval(() => {
    checkAndFire();
  }, 10000);

  // Automatically unlock & arm persistent background audio on first tap when alarms are enabled
  gestureHandler = async (e) => {
    if (e.target instanceof Element && e.target.closest('#arm-alarm-btn')) return;
    const al = getAlarms();
    const anyOn = Boolean(al?.break_enabled || al?.lunch_enabled || al?.afternoon_enabled);
    if (anyOn && al?.keep_alive !== false && !isBackgroundKeepAliveActive()) {
      const armed = await startBackgroundKeepAlive();
      if (armed && onArmedChange) onArmedChange();
    }
  };
  document.addEventListener('pointerdown', gestureHandler, { passive: true });

  visibilityHandler = () => {
    if (document.visibilityState === 'visible') {
      scheduleExactTimers();
      checkAndFire();
    }
  };
  document.addEventListener('visibilitychange', visibilityHandler);
}

export function stopAlarmScheduler() {
  clearSchedulerTimers();
  clearSnoozeAlarm();
  stopAlarmChime();
  stopBackgroundKeepAlive();
}
