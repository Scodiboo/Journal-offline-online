/**
 * ============================================================================
 * OJT DIGITAL JOURNAL — MAIN VANILLA JAVASCRIPT APPLICATION
 * ============================================================================
 * Sections:
 *  1. State & Constants
 *  2. Safe DOM, Formatting & Modal Helpers
 *  3. Auth, Username Validation & PIN Lock
 *  4. First-Time OJT Setup Wizard
 *  5. Dashboard (Quota Calculator, What-If, SVG Charts, Clock In/Out)
 *  6. Daily Entry Form, Photo Proof, Search & Entry List
 *  7. Calendar View & Day Inspector Sheet
 *  8. Extras (Weekly Summary, Skills, To-Do, Contacts, Final Report, Export)
 *  9. Profile, Security, Cloud Sync & PWA Install Prompt
 * 10. Bootstrap & Service Worker Registration
 */

import { jsPDF } from 'jspdf';
import './ads.js';

import { getSupabaseConfig, saveSupabaseConfig } from './config.js';
import {
  compressImage,
  dbGet,
  dbGetAll,
  dbPut,
  escapeHtml,
  hashSecret,
  kvDelete,
  kvGet,
  kvSet,
  safeImageSrc,
  uid
} from './db.js';
import {
  BADGE_CATALOG,
  computeHoursBreakdown,
  computeQuotaStats,
  getScheduledDailyHours,
  renderCumulativeLineChartSvg,
  renderProgressRingSvg,
  renderWeeklyBarChartSvg,
  round2,
  todayISO
} from './quota.js';
import {
  clearSyncQueue,
  enqueueSync,
  exportLocalBackup,
  flushSyncQueue,
  getSupabase,
  getSyncState,
  hydrateMissingEntryPhotos,
  importLocalBackup,
  initSupabaseClient,
  isCloudConfigured,
  onSyncStatusChange,
  pullRemoteState,
  refreshQueueMetrics
} from './sync.js';
import {
  defaultAlarmsForUser,
  formatCountdownHMS,
  getNextAlarmInfo,
  isBackgroundKeepAliveActive,
  isNativeAndroidApp,
  isTodayWorkingSchedule,
  playAlarmChime,
  resetFiredAlarmsForUser,
  scheduleSnoozeAlarm,
  showOsAlarmNotification,
  startAlarmScheduler,
  startBackgroundKeepAlive,
  stopAlarmChime,
  stopAlarmScheduler,
  stopBackgroundKeepAlive,
  syncAlarmsWithServiceWorker,
  unlockAlarmAudio
} from './alarms.js';

/* ============================================================================
 * 1. STATE & CONSTANTS
 * ============================================================================ */

const AVATAR_EMOJIS = ['🎓', '💻', '🛠️', '📐', '📊', '🧪', '🎨', '🚀', '🌿', '⚡', '📘', '🧭'];
const MOODS = ['😊', '🔥', '😌', '🤔', '😓', '🎉'];
const WEEKDAY_LABELS = [
  { val: 1, short: 'Mon' },
  { val: 2, short: 'Tue' },
  { val: 3, short: 'Wed' },
  { val: 4, short: 'Thu' },
  { val: 5, short: 'Fri' },
  { val: 6, short: 'Sat' },
  { val: 0, short: 'Sun' }
];

const state = {
  user: null, // { id, email, mode: 'supabase' | 'local' }
  profile: null,
  settings: null,
  alarms: null,
  activeAlarmAlert: null,
  entries: [],
  todos: [],
  contacts: [],
  activeTab: 'dashboard', // 'dashboard' | 'log' | 'calendar' | 'settings'
  settingsSubTab: 'profile', // 'profile' | 'schedule' | 'reports' | 'extras' | 'cloud'
  theme: 'light',
  pinLocked: false,
  authMode: 'login', // 'login' | 'signup' | 'reset' | 'recovery'
  localAccountsHint: [],
  whatIf: { extraHours: 0, missedDays: 0 },
  timer: null, // { startedAtMs, date, timeIn, breakMinutes }
  timerInterval: null,
  alarmTickerInterval: null,
  editingEntryId: null,
  viewingEntry: null, // { entry, authorName, authorUsername, isOwn }
  draftForm: null,
  draftPhotoDataUrl: '',
  draftPhotoRemoved: false,
  photoDocOnlyWithImages: false,
  logFilters: { q: '', attendance: 'ALL' },
  calendarMonth: todayISO().slice(0, 7), // YYYY-MM
  selectedCalendarDate: null,
  selectedWeekStart: '',
  deferredInstallPrompt: null,
  isStandalone: false,
  showIosGuide: false,
  confirmDialog: null,
  reminderNotifiedDate: null
};

const rootEl = document.getElementById('app');

/* ============================================================================
 * 2. SAFE DOM, FORMATTING & MODAL HELPERS
 * ============================================================================ */

function showToast(message, type = 'info') {
  const host = document.getElementById('toast-host');
  if (!host) return;
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.setAttribute('role', 'status');
  toast.textContent = message;
  host.appendChild(toast);
  setTimeout(() => {
    toast.classList.add('toast-leave');
    setTimeout(() => toast.remove(), 220);
  }, 3200);
}

function openConfirm(title, message, confirmLabel, onConfirm) {
  state.confirmDialog = { title, message, confirmLabel, onConfirm };
  renderOverlays();
}

function closeConfirm() {
  state.confirmDialog = null;
  renderOverlays();
}

function formatDatePretty(iso) {
  if (!iso) return 'Not set';
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return iso;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

function formatCreatedDateTime(iso) {
  if (!iso) return 'Unknown time';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return String(iso);
  return dt.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  });
}

function formatTimeDisplay(hhmm) {
  if (!hhmm || !/^\d{2}:\d{2}$/.test(hhmm)) return '—';
  const [h, m] = hhmm.split(':').map(Number);
  const ampm = h >= 12 ? 'PM' : 'AM';
  const hr12 = h % 12 || 12;
  return `${hr12}:${String(m).padStart(2, '0')} ${ampm}`;
}

function getEntryJournalText(entry) {
  if (!entry) return '';
  const parts = [];
  if (entry.learnings && String(entry.learnings).trim()) {
    parts.push(String(entry.learnings).trim());
  }
  if (Array.isArray(entry.tasks) && entry.tasks.length) {
    parts.push(entry.tasks.map((t) => `• ${t}`).join('\n'));
  }
  if (entry.problems && String(entry.problems).trim()) {
    parts.push(`Problems: ${String(entry.problems).trim()}`);
  }
  if (entry.solutions && String(entry.solutions).trim()) {
    parts.push(`Solutions: ${String(entry.solutions).trim()}`);
  }
  if (entry.plans_tomorrow && String(entry.plans_tomorrow).trim()) {
    parts.push(`Plans: ${String(entry.plans_tomorrow).trim()}`);
  }
  return parts.join('\n\n').trim();
}

