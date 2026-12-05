import './ads.js';
// Rewarded "1 hour ad-free" button. Only shows inside the Android APK.
function setupAdButton() {
  const ads = window.OjtAds;
  if (!ads) return; // running in a browser, no ads

  const btn = document.createElement('button');
  btn.id = 'ojt-ad-btn';
  btn.style.cssText = [
    'position:fixed',
    'right:12px',
    'bottom:calc(12px + env(safe-area-inset-bottom, 0px))',
    'z-index:9999',
    'padding:10px 14px',
    'border:none',
    'border-radius:999px',
    'background:#4f46e5',
    'color:#fff',
    'font-size:14px',
    'box-shadow:0 2px 8px rgba(0,0,0,.3)',
  ].join(';');

  const update = () => {
    if (ads.isAdFree()) {
      btn.textContent = 'Ad-free: ' + ads.minutesLeft() + ' min left';
      btn.disabled = true;
      btn.style.opacity = '0.7';
    } else {
      btn.textContent = 'Watch ad: 1 hour ad-free';
      btn.disabled = false;
      btn.style.opacity = '1';
    }
  };

  btn.addEventListener('click', () => ads.showRewarded());

  window.onOjtAdResult = (result) => {
    if (result === 'not_ready') {
      alert('Ad is still loading, try again in a moment.');
    }
    update();
  };

  document.body.appendChild(btn);
  update();
  setInterval(update, 30000);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', setupAdButton);
} else {
  setupAdButton();
}
