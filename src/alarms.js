/**
 * ============================================================================
 * OJT DIGITAL JOURNAL — LOUD & PERSISTENT BUILT-IN ALARM ENGINE
 * ============================================================================
 * Features:
 * 1. Dual-layer loud alarm playback: pre-generated 16-bit PCM WAV <audio loop>
 *    (reliable across mobile/background tabs & MediaSession) + Web Audio fallback
 * 2. Background persistence via silent 20Hz MediaSession <audio loop> + 1s inline
 *    Web Worker ticker + exact timestamp scheduling
 * 3. Concurrency-safe checkAndFire with catch-up & auto-arm on first user tap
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
let focusHandler = null;
let gestureHandler = null;
let keepAliveAudio = null;
let keepAliveBlobUrl = null;
let alarmRingAudio = null;
const alarmWavCache = new Map();
let keepAliveRunning = false;
let isAlarmRinging = false;
let hijackedKeepAliveForRing = false;
let isCheckingAlarms = false;
let recheckRequested = false;
let schedulerStartedAtMs = Date.now();
const sessionFiredKeys = new Set();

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
    working_days_only: false,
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
 * Generates a 1-second ultra-low 20Hz sine WAV Blob URL so mobile/desktop browsers
 * keep MediaSession & background timers awake without any audible hiss or clicks.
 */
function createKeepAliveWavUrl() {
  if (keepAliveBlobUrl) return keepAliveBlobUrl;
  const sampleRate = 8000;
  const numSamples = sampleRate;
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
    const sample = Math.round(128 + 3 * Math.sin((2 * Math.PI * 20 * i) / sampleRate));
    view.setUint8(44 + i, sample);
  }
  const blob = new Blob([buffer], { type: 'audio/wav' });
  keepAliveBlobUrl = URL.createObjectURL(blob);
  return keepAliveBlobUrl;
}

/**
 * Synthesizes a loud, crisp 1-second 16-bit PCM WAV ringtone Blob URL so alarms
 * ring cleanly through native <audio loop> even when Web Audio is suspended.
 */
function createAlarmToneWavUrl(tone = 'loud_ring') {
  const key = ['loud_ring', 'digital', 'classic', 'chime'].includes(tone) ? tone : 'loud_ring';
  if (alarmWavCache.has(key)) return alarmWavCache.get(key);

  const sampleRate = 16000;
  const numSamples = sampleRate; // 1.0s seamless loop
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  const saw = (phase) => 2 * (phase - Math.floor(phase + 0.5));
  const square = (phase) => (phase % 1 < 0.5 ? 1 : -1);

  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    let val = 0;

    if (key === 'digital') {
      const slot = Math.floor(t * 8);
      if (slot % 2 === 0 && slot < 7) {
        val = square(2093 * t) * 0.92;
      }
    } else if (key === 'classic') {
      const slot = Math.floor(t * 5);
      const localT = (t * 5) % 1;
      if (slot < 4 && localT < 0.85) {
        const freq = slot % 2 === 0 ? 880 : 698.46;
        val = saw(freq * t) * 0.88;
      }
    } else if (key === 'chime') {
      const notes = [523.25, 659.25, 783.99, 1046.5];
      const idx = Math.min(3, Math.floor(t * 4));
      const localT = t * 4 - idx;
      const env = Math.exp(-3.5 * localT) * Math.min(1, localT * 25);
      val = Math.sin(2 * Math.PI * notes[idx] * t) * env * 0.82;
    } else {
      // 'loud_ring': high-energy noisy twin-bell alarm clock burst (8 strikes/sec)
      const strike = Math.floor(t * 8);
      const localT = (t * 8) % 1;
      if (localT < 0.78) {
        const f1 = strike % 2 === 0 ? 1046.5 : 1396.9;
        const f2 = strike % 2 === 0 ? 1396.9 : 1760.0;
        const env = Math.min(1, localT * 20) * (1 - localT * 0.25);
        val = (saw(f1 * t) * 0.52 + square(f2 * t) * 0.48) * env * 0.96;
      }
    }

    const clamped = Math.max(-1, Math.min(1, val));
    view.setInt16(44 + i * 2, Math.round(clamped * 32767), true);
  }

  const blob = new Blob([buffer], { type: 'audio/wav' });
  const url = URL.createObjectURL(blob);
  alarmWavCache.set(key, url);
  return url;
}

