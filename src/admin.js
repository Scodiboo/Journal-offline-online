import { createClient } from '@supabase/supabase-js';
import { getSupabaseConfig } from './config.js';
import { escapeHtml } from './db.js';

const THEME_STORAGE_KEY = 'ojt_admin_theme';

const state = {
  supabase: null,
  session: null,
  adminStatus: null, // { is_admin, admin_count, email, user_id }
  authTab: 'signin', // 'signin' | 'signup'
  users: [],
  loading: false,
  busyUserId: null,
  search: '',
  filter: 'ALL', // 'ALL' | 'ONLINE' | 'FREE' | 'PRO' | 'LIFETIME'
  theme: localStorage.getItem(THEME_STORAGE_KEY) || (window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'),
  lastRefreshedAt: null,
  confirmDialog: null,
  realtimeChannel: null,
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
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      storageKey: 'ojt-admin-auth'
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

async function checkAdminAndLoad(silent = false) {
  if (!state.supabase || !state.session) return;
  if (!silent) {
    state.loading = true;
    render();
  }

  try {
    const { data: statusRows, error: statusErr } = await state.supabase.rpc('admin_check_status');
    if (statusErr) throw statusErr;

    const status = Array.isArray(statusRows) ? statusRows[0] : statusRows;
    state.adminStatus = status || { is_admin: false, admin_count: 0, email: state.session.user?.email || '' };

    if (state.adminStatus.is_admin) {
      const { data: usersRows, error: usersErr } = await state.supabase.rpc('admin_list_users');
      if (usersErr) throw usersErr;
      state.users = Array.isArray(usersRows) ? usersRows : [];
      state.lastRefreshedAt = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      ensureRealtimeSubscription();
    } else {
      state.users = [];
    }
  } catch (err) {
    showToast(err.message || 'Could not load admin data. Run updated schema.sql in Supabase first.', 'error');
  } finally {
    state.loading = false;
    render();
  }
}

function ensureRealtimeSubscription() {
  if (!state.supabase || state.realtimeChannel) return;
  state.realtimeChannel = state.supabase
    .channel('admin-profiles-live')
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'profiles' },
      () => {
        checkAdminAndLoad(true);
      }
    )
    .subscribe();

  clearInterval(state.pollTimer);
  state.pollTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && navigator.onLine && state.adminStatus?.is_admin) {
      checkAdminAndLoad(true);
    }
  }, 20000);
}

function stopRealtimeAndPolling() {
  if (state.realtimeChannel && state.supabase) {
    state.supabase.removeChannel(state.realtimeChannel);
  }
  state.realtimeChannel = null;
  clearInterval(state.pollTimer);
  state.pollTimer = null;
}

async function handleSignIn(form) {
  const fd = new FormData(form);
  const email = String(fd.get('email') || '').trim().toLowerCase();
  const password = String(fd.get('password') || '');
  if (!email || !password) {
    showToast('Enter admin email and password.', 'error');
    return;
  }
  try {
    const { data, error } = await state.supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
    state.session = data.session;
    await checkAdminAndLoad();
  } catch (err) {
    showToast(err.message || 'Sign in failed.', 'error');
  }
}

async function handleSignUp(form) {
  const fd = new FormData(form);
  const email = String(fd.get('email') || '').trim().toLowerCase();
  const password = String(fd.get('password') || '');
  if (!email || password.length < 6) {
    showToast('Enter a valid email and at least 6 characters for password.', 'error');
    return;
  }
  try {
    const { data, error } = await state.supabase.auth.signUp({ email, password });
    if (error) throw error;
    if (!data.session) {
      showToast('Account created! Confirm your email if required, then sign in.', 'info');
      state.authTab = 'signin';
      render();
      return;
    }
    state.session = data.session;
    await checkAdminAndLoad();
  } catch (err) {
    showToast(err.message || 'Sign up failed.', 'error');
  }
}

async function handleClaimFirstAdmin() {
  try {
    const { error } = await state.supabase.rpc('bootstrap_first_admin');
    if (error) throw error;
    showToast('Admin access granted! Loading users...', 'success');
    await checkAdminAndLoad();
  } catch (err) {
    showToast(err.message || 'Could not claim admin role.', 'error');
  }
}

async function handleSignOut() {
  stopRealtimeAndPolling();
  if (state.supabase) {
    await state.supabase.auth.signOut().catch(() => {});
  }
  state.session = null;
  state.adminStatus = null;
  state.users = [];
  render();
}

