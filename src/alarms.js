/**
 * ============================================================================
 * OJT DIGITAL JOURNAL — BREAK & LUNCH ALARM ENGINE
 * ============================================================================
 * Supports:
 * 1. Exact in-tab & background-tab timers + Web Audio chime + Vibration
 * 2. Service Worker OS notifications (work when minimized / on other websites)
 * 3. Scheduled TimestampTrigger notifications (where supported by Chrome PWA)
 * 4. Native Calendar (.ics) export so phone Calendar/Clock alarms even if closed
 */

import { kvGet, kvSet } from './db.js';
import { todayISO } from './quota.js';

let audioCtx = null;
let chimeLoopTimer = null;
let chimeStopTimer = null;
let scheduledTimeouts = [];
let pollInterval = null;
let visibilityHandler = null;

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
    updated_at: new Date().toISOString()
  };
}

function getAudioContext() {
  const Ctx = window.AudioContext || /** @type {any} */ (window).webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    audioCtx = new Ctx();
  }
  return audioCtx;
}

/**
 * Unlocks Web Audio on user interaction so scheduled alarms can play sound.
 */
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

function playSingleChimePattern() {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    const now = ctx.currentTime;
    const notes = [523.25, 659.25, 783.99, 1046.5]; // C5 - E5 - G5 - C6
    notes.forEach((freq, idx) => {
      const start = now + idx * 0.14;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.24, start + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.42);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.45);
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

export function playAlarmChime(durationMs = 16000) {
  stopAlarmChime();
  playSingleChimePattern();
  chimeLoopTimer = setInterval(() => {
    playSingleChimePattern();
  }, 2400);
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
    vibrate: [250, 120, 250, 120, 400],
    data: { url: '/' }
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

/**
 * Registers background Service Worker notification triggers where supported.
 */
export async function syncAlarmsWithServiceWorker(alarms, settings) {
  if (!('serviceWorker' in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) return;

    reg.active?.postMessage({ type: 'SYNC_ALARMS', alarms, settings });

    // Periodic Background Sync (installed PWAs on Chromium)
    const periodicSync = /** @type {any} */ (reg).periodicSync;
    if (periodicSync && typeof periodicSync.register === 'function') {
      periodicSync.register('ojt-break-lunch-check', { minInterval: 15 * 60 * 1000 }).catch(() => {});
    }

    // Experimental Notification Triggers (TimestampTrigger) for closed-tab OS notifications
    const TriggerCtor = /** @type {any} */ (window).TimestampTrigger;
    if (
      TriggerCtor &&
      typeof Notification !== 'undefined' &&
      Notification.permission === 'granted' &&
      'showTrigger' in Notification.prototype
    ) {
      // Cancel older pending alarm notifications first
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
              vibrate: [250, 120, 250, 120, 400],
              showTrigger: new TriggerCtor(targetDate.getTime()),
              data: { url: '/' }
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
  if (visibilityHandler) {
    document.removeEventListener('visibilitychange', visibilityHandler);
    visibilityHandler = null;
  }
}

/**
 * Starts exact second-level timers + catch-up polling for Break, Lunch & Daily Reminders.
 */
export function startAlarmScheduler({ getUserId, getAlarms, getSettings, getEntries, onTrigger }) {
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

      // Fire when current minute matches or within a 2-minute catch-up window after wake
      if (nowTotalMin >= parsed.totalMinutes && nowTotalMin <= parsed.totalMinutes + 2) {
        firedMap[fireKey] = new Date().toISOString();
        mapChanged = true;

        if (alarms.sound_enabled !== false) {
          playAlarmChime();
          try {
            navigator.vibrate?.([250, 120, 250, 120, 400]);
          } catch {
            // ignore
          }
        }
        await showOsAlarmNotification(item.title, item.body, `ojt-alarm-${item.kind}`);
        if (onTrigger) onTrigger(item);
      }
    }

    if (mapChanged) {
      // Keep only last 14 entries in firedMap so storage stays tiny
      const keys = Object.keys(firedMap).slice(-14);
      const trimmed = {};
      keys.forEach((k) => {
        trimmed[k] = firedMap[k];
      });
      await kvSet(`alarm_fired:${uidNow}`, trimmed);
    }
  };

  // Schedule exact setTimeout for every upcoming alarm today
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

  pollInterval = setInterval(() => {
    checkAndFire();
  }, 15000);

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
  stopAlarmChime();
}

/**
 * Builds an .ics calendar file with repeating Break & Lunch alarms for phones/desktops.
 */
export function buildBreakLunchIcs(alarms, settings) {
  const byDayMap = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
  const workingDays = Array.isArray(settings?.working_days) && settings.working_days.length
    ? settings.working_days
    : [1, 2, 3, 4, 5];
  const byDayRule = alarms?.working_days_only
    ? `;BYDAY=${workingDays.map((d) => byDayMap[d]).filter(Boolean).join(',')}`
    : '';

  const startIso = (settings?.start_date || todayISO()).replace(/-/g, '');
  const events = [];

  const addEvent = (uidSuffix, summary, description, hhmm, durationMin) => {
    const p = parseHHMM(hhmm);
    if (!p) return;
    const startH = String(p.h).padStart(2, '0');
    const startM = String(p.m).padStart(2, '0');
    const endTotal = (p.totalMinutes + Math.max(5, Number(durationMin) || 15)) % (24 * 60);
    const endH = String(Math.floor(endTotal / 60)).padStart(2, '0');
    const endM = String(endTotal % 60).padStart(2, '0');

    events.push(
      [
        'BEGIN:VEVENT',
        `UID:ojt-${uidSuffix}@ojtjournal.local`,
        `SUMMARY:${summary}`,
        `DESCRIPTION:${description}`,
        `DTSTART:${startIso}T${startH}${startM}00`,
        `DTEND:${startIso}T${endH}${endM}00`,
        `RRULE:FREQ=WEEKLY${byDayRule}`,
        'BEGIN:VALARM',
        'ACTION:DISPLAY',
        `DESCRIPTION:${summary}`,
        'TRIGGER:-PT0M',
        'END:VALARM',
        'END:VEVENT'
      ].join('\r\n')
    );
  };

  if (alarms?.break_enabled && alarms?.break_time) {
    addEvent('break', 'OJT Break Time', 'Time for your scheduled OJT break.', alarms.break_time, alarms.break_minutes || 15);
  }
  if (alarms?.lunch_enabled && alarms?.lunch_time) {
    addEvent('lunch', 'OJT Lunch Break', 'Time for your scheduled OJT lunch break.', alarms.lunch_time, settings?.lunch_minutes || 60);
  }
  if (alarms?.afternoon_enabled && alarms?.afternoon_time) {
    addEvent('afternoon', 'OJT Afternoon Break', 'Time for your afternoon OJT break.', alarms.afternoon_time, alarms.afternoon_minutes || 15);
  }

  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//OJT Digital Journal//Break & Lunch Alarms//EN',
    ...events,
    'END:VCALENDAR'
  ].join('\r\n');
}