function ensureKeepAliveAudioEl() {
  if (!keepAliveAudio) {
    keepAliveAudio = document.createElement('audio');
    keepAliveAudio.src = createKeepAliveWavUrl();
    keepAliveAudio.loop = true;
    keepAliveAudio.volume = 0.04;
    keepAliveAudio.setAttribute('playsinline', '');
  }
  return keepAliveAudio;
}

function ensureAlarmRingAudioEl() {
  if (!alarmRingAudio) {
    alarmRingAudio = document.createElement('audio');
    alarmRingAudio.src = createKeepAliveWavUrl();
    alarmRingAudio.loop = true;
    alarmRingAudio.volume = 1.0;
    alarmRingAudio.setAttribute('playsinline', '');
  }
  return alarmRingAudio;
}

function updateMediaSessionMetadata(ringing) {
  const navAny = /** @type {any} */ (navigator);
  const MetaCtor = /** @type {any} */ (window).MediaMetadata;
  if (!navAny.mediaSession) return;
  try {
    if (MetaCtor) {
      navAny.mediaSession.metadata = new MetaCtor(
        ringing
          ? {
              title: 'OJT Alarm Ringing!',
              artist: 'OJT Digital Journal',
              album: 'Break & Lunch Alarm'
            }
          : {
              title: 'OJT Break & Lunch Alarm Armed',
              artist: 'OJT Digital Journal',
              album: 'Background Alarm Active'
            }
      );
    }
    navAny.mediaSession.playbackState = ringing || keepAliveRunning ? 'playing' : 'none';
  } catch {
    // ignore MediaSession errors
  }
}

export function unlockAlarmAudio() {
  try {
    const ctx = getAudioContext();
    if (ctx) {
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      // Play a 1-sample silent buffer to unlock iOS/Android Web Audio reliably
      const buf = ctx.createBuffer(1, 1, ctx.sampleRate);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      src.start(0);
    }
  } catch {
    // Ignore audio context errors
  }

  try {
    const ringEl = ensureAlarmRingAudioEl();
    if (!isAlarmRinging && ringEl.paused) {
      ringEl.muted = true;
      const p = ringEl.play();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          if (!isAlarmRinging) {
            ringEl.pause();
            ringEl.currentTime = 0;
          }
          ringEl.muted = false;
        }).catch(() => {
          ringEl.muted = false;
        });
      }
    }
  } catch {
    // Ignore HTML audio unlock errors
  }
}

/**
 * Keeps the app persistent in background tabs/apps via MediaSession + low-power audio loop.
 */
export async function startBackgroundKeepAlive() {
  unlockAlarmAudio();
  try {
    const el = ensureKeepAliveAudioEl();
    if (!hijackedKeepAliveForRing) {
      if (el.src !== createKeepAliveWavUrl()) {
        el.src = createKeepAliveWavUrl();
      }
      el.loop = true;
      el.volume = 0.04;
      el.muted = false;
    }
    await el.play();
    keepAliveRunning = true;
    updateMediaSessionMetadata(isAlarmRinging);
    return true;
  } catch {
    keepAliveRunning = false;
    return false;
  }
}

export function stopBackgroundKeepAlive() {
  hijackedKeepAliveForRing = false;
  if (keepAliveAudio) {
    try {
      keepAliveAudio.pause();
    } catch {
      // ignore
    }
  }
  keepAliveRunning = false;
  updateMediaSessionMetadata(isAlarmRinging);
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
      [0, 0.14, 0.28, 0.42, 0.64, 0.78].forEach((offset) => {
        const start = now + offset;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'square';
        osc.frequency.setValueAtTime(2093, start);
        gain.gain.setValueAtTime(0.001, start);
        gain.gain.exponentialRampToValueAtTime(0.65, start + 0.01);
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
        gain.gain.exponentialRampToValueAtTime(0.48, start + 0.03);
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
        gain.gain.exponentialRampToValueAtTime(0.6, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.16);
        osc.connect(gain);
        gain.connect(dest);
        osc.start(start);
        osc.stop(start + 0.17);
      });
      return;
    }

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
      gain.gain.exponentialRampToValueAtTime(0.72, start + 0.012);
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

function startWebAudioChimeLoop(tone) {
  if (chimeLoopTimer) {
    clearInterval(chimeLoopTimer);
    chimeLoopTimer = null;
  }
  playTonePattern(tone);
  chimeLoopTimer = setInterval(() => {
    playTonePattern(tone);
  }, 1050);
}