async function applyUserAccess(userId, tier, durationDays = null) {
  state.busyUserId = userId;
  render();
  try {
    const { error } = await state.supabase.rpc('admin_set_user_access', {
      p_target_user_id: userId,
      p_tier: tier,
      p_duration_days: durationDays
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
    await checkAdminAndLoad(true);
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
            <div class="brand-sub">Live Monitor &amp; No-Ads Access</div>
          </div>
        </div>
        <div class="topbar-actions">
          ${
            state.adminStatus?.is_admin
              ? `<button type="button" class="btn btn-secondary btn-sm" id="refresh-users-btn">${state.loading ? 'Refreshing...' : 'Refresh'}</button>`
              : ''
          }
          <button type="button" class="icon-btn" id="admin-theme-btn" aria-label="Toggle theme">
            ${iconThemeSvg(state.theme === 'dark')}
          </button>
          ${
            state.session
              ? `<button type="button" class="btn btn-ghost btn-sm" id="admin-signout-btn">Sign Out</button>`
              : ''
          }
        </div>
      </div>
    </header>
  `;
}

function renderAuthScreen() {
  const isSignIn = state.authTab === 'signin';
  return `
    <main class="auth-shell">
      <section class="auth-card">
        <div class="row-between">
          <div>
            <p class="text-xs muted">Control Center</p>
            <h1>OJT Journal Admin</h1>
          </div>
          <button type="button" class="icon-btn" id="admin-theme-btn" aria-label="Toggle theme">
            ${iconThemeSvg(state.theme === 'dark')}
          </button>
        </div>

        <div class="segmented" role="tablist">
          <button type="button" class="seg-btn ${isSignIn ? 'active' : ''}" data-auth-tab="signin">Sign In</button>
          <button type="button" class="seg-btn ${!isSignIn ? 'active' : ''}" data-auth-tab="signup">Create Admin Account</button>
        </div>

        ${
          isSignIn
            ? `
              <form id="admin-signin-form" class="field" style="gap:14px;">
                <div class="field">
                  <label for="admin-email">Admin Email</label>
                  <input id="admin-email" name="email" type="email" autocomplete="email" required placeholder="admin@example.com" />
                </div>
                <div class="field">
                  <label for="admin-pass">Password</label>
                  <input id="admin-pass" name="password" type="password" autocomplete="current-password" required />
                </div>
                <button type="submit" class="btn btn-primary btn-full">Sign In to Admin</button>
              </form>
            `
            : `
              <form id="admin-signup-form" class="field" style="gap:14px;">
                <div class="field">
                  <label for="admin-reg-email">Email</label>
                  <input id="admin-reg-email" name="email" type="email" autocomplete="email" required placeholder="you@example.com" />
                </div>
                <div class="field">
                  <label for="admin-reg-pass">Password (min 6 chars)</label>
                  <input id="admin-reg-pass" name="password" type="password" minlength="6" autocomplete="new-password" required />
                </div>
                <button type="submit" class="btn btn-primary btn-full">Create Account</button>
              </form>
            `
        }

        <p class="text-xs muted">
          Connected to the same Supabase backend as the OJT Digital Journal APK so online presence and ad-free tiers sync live.
        </p>
      </section>
    </main>
  `;
}

function renderOnboardingOrUnauthorized() {
  const st = state.adminStatus;
  if (!st) {
    return `
      <main class="admin-main">
        <div class="card">
          <h2>Checking admin permissions...</h2>
          <p class="text-sm muted">Verifying your account with Supabase.</p>
        </div>
      </main>
    `;
  }

  if (st.admin_count === 0) {
    return `
      <main class="admin-main">
        <section class="card" style="max-width:540px;margin:24px auto;">
          <p class="text-xs muted">First-Time Setup</p>
          <h2>Claim Admin Access</h2>
          <p class="text-sm muted">
            No admin is registered yet on this Supabase project. Signed in as <strong>${escapeHtml(st.email || state.session?.user?.email || '')}</strong>.
            Tap below to claim owner admin access. Once claimed, no other account can self-promote.
          </p>
          <div class="row-actions">
            <button type="button" class="btn btn-primary" id="claim-admin-btn">Claim Owner Admin Access</button>
          </div>
        </section>
      </main>
    `;
  }

  return `
    <main class="admin-main">
      <section class="card" style="max-width:540px;margin:24px auto;">
        <p class="text-xs" style="color:var(--danger);font-weight:700;">Access Restricted</p>
        <h2>Not Authorized as Admin</h2>
        <p class="text-sm muted">
          Signed in as <strong>${escapeHtml(st.email || state.session?.user?.email || '')}</strong>, which is not listed in <code>public.admin_users</code>.
          Sign in with your owner admin account or add this user's UUID to <code>public.admin_users</code> in Supabase SQL.
        </p>
        <div class="row-actions">
          <button type="button" class="btn btn-secondary" id="admin-signout-btn">Sign Out</button>
        </div>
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
              ${state.lastRefreshedAt ? `Last synced at ${escapeHtml(state.lastRefreshedAt)} · Live updates enabled` : 'Syncing users...'}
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

  if (!state.session) {
    appEl.innerHTML = renderAuthScreen();
  } else if (!state.adminStatus?.is_admin) {
    appEl.innerHTML = renderTopbar() + renderOnboardingOrUnauthorized();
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

    const authTab = target.closest('[data-auth-tab]');
    if (authTab) {
      state.authTab = authTab.getAttribute('data-auth-tab');
      render();
      return;
    }

    if (target.id === 'admin-signout-btn') {
      await handleSignOut();
      return;
    }

    if (target.id === 'refresh-users-btn') {
      await checkAdminAndLoad();
      return;
    }

    if (target.id === 'claim-admin-btn') {
      await handleClaimFirstAdmin();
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
    if (form.id === 'admin-signin-form') {
      e.preventDefault();
      await handleSignIn(form);
    } else if (form.id === 'admin-signup-form') {
      e.preventDefault();
      await handleSignUp(form);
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

  if (state.supabase) {
    const { data } = await state.supabase.auth.getSession();
    state.session = data?.session || null;
    state.supabase.auth.onAuthStateChange((_event, session) => {
      state.session = session || null;
      if (!state.session) {
        stopRealtimeAndPolling();
        state.adminStatus = null;
        state.users = [];
        render();
      }
    });
    if (state.session) {
      await checkAdminAndLoad();
      return;
    }
  }
  render();
}

bootstrap();
