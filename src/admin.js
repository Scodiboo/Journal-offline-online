import { createClient } from '@supabase/supabase-js';
import { getSupabaseConfig } from './config.js';
import { escapeHtml } from './db.js';

const THEME_STORAGE_KEY = 'ojt_admin_theme';

// Admin session token lives strictly in JS memory (never written to localStorage/sessionStorage)
const state = {
  supabase: null,
  needsSetup: false,
  setupCheckDone: false,
  adminToken: '',
  adminUsername: '',
  activeView: 'users', // 'users' | 'settings'
  users: [],
  loading: false,
  busyUserId: null,
  search: '',
  filter: 'ALL', // 'ALL' | 'ONLINE' | 'FREE' | 'PRO' | 'LIFETIME'
  theme: localStorage.getItem(THEME_STORAGE_KEY) || (window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'),
  lastRefreshedAt: null,
  confirmDialog: null,
  pollTimer: null
};

const appEl = document.getElementById('admin-app');

function showToast(message, type = 'info') {
  const host = document.getElementById('admin-toast-host');
  if (!host) return;
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.setAttribute('role', 'status');
  el.textContent = message;
  host.appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

function initSupabase() {
  const cfg = getSupabaseConfig();
  if (!cfg.url || !cfg.anonKey) {
    return null;
  }
  state.supabase = createClient(cfg.url, cfg.anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false
    }
  });
  return state.supabase;
}

function formatRelativeTime(iso) {
  if (!iso) return 'Never';
  const ms = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(ms)) return 'Unknown';
  if (ms < 60000) return 'Just now';
  const min = Math.floor(ms / 60000);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const days = Math.floor(hr / 24);
  return `${days}d ago`;
}

function formatDateShort(iso) {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  return dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function applyTheme() {
  document.documentElement.classList.toggle('dark', state.theme === 'dark');
  localStorage.setItem(THEME_STORAGE_KEY, state.theme);
}

function iconThemeSvg(dark) {
  if (dark) {
    return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>`;
  }
  return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11Z"/></svg>`;
}

async function checkInitialSetupState() {
  if (!state.supabase) return;
  try {
    const { data, error } = await state.supabase.rpc('admin_needs_setup');
    if (error) throw error;
    state.needsSetup = Boolean(data);
    state.setupCheckDone = true;
  } catch (err) {
    state.needsSetup = false;
    state.setupCheckDone = true;
    showToast(err.message || 'Run supabase/admin_migration.sql in Supabase SQL Editor first.', 'error');
  }
}

async function loadUsers(silent = false) {
  if (!state.supabase || !state.adminToken) return;
  if (!silent) {
    state.loading = true;
    render();
  }
  try {
    const { data, error } = await state.supabase.rpc('admin_list_users', {
      p_session_token: state.adminToken
    });
    if (error) {
      if (String(error.message || '').toLowerCase().includes('unauthorized')) {
        await handleSignOut(false);
        showToast('Admin session expired. Please sign in again.', 'error');
        return;
      }
      throw error;
    }
    state.users = Array.isArray(data) ? data : [];
    state.lastRefreshedAt = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    ensurePolling();
  } catch (err) {
    showToast(err.message || 'Could not load users.', 'error');
  } finally {
    state.loading = false;
    render();
  }
}

function ensurePolling() {
  if (state.pollTimer) return;
  state.pollTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && navigator.onLine && state.adminToken) {
      loadUsers(true);
    }
  }, 10000);
}

function stopPolling() {
  clearInterval(state.pollTimer);
  state.pollTimer = null;
}

