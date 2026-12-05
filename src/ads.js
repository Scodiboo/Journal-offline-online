// Rewarded "1 hour ad-free" and Pro / Lifetime entitlement helpers.
// Rendered exclusively inside the dedicated Ad-Free Pass section (no floating button).

const adListeners = new Set();
let listenerWired = false;
let adTimerStarted = false;

export function hasNativeAdsBridge() {
  return typeof window !== 'undefined' && Boolean(window.OjtAds);
}

export function isProOrLifetimeProfile(profile) {
  if (!profile) return { isLifetime: false, isPro: false, hasPaidAccess: false, expiresAt: null };
  const tier = String(profile.access_tier || 'free').toLowerCase();
  if (tier === 'lifetime') {
    return { isLifetime: true, isPro: false, hasPaidAccess: true, expiresAt: null };
  }
  if (tier === 'pro') {
    const expiresAt = profile.access_expires_at || null;
    const active = !expiresAt || new Date(expiresAt).getTime() > Date.now();
    return { isLifetime: false, isPro: active, hasPaidAccess: active, expiresAt };
  }
  return { isLifetime: false, isPro: false, hasPaidAccess: false, expiresAt: null };
}

export function getAdFreeStatus(profile) {
  const ads = typeof window !== 'undefined' ? window.OjtAds : null;
  const plan = isProOrLifetimeProfile(profile);
  let rewardMinutesLeft = 0;
  let isReady = false;
  let isLoading = false;
  let lastError = '';

  if (ads) {
    try {
      if (ads.isAdFree?.()) {
        rewardMinutesLeft = Math.max(0, Number(ads.minutesLeft?.() || 0));
      }
      isReady = Boolean(ads.isReady?.());
      isLoading = Boolean(ads.isLoading?.());
      lastError = String(ads.getLastError?.() || '');
    } catch {
      rewardMinutesLeft = 0;
      isReady = false;
      isLoading = false;
      lastError = '';
    }
  }

  return {
    nativeBridgeAvailable: Boolean(ads),
    isLifetime: plan.isLifetime,
    isPro: plan.isPro,
    hasPaidAccess: plan.hasPaidAccess,
    expiresAt: plan.expiresAt,
    rewardMinutesLeft,
    isAdFree: plan.hasPaidAccess || rewardMinutesLeft > 0,
    isReady,
    isLoading,
    lastError
  };
}

export function initAdsListener(fn) {
  adListeners.add(fn);

  if (!listenerWired && typeof window !== 'undefined') {
    listenerWired = true;
    window.onOjtAdResult = (result) => {
      adListeners.forEach((listener) => listener(result));
    };
  }

  if (!adTimerStarted && typeof window !== 'undefined') {
    adTimerStarted = true;
    setInterval(() => {
      if (window.OjtAds?.isAdFree?.()) {
        adListeners.forEach((listener) => listener('tick'));
      }
    }, 30000);
  }

  return () => adListeners.delete(fn);
}

export function triggerRewardedAd() {
  const ads = typeof window !== 'undefined' ? window.OjtAds : null;
  if (!ads || typeof ads.showRewarded !== 'function') {
    return false;
  }
  ads.showRewarded();
  return true;
}

export function refreshNativeAd() {
  const ads = typeof window !== 'undefined' ? window.OjtAds : null;
  if (ads && typeof ads.refreshAd === 'function') {
    ads.refreshAd();
  }
}

export function syncNativeAdPolicy(profile, randomAdsAllowed) {
  const ads = typeof window !== 'undefined' ? window.OjtAds : null;
  if (!ads) return;
  try {
    const plan = isProOrLifetimeProfile(profile);
    ads.setServerAdFree?.(Boolean(plan.hasPaidAccess));
    ads.setRandomAdsAllowed?.(Boolean(randomAdsAllowed && !plan.hasPaidAccess));
  } catch {
    // Ignore bridge errors on older APK builds
  }
}