function formatDurationHMS(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const h = String(Math.floor(sec / 3600)).padStart(2, '0');
  const m = String(Math.floor((sec % 3600) / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${h}:${m}:${s}`;
}

function currentTimeHHMM() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function buildAvatarHtml(profile, sizeClass = 'avatar-md') {
  const safeImg = profile?.avatar_type === 'image' ? safeImageSrc(profile.avatar_value) : '';
  if (safeImg) {
    return `<img src="${safeImg}" alt="${escapeHtml(profile.display_name || profile.username)}" class="avatar-img ${sizeClass}" referrerpolicy="no-referrer" />`;
  }
  const emoji = escapeHtml(profile?.avatar_value || '🎓');
  return `<div class="avatar-emoji ${sizeClass}" aria-hidden="true">${emoji}</div>`;
}

function statusBadgeMeta(status) {
  if (status === 'Completed') return { cls: 'status-emerald', icon: '✓', label: 'Completed' };
  if (status === 'Ahead') return { cls: 'status-emerald', icon: '↗', label: 'Ahead' };
  if (status === 'Behind') return { cls: 'status-amber', icon: '!', label: 'Behind' };
  return { cls: 'status-cobalt', icon: '●', label: 'On Track' };
}

function defaultSettingsForUser(userId) {
  const today = todayISO();
  const d = new Date();
  d.setMonth(d.getMonth() + 3);
  const target = d.toISOString().slice(0, 10);
  return {
    user_id: userId,
    required_hours: 486,
    start_date: today,
    target_end_date: target,
    time_in: '08:00',
    time_out: '17:00',
    lunch_minutes: 60,
    working_days: [1, 2, 3, 4, 5],
    holidays: [],
    reminder_time: '16:45',
    reminder_enabled: false,
    pin_hash: null,
    setup_completed: false,
    updated_at: new Date().toISOString()
  };
}

function defaultProfileForUser(userId, username, displayName) {
  return {
    id: userId,
    username,
    display_name: displayName || username,
    avatar_type: 'emoji',
    avatar_value: '🎓',
    school_course: '',
    company: '',
    supervisor_name: '',
    bio: '',
    privacy_settings: {},
    required_hours: 486,
    start_date: todayISO(),
    hours_rendered: 0,
    days_worked: 0,
    attendance_rate: 100,
    current_streak: 0,
    longest_streak: 0,
    top_skills: [],
    badges: [],
    is_online: false,
    last_seen_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  };
}

/**
 * Loads active user's local records from IndexedDB and recalculates profile summary.
 */
async function loadUserWorkspace(userId) {
  const [profile, settings, alarms, allEntries, allTodos, allContacts, timer] = await Promise.all([
    kvGet(`profile:${userId}`, null),
    kvGet(`settings:${userId}`, null),
    kvGet(`alarms:${userId}`, null),
    dbGetAll('entries'),
    dbGetAll('todos'),
    dbGetAll('contacts'),
    kvGet(`timer:${userId}`, null)
  ]);

  state.profile = profile || defaultProfileForUser(userId, 'student', 'Student');
  state.settings = settings || defaultSettingsForUser(userId);
  state.alarms = { ...defaultAlarmsForUser(userId), ...(alarms || {}) };
  state.entries = allEntries.filter((e) => e.user_id === userId && !e.deleted_at);
  state.todos = allTodos.filter((t) => t.user_id === userId && !t.deleted_at);
  state.contacts = allContacts.filter((c) => c.user_id === userId && !c.deleted_at);
  state.timer = timer;
  state.pinLocked = Boolean(state.settings?.pin_hash);

  // If online with Supabase, pull latest, flush queue, and hydrate private photos
  if (getSupabase() && navigator.onLine && state.user?.mode === 'supabase') {
    await flushSyncQueue(true);
    await pullRemoteState(userId);
    const [p2, s2, e2, t2, c2] = await Promise.all([
      kvGet(`profile:${userId}`, state.profile),
      kvGet(`settings:${userId}`, state.settings),
      dbGetAll('entries'),
      dbGetAll('todos'),
      dbGetAll('contacts')
    ]);
    state.profile = p2;
    state.settings = s2;
    state.entries = e2.filter((e) => e.user_id === userId && !e.deleted_at);
    state.todos = t2.filter((t) => t.user_id === userId && !t.deleted_at);
    state.contacts = c2.filter((c) => c.user_id === userId && !c.deleted_at);
    state.entries = await hydrateMissingEntryPhotos(state.entries);
  }

  await syncProfileSummaryMetrics(false);
  await refreshQueueMetrics();
  startLiveClockIntervalIfNeeded();
  startAlarmCountdownTicker();
  startReminderWatcher();
}

/**
 * Updates personal summary metrics (hours, days, streak, top skills, badges) in profile.
 */
async function syncProfileSummaryMetrics(queueCloud = true) {
  if (!state.profile || !state.settings) return;
  const stats = computeQuotaStats(state.entries, state.settings);
  const nextProfile = {
    ...state.profile,
    required_hours: stats.requiredHours,
    start_date: state.settings.start_date || state.profile.start_date,
    hours_rendered: stats.hoursRendered,
    days_worked: stats.daysRendered,
    attendance_rate: stats.attendanceRate,
    current_streak: stats.currentStreak,
    longest_streak: stats.longestStreak,
    top_skills: stats.skillCounts.slice(0, 6).map((s) => s.name),
    badges: stats.earnedBadgeIds,
    updated_at: new Date().toISOString()
  };
  state.profile = nextProfile;
  await kvSet(`profile:${state.user.id}`, nextProfile);
  if (queueCloud) {
    await enqueueSync('profiles', 'upsert', nextProfile.id, nextProfile);
  }
}

/* ============================================================================
 * 3. AUTH, USERNAME VALIDATION & PIN LOCK
 * ============================================================================ */

function normalizeUsername(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '');
}

async function checkUsernameAvailable(username) {
  const clean = normalizeUsername(username);
  if (!/^[a-z0-9_]{3,24}$/.test(clean)) {
    return { ok: false, reason: 'Use 3–24 lowercase letters, numbers, or underscores.' };
  }
  const localUsers = await dbGetAll('local_users');
  if (localUsers.some((u) => u.username === clean)) {
    return { ok: false, reason: 'That username is already taken on this device.' };
  }
  const sb = getSupabase();
  if (sb && navigator.onLine) {
    try {
      const { data, error } = await sb.rpc('check_username_available', { p_username: clean });
      if (!error && data === false) {
        return { ok: false, reason: 'That username is already taken.' };
      }
    } catch {
      // Offline or RPC unavailable; local check passed
    }
  }
  return { ok: true, reason: '' };
}

async function handleSignUp(formEl) {
  const fd = new FormData(formEl);
  const displayName = String(fd.get('display_name') || '').trim();
  const username = normalizeUsername(fd.get('username'));
  const emailInput = String(fd.get('email') || '').trim().toLowerCase();
  const password = String(fd.get('password') || '');

  if (!displayName) {
    showToast('Please enter your display name.', 'error');
    return;
  }
  if (password.length < 6) {
    showToast('Password must be at least 6 characters.', 'error');
    return;
  }

  const avail = await checkUsernameAvailable(username);
  if (!avail.ok) {
    showToast(avail.reason, 'error');
    return;
  }

  const sb = getSupabase();
  const syntheticOrRealEmail = emailInput || `${username}@students.ojtjournal.local`;

  if (sb && navigator.onLine) {
    try {
      const { data, error } = await sb.auth.signUp({
        email: syntheticOrRealEmail,
        password,
        options: {
          data: { username, display_name: displayName }
        }
      });
      if (error) throw error;
      const authUser = data.user;
      if (!authUser) throw new Error('Account created; please check your email to confirm.');

      const user = { id: authUser.id, email: syntheticOrRealEmail, mode: 'supabase' };
      const profile = defaultProfileForUser(authUser.id, username, displayName);
      const settings = defaultSettingsForUser(authUser.id);

      await kvSet('active_session_user', user);
      await kvSet(`profile:${authUser.id}`, profile);
      await kvSet(`settings:${authUser.id}`, settings);
      await enqueueSync('profiles', 'upsert', profile.id, profile);
      await enqueueSync('ojt_settings', 'upsert', settings.user_id, settings);

      state.user = user;
      await loadUserWorkspace(user.id);
      showToast('Account created! Complete your OJT setup.', 'success');
      render();
      return;
    } catch (err) {
      showToast(err.message || 'Could not create cloud account.', 'error');
      return;
    }
  }

  // Offline / Local-only account creation
  const userId = uid();
  const salt = uid();
  const passHash = await hashSecret(password, salt);
  await dbPut('local_users', {
    id: userId,
    username,
    email: emailInput || '',
    salt,
    pass_hash: passHash,
    created_at: new Date().toISOString()
  });

  const user = { id: userId, email: emailInput || '', mode: 'local' };
  const profile = defaultProfileForUser(userId, username, displayName);
  const settings = defaultSettingsForUser(userId);
  await kvSet('active_session_user', user);
  await kvSet(`profile:${userId}`, profile);
  await kvSet(`settings:${userId}`, settings);

  state.user = user;
  await loadUserWorkspace(userId);
  showToast('Offline account created! You can connect cloud sync anytime.', 'success');
  render();
}

async function handleLogin(formEl) {
  const fd = new FormData(formEl);
  const identifier = String(fd.get('identifier') || '').trim().toLowerCase();
  const password = String(fd.get('password') || '');
  if (!identifier || !password) {
    showToast('Enter your username or email and password.', 'error');
    return;
  }

  const sb = getSupabase();
  if (sb && navigator.onLine) {
    try {
      let loginEmail = identifier;
      if (!identifier.includes('@')) {
        const { data: resolved } = await sb.rpc('get_login_email_by_username', {
          p_username: normalizeUsername(identifier)
        });
        loginEmail = resolved || `${normalizeUsername(identifier)}@students.ojtjournal.local`;
      }
      const { data, error } = await sb.auth.signInWithPassword({ email: loginEmail, password });
      if (error) throw error;
      const user = { id: data.user.id, email: data.user.email, mode: 'supabase' };
      await kvSet('active_session_user', user);
      state.user = user;
      await loadUserWorkspace(user.id);
      showToast('Welcome back!', 'success');
      render();
      return;
    } catch (err) {
      // Check local accounts if offline fallback is warranted
      const localMatch = await tryLocalLogin(identifier, password);
      if (localMatch) return;
      showToast(err.message || 'Invalid credentials.', 'error');
      return;
    }
  }

  const ok = await tryLocalLogin(identifier, password);
  if (!ok) {
    showToast('No matching local account found or wrong password.', 'error');
  }
}

async function tryLocalLogin(identifier, password) {
  const localUsers = await dbGetAll('local_users');
  const match = localUsers.find(
    (u) => u.username === normalizeUsername(identifier) || (u.email && u.email === identifier)
  );
  if (!match) return false;
  const candidateHash = await hashSecret(password, match.salt);
  if (candidateHash !== match.pass_hash) return false;

  const user = { id: match.id, email: match.email, mode: 'local' };
  await kvSet('active_session_user', user);
  state.user = user;
  await loadUserWorkspace(user.id);
  showToast('Signed in offline.', 'success');
  render();
  return true;
}

async function handleSignOut() {
  stopAlarmScheduler();
  const sb = getSupabase();
  if (sb && navigator.onLine && state.user?.mode === 'supabase') {
    try {
      await sb.auth.signOut();
    } catch {
      // ignore
    }
  }
  await kvDelete('active_session_user');
  state.user = null;
  state.profile = null;
  state.settings = null;
  state.alarms = null;
  state.activeAlarmAlert = null;
  state.entries = [];
  state.pinLocked = false;
  clearInterval(state.timerInterval);
  clearInterval(state.alarmTickerInterval);
  render();
}

async function handleCloudPasswordReset(formEl) {
  const fd = new FormData(formEl);
  const identifier = String(fd.get('identifier') || '').trim().toLowerCase();
  if (!identifier) {
    showToast('Enter your username or email.', 'error');
    return;
  }
  const sb = getSupabase();
  if (!sb || !navigator.onLine) {
    showToast('Connect to the internet and configure Supabase to send a cloud reset email.', 'error');
    return;
  }
  try {
    let targetEmail = identifier;
    if (!identifier.includes('@')) {
      const { data: resolved } = await sb.rpc('get_login_email_by_username', {
        p_username: normalizeUsername(identifier)
      });
      if (!resolved) {
        showToast('No cloud account found with that username.', 'error');
        return;
      }
      targetEmail = resolved;
    }
    if (targetEmail.endsWith('@students.ojtjournal.local')) {
      showToast('This username was created without a real email. Reset its password in Supabase Dashboard → Authentication → Users.', 'info');
      return;
    }
    const { error } = await sb.auth.resetPasswordForEmail(targetEmail, {
      redirectTo: window.location.origin
    });
    if (error) throw error;
    showToast('Password reset link sent! Check your email inbox.', 'success');
  } catch (err) {
    showToast(err.message || 'Could not send password reset email.', 'error');
  }
}

async function handleRecoveryNewPassword(formEl) {
  const fd = new FormData(formEl);
  const password = String(fd.get('password') || '');
  const confirm = String(fd.get('confirm_password') || '');
  if (password.length < 6) {
    showToast('Password must be at least 6 characters.', 'error');
    return;
  }
  if (password !== confirm) {
    showToast('Passwords do not match.', 'error');
    return;
  }
  const sb = getSupabase();
  if (!sb) {
    showToast('Supabase client is not configured.', 'error');
    return;
  }
  try {
    const { data, error } = await sb.auth.updateUser({ password });
    if (error) throw error;
    if (window.location.hash) {
      history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    if (data?.user) {
      const user = { id: data.user.id, email: data.user.email, mode: 'supabase' };
      await kvSet('active_session_user', user);
      state.user = user;
      state.authMode = 'login';
      await loadUserWorkspace(user.id);
      showToast('Password updated! You are signed in.', 'success');
      render();
    } else {
      state.authMode = 'login';
      showToast('Password updated! Please log in.', 'success');
      render();
    }
  } catch (err) {
    showToast(err.message || 'Could not update password.', 'error');
  }
}

async function handleLocalPasswordReset(formEl) {
  const fd = new FormData(formEl);
  const username = normalizeUsername(fd.get('username'));
  const newPass = String(fd.get('new_password') || '');
  if (!username) {
    showToast('Enter the username of the local account.', 'error');
    return;
  }
  if (newPass.length < 6) {
    showToast('New password must be at least 6 characters.', 'error');
    return;
  }
  const localUsers = await dbGetAll('local_users');
  const match = localUsers.find((u) => u.username === username);
  if (!match) {
    showToast(`No offline local account "@${username}" found on this device.`, 'error');
    return;
  }
  openConfirm(
    'Reset Local Password?',
    `Set a new offline password for @${username} on this device? All saved journal entries remain untouched.`,
    'Reset Password',
    async () => {
      const newSalt = uid();
      const newHash = await hashSecret(newPass, newSalt);
      await dbPut('local_users', { ...match, salt: newSalt, pass_hash: newHash });
      const user = { id: match.id, email: match.email, mode: 'local' };
      await kvSet('active_session_user', user);
      state.user = user;
      state.authMode = 'login';
      await loadUserWorkspace(user.id);
      showToast('Local password reset and signed in!', 'success');
      render();
    }
  );
}

function renderAuthScreen() {
  const cloudReady = isCloudConfigured();
  const mode = state.authMode;
  const isSignup = mode === 'signup';
  const isReset = mode === 'reset';
  const isRecovery = mode === 'recovery';

  if (isRecovery) {
    return `
      <div class="auth-shell">
        <div class="auth-card">
          <div class="auth-brand">
            <div class="auth-logo" aria-hidden="true">🔑</div>
            <div>
              <h1>Set New Password</h1>
              <p class="muted-text">Choose a new password for your cloud account</p>
            </div>
          </div>
          <form id="recovery-password-form" class="stack-md">
            <div class="field">
              <label for="rec-pass">New Password</label>
              <input id="rec-pass" name="password" type="password" minlength="6" placeholder="At least 6 characters" required autocomplete="new-password" />
            </div>
            <div class="field">
              <label for="rec-confirm">Confirm New Password</label>
              <input id="rec-confirm" name="confirm_password" type="password" minlength="6" placeholder="Repeat password" required autocomplete="new-password" />
            </div>
            <button type="submit" class="btn btn-primary btn-full">Update Password &amp; Sign In</button>
          </form>
          <div class="auth-footer">
            <button type="button" class="link-btn" data-auth-mode="login">Back to Log In</button>
          </div>
        </div>
      </div>
    `;
  }

  if (isReset) {
    const localList = state.localAccountsHint || [];
    return `
      <div class="auth-shell">
        <div class="auth-card">
          <div class="auth-brand">
            <div class="auth-logo" aria-hidden="true">🔑</div>
            <div>
              <h1>Reset Password</h1>
              <p class="muted-text">Recover your cloud or offline device account</p>
            </div>
          </div>

          <form id="cloud-reset-form" class="stack-sm">
            <strong>Cloud Account (Email Reset)</strong>
            <div class="field">
              <label for="reset-identifier">Username or Email</label>
              <input id="reset-identifier" name="identifier" type="text" placeholder="you@university.edu or username" required />
            </div>
            <button type="submit" class="btn btn-primary btn-full">Send Reset Email</button>
            <p class="field-hint">Signed up with a username only? Reset your password inside Supabase Dashboard → Authentication → Users.</p>
          </form>

          <div class="stack-sm divider-section">
            <strong>Offline Account (This Device)</strong>
            <p class="muted-text text-xs">
              ${
                localList.length
                  ? `Saved offline usernames on this browser: ${localList.map((u) => `@${escapeHtml(u)}`).join(', ')}`
                  : 'No offline-only accounts saved on this browser.'
              }
            </p>
            <form id="local-reset-form" class="stack-sm">
              <div class="grid-2">
                <input name="username" type="text" placeholder="Username" required />
                <input name="new_password" type="password" minlength="6" placeholder="New password" required />
              </div>
              <button type="submit" class="btn btn-secondary btn-full">Reset Local Password</button>
            </form>
          </div>

          <div class="auth-footer">
            <button type="button" class="link-btn" data-auth-mode="login">← Back to Log In</button>
            <button type="button" class="link-btn" id="open-cloud-config-auth">Configure Cloud Sync</button>
          </div>
        </div>
      </div>
    `;
  }

  return `
    <div class="auth-shell">
      <div class="auth-card">
        <div class="auth-brand">
          <div class="auth-logo" aria-hidden="true">📘</div>
          <div>
            <h1>OJT Digital Journal</h1>
            <p class="muted-text">Private offline-first training log, quota tracker &amp; OJT reports</p>
          </div>
        </div>

        <div class="segmented" role="tablist" aria-label="Account mode">
          <button type="button" class="seg-btn ${!isSignup ? 'active' : ''}" data-auth-mode="login">Log In</button>
          <button type="button" class="seg-btn ${isSignup ? 'active' : ''}" data-auth-mode="signup">Create Account</button>
        </div>

        <form id="auth-form" class="stack-md">
          ${
            isSignup
              ? `
            <div class="field">
              <label for="auth-display">Display Name</label>
              <input id="auth-display" name="display_name" type="text" placeholder="e.g. Jamie Santos" required autocomplete="name" />
            </div>
            <div class="field">
              <label for="auth-username">Unique Username</label>
              <input id="auth-username" name="username" type="text" placeholder="e.g. jamie_dev" required pattern="[a-zA-Z0-9_]{3,24}" autocomplete="username" />
              <span id="username-check-hint" class="field-hint">3–24 characters: letters, numbers, underscores</span>
            </div>
            <div class="field">
              <label for="auth-email">Email <span class="muted-text">(recommended for password reset)</span></label>
              <input id="auth-email" name="email" type="email" placeholder="you@university.edu" autocomplete="email" />
            </div>
          `
              : `
            <div class="field">
              <label for="auth-identifier">Username or Email</label>
              <input id="auth-identifier" name="identifier" type="text" placeholder="jamie_dev or email" required autocomplete="username" />
            </div>
          `
          }
          <div class="field">
            <label for="auth-password">Password</label>
            <input id="auth-password" name="password" type="password" placeholder="At least 6 characters" required minlength="6" autocomplete="${isSignup ? 'new-password' : 'current-password'}" />
          </div>

          <button type="submit" class="btn btn-primary btn-full">
            ${isSignup ? 'Create Account & Start' : 'Log In'}
          </button>

          ${
            !isSignup
              ? `<div class="center-text"><button type="button" class="link-btn" data-auth-mode="reset">Forgot username or password?</button></div>`
              : ''
          }
        </form>

        <div class="auth-footer">
          <div class="sync-note">
            <span>${cloudReady ? 'Cloud sync configured' : 'Offline-first local storage active'}</span>
            <button type="button" class="link-btn" id="open-cloud-config-auth">Configure Cloud Sync</button>
          </div>
          <button type="button" class="link-btn" id="toggle-theme-auth">
            Switch to ${state.theme === 'dark' ? 'Light' : 'Dark'} Mode
          </button>
        </div>
      </div>
    </div>
  `;
}

function renderPinLockScreen() {
  return `
    <div class="auth-shell">
      <div class="auth-card pin-card">
        <div class="stack-sm center-text">
          <div class="auth-logo center-auto" aria-hidden="true">🔒</div>
          <h2>Journal Locked</h2>
          <p class="muted-text">Enter your PIN to unlock ${escapeHtml(state.profile?.display_name || 'your journal')}.</p>
        </div>
        <form id="pin-unlock-form" class="stack-md">
          <div class="field">
            <label for="pin-unlock-input">PIN Code</label>
            <input id="pin-unlock-input" name="pin" type="password" inputmode="numeric" pattern="[0-9]{4,8}" maxlength="8" placeholder="••••" required autofocus class="pin-input" />
          </div>
          <button type="submit" class="btn btn-primary btn-full">Unlock Journal</button>
        </form>
        <div class="auth-footer">
          <button type="button" class="link-btn" id="pin-forgot-btn">Forgot PIN?</button>
          <button type="button" class="link-btn" id="pin-signout-btn">Switch Account</button>
        </div>
      </div>
    </div>
  `;
}

/* ============================================================================
 * 4. FIRST-TIME OJT SETUP WIZARD
 * ============================================================================ */

function renderSetupWizard() {
  const s = state.settings;
  const holidays = Array.isArray(s.holidays) ? s.holidays : [];

  return `
    <div class="setup-shell">
      <div class="card setup-card">
        <div class="stack-xs">
          <p class="kicker">First-time setup</p>
          <h1>Set your OJT schedule &amp; quota</h1>
          <p class="muted-text">We use this to calculate your daily hours, estimated finish date, and pace alerts.</p>
        </div>

        <form id="setup-wizard-form" class="stack-lg">
          <div class="field">
            <label for="setup-req-hours">Total Required OJT Hours</label>
            <div class="preset-row">
              ${[300, 486, 600]
                .map(
                  (h) => `
                <button type="button" class="preset-btn ${Number(s.required_hours) === h ? 'active' : ''}" data-preset-hours="${h}">${h} hrs</button>
              `
                )
                .join('')}
            </div>
            <input id="setup-req-hours" name="required_hours" type="number" min="1" max="5000" step="1" value="${escapeHtml(s.required_hours)}" required />
          </div>

          <div class="grid-2">
            <div class="field">
              <label for="setup-start-date">Start Date</label>
              <input id="setup-start-date" name="start_date" type="date" value="${escapeHtml(s.start_date || todayISO())}" required />
            </div>
            <div class="field">
              <label for="setup-end-date">Target End Date</label>
              <input id="setup-end-date" name="target_end_date" type="date" value="${escapeHtml(s.target_end_date || '')}" required />
            </div>
          </div>

          <div class="grid-3">
            <div class="field">
              <label for="setup-time-in">Daily Time In</label>
              <input id="setup-time-in" name="time_in" type="time" value="${escapeHtml(s.time_in || '08:00')}" required />
            </div>
            <div class="field">
              <label for="setup-time-out">Daily Time Out</label>
              <input id="setup-time-out" name="time_out" type="time" value="${escapeHtml(s.time_out || '17:00')}" required />
            </div>
            <div class="field">
              <label for="setup-lunch">Lunch Break (min)</label>
              <input id="setup-lunch" name="lunch_minutes" type="number" min="0" max="240" value="${escapeHtml(s.lunch_minutes ?? 60)}" required />
            </div>
          </div>

          <div class="field">
            <label>Working Days</label>
            <div class="weekday-grid">
              ${WEEKDAY_LABELS.map(
                (d) => `
                <label class="day-check">
                  <input type="checkbox" name="working_days" value="${d.val}" ${(s.working_days || []).includes(d.val) ? 'checked' : ''} />
                  <span>${d.short}</span>
                </label>
              `
              ).join('')}
            </div>
          </div>

          <div class="field">
            <label>Holidays / Non-Working Dates (optional)</label>
            <div class="inline-add-row">
              <input type="date" id="setup-holiday-date" aria-label="Holiday date" />
              <input type="text" id="setup-holiday-label" placeholder="Holiday name (e.g. Foundation Day)" aria-label="Holiday label" />
              <button type="button" class="btn btn-secondary" id="setup-add-holiday-btn">Add</button>
            </div>
            <div id="setup-holiday-list" class="chip-list">
              ${
                holidays.length === 0
                  ? `<span class="muted-text text-sm">No holidays added yet.</span>`
                  : holidays
                      .map(
                        (h, idx) => `
                    <span class="chip">
                      ${escapeHtml(h.date)}${h.label ? ` · ${escapeHtml(h.label)}` : ''}
                      <button type="button" class="chip-x" data-remove-holiday="${idx}" aria-label="Remove holiday">×</button>
                    </span>
                  `
                      )
                      .join('')
              }
            </div>
          </div>

          <button type="submit" class="btn btn-primary btn-full">Save Schedule &amp; Open Journal</button>
        </form>
      </div>
    </div>
  `;
}

/* ============================================================================
 * 5. DASHBOARD (QUOTA CALCULATOR, WHAT-IF, SVG CHARTS, CLOCK IN/OUT)
 * ============================================================================ */

function shouldShowDailyReminder() {
  if (!state.settings?.reminder_enabled) return false;
  const today = todayISO();
  if (state.entries.some((e) => e.entry_date === today)) return false;
  const nowHHMM = currentTimeHHMM();
  return nowHHMM >= (state.settings.reminder_time || '16:45');
}

function renderDashboard() {
  const stats = computeQuotaStats(state.entries, state.settings, state.whatIf);
  const badgeMeta = statusBadgeMeta(stats.status);
  const hasSim = Number(state.whatIf.extraHours) > 0 || Number(state.whatIf.missedDays) > 0;
  const baseStats = hasSim ? computeQuotaStats(state.entries, state.settings, { extraHours: 0, missedDays: 0 }) : stats;
  const weeklyTarget = round2(stats.dailyHours * ((state.settings?.working_days || [1, 2, 3, 4, 5]).length || 5));

  const reminderBanner = shouldShowDailyReminder()
    ? `
      <div class="card reminder-card">
        <div class="row-between">
          <div>
            <strong>Daily log reminder</strong>
            <p class="muted-text text-sm">You haven't logged today's OJT entry yet.</p>
          </div>
          <button type="button" class="btn btn-primary" data-jump-log-today="1">Log Today</button>
        </div>
      </div>
    `
    : '';

  const timerRunning = Boolean(state.timer);
  const elapsedText = timerRunning ? formatDurationHMS(Date.now() - state.timer.startedAtMs) : '00:00:00';

  const myRecentEntries = state.entries
    .slice()
    .sort((a, b) => (a.created_at || a.entry_date) < (b.created_at || b.entry_date) ? 1 : -1)
    .slice(0, 8);

  const chronoEntries = state.entries
    .slice()
    .sort((a, b) => (a.entry_date > b.entry_date ? 1 : -1));
  const photoDocEntries = state.photoDocOnlyWithImages
    ? chronoEntries.filter((e) => Boolean(safeImageSrc(e.photo_data_url)))
    : chronoEntries;

  return `
    <div class="page-stack">
      ${reminderBanner}

      <!-- Live Clock In / Clock Out Bar -->
      <section class="card clock-card">
        <div class="clock-row">
          <div>
            <p class="kicker">Shift tracker</p>
            <div class="clock-time tabular" id="live-clock-readout">${elapsedText}</div>
            <p class="muted-text text-sm">
              ${
                timerRunning
                  ? `Clocked in at ${escapeHtml(state.timer.timeIn)} on ${escapeHtml(state.timer.date)}`
                  : `Scheduled shift: ${escapeHtml(formatTimeDisplay(state.settings.time_in))} – ${escapeHtml(formatTimeDisplay(state.settings.time_out))} (${stats.dailyHours}h/day)`
              }
            </p>
            <div class="meta-line tabular">
              <span>Built-in alarms:</span>
              ${
                state.alarms?.break_enabled
                  ? `<span>Break ${escapeHtml(formatTimeDisplay(state.alarms.break_time))}</span>`
                  : `<span class="muted-text">Break off</span>`
              }
              <span aria-hidden="true">·</span>
              ${
                state.alarms?.lunch_enabled
                  ? `<span>Lunch ${escapeHtml(formatTimeDisplay(state.alarms.lunch_time))}</span>`
                  : `<span class="muted-text">Lunch off</span>`
              }
              ${
                state.alarms?.afternoon_enabled
                  ? `<span aria-hidden="true">·</span><span>Afternoon ${escapeHtml(formatTimeDisplay(state.alarms.afternoon_time))}</span>`
                  : ''
              }
            </div>
          </div>
          <div class="clock-actions">
            ${
              timerRunning
                ? `<button type="button" class="btn btn-primary" id="clock-out-btn">Clock Out &amp; Fill Journal</button>
                   <button type="button" class="btn btn-ghost" id="clock-cancel-btn">Discard</button>`
                : `<button type="button" class="btn btn-primary" id="clock-in-btn">Clock In Now</button>
                   <button type="button" class="btn btn-secondary" data-jump-log-today="1">+ Write Journal</button>`
            }
          </div>
        </div>
      </section>

      <!-- Built-In Break & Lunch Alarm Bar -->
      ${(() => {
        const nextAlarm = getNextAlarmInfo(state.alarms, state.settings, state.entries);
        const anyAlarmOn = Boolean(state.alarms?.break_enabled || state.alarms?.lunch_enabled || state.alarms?.afternoon_enabled);
        const pausedByWorkday = Boolean(anyAlarmOn && state.alarms?.working_days_only && !isTodayWorkingSchedule(state.settings, todayISO()));
        const armed = isBackgroundKeepAliveActive();
        return `
          <section class="card alarm-dashboard-card">
            <div class="row-between">
              <div>
                <p class="kicker">Built-in alarm</p>
                <div class="alarm-countdown-line tabular" id="next-alarm-countdown">
                  ${
                    nextAlarm
                      ? `Next: <strong>${escapeHtml(nextAlarm.title)}</strong> at ${escapeHtml(nextAlarm.timeLabel)} · in ${formatCountdownHMS(nextAlarm.remainingMs)}`
                      : pausedByWorkday
                      ? 'Paused today because "Only alarm on working days" is enabled.'
                      : anyAlarmOn
                      ? 'All scheduled alarms for today have completed.'
                      : 'No Break or Lunch alarms turned on yet.'
                  }
                </div>
              </div>
              <div class="row-actions">
                ${
                  pausedByWorkday
                    ? `<button type="button" class="btn btn-primary btn-sm" id="enable-alarms-today-btn">Ring Today Too</button>`
                    : ''
                }
                ${
                  anyAlarmOn && !isNativeAndroidApp()
                    ? `<button type="button" class="btn ${armed ? 'btn-secondary' : 'btn-primary'} btn-sm" id="arm-alarm-btn">
                         ${armed ? 'Background Armed ✓' : 'Arm Background Alarm'}
                       </button>`
                    : anyAlarmOn && isNativeAndroidApp()
                    ? `<span class="status-tag status-emerald">Android Alarm Armed ✓</span>`
                    : ''
                }
                <button type="button" class="btn btn-secondary btn-sm" data-open-alarms="1">Edit Times</button>
                <button type="button" class="btn btn-ghost btn-sm" id="test-alarm-btn">Test Ring</button>
              </div>
            </div>
          </section>
        `;
      })()}

      <!-- Quota Calculator Hero -->
      <section class="dashboard-grid">
        <div class="card quota-hero">
          <div class="row-between">
            <div>
              <p class="kicker">OJT Quota</p>
              <h2 class="section-title">${escapeHtml(state.profile?.display_name || 'Your Progress')}</h2>
            </div>
            <span class="status-tag ${badgeMeta.cls}">
              <span aria-hidden="true">${badgeMeta.icon}</span>
              <span>${badgeMeta.label}</span>
            </span>
          </div>

          <div class="quota-main">
            <div class="ring-wrap">${renderProgressRingSvg(stats.percentComplete)}</div>
            <div class="quota-numbers">
              <div class="big-stat tabular">${stats.hoursRendered} <span class="muted-text text-base">/ ${stats.requiredHours} hrs</span></div>
              <div class="progress-track" aria-label="Completion progress">
                <div class="progress-fill" style="width: ${Math.min(100, stats.percentComplete)}%"></div>
              </div>
              <div class="meta-line tabular">
                <span>${stats.rawHoursRemaining} hrs left</span>
                <span aria-hidden="true">·</span>
                <span>${stats.daysRendered} days logged</span>
                <span aria-hidden="true">·</span>
                <span>~${stats.estimatedDaysRemaining} workdays left</span>
              </div>
            </div>
          </div>

          <div class="kpi-strip">
            <div class="kpi-cell">
              <span class="kpi-label">Est. Finish</span>
              <strong class="kpi-val tabular">${formatDatePretty(stats.estimatedFinishDate)}</strong>
            </div>
            <div class="kpi-cell">
              <span class="kpi-label">Target End</span>
              <strong class="kpi-val tabular">${formatDatePretty(stats.targetEndDate)}</strong>
            </div>
            <div class="kpi-cell">
              <span class="kpi-label">Needed / Day</span>
              <strong class="kpi-val tabular">${stats.hoursNeededPerDay} hrs</strong>
            </div>
            <div class="kpi-cell">
              <span class="kpi-label">Streak / Att.</span>
              <strong class="kpi-val tabular">${stats.currentStreak}d · ${stats.attendanceRate}%</strong>
            </div>
          </div>
        </div>

        <!-- What-If Simulator -->
        <div class="card whatif-card">
          <div class="stack-xs">
            <p class="kicker">What-if simulator</p>
            <h3>Test schedule changes</h3>
            <p class="muted-text text-sm">See how extra overtime or a missed workday affects your finish date.</p>
          </div>
          <div class="grid-2">
            <div class="field">
              <label for="whatif-extra">Extra Hours (+)</label>
              <input id="whatif-extra" type="number" min="0" max="500" step="0.5" value="${state.whatIf.extraHours}" />
            </div>
            <div class="field">
              <label for="whatif-missed">Missed Days (+)</label>
              <input id="whatif-missed" type="number" min="0" max="60" step="1" value="${state.whatIf.missedDays}" />
            </div>
          </div>
          <div class="whatif-result">
            <div>
              <span class="muted-text text-sm">Simulated Finish Date</span>
              <div class="tabular"><strong>${formatDatePretty(stats.estimatedFinishDate)}</strong></div>
            </div>
            ${
              hasSim
                ? `<div class="muted-text text-sm tabular">Baseline: ${formatDatePretty(baseStats.estimatedFinishDate)}</div>`
                : `<div class="muted-text text-sm">Adjust values above</div>`
            }
          </div>
          ${hasSim ? `<button type="button" class="btn btn-ghost btn-sm" id="whatif-reset-btn">Reset Simulator</button>` : ''}
        </div>
      </section>

      <!-- My Recent Journals (Private) -->
      <section class="card">
        <div class="row-between">
          <div>
            <p class="kicker">Personal logbook</p>
            <h3>My Journal Entries (${state.entries.length})</h3>
          </div>
          <button type="button" class="btn btn-primary btn-sm" data-jump-log-today="1">+ Write Journal</button>
        </div>
        ${
          myRecentEntries.length === 0
            ? `<div class="empty-state">
                 <strong>No journal entries yet</strong>
                 <p class="muted-text text-sm">Write your first OJT experience to track your hours and reflections.</p>
               </div>`
            : `<div class="journal-feed-list">
                 ${myRecentEntries
                   .map((e) => {
                     const body = getEntryJournalText(e);
                     return `
                       <article class="journal-feed-card">
                         <div class="row-between">
                           <div>
                             <strong>${formatDatePretty(e.entry_date)}</strong>
                             <div class="meta-line tabular">
                               <span>${escapeHtml(e.attendance_type)}</span>
                               <span aria-hidden="true">·</span>
                               <span>${formatTimeDisplay(e.time_in)} – ${formatTimeDisplay(e.time_out)} (${e.hours_worked}h)</span>
                             </div>
                             <div class="muted-text text-xs">Created: ${escapeHtml(formatCreatedDateTime(e.created_at))}</div>
                           </div>
                           <div class="row-actions">
                             <button type="button" class="btn btn-ghost btn-sm" data-view-own-entry="${escapeHtml(e.id)}">View</button>
                             <button type="button" class="btn btn-ghost btn-sm" data-edit-entry="${escapeHtml(e.id)}">Edit</button>
                             <button type="button" class="btn btn-ghost btn-sm danger-text" data-delete-entry="${escapeHtml(e.id)}">Delete</button>
                           </div>
                         </div>
                         <p class="journal-excerpt">${body ? escapeHtml(body) : '<span class="muted-text">No written notes for this day.</span>'}</p>
                       </article>
                     `;
                   })
                   .join('')}
               </div>`
        }
      </section>

      <!-- Printable OJT Dates & Pictures Dashboard -->
      <section class="card" id="ojt-photo-print-section">
        <div class="row-between no-print">
          <div>
            <p class="kicker">Photo documentation</p>
            <h3>OJT Dates &amp; Pictures (${photoDocEntries.length})</h3>
            <p class="muted-text text-sm">Ready-to-print sheet showing only OJT dates and attached pictures.</p>
          </div>
          <div class="row-actions">
            <button type="button" class="btn btn-primary btn-sm" id="download-photos-pdf-btn">Download PDF File</button>
            <button type="button" class="btn btn-secondary btn-sm" id="print-photos-pdf-btn">Print / Save PDF</button>
          </div>
        </div>

        <label class="check-row no-print">
          <input type="checkbox" id="toggle-photos-only" ${state.photoDocOnlyWithImages ? 'checked' : ''} />
          <span>Show dates with pictures only</span>
        </label>

        <div class="print-only-header">
          <h1>OJT Dates &amp; Pictures Documentation</h1>
        </div>

        ${
          photoDocEntries.length === 0
            ? `<div class="empty-state no-print">
                 <strong>${state.photoDocOnlyWithImages ? 'No OJT dates have attached pictures yet' : 'No OJT dates logged yet'}</strong>
                 <p class="muted-text text-sm">Attach a picture when logging your OJT day to include it in your printable PDF sheet.</p>
               </div>`
            : `<div class="photo-doc-grid">
                 ${photoDocEntries
                   .map((e) => {
                     const imgSrc = safeImageSrc(e.photo_data_url);
                     return `
                       <article class="photo-doc-card">
                         <div class="photo-doc-date tabular">${formatDatePretty(e.entry_date)}</div>
                         <div class="photo-doc-img-wrap">
                           ${
                             imgSrc
                               ? `<img src="${imgSrc}" alt="${escapeHtml(formatDatePretty(e.entry_date))}" class="photo-doc-img" referrerpolicy="no-referrer" />`
                               : `<div class="photo-doc-empty">No picture attached</div>`
                           }
                         </div>
                       </article>
                     `;
                   })
                   .join('')}
               </div>`
        }
      </section>

      <!-- Charts -->
      <section class="dashboard-grid">
        <div class="card">
          <div class="row-between">
            <div>
              <p class="kicker">Weekly pace</p>
              <h3>Hours per week</h3>
            </div>
            <span class="muted-text text-sm tabular">Target ${weeklyTarget}h/wk</span>
          </div>
          <div class="chart-box">${renderWeeklyBarChartSvg(stats.weeklyHours, weeklyTarget)}</div>
        </div>

        <div class="card">
          <div class="row-between">
            <div>
              <p class="kicker">Trajectory</p>
              <h3>Cumulative progress</h3>
            </div>
            <span class="muted-text text-sm tabular">Goal ${stats.requiredHours}h</span>
          </div>
          <div class="chart-box">${renderCumulativeLineChartSvg(stats.cumulativeSeries, stats.requiredHours)}</div>
        </div>
      </section>

      <!-- Achievements / Badges & Quick Shortcuts -->
      <section class="card">
        <div class="row-between">
          <div>
            <p class="kicker">Milestones</p>
            <h3>Achievements (${stats.earnedBadgeIds.length}/${BADGE_CATALOG.length})</h3>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" data-open-reports="1">Open Reports &amp; Export</button>
        </div>
        <div class="badge-grid">
          ${BADGE_CATALOG.map((b) => {
            const earned = stats.earnedBadgeIds.includes(b.id);
            return `
              <div class="badge-tile ${earned ? 'earned' : 'locked'}">
                <span class="badge-icon" aria-hidden="true">${b.icon}</span>
                <div>
                  <strong>${escapeHtml(b.title)}</strong>
                  <p class="muted-text text-xs">${escapeHtml(b.desc)}</p>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </section>
    </div>
  `;
}

/* ============================================================================
 * 6. DAILY ENTRY FORM, PHOTO PROOF, SEARCH & ENTRY LIST
 * ============================================================================ */

function captureEntryFormDraft() {
  const form = document.getElementById('entry-form');
  if (!form) return;
  const fd = new FormData(form);
  state.draftForm = {
    entry_date: String(fd.get('entry_date') || ''),
    attendance_type: String(fd.get('attendance_type') || 'Present'),
    time_in: String(fd.get('time_in') || ''),
    time_out: String(fd.get('time_out') || ''),
    break_minutes: Number(fd.get('break_minutes') ?? 60),
    learnings: String(fd.get('learnings') || ''),
    mood: String(fd.get('mood') || '😊'),
    energy: Number(fd.get('energy') || 3),
    supervisor_remarks: String(fd.get('supervisor_remarks') || '')
  };
}

function startNewOrEditEntry(entry = null, presetDate = null) {
  state.draftForm = null;
  state.draftPhotoRemoved = false;
  if (entry) {
    state.editingEntryId = entry.id;
    state.draftPhotoDataUrl = entry.photo_data_url || '';
  } else {
    state.editingEntryId = null;
    state.draftPhotoDataUrl = '';
  }
  state.presetEntryDate = presetDate || (entry ? entry.entry_date : todayISO());
}

function renderLogTab() {
  const editing = state.editingEntryId
    ? state.entries.find((e) => e.id === state.editingEntryId)
    : null;
  const s = state.settings;
  const scheduledDaily = getScheduledDailyHours(s);
  const df = state.draftForm;

  const formDate = df?.entry_date || state.presetEntryDate || editing?.entry_date || todayISO();
  const formTimeIn = df?.time_in || state.presetTimeIn || editing?.time_in || s.time_in || '08:00';
  const formTimeOut = df?.time_out || state.presetTimeOut || editing?.time_out || s.time_out || '17:00';
  const formBreak = df?.break_minutes ?? state.presetBreak ?? editing?.break_minutes ?? s.lunch_minutes ?? 60;
  const formAttendance = df?.attendance_type || editing?.attendance_type || 'Present';
  const formJournal = df ? df.learnings : getEntryJournalText(editing);
  const formMood = df ? df.mood : (editing?.mood || '😊');
  const formEnergy = df ? df.energy : (editing?.energy || 3);
  const formRemarks = df ? df.supervisor_remarks : (editing?.supervisor_remarks || '');
  const preview = computeHoursBreakdown(formTimeIn, formTimeOut, formBreak, scheduledDaily, formAttendance);

  // Filter past entries
  const q = state.logFilters.q.trim().toLowerCase();
  const filtered = state.entries
    .filter((e) => {
      if (state.logFilters.attendance !== 'ALL' && e.attendance_type !== state.logFilters.attendance) return false;
      if (!q) return true;
      const hay = [
        e.entry_date,
        e.attendance_type,
        getEntryJournalText(e),
        e.supervisor_remarks
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    })
    .sort((a, b) => (a.entry_date < b.entry_date ? 1 : -1));

  return `
    <div class="log-layout">
      <!-- Notepad Journal Entry Form -->
      <section class="card">
        <div class="row-between">
          <div>
            <p class="kicker">${editing ? 'Editing journal' : 'Daily journal'}</p>
            <h2>${editing ? `Update ${formatDatePretty(editing.entry_date)}` : 'New Journal Entry'}</h2>
          </div>
          ${editing ? `<button type="button" class="btn btn-ghost btn-sm" id="cancel-edit-entry-btn">Cancel Edit</button>` : ''}
        </div>

        <form id="entry-form" class="stack-md">
          <div class="grid-2">
            <div class="field">
              <label for="entry-date">Date</label>
              <input id="entry-date" name="entry_date" type="date" value="${escapeHtml(formDate)}" required />
            </div>
            <div class="field">
              <label for="entry-attendance">Attendance</label>
              <select id="entry-attendance" name="attendance_type">
                ${['Present', 'Late', 'Remote', 'Half-day', 'Absent', 'Holiday']
                  .map((t) => `<option value="${t}" ${formAttendance === t ? 'selected' : ''}>${t}</option>`)
                  .join('')}
              </select>
            </div>
          </div>

          <div class="grid-3">
            <div class="field">
              <label for="entry-time-in">Time In</label>
              <input id="entry-time-in" name="time_in" type="time" value="${escapeHtml(formTimeIn)}" />
            </div>
            <div class="field">
              <label for="entry-time-out">Time Out</label>
              <input id="entry-time-out" name="time_out" type="time" value="${escapeHtml(formTimeOut)}" />
            </div>
            <div class="field">
              <label for="entry-break">Break (min)</label>
              <input id="entry-break" name="break_minutes" type="number" min="0" max="240" value="${escapeHtml(formBreak)}" />
            </div>
          </div>

          <div id="hours-live-preview" class="hours-preview ${preview.valid ? '' : 'invalid'}">
            ${
              preview.valid
                ? `<span class="tabular">Net: <strong>${preview.hours} hrs</strong></span>
                   <span aria-hidden="true">·</span>
                   <span class="tabular">Overtime: ${preview.overtime}h</span>
                   <span aria-hidden="true">·</span>
                   <span class="tabular">Undertime: ${preview.undertime}h</span>`
                : `<span>${escapeHtml(preview.error)}</span>`
            }
          </div>

          <div class="field">
            <label for="entry-journal">My Journal (Experience, Tasks &amp; Learnings)</label>
            <textarea
              id="entry-journal"
              name="learnings"
              class="notepad-textarea"
              rows="12"
              placeholder="Write freely about your OJT day — what you did, tools you used, challenges, and what you learned..."
            >${escapeHtml(formJournal)}</textarea>
          </div>

          <div class="grid-2">
            <div class="field">
              <label>Mood</label>
              <div class="mood-row">
                ${MOODS.map(
                  (m) => `
                  <label class="mood-opt">
                    <input type="radio" name="mood" value="${m}" ${formMood === m ? 'checked' : ''} />
                    <span>${m}</span>
                  </label>
                `
                ).join('')}
              </div>
            </div>
            <div class="field">
              <label for="entry-energy">Energy Level (1–5)</label>
              <input id="entry-energy" name="energy" type="range" min="1" max="5" value="${formEnergy}" />
              <div class="range-labels muted-text text-xs"><span>Low</span><span>Medium</span><span>High</span></div>
            </div>
          </div>

          <div class="field">
            <label for="entry-remarks">Supervisor Remarks (optional)</label>
            <input id="entry-remarks" name="supervisor_remarks" type="text" value="${escapeHtml(formRemarks)}" placeholder="Feedback or notes from supervisor" />
          </div>

          <div class="field">
            <label for="entry-photo">Attach Picture (private — included in your OJT PDF)</label>
            <input id="entry-photo" type="file" accept="image/*" />
            ${
              state.draftPhotoDataUrl
                ? `<div class="photo-preview-wrap">
                     <img src="${safeImageSrc(state.draftPhotoDataUrl)}" alt="Daily entry proof" class="proof-thumb" referrerpolicy="no-referrer" />
                     <button type="button" class="btn btn-ghost btn-sm" id="remove-draft-photo">Remove Photo</button>
                   </div>`
                : !state.draftPhotoRemoved && editing?.photo_path
                ? `<p class="muted-text text-xs">Private photo synced in cloud (${escapeHtml(editing.photo_path)})</p>`
                : ''
            }
          </div>

          <button type="submit" class="btn btn-primary btn-full">${editing ? 'Save Journal Changes' : 'Save Journal Entry'}</button>
        </form>
      </section>

      <!-- Past Entries Search & Feed -->
      <section class="card">
        <div class="stack-sm">
          <div class="row-between">
            <div>
              <p class="kicker">History</p>
              <h2>Saved Journals (${state.entries.length})</h2>
            </div>
          </div>

          <div class="filter-bar filter-bar-2">
            <input id="log-search" type="search" value="${escapeHtml(state.logFilters.q)}" placeholder="Search journal text or date..." aria-label="Search entries" />
            <select id="log-filter-attendance" aria-label="Filter by attendance">
              <option value="ALL">All Attendance</option>
              ${['Present', 'Late', 'Remote', 'Half-day', 'Absent', 'Holiday']
                .map((t) => `<option value="${t}" ${state.logFilters.attendance === t ? 'selected' : ''}>${t}</option>`)
                .join('')}
            </select>
          </div>
        </div>

        <div class="entries-feed">
          ${
            filtered.length === 0
              ? `<div class="empty-state">
                   <strong>No matching journal entries</strong>
                   <p class="muted-text text-sm">Write your first OJT journal on the notepad or adjust your search filter.</p>
                 </div>`
              : filtered
                  .map((e) => {
                    const body = getEntryJournalText(e);
                    return `
                  <article class="entry-item">
                    <div class="row-between">
                      <div>
                        <strong>${formatDatePretty(e.entry_date)}</strong>
                        <div class="meta-line tabular">
                          <span>${escapeHtml(e.attendance_type)}</span>
                          <span aria-hidden="true">·</span>
                          <span>${formatTimeDisplay(e.time_in)} – ${formatTimeDisplay(e.time_out)} (${e.hours_worked}h)</span>
                          ${e.overtime_hours > 0 ? `<span aria-hidden="true">·</span><span>+${e.overtime_hours}h OT</span>` : ''}
                          ${e.undertime_hours > 0 ? `<span aria-hidden="true">·</span><span>-${e.undertime_hours}h UT</span>` : ''}
                          <span aria-hidden="true">·</span>
                          <span>${escapeHtml(e.mood || '😊')}</span>
                        </div>
                        <div class="muted-text text-xs">Created: ${escapeHtml(formatCreatedDateTime(e.created_at))}</div>
                      </div>
                      <div class="row-actions">
                        <button type="button" class="btn btn-ghost btn-sm" data-view-own-entry="${escapeHtml(e.id)}">View</button>
                        <button type="button" class="btn btn-ghost btn-sm" data-edit-entry="${escapeHtml(e.id)}">Edit</button>
                        <button type="button" class="btn btn-ghost btn-sm danger-text" data-delete-entry="${escapeHtml(e.id)}">Delete</button>
                      </div>
                    </div>

                    ${body ? `<p class="journal-excerpt">${escapeHtml(body)}</p>` : ''}
                    ${e.supervisor_remarks ? `<p class="entry-note muted-text"><strong>Supervisor:</strong> ${escapeHtml(e.supervisor_remarks)}</p>` : ''}
                    ${e.photo_data_url ? `<img src="${safeImageSrc(e.photo_data_url)}" alt="Proof for ${escapeHtml(e.entry_date)}" class="proof-thumb-sm" referrerpolicy="no-referrer" />` : ''}
                  </article>
                `;
                  })
                  .join('')
          }
        </div>
      </section>
    </div>
  `;
}

/* ============================================================================
 * 7. CALENDAR VIEW & DAY INSPECTOR SHEET
 * ============================================================================ */

function renderCalendarTab() {
  const [yr, mo] = state.calendarMonth.split('-').map(Number);
  const firstDay = new Date(Date.UTC(yr, mo - 1, 1));
  const daysInMonth = new Date(Date.UTC(yr, mo, 0)).getUTCDate();
  const startOffset = firstDay.getUTCDay(); // 0=Sun..6=Sat
  const monthTitle = firstDay.toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });

  const entryByDate = new Map(state.entries.map((e) => [e.entry_date, e]));
  const holidaySet = new Map((state.settings?.holidays || []).map((h) => [h.date, h.label || 'Holiday']));
  const today = todayISO();

  const cells = [];
  for (let i = 0; i < startOffset; i++) {
    cells.push(`<div class="cal-cell empty"></div>`);
  }
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = `${yr}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const entry = entryByDate.get(iso);
    const holidayLabel = holidaySet.get(iso);
    let tone = '';
    let sub = '';
    if (entry) {
      sub = `${entry.hours_worked}h`;
      if (entry.attendance_type === 'Present' || entry.attendance_type === 'Remote') tone = 'cal-present';
      else if (entry.attendance_type === 'Late') tone = 'cal-late';
      else if (entry.attendance_type === 'Half-day') tone = 'cal-half';
      else if (entry.attendance_type === 'Absent') tone = 'cal-absent';
      else if (entry.attendance_type === 'Holiday') tone = 'cal-holiday';
    } else if (holidayLabel) {
      tone = 'cal-holiday';
      sub = 'Hol';
    }
    cells.push(`
      <button type="button" class="cal-cell ${tone} ${iso === today ? 'today' : ''}" data-cal-date="${iso}">
        <span class="cal-num tabular">${d}</span>
        ${sub ? `<span class="cal-sub tabular">${escapeHtml(sub)}</span>` : ''}
      </button>
    `);
  }

  return `
    <div class="page-stack">
      <section class="card">
        <div class="row-between">
          <div>
            <p class="kicker">Attendance map</p>
            <h2>${escapeHtml(monthTitle)}</h2>
          </div>
          <div class="row-actions">
            <button type="button" class="btn btn-secondary btn-sm" id="cal-prev-btn" aria-label="Previous month">‹ Prev</button>
            <button type="button" class="btn btn-ghost btn-sm" id="cal-today-btn">Today</button>
            <button type="button" class="btn btn-secondary btn-sm" id="cal-next-btn" aria-label="Next month">Next ›</button>
          </div>
        </div>

        <div class="cal-legend">
          <span class="leg-item"><i class="dot cal-present"></i>Present / Remote</span>
          <span class="leg-item"><i class="dot cal-late"></i>Late</span>
          <span class="leg-item"><i class="dot cal-half"></i>Half-day</span>
          <span class="leg-item"><i class="dot cal-absent"></i>Absent</span>
          <span class="leg-item"><i class="dot cal-holiday"></i>Holiday</span>
        </div>

        <div class="cal-weekdays">
          <span>Sun</span><span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span>
        </div>
        <div class="cal-grid">
          ${cells.join('')}
        </div>
      </section>
    </div>
  `;
}

/* ============================================================================
 * 8. EXTRAS (WEEKLY SUMMARY, SKILLS, TO-DO, CONTACTS, FINAL REPORT, EXPORT)
 * ============================================================================ */

function generateWeeklySummaryData() {
  const stats = computeQuotaStats(state.entries, state.settings);
  const weeks = stats.weeklyHours.map((w) => w.weekStart).reverse();
  const selected = state.selectedWeekStart && weeks.includes(state.selectedWeekStart) ? state.selectedWeekStart : (weeks[0] || '');
  if (!selected) return { weeks: [], selected: '', hours: 0, journals: [], count: 0 };

  const weekEntries = state.entries
    .filter((e) => {
      const [y, m, d] = e.entry_date.split('-').map(Number);
      const dt = new Date(Date.UTC(y, m - 1, d));
      const day = dt.getUTCDay() || 7;
      dt.setUTCDate(dt.getUTCDate() - day + 1);
      return dt.toISOString().slice(0, 10) === selected;
    })
    .sort((a, b) => (a.entry_date > b.entry_date ? 1 : -1));

  const hours = round2(weekEntries.reduce((acc, e) => acc + (Number(e.hours_worked) || 0), 0));
  const journals = weekEntries.map((e) => ({
    date: e.entry_date,
    hours: e.hours_worked,
    text: getEntryJournalText(e) || 'No written notes.'
  }));
  return { weeks, selected, hours, journals, count: weekEntries.length };
}

function renderReportsSection() {
  const stats = computeQuotaStats(state.entries, state.settings);
  const weekly = generateWeeklySummaryData();
  const chronological = state.entries.slice().sort((a, b) => (a.entry_date > b.entry_date ? 1 : -1));

  return `
    <div class="stack-lg">
      <!-- Weekly Summary Generator -->
      <div class="card">
        <div class="row-between">
          <div>
            <p class="kicker">Weekly digest</p>
            <h3>Weekly Summary Generator</h3>
          </div>
          ${
            weekly.weeks.length
              ? `<select id="weekly-summary-select" aria-label="Select week">
                   ${weekly.weeks.map((w) => `<option value="${w}" ${w === weekly.selected ? 'selected' : ''}>Week of ${formatDatePretty(w)}</option>`).join('')}
                 </select>`
              : ''
          }
        </div>
        ${
          weekly.weeks.length === 0
            ? `<p class="muted-text text-sm">Log at least one entry to generate a weekly summary.</p>`
            : `<div class="stack-sm">
                 <div class="meta-line tabular">
                   <span><strong>${weekly.hours} hrs</strong> rendered</span>
                   <span aria-hidden="true">·</span>
                   <span>${weekly.count} entries</span>
                 </div>
                 <div class="stack-xs">
                   ${weekly.journals
                     .map(
                       (j) => `<div class="subcard text-sm"><strong>${formatDatePretty(j.date)} (${j.hours}h):</strong> <span class="journal-inline">${escapeHtml(j.text)}</span></div>`
                     )
                     .join('')}
                 </div>
                 <button type="button" class="btn btn-secondary btn-sm" id="copy-weekly-summary-btn">Copy Summary Text</button>
               </div>`
        }
      </div>

      <!-- Export & Print Report -->
      <div class="card">
        <div class="row-between">
          <div>
            <p class="kicker">Final report helper</p>
            <h3>Narrative Report &amp; Exports</h3>
          </div>
          <div class="row-actions">
            <button type="button" class="btn btn-primary btn-sm" id="print-report-btn">Print / Save PDF</button>
            <button type="button" class="btn btn-secondary btn-sm" id="export-csv-btn">Export CSV</button>
          </div>
        </div>
        <p class="muted-text text-sm">
          Chronological summary for ${escapeHtml(state.profile?.display_name || '')}
          ${state.profile?.school_course ? ` · ${escapeHtml(state.profile.school_course)}` : ''}
          ${state.profile?.company ? ` · ${escapeHtml(state.profile.company)}` : ''}.
          Total rendered: <strong>${stats.hoursRendered} / ${stats.requiredHours} hrs</strong> (${stats.daysRendered} days).
        </p>

        <div class="narrative-preview print-report-area">
          <div class="print-only-header">
            <h1>OJT Accomplishment Report</h1>
            <p>${escapeHtml(state.profile?.display_name || '')} (@${escapeHtml(state.profile?.username || '')}) · ${escapeHtml(state.profile?.school_course || '')} · ${escapeHtml(state.profile?.company || '')}</p>
            <p>Total Rendered: ${stats.hoursRendered} / ${stats.requiredHours} hrs · Attendance Rate: ${stats.attendanceRate}%</p>
          </div>
          ${
            chronological.length === 0
              ? `<p class="muted-text text-sm">Your compiled narrative report will appear here as you log daily journals.</p>`
              : chronological
                  .map((e) => {
                    const body = getEntryJournalText(e);
                    return `
                  <div class="narrative-item">
                    <strong>${formatDatePretty(e.entry_date)} — ${escapeHtml(e.attendance_type)} (${formatTimeDisplay(e.time_in)} – ${formatTimeDisplay(e.time_out)}, ${e.hours_worked} hrs)</strong>
                    ${body ? `<p class="journal-reader-body">${escapeHtml(body)}</p>` : ''}
                    ${e.supervisor_remarks ? `<p>Supervisor Remarks: ${escapeHtml(e.supervisor_remarks)}</p>` : ''}
                  </div>
                `;
                  })
                  .join('')
          }
        </div>
      </div>
    </div>
  `;
}

function renderExtrasSection() {
  const todos = state.todos.slice().sort((a, b) => Number(a.done) - Number(b.done) || (a.due_date || '9999') .localeCompare(b.due_date || '9999'));
  const contacts = state.contacts.slice().sort((a, b) => a.name.localeCompare(b.name));

  return `
    <div class="dashboard-grid">
      <!-- To-Do List -->
      <div class="card">
        <p class="kicker">Tasks</p>
        <h3>OJT To-Do List</h3>
        <form id="todo-form" class="stack-sm">
          <input name="title" type="text" placeholder="e.g. Submit weekly DTR for signature" required />
          <div class="grid-2">
            <select name="priority" aria-label="Priority">
              <option value="High">High Priority</option>
              <option value="Medium" selected>Medium Priority</option>
              <option value="Low">Low Priority</option>
            </select>
            <input name="due_date" type="date" aria-label="Due date" />
          </div>
          <button type="submit" class="btn btn-secondary btn-sm">Add To-Do</button>
        </form>
        <div class="todo-list">
          ${
            todos.length === 0
              ? `<p class="muted-text text-sm">No tasks in your OJT checklist.</p>`
              : todos
                  .map(
                    (t) => `
                  <div class="todo-row ${t.done ? 'done' : ''}">
                    <label class="todo-check">
                      <input type="checkbox" data-toggle-todo="${escapeHtml(t.id)}" ${t.done ? 'checked' : ''} />
                      <span>${escapeHtml(t.title)}</span>
                    </label>
                    <div class="row-actions">
                      <span class="muted-text text-xs">${escapeHtml(t.priority)}${t.due_date ? ` · ${escapeHtml(t.due_date)}` : ''}</span>
                      <button type="button" class="chip-x" data-delete-todo="${escapeHtml(t.id)}" aria-label="Delete task">×</button>
                    </div>
                  </div>
                `
                  )
                  .join('')
          }
        </div>
      </div>

      <!-- Contacts -->
      <div class="card">
        <p class="kicker">Directory</p>
        <h3>Supervisors &amp; Colleagues</h3>
        <form id="contact-form" class="stack-sm">
          <div class="grid-2">
            <input name="name" type="text" placeholder="Full Name" required />
            <input name="role" type="text" placeholder="Role (e.g. Supervisor)" />
          </div>
          <div class="grid-2">
            <input name="email" type="email" placeholder="Email" />
            <input name="phone" type="tel" placeholder="Phone" />
          </div>
          <input name="notes" type="text" placeholder="Department or notes" />
          <button type="submit" class="btn btn-secondary btn-sm">Save Contact</button>
        </form>
        <div class="contact-list">
          ${
            contacts.length === 0
              ? `<p class="muted-text text-sm">Add your supervisor and teammates for quick offline access.</p>`
              : contacts
                  .map(
                    (c) => `
                  <div class="contact-row">
                    <div>
                      <strong>${escapeHtml(c.name)}</strong>
                      <div class="meta-line">
                        <span>${escapeHtml(c.role || 'Colleague')}</span>
                        ${c.email ? `<span aria-hidden="true">·</span><span>${escapeHtml(c.email)}</span>` : ''}
                        ${c.phone ? `<span aria-hidden="true">·</span><span>${escapeHtml(c.phone)}</span>` : ''}
                      </div>
                      ${c.notes ? `<p class="muted-text text-xs">${escapeHtml(c.notes)}</p>` : ''}
                    </div>
                    <button type="button" class="chip-x" data-delete-contact="${escapeHtml(c.id)}" aria-label="Delete contact">×</button>
                  </div>
                `
                  )
                  .join('')
          }
        </div>
      </div>
    </div>
  `;
}

/* ============================================================================
 * 9. PROFILE, SECURITY, CLOUD SYNC & PWA INSTALL PROMPT
 * ============================================================================ */

function renderSettingsTab() {
  const p = state.profile;
  const s = state.settings;
  const cfg = getSupabaseConfig();
  const sync = getSyncState();
  const sub = state.settingsSubTab;
  const holidays = Array.isArray(s.holidays) ? s.holidays : [];

  return `
    <div class="page-stack">
      <div class="segmented subtabs" role="tablist">
        <button type="button" class="seg-btn ${sub === 'profile' ? 'active' : ''}" data-settings-sub="profile">Profile &amp; Security</button>
        <button type="button" class="seg-btn ${sub === 'schedule' ? 'active' : ''}" data-settings-sub="schedule">Schedule</button>
        <button type="button" class="seg-btn ${sub === 'reports' ? 'active' : ''}" data-settings-sub="reports">Reports &amp; Export</button>
        <button type="button" class="seg-btn ${sub === 'extras' ? 'active' : ''}" data-settings-sub="extras">To-Do &amp; Contacts</button>
        <button type="button" class="seg-btn ${sub === 'cloud' ? 'active' : ''}" data-settings-sub="cloud">Cloud Sync &amp; App</button>
      </div>

      ${
        sub === 'profile'
          ? `
        <div class="dashboard-grid">
          <form id="profile-form" class="card stack-md">
            <div class="row-between">
              <div class="row-gap">
                ${buildAvatarHtml(p, 'avatar-lg')}
                <div>
                  <h3>${escapeHtml(p.display_name || p.username)}</h3>
                  <p class="muted-text text-sm">@${escapeHtml(p.username)}</p>
                </div>
              </div>
            </div>

            <div class="field">
              <label>Avatar (Emoji or Compressed Photo)</label>
              <div class="emoji-picker">
                ${AVATAR_EMOJIS.map(
                  (em) => `<button type="button" class="emoji-btn ${p.avatar_type === 'emoji' && p.avatar_value === em ? 'active' : ''}" data-pick-emoji="${em}">${em}</button>`
                ).join('')}
              </div>
              <input id="avatar-file-input" type="file" accept="image/*" aria-label="Upload avatar photo" />
            </div>

            <div class="grid-2">
              <div class="field">
                <label for="prof-name">Display Name</label>
                <input id="prof-name" name="display_name" type="text" value="${escapeHtml(p.display_name)}" required />
              </div>
              <div class="field">
                <label for="prof-school">School / Course</label>
                <input id="prof-school" name="school_course" type="text" value="${escapeHtml(p.school_course || '')}" placeholder="BSIT - 4th Year" />
              </div>
            </div>

            <div class="grid-2">
              <div class="field">
                <label for="prof-company">Company</label>
                <input id="prof-company" name="company" type="text" value="${escapeHtml(p.company || '')}" placeholder="Host Training Establishment" />
              </div>
              <div class="field">
                <label for="prof-supervisor">Supervisor Name</label>
                <input id="prof-supervisor" name="supervisor_name" type="text" value="${escapeHtml(p.supervisor_name || '')}" />
              </div>
            </div>

            <div class="field">
              <label for="prof-bio">Short Bio</label>
              <textarea id="prof-bio" name="bio" rows="2" placeholder="What are you focusing on during OJT?">${escapeHtml(p.bio || '')}</textarea>
            </div>

            <button type="submit" class="btn btn-primary">Save Profile</button>
          </form>

          <div class="stack-md">
            <div class="card stack-sm">
              <h3>Private Journal &amp; PIN Lock</h3>
              <p class="muted-text text-sm">Your journals, photos, and OJT records are strictly private to your account.</p>
              <form id="pin-set-form" class="inline-add-row">
                <input name="new_pin" type="password" inputmode="numeric" pattern="[0-9]{4,8}" maxlength="8" placeholder="${s.pin_hash ? 'New PIN to replace' : 'Set 4–8 digit PIN'}" />
                <button type="submit" class="btn btn-secondary">Set PIN</button>
              </form>
              <div class="row-actions">
                ${s.pin_hash ? `<button type="button" class="btn btn-ghost btn-sm" id="remove-pin-btn">Remove PIN</button>` : ''}
                ${s.pin_hash ? `<button type="button" class="btn btn-ghost btn-sm" id="lock-now-btn">Lock Now</button>` : ''}
                <button type="button" class="btn btn-ghost btn-sm danger-text" id="signout-btn">Sign Out</button>
              </div>
            </div>
          </div>
        </div>
      `
          : sub === 'schedule'
          ? (() => {
              const al = state.alarms || defaultAlarmsForUser(state.user?.id);
              const notifState = typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';
              return `
        <div class="stack-lg">
          <form id="alarms-settings-form" class="card stack-md">
            <div class="row-between">
              <div>
                <p class="kicker">Background Alerts</p>
                <h3>Break Time &amp; Lunch Break Alarms</h3>
                <p class="muted-text text-sm">Set custom alarm times for your breaks and lunch. Allow notifications so your device rings/alerts even when you switch to another website or minimize the app.</p>
              </div>
              <span class="status-tag ${notifState === 'granted' ? 'status-emerald' : 'status-amber'}">
                ${notifState === 'granted' ? 'Notifications Allowed ✓' : notifState === 'denied' ? 'Blocked in Browser' : 'Notifications Off'}
              </span>
            </div>

            <div class="alarm-rows">
              <div class="alarm-row">
                <label class="check-row">
                  <input type="checkbox" name="break_enabled" ${al.break_enabled ? 'checked' : ''} />
                  <span><strong>Morning / Break Time</strong></span>
                </label>
                <div class="alarm-inputs">
                  <div class="field">
                    <label for="alarm-break-time">Alarm Time</label>
                    <input id="alarm-break-time" name="break_time" type="time" value="${escapeHtml(al.break_time || '10:00')}" />
                  </div>
                  <div class="field">
                    <label for="alarm-break-mins">Duration (min)</label>
                    <input id="alarm-break-mins" name="break_minutes" type="number" min="1" max="120" value="${escapeHtml(al.break_minutes ?? 15)}" />
                  </div>
                </div>
              </div>

              <div class="alarm-row">
                <label class="check-row">
                  <input type="checkbox" name="lunch_enabled" ${al.lunch_enabled ? 'checked' : ''} />
                  <span><strong>Lunch Break</strong></span>
                </label>
                <div class="alarm-inputs">
                  <div class="field">
                    <label for="alarm-lunch-time">Lunch Alarm Time</label>
                    <input id="alarm-lunch-time" name="lunch_time" type="time" value="${escapeHtml(al.lunch_time || '12:00')}" />
                  </div>
                  <div class="field">
                    <label>Configured Lunch</label>
                    <div class="subcard text-sm tabular">${escapeHtml(s.lunch_minutes ?? 60)} minutes</div>
                  </div>
                </div>
              </div>

              <div class="alarm-row">
                <label class="check-row">
                  <input type="checkbox" name="afternoon_enabled" ${al.afternoon_enabled ? 'checked' : ''} />
                  <span><strong>Afternoon / 2nd Break (optional)</strong></span>
                </label>
                <div class="alarm-inputs">
                  <div class="field">
                    <label for="alarm-afternoon-time">Alarm Time</label>
                    <input id="alarm-afternoon-time" name="afternoon_time" type="time" value="${escapeHtml(al.afternoon_time || '15:00')}" />
                  </div>
                  <div class="field">
                    <label for="alarm-afternoon-mins">Duration (min)</label>
                    <input id="alarm-afternoon-mins" name="afternoon_minutes" type="number" min="1" max="120" value="${escapeHtml(al.afternoon_minutes ?? 15)}" />
                  </div>
                </div>
              </div>
            </div>

            <div class="grid-2">
              <div class="field">
                <label for="alarm-tone">Alarm Ringtone</label>
                <select id="alarm-tone" name="sound_tone">
                  <option value="loud_ring" ${(al.sound_tone || 'loud_ring') === 'loud_ring' ? 'selected' : ''}>Loud Alarm Ring (Noisy Bell)</option>
                  <option value="digital" ${al.sound_tone === 'digital' ? 'selected' : ''}>Loud Digital Beep</option>
                  <option value="classic" ${al.sound_tone === 'classic' ? 'selected' : ''}>Classic Dual Bell</option>
                  <option value="chime" ${al.sound_tone === 'chime' ? 'selected' : ''}>Gentle Chime</option>
                </select>
              </div>
              <div class="stack-xs">
                <label class="check-row">
                  <input type="checkbox" name="working_days_only" ${al.working_days_only === true ? 'checked' : ''} />
                  <span>Only alarm on working days</span>
                </label>
                <label class="check-row">
                  <input type="checkbox" name="sound_enabled" ${al.sound_enabled !== false ? 'checked' : ''} />
                  <span>Play loud alarm &amp; vibrate when ringing</span>
                </label>
                <label class="check-row">
                  <input type="checkbox" name="keep_alive" ${al.keep_alive !== false ? 'checked' : ''} />
                  <span>Keep app persistent in background (auto-arms on tap)</span>
                </label>
              </div>
            </div>

            <div class="row-actions">
              <button type="submit" class="btn btn-primary">Save &amp; Arm Built-In Alarms</button>
              <button type="button" class="btn btn-secondary" id="enable-browser-notif-btn">Allow Alarm Notifications</button>
              <button type="button" class="btn btn-secondary" id="test-alarm-btn">Test Loud Ring</button>
            </div>
            <p class="field-hint">Built-in alarms ring loudly and continuously (up to 5 minutes until dismissed or snoozed) with vibration and notifications while you use other websites or apps. Keep this tab open or minimized in the background.</p>
          </form>

          <form id="schedule-settings-form" class="card stack-md">
            <h3>OJT Schedule &amp; Reminders</h3>
            <div class="grid-3">
              <div class="field">
                <label for="sched-req">Required Hours</label>
                <input id="sched-req" name="required_hours" type="number" min="1" max="5000" value="${escapeHtml(s.required_hours)}" required />
              </div>
              <div class="field">
                <label for="sched-start">Start Date</label>
                <input id="sched-start" name="start_date" type="date" value="${escapeHtml(s.start_date || '')}" />
              </div>
              <div class="field">
                <label for="sched-end">Target End Date</label>
                <input id="sched-end" name="target_end_date" type="date" value="${escapeHtml(s.target_end_date || '')}" />
              </div>
            </div>
            <div class="grid-3">
              <div class="field">
                <label for="sched-in">Time In</label>
                <input id="sched-in" name="time_in" type="time" value="${escapeHtml(s.time_in || '08:00')}" required />
              </div>
              <div class="field">
                <label for="sched-out">Time Out</label>
                <input id="sched-out" name="time_out" type="time" value="${escapeHtml(s.time_out || '17:00')}" required />
              </div>
              <div class="field">
                <label for="sched-lunch">Lunch (min)</label>
                <input id="sched-lunch" name="lunch_minutes" type="number" min="0" max="240" value="${escapeHtml(s.lunch_minutes ?? 60)}" required />
              </div>
            </div>

            <div class="field">
              <label>Working Days</label>
              <div class="weekday-grid">
                ${WEEKDAY_LABELS.map(
                  (d) => `
                  <label class="day-check">
                    <input type="checkbox" name="working_days" value="${d.val}" ${(s.working_days || []).includes(d.val) ? 'checked' : ''} />
                    <span>${d.short}</span>
                  </label>
                `
                ).join('')}
              </div>
            </div>

            <div class="field">
              <label>Holidays / Non-Working Dates</label>
              <div class="inline-add-row">
                <input type="date" id="sched-holiday-date" />
                <input type="text" id="sched-holiday-label" placeholder="Holiday label" />
                <button type="button" class="btn btn-secondary" id="sched-add-holiday-btn">Add</button>
              </div>
              <div class="chip-list">
                ${holidays
                  .map(
                    (h, idx) => `
                  <span class="chip">${escapeHtml(h.date)}${h.label ? ` · ${escapeHtml(h.label)}` : ''} <button type="button" class="chip-x" data-remove-holiday="${idx}" aria-label="Remove holiday">×</button></span>
                `
                  )
                  .join('')}
              </div>
            </div>

            <div class="grid-2">
              <label class="check-row">
                <input type="checkbox" name="reminder_enabled" ${s.reminder_enabled ? 'checked' : ''} />
                <span>Daily reminder prompt to log before leaving</span>
              </label>
              <div class="field">
                <label for="sched-reminder-time">Reminder Time</label>
                <input id="sched-reminder-time" name="reminder_time" type="time" value="${escapeHtml(s.reminder_time || '16:45')}" />
              </div>
            </div>

            <div class="row-actions">
              <button type="submit" class="btn btn-primary">Save Schedule</button>
            </div>
          </form>
        </div>
      `;
            })()
          : sub === 'reports'
          ? renderReportsSection()
          : sub === 'extras'
          ? renderExtrasSection()
          : `
        <div class="dashboard-grid">
          <form id="cloud-config-form" class="card stack-md">
            <div>
              <p class="kicker">Supabase backend</p>
              <h3>Cloud Sync Configuration</h3>
              <p class="muted-text text-sm">Paste your Supabase Project URL and public Anon Key to enable private multi-device backup &amp; sync.</p>
            </div>
            <div class="field">
              <label for="cfg-sb-url">Supabase Project URL</label>
              <input id="cfg-sb-url" name="url" type="url" value="${escapeHtml(cfg.url)}" placeholder="https://your-project.supabase.co" />
            </div>
            <div class="field">
              <label for="cfg-sb-key">Supabase Anon Key</label>
              <input id="cfg-sb-key" name="anonKey" type="text" value="${escapeHtml(cfg.anonKey)}" placeholder="eyJhbGciOi..." />
            </div>
            <div class="row-actions">
              <button type="submit" class="btn btn-primary">Save &amp; Connect</button>
              <button type="button" class="btn btn-secondary" id="sync-now-btn">${sync.pendingCount > 0 ? `Sync Now (${sync.pendingCount} pending)` : 'Sync Now'}</button>
              ${sync.pendingCount > 0 ? `<button type="button" class="btn btn-ghost" id="clear-sync-queue-btn">Clear Queue</button>` : ''}
            </div>
            ${sync.lastError ? `<p class="danger-text text-xs">${escapeHtml(sync.lastError)}</p>` : ''}
          </form>

          <div class="card stack-md">
            <div>
              <p class="kicker">Portability &amp; PWA</p>
              <h3>Backup, Restore &amp; Install</h3>
            </div>
            <div class="row-actions">
              <button type="button" class="btn btn-secondary" id="export-json-btn">Download JSON Backup</button>
              <label class="btn btn-secondary file-btn">
                Restore JSON Backup
                <input id="import-json-input" type="file" accept="application/json,.json" hidden />
              </label>
            </div>
            ${renderPwaInstallButton(true)}
          </div>
        </div>
      `
      }
    </div>
  `;
}

function renderPwaInstallButton(expanded = false) {
  if (state.isStandalone || isNativeAndroidApp()) return '';
  const isIOS = /iphone|ipad|ipod/.test(navigator.userAgent.toLowerCase());
  if (state.deferredInstallPrompt) {
    return `<button type="button" class="btn btn-primary ${expanded ? '' : 'btn-sm'}" id="pwa-install-btn">Install App</button>`;
  }
  if (isIOS) {
    return `<button type="button" class="btn btn-secondary ${expanded ? '' : 'btn-sm'}" id="pwa-ios-btn">Install on iOS</button>`;
  }
  return '';
}

/* ============================================================================
 * OVERLAYS (CALENDAR DAY SHEET, STUDENT PROFILE MODAL, CONFIRM, IOS GUIDE, CLOUD)
 * ============================================================================ */

function renderOverlays() {
  const host = document.getElementById('modal-host');
  if (!host) return;
  let html = '';

  if (state.selectedCalendarDate) {
    const dt = state.selectedCalendarDate;
    const entry = state.entries.find((e) => e.entry_date === dt);
    const hol = (state.settings?.holidays || []).find((h) => h.date === dt);
    const journalText = getEntryJournalText(entry);
    html += `
      <div class="modal-backdrop" data-close-overlay="cal">
        <div class="bottom-sheet" role="dialog" aria-modal="true" aria-label="Day details">
          <div class="sheet-handle" aria-hidden="true"></div>
          <div class="row-between">
            <div>
              <p class="kicker">Calendar Day Details</p>
              <h3>${formatDatePretty(dt)}</h3>
            </div>
            <button type="button" class="btn btn-ghost btn-sm" data-close-overlay="cal">Close</button>
          </div>
          ${
            entry
              ? `<div class="stack-md">
                   <div class="cal-time-grid">
                     <div class="cal-time-tile">
                       <span class="kpi-label">Date</span>
                       <strong class="tabular">${formatDatePretty(entry.entry_date)}</strong>
                     </div>
                     <div class="cal-time-tile">
                       <span class="kpi-label">Time In</span>
                       <strong class="tabular">${formatTimeDisplay(entry.time_in)}</strong>
                     </div>
                     <div class="cal-time-tile">
                       <span class="kpi-label">Time Out</span>
                       <strong class="tabular">${formatTimeDisplay(entry.time_out)}</strong>
                     </div>
                   </div>

                   <div class="meta-line tabular">
                     <span><strong>${escapeHtml(entry.attendance_type)}</strong></span>
                     <span aria-hidden="true">·</span>
                     <span>${entry.hours_worked} hrs worked</span>
                     ${entry.break_minutes ? `<span aria-hidden="true">·</span><span>${entry.break_minutes}m break</span>` : ''}
                     <span aria-hidden="true">·</span>
                     <span>${escapeHtml(entry.mood || '😊')}</span>
                   </div>

                   <div class="muted-text text-xs">
                     Created: ${escapeHtml(formatCreatedDateTime(entry.created_at))}
                     ${entry.updated_at && entry.updated_at !== entry.created_at ? ` · Updated: ${escapeHtml(formatCreatedDateTime(entry.updated_at))}` : ''}
                   </div>

                   <div class="subcard stack-xs">
                     <span class="kpi-label">What I did &amp; learned (My Journal)</span>
                     <div class="journal-reader-body">${journalText ? escapeHtml(journalText) : '<span class="muted-text">No journal notes written for this day.</span>'}</div>
                   </div>

                   ${entry.supervisor_remarks ? `<p class="text-sm muted-text"><strong>Supervisor Remarks:</strong> ${escapeHtml(entry.supervisor_remarks)}</p>` : ''}
                   ${entry.photo_data_url ? `<img src="${safeImageSrc(entry.photo_data_url)}" alt="Proof for ${escapeHtml(entry.entry_date)}" class="proof-thumb-sm" referrerpolicy="no-referrer" />` : ''}

                   <div class="row-actions">
                     <button type="button" class="btn btn-primary" data-edit-from-cal="${escapeHtml(entry.id)}">Edit Journal</button>
                     <button type="button" class="btn btn-ghost danger-text" data-delete-entry="${escapeHtml(entry.id)}">Delete</button>
                   </div>
                 </div>`
              : `<div class="stack-sm">
                   <p class="muted-text text-sm">${hol ? `Configured holiday: ${escapeHtml(hol.label || 'Non-working day')}` : 'No journal entry recorded for this day.'}</p>
                   <button type="button" class="btn btn-primary btn-full" data-log-from-cal="${escapeHtml(dt)}">Write Journal for This Day</button>
                 </div>`
          }
        </div>
      </div>
    `;
  } else if (state.viewingEntry) {
    const v = state.viewingEntry;
    const e = v.entry;
    const journalText = getEntryJournalText(e);
    html += `
      <div class="modal-backdrop" data-close-overlay="view">
        <div class="bottom-sheet" role="dialog" aria-modal="true" aria-label="View journal entry">
          <div class="sheet-handle" aria-hidden="true"></div>
          <div class="row-between">
            <div>
              <p class="kicker">${escapeHtml(v.authorName)}${v.authorUsername ? ` (@${escapeHtml(v.authorUsername)})` : ''}</p>
              <h3>${formatDatePretty(e.entry_date)}</h3>
            </div>
            <button type="button" class="btn btn-ghost btn-sm" data-close-overlay="view">Close</button>
          </div>
          <div class="cal-time-grid">
            <div class="cal-time-tile">
              <span class="kpi-label">Attendance</span>
              <strong>${escapeHtml(e.attendance_type)} (${e.hours_worked}h)</strong>
            </div>
            <div class="cal-time-tile">
              <span class="kpi-label">Time In</span>
              <strong class="tabular">${formatTimeDisplay(e.time_in)}</strong>
            </div>
            <div class="cal-time-tile">
              <span class="kpi-label">Time Out</span>
              <strong class="tabular">${formatTimeDisplay(e.time_out)}</strong>
            </div>
          </div>
          <div class="muted-text text-xs">
            Created: ${escapeHtml(formatCreatedDateTime(e.created_at))}
            ${e.updated_at && e.updated_at !== e.created_at ? ` · Updated: ${escapeHtml(formatCreatedDateTime(e.updated_at))}` : ''}
          </div>
          <div class="subcard stack-xs">
            <span class="kpi-label">Journal Entry</span>
            <div class="journal-reader-body">${journalText ? escapeHtml(journalText) : '<span class="muted-text">No written notes.</span>'}</div>
          </div>
          ${e.supervisor_remarks ? `<p class="text-sm muted-text"><strong>Supervisor Remarks:</strong> ${escapeHtml(e.supervisor_remarks)}</p>` : ''}
          ${e.photo_data_url ? `<img src="${safeImageSrc(e.photo_data_url)}" alt="Proof" class="proof-thumb-sm" referrerpolicy="no-referrer" />` : ''}
          ${
            v.isOwn
              ? `<div class="row-actions">
                   <button type="button" class="btn btn-primary" data-edit-entry="${escapeHtml(e.id)}">Edit Journal</button>
                   <button type="button" class="btn btn-ghost danger-text" data-delete-entry="${escapeHtml(e.id)}">Delete</button>
                 </div>`
              : ''
          }
        </div>
      </div>
    `;
  } else if (state.showIosGuide) {
    html += `
      <div class="modal-backdrop" data-close-overlay="ios">
        <div class="modal-card" role="dialog" aria-modal="true">
          <h3>Install on iPhone / iPad</h3>
          <p class="muted-text text-sm">1. Tap the <strong>Share</strong> icon in Safari's toolbar.<br/>2. Scroll down and tap <strong>Add to Home Screen</strong>.</p>
          <button type="button" class="btn btn-primary btn-full" data-close-overlay="ios">Got it</button>
        </div>
      </div>
    `;
  } else if (state.confirmDialog) {
    const c = state.confirmDialog;
    html += `
      <div class="modal-backdrop" data-close-overlay="confirm">
        <div class="modal-card" role="dialog" aria-modal="true">
          <h3>${escapeHtml(c.title)}</h3>
          <p class="muted-text text-sm">${escapeHtml(c.message)}</p>
          <div class="row-actions">
            <button type="button" class="btn btn-ghost" data-close-overlay="confirm">Cancel</button>
            <button type="button" class="btn btn-danger" id="confirm-accept-btn">${escapeHtml(c.confirmLabel || 'Confirm')}</button>
          </div>
        </div>
      </div>
    `;
  } else if (state.showCloudModal) {
    const cfg = getSupabaseConfig();
    html += `
      <div class="modal-backdrop" data-close-overlay="cloud">
        <div class="modal-card" role="dialog" aria-modal="true">
          <h3>Configure Cloud Sync</h3>
          <p class="muted-text text-sm">Paste your Supabase Project URL and Anon Key. Leave blank to stay offline-only.</p>
          <form id="auth-cloud-form" class="stack-sm">
            <input name="url" type="url" value="${escapeHtml(cfg.url)}" placeholder="https://your-project.supabase.co" />
            <input name="anonKey" type="text" value="${escapeHtml(cfg.anonKey)}" placeholder="Supabase Anon Key" />
            <div class="row-actions">
              <button type="button" class="btn btn-ghost" data-close-overlay="cloud">Close</button>
              <button type="submit" class="btn btn-primary">Save</button>
            </div>
          </form>
        </div>
      </div>
    `;
  } else if (state.activeAlarmAlert) {
    const a = state.activeAlarmAlert;
    html += `
      <div class="modal-backdrop">
        <div class="modal-card alarm-ringing-card" role="alertdialog" aria-modal="true" aria-label="Alarm ringing">
          <div class="row-gap">
            <div class="auth-logo" aria-hidden="true">⏰</div>
            <div>
              <p class="kicker">Scheduled OJT Alarm</p>
              <h3>${escapeHtml(a.title)}</h3>
            </div>
          </div>
          <p class="text-base">${escapeHtml(a.body)}</p>
          <div class="row-actions">
            <button type="button" class="btn btn-primary" id="dismiss-alarm-btn">Dismiss Alarm</button>
            <button type="button" class="btn btn-secondary" id="snooze-alarm-btn">Snooze 5 min</button>
          </div>
        </div>
      </div>
    `;
  }

  host.innerHTML = html;
}

/* ============================================================================
 * MASTER SHELL RENDER
 * ============================================================================ */

function renderSyncStatusPill(sync) {
  let label = 'Local';
  let cls = 'sync-local';
  if (sync.mode === 'offline') {
    label = 'Offline';
    cls = 'sync-offline';
  } else if (sync.mode === 'syncing') {
    label = 'Syncing...';
    cls = 'sync-syncing';
  } else if (sync.mode === 'synced') {
    label = 'Synced';
    cls = 'sync-synced';
  } else if (sync.mode === 'error') {
    label = 'Retry queued';
    cls = 'sync-offline';
  }
  const showPending = sync.pendingCount > 0 && isCloudConfigured() && state.user?.mode === 'supabase';
  const pending = showPending ? ` · ${sync.pendingCount} pending` : '';
  return `
    <button type="button" class="sync-pill ${cls}" id="top-sync-btn" title="Sync status">
      <span>${label}${pending}</span>
    </button>
  `;
}

function render() {
  if (!rootEl) return;
  document.documentElement.classList.toggle('dark', state.theme === 'dark');

  if (!state.user) {
    rootEl.innerHTML = renderAuthScreen();
    renderOverlays();
    return;
  }

  if (state.pinLocked) {
    rootEl.innerHTML = renderPinLockScreen();
    renderOverlays();
    return;
  }

  if (!state.settings?.setup_completed) {
    rootEl.innerHTML = renderSetupWizard();
    renderOverlays();
    return;
  }

  const sync = getSyncState();
  const tabs = [
    { id: 'dashboard', label: 'Dashboard', icon: '◐' },
    { id: 'log', label: 'Log', icon: '✎' },
    { id: 'calendar', label: 'Calendar', icon: '▦' },
    { id: 'settings', label: 'Profile', icon: '⚙' }
  ];

  let mainContent = '';
  if (state.activeTab === 'dashboard') mainContent = renderDashboard();
  else if (state.activeTab === 'log') mainContent = renderLogTab();
  else if (state.activeTab === 'calendar') mainContent = renderCalendarTab();
  else mainContent = renderSettingsTab();

  rootEl.innerHTML = `
    <header class="topbar">
      <div class="topbar-inner">
        <a href="#dashboard" class="brand-title" data-nav-tab="dashboard">OJT Journal</a>

        <nav class="desktop-nav" aria-label="Primary navigation">
          ${tabs
            .map(
              (t) => `<button type="button" class="nav-link ${state.activeTab === t.id ? 'active' : ''}" data-nav-tab="${t.id}">${t.label}</button>`
            )
            .join('')}
        </nav>

        <div class="topbar-actions">
          ${renderSyncStatusPill(sync)}
          ${renderPwaInstallButton(false)}
          <button type="button" class="icon-btn" id="theme-toggle-btn" aria-label="Toggle dark mode" title="Toggle theme">
            ${state.theme === 'dark' ? '☀' : '☾'}
          </button>
        </div>
      </div>
    </header>

    <main class="app-main">
      ${mainContent}
    </main>

    <nav class="bottom-nav" aria-label="Mobile navigation">
      ${tabs
        .map(
          (t) => `
        <button type="button" class="bottom-tab ${state.activeTab === t.id ? 'active' : ''}" data-nav-tab="${t.id}">
          <span class="tab-icon" aria-hidden="true">${t.icon}</span>
          <span class="tab-label">${t.label}</span>
        </button>
      `
        )
        .join('')}
    </nav>
  `;

  renderOverlays();
}

/* ============================================================================
 * 11. EVENT DELEGATION, LIVE CLOCK, REMINDERS & SERVICE WORKER
 * ============================================================================ */

function startLiveClockIntervalIfNeeded() {
  clearInterval(state.timerInterval);
  if (!state.timer) return;
  state.timerInterval = setInterval(() => {
    const el = document.getElementById('live-clock-readout');
    if (el && state.timer) {
      el.textContent = formatDurationHMS(Date.now() - state.timer.startedAtMs);
    }
  }, 1000);
}

function startAlarmCountdownTicker() {
  clearInterval(state.alarmTickerInterval);
  state.alarmTickerInterval = setInterval(() => {
    const el = document.getElementById('next-alarm-countdown');
    if (!el || !state.alarms) return;
    const nextAlarm = getNextAlarmInfo(state.alarms, state.settings, state.entries);
    if (nextAlarm) {
      el.innerHTML = `Next: <strong>${escapeHtml(nextAlarm.title)}</strong> at ${escapeHtml(nextAlarm.timeLabel)} · in ${formatCountdownHMS(nextAlarm.remainingMs)}`;
    } else {
      const anyAlarmOn = Boolean(state.alarms?.break_enabled || state.alarms?.lunch_enabled || state.alarms?.afternoon_enabled);
      const pausedByWorkday = Boolean(anyAlarmOn && state.alarms?.working_days_only && !isTodayWorkingSchedule(state.settings, todayISO()));
      el.textContent = pausedByWorkday
        ? 'Paused today because "Only alarm on working days" is enabled.'
        : anyAlarmOn
        ? 'All scheduled alarms for today have completed.'
        : 'No Break or Lunch alarms turned on yet.';
    }
  }, 1000);
}

function startReminderWatcher() {
  if (!state.user) return;
  startAlarmScheduler({
    getUserId: () => state.user?.id,
    getAlarms: () => state.alarms,
    getSettings: () => state.settings,
    getEntries: () => state.entries,
    onTrigger: (item) => {
      state.activeAlarmAlert = item;
      render();
    },
    onArmedChange: () => {
      const btn = document.getElementById('arm-alarm-btn');
      if (btn) {
        const armed = isBackgroundKeepAliveActive();
        btn.textContent = armed ? 'Background Armed ✓' : 'Arm Background Alarm';
        btn.className = `btn ${armed ? 'btn-secondary' : 'btn-primary'} btn-sm`;
      }
    }
  });
}

async function handleSaveEntry(formEl) {
  const fd = new FormData(formEl);
  const entryDate = String(fd.get('entry_date') || '');
  const attendanceType = String(fd.get('attendance_type') || 'Present');
  const timeIn = String(fd.get('time_in') || '');
  const timeOut = String(fd.get('time_out') || '');
  const breakMin = Math.max(0, Number(fd.get('break_minutes') || 0));
  const scheduledDaily = getScheduledDailyHours(state.settings);

  const calc = computeHoursBreakdown(timeIn, timeOut, breakMin, scheduledDaily, attendanceType);
  if (!calc.valid) {
    showToast(calc.error, 'error');
    return;
  }

  // Prevent duplicate entries for the same date when creating
  const duplicate = state.entries.find((e) => e.entry_date === entryDate && e.id !== state.editingEntryId);
  if (duplicate) {
    showToast(`An entry for ${entryDate} already exists. Edit it instead.`, 'error');
    return;
  }

  const existing = state.editingEntryId ? state.entries.find((e) => e.id === state.editingEntryId) : null;
  const now = new Date().toISOString();
  const record = {
    id: existing?.id || uid(),
    user_id: state.user.id,
    entry_date: entryDate,
    time_in: timeIn,
    time_out: timeOut,
    break_minutes: breakMin,
    hours_worked: calc.hours,
    overtime_hours: calc.overtime,
    undertime_hours: calc.undertime,
    attendance_type: attendanceType,
    tasks: [],
    skills: [],
    tools: [],
    problems: '',
    solutions: '',
    learnings: String(fd.get('learnings') || '').trim(),
    plans_tomorrow: '',
    mood: String(fd.get('mood') || '😊'),
    energy: Number(fd.get('energy') || 3),
    photo_data_url: state.draftPhotoDataUrl || '',
    photo_path: state.draftPhotoRemoved ? null : (existing?.photo_path || null),
    photo_synced: state.draftPhotoDataUrl ? false : (!state.draftPhotoRemoved && Boolean(existing?.photo_path)),
    supervisor_remarks: String(fd.get('supervisor_remarks') || '').trim(),
    is_shared: false,
    deleted_at: null,
    updated_at: now,
    created_at: existing?.created_at || now
  };

  await dbPut('entries', record);
  state.entries = [...state.entries.filter((e) => e.id !== record.id), record];
  state.presetEntryDate = null;
  state.presetTimeIn = null;
  state.presetTimeOut = null;
  state.presetBreak = null;
  startNewOrEditEntry(null);

  await enqueueSync('journal_entries', 'upsert', record.id, record);
  await syncProfileSummaryMetrics(true);
  showToast(existing ? 'Journal updated!' : 'Journal saved!', 'success');
  render();
}

function loadImageDimensions(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth || 4, height: img.naturalHeight || 3 });
    img.onerror = () => resolve({ width: 4, height: 3 });
    img.src = src;
  });
}

function imageFormatFromDataUrl(dataUrl) {
  if (/^data:image\/png/i.test(dataUrl)) return 'PNG';
  if (/^data:image\/webp/i.test(dataUrl)) return 'WEBP';
  return 'JPEG';
}

async function downloadDatesPicturesPdf() {
  const allChrono = state.entries
    .slice()
    .sort((a, b) => (a.entry_date > b.entry_date ? 1 : -1));
  const items = state.photoDocOnlyWithImages
    ? allChrono.filter((e) => Boolean(safeImageSrc(e.photo_data_url)))
    : allChrono;

  if (items.length === 0) {
    showToast(
      state.photoDocOnlyWithImages
        ? 'No OJT dates have attached pictures yet.'
        : 'No OJT dates logged yet.',
      'error'
    );
    return;
  }

  try {
    showToast('Generating PDF...', 'info');
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const pageW = doc.internal.pageSize.getWidth();
    const pageH = doc.internal.pageSize.getHeight();
    const margin = 12;
    const cols = 2;
    const rowsPerPage = 3;
    const colGap = 8;
    const rowGap = 8;
    const headerH = 16;
    const cellW = (pageW - margin * 2 - colGap) / cols;
    const cellH = (pageH - margin * 2 - headerH - rowGap * (rowsPerPage - 1)) / rowsPerPage;
    const perPage = cols * rowsPerPage;
    const totalPages = Math.ceil(items.length / perPage);

    const drawPageHeader = (pageNum) => {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(13);
      doc.setTextColor(15, 23, 42);
      doc.text('OJT Dates & Pictures Documentation', margin, margin + 5);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(100, 116, 139);
      doc.text(`Page ${pageNum} of ${totalPages}`, pageW - margin, margin + 5, { align: 'right' });

      doc.setDrawColor(226, 232, 240);
      doc.line(margin, margin + 9, pageW - margin, margin + 9);
    };

    for (let i = 0; i < items.length; i++) {
      const slot = i % perPage;
      if (slot === 0) {
        if (i > 0) doc.addPage();
        drawPageHeader(Math.floor(i / perPage) + 1);
      }

      const col = slot % cols;
      const row = Math.floor(slot / cols);
      const x = margin + col * (cellW + colGap);
      const y = margin + headerH + row * (cellH + rowGap);

      doc.setDrawColor(203, 213, 225);
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(x, y, cellW, cellH, 2.5, 2.5, 'FD');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10.5);
      doc.setTextColor(15, 23, 42);
      doc.text(formatDatePretty(items[i].entry_date), x + 4, y + 7);

      const boxX = x + 4;
      const boxY = y + 10.5;
      const boxW = cellW - 8;
      const boxH = cellH - 14.5;

      const src = safeImageSrc(items[i].photo_data_url);
      if (src) {
        const dims = await loadImageDimensions(src);
        const ratio = Math.min(boxW / dims.width, boxH / dims.height);
        const drawW = dims.width * ratio;
        const drawH = dims.height * ratio;
        const imgX = boxX + (boxW - drawW) / 2;
        const imgY = boxY + (boxH - drawH) / 2;
        doc.addImage(src, imageFormatFromDataUrl(src), imgX, imgY, drawW, drawH);
      } else {
        doc.setDrawColor(226, 232, 240);
        doc.setFillColor(248, 250, 252);
        doc.roundedRect(boxX, boxY, boxW, boxH, 1.5, 1.5, 'FD');
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
        doc.setTextColor(148, 163, 184);
        doc.text('No picture attached', boxX + boxW / 2, boxY + boxH / 2, { align: 'center', baseline: 'middle' });
      }
    }

    const pdfFilename = `ojt-dates-pictures-${todayISO()}.pdf`;
    if (isNativeAndroidApp()) {
      downloadBlob(doc.output('blob'), pdfFilename);
    } else {
      doc.save(pdfFilename);
    }
    showToast('PDF downloaded!', 'success');
  } catch (err) {
    showToast(err?.message || 'Could not generate PDF.', 'error');
  }
}

function attachGlobalListeners() {
  document.addEventListener('click', async (e) => {
    const target = e.target;
    if (!(target instanceof Element)) return;

    // Close overlay backdrop or close button
    const closeBtn = target.closest('[data-close-overlay]');
    if (closeBtn && (target === closeBtn || closeBtn.tagName === 'BUTTON')) {
      const kind = closeBtn.getAttribute('data-close-overlay');
      if (kind === 'cal') state.selectedCalendarDate = null;
      if (kind === 'view') state.viewingEntry = null;
      if (kind === 'ios') state.showIosGuide = false;
      if (kind === 'confirm') state.confirmDialog = null;
      if (kind === 'cloud') state.showCloudModal = false;
      renderOverlays();
      return;
    }

    if (target.id === 'confirm-accept-btn' && state.confirmDialog?.onConfirm) {
      const fn = state.confirmDialog.onConfirm;
      closeConfirm();
      await fn();
      return;
    }

    // Auth toggles
    const authModeBtn = target.closest('[data-auth-mode]');
    if (authModeBtn) {
      state.authMode = authModeBtn.getAttribute('data-auth-mode');
      if (state.authMode === 'reset') {
        const localUsers = await dbGetAll('local_users');
        state.localAccountsHint = localUsers.map((u) => u.username).filter(Boolean);
      }
      render();
      return;
    }

    if (target.id === 'toggle-theme-auth' || target.closest('#theme-toggle-btn')) {
      state.theme = state.theme === 'dark' ? 'light' : 'dark';
      await kvSet('theme', state.theme);
      render();
      return;
    }

    if (target.id === 'open-cloud-config-auth') {
      state.showCloudModal = true;
      renderOverlays();
      return;
    }

    if (target.id === 'pin-forgot-btn') {
      openConfirm(
        'Clear Device PIN & Sign Out?',
        'To protect your journal, resetting a forgotten PIN clears the device lock and signs you out so you can log back in with your password.',
        'Clear PIN & Sign Out',
        async () => {
          if (state.user && state.settings) {
            const nextSettings = { ...state.settings, pin_hash: null, updated_at: new Date().toISOString() };
            await kvSet(`settings:${state.user.id}`, nextSettings);
          }
          await handleSignOut();
        }
      );
      return;
    }

    if (target.id === 'pin-signout-btn' || target.id === 'signout-btn') {
      await handleSignOut();
      return;
    }

    // Navigation tabs
    const navBtn = target.closest('[data-nav-tab]');
    if (navBtn) {
      e.preventDefault();
      state.activeTab = navBtn.getAttribute('data-nav-tab');
      render();
      return;
    }

    const subBtn = target.closest('[data-settings-sub]');
    if (subBtn) {
      state.settingsSubTab = subBtn.getAttribute('data-settings-sub');
      render();
      return;
    }

    if (target.closest('[data-open-reports]')) {
      state.activeTab = 'settings';
      state.settingsSubTab = 'reports';
      render();
      return;
    }

    if (target.closest('[data-open-alarms]')) {
      state.activeTab = 'settings';
      state.settingsSubTab = 'schedule';
      render();
      return;
    }

    if (target.id === 'dismiss-alarm-btn') {
      stopAlarmChime();
      state.activeAlarmAlert = null;
      renderOverlays();
      return;
    }

    if (target.id === 'snooze-alarm-btn' && state.activeAlarmAlert) {
      const current = state.activeAlarmAlert;
      state.activeAlarmAlert = null;
      scheduleSnoozeAlarm(current, 5, state.alarms, (item) => {
        state.activeAlarmAlert = item;
        render();
      });
      showToast('Alarm snoozed for 5 minutes.', 'info');
      render();
      return;
    }

    if (target.id === 'enable-alarms-today-btn') {
      unlockAlarmAudio();
      state.alarms = {
        ...state.alarms,
        working_days_only: false,
        updated_at: new Date().toISOString()
      };
      await kvSet(`alarms:${state.user.id}`, state.alarms);
      await resetFiredAlarmsForUser(state.user.id);
      if (state.alarms.keep_alive !== false) {
        await startBackgroundKeepAlive();
      }
      startReminderWatcher();
      startAlarmCountdownTicker();
      showToast('Alarms enabled for today and armed!', 'success');
      render();
      return;
    }

    if (target.id === 'arm-alarm-btn') {
      if (isBackgroundKeepAliveActive()) {
        stopBackgroundKeepAlive();
        showToast('Background keep-alive paused.', 'info');
      } else {
        const ok = await startBackgroundKeepAlive();
        if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
          await Notification.requestPermission();
        }
        startReminderWatcher();
        showToast(
          ok
            ? 'Built-in alarm armed! Keep this tab open or installed to ring in background.'
            : 'Alarm sound unlocked.',
          'success'
        );
      }
      render();
      return;
    }

    if (target.closest('[data-jump-log-today]')) {
      startNewOrEditEntry(null, todayISO());
      state.activeTab = 'log';
      render();
      return;
    }

    // Setup preset hours
    const presetBtn = target.closest('[data-preset-hours]');
    if (presetBtn) {
      const val = presetBtn.getAttribute('data-preset-hours');
      const inp = document.getElementById('setup-req-hours');
      if (inp) inp.value = val;
      document.querySelectorAll('[data-preset-hours]').forEach((b) => b.classList.toggle('active', b === presetBtn));
      return;
    }

    // Add/Remove holiday
    if (target.id === 'setup-add-holiday-btn' || target.id === 'sched-add-holiday-btn') {
      const prefix = target.id.startsWith('setup') ? 'setup' : 'sched';
      const dt = document.getElementById(`${prefix}-holiday-date`)?.value;
      const lbl = document.getElementById(`${prefix}-holiday-label`)?.value.trim() || 'Holiday';
      if (!dt) {
        showToast('Pick a holiday date first.', 'error');
        return;
      }
      const next = [...(state.settings.holidays || []).filter((h) => h.date !== dt), { date: dt, label: lbl }];
      state.settings = { ...state.settings, holidays: next, updated_at: new Date().toISOString() };
      await kvSet(`settings:${state.user.id}`, state.settings);
      await enqueueSync('ojt_settings', 'upsert', state.user.id, state.settings);
      render();
      return;
    }

    const remHol = target.closest('[data-remove-holiday]');
    if (remHol) {
      const idx = Number(remHol.getAttribute('data-remove-holiday'));
      const next = (state.settings.holidays || []).filter((_, i) => i !== idx);
      state.settings = { ...state.settings, holidays: next, updated_at: new Date().toISOString() };
      await kvSet(`settings:${state.user.id}`, state.settings);
      await enqueueSync('ojt_settings', 'upsert', state.user.id, state.settings);
      render();
      return;
    }

    // Clock In / Clock Out
    if (target.id === 'clock-in-btn') {
      state.timer = {
        startedAtMs: Date.now(),
        date: todayISO(),
        timeIn: currentTimeHHMM(),
        breakMinutes: state.settings?.lunch_minutes ?? 60
      };
      await kvSet(`timer:${state.user.id}`, state.timer);
      startLiveClockIntervalIfNeeded();
      showToast('Clocked in! Timer is running.', 'success');
      render();
      return;
    }

    if (target.id === 'clock-cancel-btn') {
      state.timer = null;
      clearInterval(state.timerInterval);
      await kvDelete(`timer:${state.user.id}`);
      render();
      return;
    }

    if (target.id === 'clock-out-btn' && state.timer) {
      const t = state.timer;
      state.timer = null;
      clearInterval(state.timerInterval);
      await kvDelete(`timer:${state.user.id}`);
      startNewOrEditEntry(null, t.date);
      state.presetTimeIn = t.timeIn;
      state.presetTimeOut = currentTimeHHMM();
      state.presetBreak = t.breakMinutes;
      state.activeTab = 'log';
      showToast('Shift captured! Write your journal and save.', 'success');
      render();
      return;
    }

    if (target.id === 'whatif-reset-btn') {
      state.whatIf = { extraHours: 0, missedDays: 0 };
      render();
      return;
    }

    if (target.id === 'remove-draft-photo') {
      captureEntryFormDraft();
      state.draftPhotoDataUrl = '';
      state.draftPhotoRemoved = true;
      render();
      return;
    }

    if (target.id === 'cancel-edit-entry-btn') {
      startNewOrEditEntry(null);
      render();
      return;
    }

    // View Own Entry
    const viewOwnBtn = target.closest('[data-view-own-entry]');
    if (viewOwnBtn) {
      const id = viewOwnBtn.getAttribute('data-view-own-entry');
      const entry = state.entries.find((x) => x.id === id);
      if (entry) {
        state.viewingEntry = {
          entry,
          authorName: state.profile?.display_name || 'My Journal',
          authorUsername: state.profile?.username || '',
          isOwn: true
        };
        renderOverlays();
      }
      return;
    }

    // Edit / Delete Entry
    const editBtn = target.closest('[data-edit-entry]');
    if (editBtn) {
      const entry = state.entries.find((x) => x.id === editBtn.getAttribute('data-edit-entry'));
      if (entry) {
        state.viewingEntry = null;
        startNewOrEditEntry(entry);
        state.activeTab = 'log';
        window.scrollTo({ top: 0, behavior: 'smooth' });
        render();
      }
      return;
    }

    const delBtn = target.closest('[data-delete-entry]');
    if (delBtn) {
      const id = delBtn.getAttribute('data-delete-entry');
      const entry = state.entries.find((x) => x.id === id);
      if (!entry) return;
      openConfirm('Delete Journal?', `Remove your journal for ${formatDatePretty(entry.entry_date)}?`, 'Delete', async () => {
        const tomb = { ...entry, deleted_at: new Date().toISOString(), updated_at: new Date().toISOString() };
        await dbPut('entries', tomb);
        state.entries = state.entries.filter((x) => x.id !== id);
        if (state.viewingEntry?.entry?.id === id) state.viewingEntry = null;
        state.selectedCalendarDate = null;
        await enqueueSync('journal_entries', 'upsert', id, tomb);
        await syncProfileSummaryMetrics(true);
        showToast('Journal deleted.', 'info');
        render();
      });
      return;
    }

    // Calendar navigation & day sheet
    if (target.id === 'cal-prev-btn' || target.id === 'cal-next-btn') {
      const [y, m] = state.calendarMonth.split('-').map(Number);
      const dt = new Date(Date.UTC(y, m - 1 + (target.id === 'cal-next-btn' ? 1 : -1), 1));
      state.calendarMonth = dt.toISOString().slice(0, 7);
      render();
      return;
    }
    if (target.id === 'cal-today-btn') {
      state.calendarMonth = todayISO().slice(0, 7);
      render();
      return;
    }
    const calCell = target.closest('[data-cal-date]');
    if (calCell) {
      state.selectedCalendarDate = calCell.getAttribute('data-cal-date');
      renderOverlays();
      return;
    }
    const editFromCal = target.closest('[data-edit-from-cal]');
    if (editFromCal) {
      const entry = state.entries.find((x) => x.id === editFromCal.getAttribute('data-edit-from-cal'));
      state.selectedCalendarDate = null;
      if (entry) {
        startNewOrEditEntry(entry);
        state.activeTab = 'log';
        render();
      }
      return;
    }
    const logFromCal = target.closest('[data-log-from-cal]');
    if (logFromCal) {
      const dt = logFromCal.getAttribute('data-log-from-cal');
      state.selectedCalendarDate = null;
      startNewOrEditEntry(null, dt);
      state.activeTab = 'log';
      render();
      return;
    }

    // Profile emoji pick
    const emojiBtn = target.closest('[data-pick-emoji]');
    if (emojiBtn) {
      state.profile = {
        ...state.profile,
        avatar_type: 'emoji',
        avatar_value: emojiBtn.getAttribute('data-pick-emoji'),
        updated_at: new Date().toISOString()
      };
      await kvSet(`profile:${state.user.id}`, state.profile);
      await enqueueSync('profiles', 'upsert', state.profile.id, state.profile);
      render();
      return;
    }

    if (target.id === 'remove-pin-btn') {
      state.settings = { ...state.settings, pin_hash: null, updated_at: new Date().toISOString() };
      await kvSet(`settings:${state.user.id}`, state.settings);
      showToast('PIN lock removed.', 'info');
      render();
      return;
    }
    if (target.id === 'lock-now-btn' && state.settings?.pin_hash) {
      state.pinLocked = true;
      render();
      return;
    }

    // Extras: To-Do & Contacts delete
    const delTodo = target.closest('[data-delete-todo]');
    if (delTodo) {
      const id = delTodo.getAttribute('data-delete-todo');
      const item = state.todos.find((t) => t.id === id);
      if (item) {
        const tomb = { ...item, deleted_at: new Date().toISOString(), updated_at: new Date().toISOString() };
        await dbPut('todos', tomb);
        state.todos = state.todos.filter((t) => t.id !== id);
        await enqueueSync('todos', 'upsert', id, tomb);
        render();
      }
      return;
    }
    const delContact = target.closest('[data-delete-contact]');
    if (delContact) {
      const id = delContact.getAttribute('data-delete-contact');
      const item = state.contacts.find((c) => c.id === id);
      if (item) {
        const tomb = { ...item, deleted_at: new Date().toISOString(), updated_at: new Date().toISOString() };
        await dbPut('contacts', tomb);
        state.contacts = state.contacts.filter((c) => c.id !== id);
        await enqueueSync('contacts', 'upsert', id, tomb);
        render();
      }
      return;
    }

    // Reports & Export
    if (target.id === 'copy-weekly-summary-btn') {
      const wk = generateWeeklySummaryData();
      const lines = wk.journals.map((j) => `- ${j.date} (${j.hours}h): ${j.text}`);
      const text = `OJT Weekly Summary (Week of ${wk.selected})\nHours: ${wk.hours} hrs (${wk.count} entries)\nJournals:\n${lines.join('\n')}`;
      try {
        await navigator.clipboard.writeText(text);
        showToast('Weekly summary copied to clipboard!', 'success');
      } catch {
        showToast('Clipboard access blocked by browser.', 'error');
      }
      return;
    }
    if (target.id === 'download-photos-pdf-btn') {
      await downloadDatesPicturesPdf();
      return;
    }
    if (target.id === 'print-photos-pdf-btn') {
      document.body.classList.add('print-photos-only');
      const cleanupPrint = () => document.body.classList.remove('print-photos-only');
      window.addEventListener('afterprint', cleanupPrint, { once: true });
      window.print();
      setTimeout(cleanupPrint, 1000);
      return;
    }
    if (target.id === 'print-report-btn') {
      document.body.classList.remove('print-photos-only');
      window.print();
      return;
    }
    if (target.id === 'export-csv-btn') {
      const headers = ['Date', 'Created At', 'Attendance', 'Time In', 'Time Out', 'Break (min)', 'Hours', 'Overtime', 'Undertime', 'Journal', 'Supervisor Remarks'];
      const rows = state.entries
        .slice()
        .sort((a, b) => (a.entry_date > b.entry_date ? 1 : -1))
        .map((e) =>
          [
            e.entry_date,
            formatCreatedDateTime(e.created_at),
            e.attendance_type,
            e.time_in,
            e.time_out,
            e.break_minutes,
            e.hours_worked,
            e.overtime_hours,
            e.undertime_hours,
            getEntryJournalText(e),
            e.supervisor_remarks
          ]
            .map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`)
            .join(',')
        );
      downloadBlob(new Blob([[headers.join(','), ...rows].join('\n')], { type: 'text/csv;charset=utf-8' }), `ojt-hours-${todayISO()}.csv`);
      showToast('CSV exported!', 'success');
      return;
    }
    if (target.id === 'export-json-btn') {
      const data = await exportLocalBackup(state.user.id);
      downloadBlob(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), `ojt-backup-${todayISO()}.json`);
      showToast('JSON backup downloaded!', 'success');
      return;
    }

    if (target.id === 'enable-browser-notif-btn') {
      unlockAlarmAudio();
      if (typeof Notification === 'undefined') {
        showToast('Notifications are not supported in this browser.', 'error');
        return;
      }
      const perm = await Notification.requestPermission();
      if (perm === 'granted') {
        await syncAlarmsWithServiceWorker(state.alarms, state.settings);
      }
      showToast(perm === 'granted' ? 'Alarm notifications allowed!' : 'Notification permission declined or blocked.', perm === 'granted' ? 'success' : 'info');
      render();
      return;
    }

    if (target.id === 'test-alarm-btn') {
      const toneSelect = document.getElementById('alarm-tone');
      const tone = (toneSelect instanceof HTMLSelectElement ? toneSelect.value : null) || state.alarms?.sound_tone || 'loud_ring';
      if (isNativeAndroidApp()) {
        /** @type {any} */ (window).OjtAndroid.testAlarm(tone);
        state.activeAlarmAlert = {
          kind: 'test',
          title: 'Test Alarm Ringing',
          body: 'Your loud native Android alarm is ringing! Tap Dismiss Alarm to stop it.'
        };
        renderOverlays();
        return;
      }
      unlockAlarmAudio();
      if (state.alarms?.keep_alive !== false) {
        await startBackgroundKeepAlive();
      }
      if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
        await Notification.requestPermission();
      }
      playAlarmChime(12000, tone);
      try {
        navigator.vibrate?.([500, 150, 500, 150, 500]);
      } catch {
        // ignore
      }
      await showOsAlarmNotification('Test Break & Lunch Alarm', 'Your loud built-in OJT alarm is ringing!', 'ojt-alarm-test');
      state.activeAlarmAlert = {
        kind: 'test',
        title: 'Test Alarm Ringing',
        body: 'Your loud built-in alarm is ringing! Tap Dismiss Alarm to stop it.'
      };
      renderOverlays();
      return;
    }

    if (target.id === 'clear-sync-queue-btn') {
      await clearSyncQueue();
      showToast('Pending sync queue cleared.', 'info');
      render();
      return;
    }

    if (target.id === 'sync-now-btn' || target.closest('#top-sync-btn')) {
      if (!isCloudConfigured()) {
        if (state.user) {
          state.activeTab = 'settings';
          state.settingsSubTab = 'cloud';
          render();
        }
        showToast('Add your Supabase URL & Anon Key in Cloud Sync settings.', 'info');
        return;
      }
      const res = await flushSyncQueue(true);
      if (state.user?.mode === 'supabase') {
        await pullRemoteState(state.user.id);
        const allEntries = await dbGetAll('entries');
        state.entries = allEntries.filter((e) => e.user_id === state.user.id && !e.deleted_at);
        state.entries = await hydrateMissingEntryPhotos(state.entries);
      }
      const remaining = await refreshQueueMetrics();
      if (res.failed > 0 || remaining > 0) {
        showToast(res.lastError ? `Sync failed: ${res.lastError}` : `${remaining} item(s) still pending in queue.`, 'error');
      } else {
        showToast(res.synced > 0 ? `Synced ${res.synced} change(s)!` : 'Everything is synced!', 'success');
      }
      render();
      return;
    }

    // PWA Install Prompt
    if (target.id === 'pwa-install-btn' && state.deferredInstallPrompt) {
      await state.deferredInstallPrompt.prompt();
      const choice = await state.deferredInstallPrompt.userChoice;
      if (choice?.outcome === 'accepted') {
        state.deferredInstallPrompt = null;
        state.isStandalone = true;
      }
      render();
      return;
    }
    if (target.id === 'pwa-ios-btn') {
      state.showIosGuide = true;
      renderOverlays();
    }
  });

  // Form submissions
  document.addEventListener('submit', async (e) => {
    const form = e.target;
    if (!(form instanceof HTMLFormElement)) return;
    e.preventDefault();

    if (form.id === 'auth-form') {
      if (state.authMode === 'signup') await handleSignUp(form);
      else await handleLogin(form);
      return;
    }

    if (form.id === 'cloud-reset-form') {
      await handleCloudPasswordReset(form);
      return;
    }

    if (form.id === 'local-reset-form') {
      await handleLocalPasswordReset(form);
      return;
    }

    if (form.id === 'recovery-password-form') {
      await handleRecoveryNewPassword(form);
      return;
    }

    if (form.id === 'pin-unlock-form') {
      const fd = new FormData(form);
      const pin = String(fd.get('pin') || '');
      const hashed = await hashSecret(pin, state.user.id);
      if (hashed === state.settings.pin_hash) {
        state.pinLocked = false;
        render();
      } else {
        showToast('Incorrect PIN code.', 'error');
      }
      return;
    }

    if (form.id === 'alarms-settings-form') {
      unlockAlarmAudio();
      const fd = new FormData(form);
      const nextAlarms = {
        user_id: state.user.id,
        break_enabled: fd.get('break_enabled') === 'on',
        break_time: String(fd.get('break_time') || '10:00'),
        break_minutes: Math.max(1, Number(fd.get('break_minutes') || 15)),
        lunch_enabled: fd.get('lunch_enabled') === 'on',
        lunch_time: String(fd.get('lunch_time') || '12:00'),
        afternoon_enabled: fd.get('afternoon_enabled') === 'on',
        afternoon_time: String(fd.get('afternoon_time') || '15:00'),
        afternoon_minutes: Math.max(1, Number(fd.get('afternoon_minutes') || 15)),
        working_days_only: fd.get('working_days_only') === 'on',
        sound_enabled: fd.get('sound_enabled') === 'on',
        sound_tone: String(fd.get('sound_tone') || 'loud_ring'),
        keep_alive: fd.get('keep_alive') === 'on',
        updated_at: new Date().toISOString()
      };
      state.alarms = nextAlarms;
      await kvSet(`alarms:${state.user.id}`, nextAlarms);
      await resetFiredAlarmsForUser(state.user.id);

      const anyEnabled = nextAlarms.break_enabled || nextAlarms.lunch_enabled || nextAlarms.afternoon_enabled;
      if (anyEnabled && nextAlarms.keep_alive) {
        await startBackgroundKeepAlive();
      } else {
        stopBackgroundKeepAlive();
      }

      if (anyEnabled && typeof Notification !== 'undefined' && Notification.permission === 'default') {
        await Notification.requestPermission();
      }
      startReminderWatcher();
      startAlarmCountdownTicker();
      showToast(anyEnabled ? 'Built-in alarms saved & armed!' : 'Alarm settings saved!', 'success');
      render();
      return;
    }

    if (form.id === 'setup-wizard-form' || form.id === 'schedule-settings-form') {
      const fd = new FormData(form);
      const workingDays = fd.getAll('working_days').map(Number);
      const nextSettings = {
        ...state.settings,
        required_hours: Math.max(1, Number(fd.get('required_hours') || 486)),
        start_date: String(fd.get('start_date') || todayISO()),
        target_end_date: String(fd.get('target_end_date') || '') || null,
        time_in: String(fd.get('time_in') || '08:00'),
        time_out: String(fd.get('time_out') || '17:00'),
        lunch_minutes: Math.max(0, Number(fd.get('lunch_minutes') || 60)),
        working_days: workingDays.length ? workingDays : [1, 2, 3, 4, 5],
        reminder_enabled: form.id === 'schedule-settings-form' ? fd.get('reminder_enabled') === 'on' : state.settings.reminder_enabled,
        reminder_time: form.id === 'schedule-settings-form' ? String(fd.get('reminder_time') || '16:45') : state.settings.reminder_time,
        setup_completed: true,
        updated_at: new Date().toISOString()
      };
      state.settings = nextSettings;
      await kvSet(`settings:${state.user.id}`, nextSettings);
      await enqueueSync('ojt_settings', 'upsert', state.user.id, nextSettings);
      await syncProfileSummaryMetrics(true);
      startReminderWatcher();
      showToast('OJT schedule saved!', 'success');
      render();
      return;
    }

    if (form.id === 'entry-form') {
      await handleSaveEntry(form);
      return;
    }

    if (form.id === 'profile-form') {
      const fd = new FormData(form);
      state.profile = {
        ...state.profile,
        display_name: String(fd.get('display_name') || '').trim(),
        school_course: String(fd.get('school_course') || '').trim(),
        company: String(fd.get('company') || '').trim(),
        supervisor_name: String(fd.get('supervisor_name') || '').trim(),
        bio: String(fd.get('bio') || '').trim(),
        updated_at: new Date().toISOString()
      };
      await kvSet(`profile:${state.user.id}`, state.profile);
      await enqueueSync('profiles', 'upsert', state.profile.id, state.profile);
      showToast('Profile saved!', 'success');
      render();
      return;
    }

    if (form.id === 'pin-set-form') {
      const fd = new FormData(form);
      const pin = String(fd.get('new_pin') || '').trim();
      if (!/^\d{4,8}$/.test(pin)) {
        showToast('Enter a 4–8 digit numeric PIN.', 'error');
        return;
      }
      const pinHash = await hashSecret(pin, state.user.id);
      state.settings = { ...state.settings, pin_hash: pinHash, updated_at: new Date().toISOString() };
      await kvSet(`settings:${state.user.id}`, state.settings);
      showToast('App PIN lock enabled on this device.', 'success');
      render();
      return;
    }

    if (form.id === 'todo-form') {
      const fd = new FormData(form);
      const now = new Date().toISOString();
      const todo = {
        id: uid(),
        user_id: state.user.id,
        title: String(fd.get('title') || '').trim(),
        priority: String(fd.get('priority') || 'Medium'),
        due_date: String(fd.get('due_date') || '') || null,
        done: false,
        deleted_at: null,
        updated_at: now,
        created_at: now
      };
      await dbPut('todos', todo);
      state.todos.push(todo);
      await enqueueSync('todos', 'upsert', todo.id, todo);
      render();
      return;
    }

    if (form.id === 'contact-form') {
      const fd = new FormData(form);
      const now = new Date().toISOString();
      const contact = {
        id: uid(),
        user_id: state.user.id,
        name: String(fd.get('name') || '').trim(),
        role: String(fd.get('role') || 'Colleague').trim(),
        company: state.profile?.company || '',
        email: String(fd.get('email') || '').trim(),
        phone: String(fd.get('phone') || '').trim(),
        notes: String(fd.get('notes') || '').trim(),
        deleted_at: null,
        updated_at: now,
        created_at: now
      };
      await dbPut('contacts', contact);
      state.contacts.push(contact);
      await enqueueSync('contacts', 'upsert', contact.id, contact);
      showToast('Contact saved.', 'success');
      render();
      return;
    }

    if (form.id === 'cloud-config-form' || form.id === 'auth-cloud-form') {
      const fd = new FormData(form);
      const url = String(fd.get('url') || '').trim();
      const anonKey = String(fd.get('anonKey') || '').trim();
      saveSupabaseConfig(url, anonKey);
      initSupabaseClient();
      await refreshQueueMetrics();
      state.showCloudModal = false;
      showToast(url && anonKey ? 'Cloud configuration saved!' : 'Switched to offline-only mode.', 'success');
      render();
    }
  });

  // Input / change live handlers
  document.addEventListener('input', async (e) => {
    const t = e.target;
    if (!(t instanceof Element)) return;

    if (t.id === 'whatif-extra' || t.id === 'whatif-missed') {
      state.whatIf = {
        extraHours: Number(document.getElementById('whatif-extra')?.value || 0),
        missedDays: Number(document.getElementById('whatif-missed')?.value || 0)
      };
      render();
      const ref = document.getElementById(t.id);
      if (ref) {
        ref.focus();
        ref.setSelectionRange?.(ref.value.length, ref.value.length);
      }
      return;
    }

    if (t.id === 'entry-time-in' || t.id === 'entry-time-out' || t.id === 'entry-break' || t.id === 'entry-attendance') {
      const ti = document.getElementById('entry-time-in')?.value || '';
      const to = document.getElementById('entry-time-out')?.value || '';
      const br = document.getElementById('entry-break')?.value || 0;
      const att = document.getElementById('entry-attendance')?.value || 'Present';
      const box = document.getElementById('hours-live-preview');
      if (box) {
        const calc = computeHoursBreakdown(ti, to, br, getScheduledDailyHours(state.settings), att);
        box.className = `hours-preview ${calc.valid ? '' : 'invalid'}`;
        box.innerHTML = calc.valid
          ? `<span class="tabular">Net: <strong>${calc.hours} hrs</strong></span><span aria-hidden="true">·</span><span class="tabular">Overtime: ${calc.overtime}h</span><span aria-hidden="true">·</span><span class="tabular">Undertime: ${calc.undertime}h</span>`
          : `<span>${escapeHtml(calc.error)}</span>`;
      }
      return;
    }

    if (t.id === 'log-search') {
      state.logFilters.q = t.value;
      render();
      const ref = document.getElementById('log-search');
      if (ref) {
        ref.focus();
        ref.setSelectionRange(ref.value.length, ref.value.length);
      }
      return;
    }
  });

  document.addEventListener('change', async (e) => {
    const t = e.target;
    if (!(t instanceof Element)) return;

    if (t.id === 'log-filter-attendance') {
      state.logFilters.attendance = t.value;
      render();
    } else if (t.id === 'toggle-photos-only') {
      state.photoDocOnlyWithImages = t.checked;
      render();
    } else if (t.id === 'weekly-summary-select') {
      state.selectedWeekStart = t.value;
      render();
    } else if (t.hasAttribute('data-toggle-todo')) {
      const id = t.getAttribute('data-toggle-todo');
      const todo = state.todos.find((x) => x.id === id);
      if (todo) {
        todo.done = t.checked;
        todo.updated_at = new Date().toISOString();
        await dbPut('todos', todo);
        await enqueueSync('todos', 'upsert', todo.id, todo);
        render();
      }
    } else if (t.id === 'entry-photo' && t.files?.[0]) {
      try {
        captureEntryFormDraft();
        state.draftPhotoDataUrl = await compressImage(t.files[0], 960, 0.72);
        state.draftPhotoRemoved = false;
        render();
      } catch (err) {
        showToast(err.message || 'Could not process image.', 'error');
      }
    } else if (t.id === 'avatar-file-input' && t.files?.[0]) {
      try {
        const dataUrl = await compressImage(t.files[0], 320, 0.78);
        state.profile = { ...state.profile, avatar_type: 'image', avatar_value: dataUrl, updated_at: new Date().toISOString() };
        await kvSet(`profile:${state.user.id}`, state.profile);
        await enqueueSync('profiles', 'upsert', state.profile.id, state.profile);
        showToast('Avatar updated!', 'success');
        render();
      } catch (err) {
        showToast(err.message || 'Could not process avatar.', 'error');
      }
    } else if (t.id === 'import-json-input' && t.files?.[0]) {
      try {
        const text = await t.files[0].text();
        const parsed = JSON.parse(text);
        await importLocalBackup(state.user.id, parsed);
        await loadUserWorkspace(state.user.id);
        showToast('Backup restored!', 'success');
        render();
      } catch (err) {
        showToast(err.message || 'Invalid JSON backup file.', 'error');
      }
    }
  });
}