async function handleOwnerSetup(form) {
  const fd = new FormData(form);
  const username = String(fd.get('username') || '').trim().toLowerCase();
  const password = String(fd.get('password') || '');
  const confirm = String(fd.get('confirm_password') || '');

  if (!/^[a-z0-9_]{3,32}$/.test(username)) {
    showToast('Username must be 3 to 32 lowercase letters, numbers, or underscores.', 'error');
    return;
  }
  if (password.length < 6) {
    showToast('Password must be at least 6 characters.', 'error');
    return;
  }
  if (password !== confirm) {
    showToast('Passwords do not match.', 'error');
    return;
  }

  try {
    const { data, error } = await state.supabase.rpc('admin_setup_owner', {
      p_username: username,
      p_password: password
    });
    if (error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    if (!row?.token) throw new Error('Setup failed to return session token.');

    state.adminToken = row.token;
    state.adminUsername = row.username || username;
    state.needsSetup = false;
    state.activeView = 'users';
    showToast('Owner admin password saved! Signing in...', 'success');
    await loadUsers();
  } catch (err) {
    showToast(err.message || 'Could not save owner admin credentials.', 'error');
    await checkInitialSetupState();
    render();
  }
}

async function handleSignIn(form) {
  const fd = new FormData(form);
  const username = String(fd.get('username') || '').trim().toLowerCase();
  const password = String(fd.get('password') || '');
  if (!username || !password) {
    showToast('Enter admin username and password.', 'error');
    return;
  }

  try {
    const { data, error } = await state.supabase.rpc('admin_login_with_password', {
      p_username: username,
      p_password: password
    });
    if (error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    if (!row?.token) throw new Error('Invalid admin username or password.');

    state.adminToken = row.token;
    state.adminUsername = row.username || username;
    state.activeView = 'users';
    showToast(`Signed in as ${state.adminUsername}.`, 'success');
    await loadUsers();
  } catch (err) {
    showToast(err.message || 'Sign in failed.', 'error');
  }
}

async function handleChangePassword(form) {
  const fd = new FormData(form);
  const newUsername = String(fd.get('new_username') || '').trim().toLowerCase();
  const currentPassword = String(fd.get('current_password') || '');
  const newPassword = String(fd.get('new_password') || '');
  const confirmNew = String(fd.get('confirm_new_password') || '');

  if (!currentPassword) {
    showToast('Enter your current password.', 'error');
    return;
  }
  if (newPassword.length < 6) {
    showToast('New password must be at least 6 characters.', 'error');
    return;
  }
  if (newPassword !== confirmNew) {
    showToast('New passwords do not match.', 'error');
    return;
  }

  try {
    const { data, error } = await state.supabase.rpc('admin_change_password', {
      p_session_token: state.adminToken,
      p_current_password: currentPassword,
      p_new_password: newPassword,
      p_new_username: newUsername || null
    });
    if (error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    if (row?.token) {
      state.adminToken = row.token;
      state.adminUsername = row.username || state.adminUsername;
    }
    form.reset();
    showToast('Admin credentials updated!', 'success');
    render();
  } catch (err) {
    showToast(err.message || 'Could not update password.', 'error');
  }
}

async function handleSignOut(notify = true) {
  stopPolling();
  const token = state.adminToken;
  state.adminToken = '';
  state.adminUsername = '';
  state.users = [];
  state.activeView = 'users';
  if (state.supabase && token) {
    await state.supabase.rpc('admin_logout', { p_session_token: token }).catch(() => {});
  }
  if (notify) showToast('Signed out.', 'info');
  render();
}

async function applyUserAccess(userId, tier, durationDays = null) {
  state.busyUserId = userId;
  render();
  try {
    const { error } = await state.supabase.rpc('admin_set_user_access', {
      p_target_user_id: userId,
      p_tier: tier,
      p_duration_days: durationDays,
      p_session_token: state.adminToken
    });
    if (error) throw error;
    const label =
      tier === 'lifetime'
        ? 'Lifetime No-Ads'
        : tier === 'pro'
          ? durationDays
            ? `Pro (${durationDays}d) No-Ads`
            : 'Pro Unlimited No-Ads'
          : 'Free (Ads Enabled)';
    showToast(`Updated access to ${label}.`, 'success');
    await loadUsers(true);
  } catch (err) {
    showToast(err.message || 'Could not update user plan.', 'error');
  } finally {
    state.busyUserId = null;
    render();
  }
}

function renderTopbar() {
  return `
    <header class="admin-topbar">
      <div class="admin-topbar-inner">
        <div class="brand-wrap">
          <div class="brand-mark" aria-hidden="true">OA</div>
          <div>
            <div class="brand-title">OJT Journal Admin</div>
            <div class="brand-sub">${state.adminUsername ? `Signed in as ${escapeHtml(state.adminUsername)}` : 'Owner Control Center'}</div>
          </div>
        </div>
        <div class="topbar-actions">
          ${
            state.adminToken
              ? `
                <button type="button" class="btn ${state.activeView === 'users' ? 'btn-primary' : 'btn-secondary'} btn-sm" data-view="users">Users</button>
                <button type="button" class="btn ${state.activeView === 'settings' ? 'btn-primary' : 'btn-secondary'} btn-sm" data-view="settings">Settings</button>
                ${
                  state.activeView === 'users'
                    ? `<button type="button" class="btn btn-secondary btn-sm" id="refresh-users-btn">${state.loading ? 'Refreshing...' : 'Refresh'}</button>`
                    : ''
                }
              `
              : ''
          }
          <button type="button" class="icon-btn" id="admin-theme-btn" aria-label="Toggle theme">
            ${iconThemeSvg(state.theme === 'dark')}
          </button>
          ${
            state.adminToken
              ? `<button type="button" class="btn btn-ghost btn-sm" id="admin-signout-btn">Sign Out</button>`
              : ''
          }
        </div>
      </div>
    </header>
  `;
}

function renderAuthScreen() {
  if (!state.setupCheckDone) {
    return `
      <main class="auth-shell">
        <section class="auth-card">
          <h1>OJT Journal Admin</h1>
          <p class="text-sm muted">Connecting to Supabase...</p>
        </section>
      </main>
    `;
  }

  if (state.needsSetup) {
    return `
      <main class="auth-shell">
        <section class="auth-card">
          <div class="row-between">
            <div>
              <p class="text-xs muted">First-Time Owner Setup</p>
              <h1>Set Owner Credentials</h1>
            </div>
            <button type="button" class="icon-btn" id="admin-theme-btn" aria-label="Toggle theme">
              ${iconThemeSvg(state.theme === 'dark')}
            </button>
          </div>

          <p class="text-sm muted">
            Set your single owner admin username and password once. Public registration is disabled—nobody else can create an admin account afterward, and you can change your password anytime in Admin Settings.
          </p>

          <form id="admin-setup-form" class="field" style="gap:14px;">
            <div class="field">
              <label for="setup-username">Admin Username</label>
              <input id="setup-username" name="username" type="text" value="admin" autocomplete="username" required placeholder="admin" />
            </div>
            <div class="field">
              <label for="setup-pass">Password (min 6 characters)</label>
              <input id="setup-pass" name="password" type="password" minlength="6" autocomplete="new-password" required placeholder="Choose your owner password" />
            </div>
            <div class="field">
              <label for="setup-confirm">Confirm Password</label>
              <input id="setup-confirm" name="confirm_password" type="password" minlength="6" autocomplete="new-password" required placeholder="Repeat your password" />
            </div>
            <button type="submit" class="btn btn-primary btn-full">Save Owner Admin Password</button>
          </form>
        </section>
      </main>
    `;
  }

  return `
    <main class="auth-shell">
      <section class="auth-card">
        <div class="row-between">
          <div>
            <p class="text-xs muted">Owner Access Only</p>
            <h1>OJT Journal Admin</h1>
          </div>
          <button type="button" class="icon-btn" id="admin-theme-btn" aria-label="Toggle theme">
            ${iconThemeSvg(state.theme === 'dark')}
          </button>
        </div>

        <form id="admin-signin-form" class="field" style="gap:14px;">
          <div class="field">
            <label for="admin-username">Username</label>
            <input id="admin-username" name="username" type="text" autocomplete="username" required placeholder="admin" />
          </div>
          <div class="field">
            <label for="admin-pass">Password</label>
            <input id="admin-pass" name="password" type="password" autocomplete="current-password" required placeholder="Enter admin password" />
          </div>
          <button type="submit" class="btn btn-primary btn-full">Sign In</button>
        </form>

        <p class="text-xs muted">
          Connected to your OJT Digital Journal database. Manage live online students and Pro / Lifetime no-ads access.
        </p>
      </section>
    </main>
  `;
}

function renderSettingsView() {
  return `
    <main class="admin-main">
      <section class="card" style="max-width:560px;">
        <div>
          <p class="text-xs muted">Security &amp; Credentials</p>
          <h2>Admin Settings</h2>
          <p class="text-sm muted">
            Update your admin username or password at any time. Changing your password immediately updates the server hash and refreshes your active session.
          </p>
        </div>

        <form id="admin-change-pass-form" class="field" style="gap:14px;">
          <div class="field">
            <label for="chg-username">Admin Username</label>
            <input id="chg-username" name="new_username" type="text" value="${escapeHtml(state.adminUsername || 'admin')}" required />
          </div>
          <div class="field">
            <label for="chg-current">Current Password</label>
            <input id="chg-current" name="current_password" type="password" autocomplete="current-password" required />
          </div>
          <div class="field">
            <label for="chg-new">New Password (min 6 characters)</label>
            <input id="chg-new" name="new_password" type="password" minlength="6" autocomplete="new-password" required />
          </div>
          <div class="field">
            <label for="chg-confirm">Confirm New Password</label>
            <input id="chg-confirm" name="confirm_new_password" type="password" minlength="6" autocomplete="new-password" required />
          </div>
          <div class="row-actions">
            <button type="submit" class="btn btn-primary">Update Admin Credentials</button>
            <button type="button" class="btn btn-secondary" data-view="users">Back to Users</button>
          </div>
        </form>
      </section>
    </main>
  `;
}

function tierDisplay(user) {
  const eff = String(user.effective_tier || 'free').toLowerCase();
  if (eff === 'lifetime') {
    return { cls: 'tier-lifetime', label: 'Lifetime · No Ads' };
  }
  if (eff === 'pro') {
    const exp = user.access_expires_at ? `until ${formatDateShort(user.access_expires_at)}` : 'Unlimited';
    return { cls: 'tier-pro', label: `Pro · No Ads (${exp})` };
  }
  return { cls: 'tier-free', label: 'Free · Ads Enabled' };
}

function renderDashboard() {
  const all = state.users;
  const totalCount = all.length;
  const onlineCount = all.filter((u) => Boolean(u.online_now)).length;
  const proCount = all.filter((u) => u.effective_tier === 'pro').length;
  const lifetimeCount = all.filter((u) => u.effective_tier === 'lifetime').length;

  const q = state.search.trim().toLowerCase();
  const filtered = all.filter((u) => {
    if (state.filter === 'ONLINE' && !u.online_now) return false;
    if (state.filter === 'FREE' && u.effective_tier !== 'free') return false;
    if (state.filter === 'PRO' && u.effective_tier !== 'pro') return false;
    if (state.filter === 'LIFETIME' && u.effective_tier !== 'lifetime') return false;
    if (!q) return true;
    const hay = `${u.display_name || ''} ${u.username || ''} ${u.email || ''} ${u.company || ''} ${u.school_course || ''}`.toLowerCase();
    return hay.includes(q);
  });

  return `
    <main class="admin-main">
      <section class="kpi-grid" aria-label="User summary">
        <div class="kpi-card">
          <span class="kpi-label">Total Users</span>
          <span class="kpi-value tabular">${totalCount}</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">Online Right Now</span>
          <span class="kpi-value tabular text-online">${onlineCount}</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">Pro Users (No Ads)</span>
          <span class="kpi-value tabular tier-pro">${proCount}</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">Lifetime Users (No Ads)</span>
          <span class="kpi-value tabular tier-lifetime">${lifetimeCount}</span>
        </div>
      </section>

      <section class="card">
        <div class="row-between">
          <div>
            <h2>Student Users &amp; Live Presence</h2>
            <p class="text-xs muted">
              ${state.lastRefreshedAt ? `Last synced at ${escapeHtml(state.lastRefreshedAt)} · Auto-refresh every 10s` : 'Syncing users...'}
            </p>
          </div>
          <span class="text-xs muted tabular">${filtered.length} shown</span>
        </div>

        <div class="toolbar">
          <input
            id="admin-search-input"
            type="search"
            value="${escapeHtml(state.search)}"
            placeholder="Search name, @username, email, or company..."
          />
          <div class="segmented" role="tablist">
            <button type="button" class="seg-btn ${state.filter === 'ALL' ? 'active' : ''}" data-filter="ALL">All</button>
            <button type="button" class="seg-btn ${state.filter === 'ONLINE' ? 'active' : ''}" data-filter="ONLINE">Online</button>
            <button type="button" class="seg-btn ${state.filter === 'FREE' ? 'active' : ''}" data-filter="FREE">Free</button>
            <button type="button" class="seg-btn ${state.filter === 'PRO' ? 'active' : ''}" data-filter="PRO">Pro</button>
            <button type="button" class="seg-btn ${state.filter === 'LIFETIME' ? 'active' : ''}" data-filter="LIFETIME">Lifetime</button>
          </div>
        </div>

        <div class="users-list">
          ${
            filtered.length === 0
              ? `<div class="empty-state">No users match the current filter.</div>`
              : filtered
                  .map((u) => {
                    const tier = tierDisplay(u);
                    const isOnline = Boolean(u.online_now);
                    const isBusy = state.busyUserId === u.id;
                    const emailDisplay = u.email && !u.email.endsWith('@students.ojtjournal.local') ? u.email : '';
                    return `
                      <article class="user-row" data-user-id="${escapeHtml(u.id)}">
                        <div class="user-info">
                          <div class="user-title-line">
                            <span class="user-name">${escapeHtml(u.display_name || u.username || 'Student')}</span>
                            <span class="text-xs muted mono">@${escapeHtml(u.username || 'unknown')}</span>
                            <span class="presence-inline ${isOnline ? 'text-online' : 'text-offline'}">
                              <span class="${isOnline ? 'dot-online' : 'dot-offline'}" aria-hidden="true"></span>
                              ${isOnline ? 'Online now' : `Offline · ${escapeHtml(formatRelativeTime(u.last_seen_at))}`}
                            </span>
                          </div>
                          <div class="user-meta tabular">
                            <span class="${tier.cls}">${escapeHtml(tier.label)}</span>
                            <span>${Number(u.hours_rendered || 0)} / ${Number(u.required_hours || 486)} hrs (${Number(u.days_worked || 0)} days)</span>
                            ${u.company ? `<span>${escapeHtml(u.company)}</span>` : ''}
                            ${u.school_course ? `<span>${escapeHtml(u.school_course)}</span>` : ''}
                            ${emailDisplay ? `<span>${escapeHtml(emailDisplay)}</span>` : ''}
                          </div>
                        </div>

                        <div class="user-actions">
                          <button
                            type="button"
                            class="btn btn-secondary btn-sm"
                            data-grant-tier="pro30"
                            data-target-id="${escapeHtml(u.id)}"
                            data-target-name="${escapeHtml(u.display_name || u.username)}"
                            ${isBusy ? 'disabled' : ''}
                          >
                            Grant Pro 30d
                          </button>
                          <button
                            type="button"
                            class="btn btn-secondary btn-sm"
                            data-grant-tier="pro"
                            data-target-id="${escapeHtml(u.id)}"
                            data-target-name="${escapeHtml(u.display_name || u.username)}"
                            ${isBusy ? 'disabled' : ''}
                          >
                            Grant Pro Unlimited
                          </button>
                          <button
                            type="button"
                            class="btn btn-primary btn-sm"
                            data-grant-tier="lifetime"
                            data-target-id="${escapeHtml(u.id)}"
                            data-target-name="${escapeHtml(u.display_name || u.username)}"
                            ${isBusy || u.effective_tier === 'lifetime' ? 'disabled' : ''}
                          >
                            ${u.effective_tier === 'lifetime' ? 'Lifetime Active' : 'Grant Lifetime'}
                          </button>
                          ${
                            u.effective_tier !== 'free'
                              ? `
                                <button
                                  type="button"
                                  class="btn btn-danger btn-sm"
                                  data-grant-tier="free"
                                  data-target-id="${escapeHtml(u.id)}"
                                  data-target-name="${escapeHtml(u.display_name || u.username)}"
                                  ${isBusy ? 'disabled' : ''}
                                >
                                  Revoke to Free
                                </button>
                              `
                              : ''
                          }
                        </div>
                      </article>
                    `;
                  })
                  .join('')
          }
        </div>
      </section>
    </main>
  `;
}

function renderModal() {
  const host = document.getElementById('admin-modal-host');
  if (!host) return;
  if (!state.confirmDialog) {
    host.innerHTML = '';
    return;
  }
  const { title, message, confirmLabel } = state.confirmDialog;
  host.innerHTML = `
    <div class="modal-backdrop" id="confirm-backdrop">
      <div class="modal-card" role="dialog" aria-modal="true">
        <h3>${escapeHtml(title)}</h3>
        <p class="text-sm muted">${escapeHtml(message)}</p>
        <div class="row-actions" style="justify-content:flex-end;">
          <button type="button" class="btn btn-secondary" id="confirm-cancel-btn">Cancel</button>
          <button type="button" class="btn btn-primary" id="confirm-ok-btn">${escapeHtml(confirmLabel)}</button>
        </div>
      </div>
    </div>
  `;
}

function render() {
  applyTheme();
  if (!state.supabase) {
    appEl.innerHTML = `
      ${renderTopbar()}
      <main class="admin-main">
        <div class="card">
          <h2>Supabase Configuration Missing</h2>
          <p class="text-sm muted">Configure Supabase URL and anon key in src/config.js first.</p>
        </div>
      </main>
    `;
    return;
  }

  if (!state.adminToken) {
    appEl.innerHTML = renderAuthScreen();
  } else if (state.activeView === 'settings') {
    appEl.innerHTML = renderTopbar() + renderSettingsView();
  } else {
    appEl.innerHTML = renderTopbar() + renderDashboard();
  }
  renderModal();
}

function bindListeners() {
  document.addEventListener('click', async (e) => {
    const target = e.target;
    if (!(target instanceof Element)) return;

    if (target.closest('#admin-theme-btn')) {
      state.theme = state.theme === 'dark' ? 'light' : 'dark';
      render();
      return;
    }

    const viewBtn = target.closest('[data-view]');
    if (viewBtn) {
      state.activeView = viewBtn.getAttribute('data-view');
      render();
      return;
    }

    if (target.id === 'admin-signout-btn') {
      await handleSignOut();
      return;
    }

    if (target.id === 'refresh-users-btn') {
      await loadUsers();
      return;
    }

    const filterBtn = target.closest('[data-filter]');
    if (filterBtn) {
      state.filter = filterBtn.getAttribute('data-filter');
      render();
      return;
    }

    const grantBtn = target.closest('[data-grant-tier]');
    if (grantBtn) {
      const action = grantBtn.getAttribute('data-grant-tier');
      const targetId = grantBtn.getAttribute('data-target-id');
      const targetName = grantBtn.getAttribute('data-target-name') || 'this student';

      let tier = 'free';
      let days = null;
      let label = 'Free (Ads Enabled)';
      if (action === 'pro30') {
        tier = 'pro';
        days = 30;
        label = 'Pro 30 Days (No Ads)';
      } else if (action === 'pro') {
        tier = 'pro';
        days = null;
        label = 'Pro Unlimited (No Ads)';
      } else if (action === 'lifetime') {
        tier = 'lifetime';
        days = null;
        label = 'Lifetime Access (No Ads)';
      }

      state.confirmDialog = {
        title: 'Update Student Access?',
        message: `Set ${targetName} to ${label}? This updates their no-ads access immediately.`,
        confirmLabel: 'Confirm',
        onConfirm: () => applyUserAccess(targetId, tier, days)
      };
      renderModal();
      return;
    }

    if (target.id === 'confirm-cancel-btn' || target.id === 'confirm-backdrop') {
      state.confirmDialog = null;
      renderModal();
      return;
    }

    if (target.id === 'confirm-ok-btn' && state.confirmDialog?.onConfirm) {
      const fn = state.confirmDialog.onConfirm;
      state.confirmDialog = null;
      renderModal();
      await fn();
    }
  });

  document.addEventListener('submit', async (e) => {
    const form = e.target;
    if (!(form instanceof HTMLFormElement)) return;
    if (form.id === 'admin-setup-form') {
      e.preventDefault();
      await handleOwnerSetup(form);
    } else if (form.id === 'admin-signin-form') {
      e.preventDefault();
      await handleSignIn(form);
    } else if (form.id === 'admin-change-pass-form') {
      e.preventDefault();
      await handleChangePassword(form);
    }
  });

  document.addEventListener('input', (e) => {
    const target = e.target;
    if (target instanceof HTMLInputElement && target.id === 'admin-search-input') {
      state.search = target.value;
      render();
      const restored = document.getElementById('admin-search-input');
      if (restored) {
        restored.focus();
        restored.setSelectionRange(restored.value.length, restored.value.length);
      }
    }
  });
}

async function bootstrap() {
  initSupabase();
  bindListeners();
  render();
  if (state.supabase) {
    await checkInitialSetupState();
    render();
  }
}

bootstrap();