export function stopAlarmChime() {
  isAlarmRinging = false;
  if (chimeLoopTimer) {
    clearInterval(chimeLoopTimer);
    chimeLoopTimer = null;
  }
  if (chimeStopTimer) {
    clearTimeout(chimeStopTimer);
    chimeStopTimer = null;
  }
  if (alarmRingAudio) {
    try {
      alarmRingAudio.pause();
      alarmRingAudio.currentTime = 0;
    } catch {
      // ignore
    }
  }
  if (hijackedKeepAliveForRing && keepAliveAudio) {
    hijackedKeepAliveForRing = false;
    if (keepAliveRunning) {
      try {
        keepAliveAudio.src = createKeepAliveWavUrl();
        keepAliveAudio.loop = true;
        keepAliveAudio.volume = 0.04;
        keepAliveAudio.play().catch(() => {});
      } catch {
        // ignore
      }
    } else {
      try {
        keepAliveAudio.pause();
      } catch {
        // ignore
      }
    }
  }
  updateMediaSessionMetadata(false);
  try {
    /** @type {any} */ (window).OjtAndroid?.stopRingingAlarm?.();
  } catch {
    // ignore
  }
}

export function isNativeAndroidApp() {
  try {
    return Boolean(/** @type {any} */ (window).OjtAndroid?.isAndroidApp?.());
  } catch {
    return false;
  }
}

/**
 * Rings loudly and continuously (default up to 5 minutes) until dismissed or snoozed.
 * Prioritizes native <audio loop> WAV playback (and hijacks active keep-alive stream
 * if needed in locked/background mode) with Web Audio fallback.
 */