function downloadBlob(blob, filename) {
  const androidBridge = /** @type {any} */ (window).OjtAndroid;
  if (androidBridge?.saveExportedFile) {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === 'string') {
        androidBridge.saveExportedFile(reader.result, filename, blob.type || 'application/octet-stream');
      }
    };
    reader.readAsDataURL(blob);
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function bootstrap() {
  state.theme = await kvGet('theme', window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  state.isStandalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true;

  initSupabaseClient();
  onSyncStatusChange(() => {
    const existingPill = document.getElementById('top-sync-btn');
    if (existingPill) {
      const tmp = document.createElement('div');
      tmp.innerHTML = renderSyncStatusPill(getSyncState());
      if (tmp.firstElementChild) existingPill.replaceWith(tmp.firstElementChild);
    }
  });

  window.addEventListener('online', async () => {
    await refreshQueueMetrics();
    await flushSyncQueue();
  });
  window.addEventListener('offline', () => refreshQueueMetrics());
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    render();
  });
  window.addEventListener('appinstalled', () => {
    state.isStandalone = true;
    state.deferredInstallPrompt = null;
    render();
  });

  // Register Service Worker for offline PWA capability & notification button actions
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/service-worker.js').catch(() => {
      // Service worker registration optional in unsupported sandboxes
    });
    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data?.type === 'ALARM_ACTION') {
        if (event.data.action === 'dismiss') {
          stopAlarmChime();
          state.activeAlarmAlert = null;
          renderOverlays();
        } else if (event.data.action === 'snooze') {
          const item = state.activeAlarmAlert || {
            kind: 'snooze',
            title: event.data.data?.title || 'OJT Break Alarm',
            body: event.data.data?.body || 'Snoozed OJT alarm is ringing!'
          };
          state.activeAlarmAlert = null;
          scheduleSnoozeAlarm(item, 5, state.alarms, (triggered) => {
            state.activeAlarmAlert = triggered;
            render();
          });
          render();
        }
      }
    });
  }

  // Restore session or detect Supabase password recovery redirect
  const savedUser = await kvGet('active_session_user', null);
  const sb = getSupabase();
  const isRecoveryHash = window.location.hash.includes('type=recovery');

  if (sb) {
    sb.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') {
        state.user = null;
        state.authMode = 'recovery';
        render();
      }
    });
    const { data } = await sb.auth.getSession();
    if (isRecoveryHash) {
      state.user = null;
      state.authMode = 'recovery';
    } else if (data?.session?.user) {
      state.user = { id: data.session.user.id, email: data.session.user.email, mode: 'supabase' };
      await kvSet('active_session_user', state.user);
    } else if (savedUser) {
      state.user = savedUser;
    }
  } else if (savedUser) {
    state.user = savedUser;
  }

  if (state.user) {
    await loadUserWorkspace(state.user.id);
  }
  await refreshQueueMetrics();
  attachGlobalListeners();
  render();
}

bootstrap();