export function playAlarmChime(durationMs = 300000, tone = 'loud_ring') {
  stopAlarmChime();
  isAlarmRinging = true;
  updateMediaSessionMetadata(true);

  const wavUrl = createAlarmToneWavUrl(tone);
  const tryPlayWav = async () => {
    // 1. If keepAliveAudio is already actively playing, switch it directly to the loud ringtone
    if (keepAliveAudio && keepAliveRunning && !keepAliveAudio.paused) {
      try {
        hijackedKeepAliveForRing = true;
        keepAliveAudio.src = wavUrl;
        keepAliveAudio.loop = true;
        keepAliveAudio.muted = false;
        keepAliveAudio.volume = 1.0;
        await keepAliveAudio.play();
        return;
      } catch {
        hijackedKeepAliveForRing = false;
      }
    }

    // 2. Otherwise try dedicated primed alarmRingAudio element
    try {
      const ringEl = ensureAlarmRingAudioEl();
      ringEl.src = wavUrl;
      ringEl.loop = true;
      ringEl.muted = false;
      ringEl.volume = 1.0;
      await ringEl.play();
      return;
    } catch {
      // 3. Fall back to Web Audio oscillators if HTML <audio> was blocked
      startWebAudioChimeLoop(tone);
    }
  };

  tryPlayWav();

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
  if (!hhmm) return null;
  const match = String(hhmm).trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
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

/**
 * Clears today's fired alarm markers for a user (called when saving/updating alarm times)
 * so newly saved or re-enabled times always ring on schedule.
 */
export async function resetFiredAlarmsForUser(userId) {
  if (!userId) return;
  const todayIso = todayISO();
  for (const k of Array.from(sessionFiredKeys)) {
    if (k.startsWith(`${todayIso}:`)) {
      sessionFiredKeys.delete(k);
    }
  }
  const firedMap = await kvGet(`alarm_fired:${userId}`, {});
  if (firedMap && typeof firedMap === 'object') {
    const next = {};
    Object.keys(firedMap).forEach((k) => {
      if (!k.startsWith(`${todayIso}:`)) next[k] = firedMap[k];
    });
    await kvSet(`alarm_fired:${userId}`, next);
  }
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

  if (isNativeAndroidApp()) {
    try {
      /** @type {any} */ (window).OjtAndroid.scheduleSnooze(snoozedItem.title, snoozedItem.body, minutes);
    } catch {
      // ignore
    }
    return targetMs;
  }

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
  if (isNativeAndroidApp()) {
    try {
      /** @type {any} */ (window).OjtAndroid.syncAlarms(JSON.stringify({ alarms, settings }));
    } catch {
      // ignore
    }
  }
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
  if (focusHandler) {
    window.removeEventListener('focus', focusHandler);
    focusHandler = null;
  }
  if (gestureHandler) {
    document.removeEventListener('pointerdown', gestureHandler);
    gestureHandler = null;
  }
}

/**
 * Starts exact timers + 1s Web Worker ticker + auto-arm on first tap.
 */
export function startAlarmScheduler({ getUserId, getAlarms, getSettings, getEntries, onTrigger, onArmedChange }) {
  clearSchedulerTimers();
  const userId = getUserId();
  if (!userId) return;

  schedulerStartedAtMs = Date.now();

  const checkAndFire = async () => {
    if (isCheckingAlarms) {
      recheckRequested = true;
      return;
    }
    isCheckingAlarms = true;

    try {
      const uidNow = getUserId();
      const alarms = getAlarms();
      const settings = getSettings();
      if (!uidNow || !alarms || !settings) return;

      const todayIso = todayISO();
      const now = new Date();
      const nowMs = now.getTime();
      const list = buildActiveAlarmList(alarms, settings, getEntries(), todayIso);
      if (!list.length) return;

      const firedMap = await kvGet(`alarm_fired:${uidNow}`, {});
      let mapChanged = false;

      for (const item of list) {
        const parsed = parseHHMM(item.time);
        if (!parsed) continue;
        const fireKey = `${todayIso}:${item.kind}:${item.time}`;
        if (sessionFiredKeys.has(fireKey) || firedMap[fireKey]) continue;

        const fireAtMs = new Date(now.getFullYear(), now.getMonth(), now.getDate(), parsed.h, parsed.m, 0, 0).getTime();

        // Do not retroactively fire an alarm that was already > 2 minutes in the past when scheduler started/saved,
        // while allowing up to 15 minutes catch-up if the alarm became due while the app was running in background.
        const maxPastGraceMs = fireAtMs >= schedulerStartedAtMs - 120 * 1000 ? 15 * 60 * 1000 : 90 * 1000;

        if (nowMs >= fireAtMs && nowMs - fireAtMs <= maxPastGraceMs) {
          sessionFiredKeys.add(fireKey);
          firedMap[fireKey] = new Date().toISOString();
          mapChanged = true;

          if (!isNativeAndroidApp()) {
            if (alarms.sound_enabled !== false) {
              playAlarmChime(300000, alarms.sound_tone || 'loud_ring');
              try {
                navigator.vibrate?.([500, 150, 500, 150, 500, 150, 500]);
              } catch {
                // ignore
              }
            }
            showOsAlarmNotification(item.title, item.body, `ojt-alarm-${item.kind}`);
          }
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
    } finally {
      isCheckingAlarms = false;
      if (recheckRequested) {
        recheckRequested = false;
        setTimeout(() => {
          checkAndFire();
        }, 50);
      }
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
        }, delay + 50);
        scheduledTimeouts.push(id);
      }
    }
  };

  scheduleExactTimers();
  checkAndFire();
  syncAlarmsWithServiceWorker(getAlarms(), getSettings());

  // 1-second inline Web Worker keeps ticking smoothly when background tabs throttle main timers
  if (typeof Worker !== 'undefined') {
    try {
      const workerCode = 'setInterval(() => postMessage("tick"), 1000);';
      const blob = new Blob([workerCode], { type: 'application/javascript' });
      const workerUrl = URL.createObjectURL(blob);
      let urlRevoked = false;
      const revokeOnce = () => {
        if (!urlRevoked) {
          urlRevoked = true;
          URL.revokeObjectURL(workerUrl);
        }
      };
      bgWorker = new Worker(workerUrl);
      bgWorker.onmessage = () => {
        revokeOnce();
        checkAndFire();
      };
      bgWorker.onerror = () => {
        revokeOnce();
      };
    } catch {
      bgWorker = null;
    }
  }

  pollInterval = setInterval(() => {
    checkAndFire();
  }, 5000);

  // Unlock audio on every user tap & auto-arm background keep-alive when enabled
  gestureHandler = async (e) => {
    unlockAlarmAudio();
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

  focusHandler = () => {
    scheduleExactTimers();
    checkAndFire();
  };
  window.addEventListener('focus', focusHandler);
}

export function stopAlarmScheduler() {
  clearSchedulerTimers();
  clearSnoozeAlarm();
  stopAlarmChime();
  stopBackgroundKeepAlive();
}
