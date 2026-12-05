package com.ojt.journal

import android.app.Activity
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.WebView
import com.google.android.gms.ads.AdError
import com.google.android.gms.ads.AdRequest
import com.google.android.gms.ads.FullScreenContentCallback
import com.google.android.gms.ads.LoadAdError
import com.google.android.gms.ads.MobileAds
import com.google.android.gms.ads.interstitial.InterstitialAd
import com.google.android.gms.ads.interstitial.InterstitialAdLoadCallback
import com.google.android.gms.ads.rewarded.RewardedAd
import com.google.android.gms.ads.rewarded.RewardedAdLoadCallback
import kotlin.random.Random

class OjtAdsBridge(
    private val activity: Activity,
    private val webView: WebView
) {
    companion object {
        private const val USE_TEST_ADS = false

        private const val TEST_REWARDED_ID = "ca-app-pub-3940256099942544/5224354917"
        private const val TEST_INTERSTITIAL_ID = "ca-app-pub-3940256099942544/1033173712"

        private const val REAL_REWARDED_ID = "ca-app-pub-4482068140906328/2603242796"
        private const val REAL_INTERSTITIAL_ID = "ca-app-pub-4482068140906328/6966615903"

        private const val PREFS = "ojt_ads"
        private const val KEY = "adFreeUntil"
        private const val ONE_HOUR_MS = 60L * 60L * 1000L
        private const val MAX_RETRIES = 3
        private const val MANUAL_WAIT_TIMEOUT_MS = 7000L

        private const val INITIAL_MIN_DELAY_MS = 45_000L
        private const val INITIAL_MAX_DELAY_MS = 105_000L
        private const val REPEAT_MIN_DELAY_MS = 120_000L
        private const val REPEAT_MAX_DELAY_MS = 270_000L
    }

    private var rewardedAd: RewardedAd? = null
    private var interstitialAd: InterstitialAd? = null
    private var loadingRewarded = false
    private var loadingInterstitial = false
    private var initialized = false
    private var retryRewardedCount = 0
    private var retryInterstitialCount = 0
    private var lastLoadError = ""

    private var serverAdFree = false
    private var randomAdsAllowed = false
    private var isForeground = true
    private var isShowingAd = false
    private var randomScheduled = false
    private var pendingManualShow = false

    private val mainHandler = Handler(Looper.getMainLooper())
    private val randomAdRunnable = Runnable { onRandomTimerElapsed() }
    private val manualWaitTimeoutRunnable = Runnable {
        if (pendingManualShow) {
            pendingManualShow = false
            notifyWeb(if (lastLoadError.isNotBlank()) "load_failed" else "not_ready")
        }
    }

    private val rewardedUnitId get() = if (USE_TEST_ADS) TEST_REWARDED_ID else REAL_REWARDED_ID
    private val interstitialUnitId
        get() = if (USE_TEST_ADS) TEST_INTERSTITIAL_ID else REAL_INTERSTITIAL_ID

    init {
        activity.runOnUiThread {
            MobileAds.initialize(activity) {
                initialized = true
                activity.runOnUiThread {
                    loadRewardedAd()
                    if (interstitialUnitId.isNotBlank()) {
                        loadInterstitialAd(interstitialUnitId)
                    }
                    scheduleNextRandomAd(initial = true)
                }
            }
        }
    }

    private fun loadRewardedAd() {
        if (loadingRewarded || rewardedAd != null) return
        loadingRewarded = true
        notifyWeb("loading")
        RewardedAd.load(
            activity,
            rewardedUnitId,
            AdRequest.Builder().build(),
            object : RewardedAdLoadCallback() {
                override fun onAdLoaded(ad: RewardedAd) {
                    rewardedAd = ad
                    loadingRewarded = false
                    retryRewardedCount = 0
                    lastLoadError = ""
                    if (pendingManualShow) {
                        pendingManualShow = false
                        mainHandler.removeCallbacks(manualWaitTimeoutRunnable)
                        showRewarded()
                        return
                    }
                    notifyWeb("loaded")
                }

                override fun onAdFailedToLoad(error: LoadAdError) {
                    rewardedAd = null
                    loadingRewarded = false
                    lastLoadError = formatLoadError(error)
                    if (interstitialUnitId.isBlank() &&
                        error.message.contains("format", ignoreCase = true)
                    ) {
                        loadInterstitialAd(rewardedUnitId)
                        return
                    }
                    if (pendingManualShow && interstitialAd != null) {
                        pendingManualShow = false
                        mainHandler.removeCallbacks(manualWaitTimeoutRunnable)
                        showRewarded()
                        return
                    }
                    if (pendingManualShow && !loadingInterstitial) {
                        pendingManualShow = false
                        mainHandler.removeCallbacks(manualWaitTimeoutRunnable)
                        notifyWeb("load_failed")
                    }
                    if (retryRewardedCount < MAX_RETRIES) {
                        val delayMs = 3000L * (1L shl retryRewardedCount)
                        retryRewardedCount++
                        mainHandler.postDelayed({ loadRewardedAd() }, delayMs)
                    }
                    notifyWeb("load_failed")
                }
            }
        )
    }

    private fun loadInterstitialAd(unitId: String) {
        if (unitId.isBlank() || loadingInterstitial || interstitialAd != null) return
        loadingInterstitial = true
        InterstitialAd.load(
            activity,
            unitId,
            AdRequest.Builder().build(),
            object : InterstitialAdLoadCallback() {
                override fun onAdLoaded(ad: InterstitialAd) {
                    interstitialAd = ad
                    loadingInterstitial = false
                    retryInterstitialCount = 0
                    if (rewardedAd == null) {
                        lastLoadError = ""
                    }
                    if (pendingManualShow) {
                        pendingManualShow = false
                        mainHandler.removeCallbacks(manualWaitTimeoutRunnable)
                        showRewarded()
                        return
                    }
                    notifyWeb("loaded")
                }

                override fun onAdFailedToLoad(error: LoadAdError) {
                    interstitialAd = null
                    loadingInterstitial = false
                    if (lastLoadError.isBlank()) {
                        lastLoadError = formatLoadError(error)
                    }
                    if (pendingManualShow && !loadingRewarded && rewardedAd == null) {
                        pendingManualShow = false
                        mainHandler.removeCallbacks(manualWaitTimeoutRunnable)
                        notifyWeb("load_failed")
                    }
                    if (retryInterstitialCount < MAX_RETRIES) {
                        val delayMs = 4000L * (1L shl retryInterstitialCount)
                        retryInterstitialCount++
                        mainHandler.postDelayed({ loadInterstitialAd(unitId) }, delayMs)
                    }
                    notifyWeb("load_failed")
                }
            }
        )
    }

    private fun formatLoadError(error: LoadAdError): String {
        return when (error.code) {
            AdRequest.ERROR_CODE_NO_FILL -> "No ad fill available right now (AdMob code 3: new ad units can take 1-2 hours or require test device/Play Store)."
            AdRequest.ERROR_CODE_NETWORK_ERROR -> "Network error while loading AdMob ad."
            AdRequest.ERROR_CODE_INVALID_REQUEST -> "Invalid AdMob request (${error.message})."
            else -> "AdMob load error ${error.code}: ${error.message}"
        }
    }

    private fun adFreeUntil(): Long =
        activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getLong(KEY, 0L)

    private fun hasAnyAdFreeBypass(): Boolean =
        serverAdFree || System.currentTimeMillis() < adFreeUntil()

    private fun notifyWeb(result: String) {
        webView.post {
            webView.evaluateJavascript(
                "window.onOjtAdResult && window.onOjtAdResult('$result')", null
            )
        }
    }

    private fun scheduleNextRandomAd(initial: Boolean = false) {
        mainHandler.removeCallbacks(randomAdRunnable)
        randomScheduled = false
        if (!isForeground || !randomAdsAllowed || hasAnyAdFreeBypass()) return

        val delayMs = if (initial) {
            Random.nextLong(INITIAL_MIN_DELAY_MS, INITIAL_MAX_DELAY_MS + 1)
        } else {
            Random.nextLong(REPEAT_MIN_DELAY_MS, REPEAT_MAX_DELAY_MS + 1)
        }
        randomScheduled = true
        mainHandler.postDelayed(randomAdRunnable, delayMs)
    }

    private fun onRandomTimerElapsed() {
        randomScheduled = false
        if (!isForeground || !randomAdsAllowed || hasAnyAdFreeBypass() || isShowingAd || activity.isFinishing) {
            scheduleNextRandomAd(initial = false)
            return
        }

        val inter = interstitialAd
        if (inter != null) {
            isShowingAd = true
            inter.fullScreenContentCallback = object : FullScreenContentCallback() {
                override fun onAdDismissedFullScreenContent() {
                    interstitialAd = null
                    isShowingAd = false
                    val nextUnit = if (interstitialUnitId.isNotBlank()) interstitialUnitId else rewardedUnitId
                    loadInterstitialAd(nextUnit)
                    scheduleNextRandomAd(initial = false)
                }

                override fun onAdFailedToShowFullScreenContent(error: AdError) {
                    interstitialAd = null
                    isShowingAd = false
                    val nextUnit = if (interstitialUnitId.isNotBlank()) interstitialUnitId else rewardedUnitId
                    loadInterstitialAd(nextUnit)
                    scheduleNextRandomAd(initial = false)
                }
            }
            inter.show(activity)
            return
        }

        val rew = rewardedAd
        if (rew != null) {
            isShowingAd = true
            rew.fullScreenContentCallback = object : FullScreenContentCallback() {
                override fun onAdDismissedFullScreenContent() {
                    rewardedAd = null
                    isShowingAd = false
                    loadRewardedAd()
                    scheduleNextRandomAd(initial = false)
                }

                override fun onAdFailedToShowFullScreenContent(error: AdError) {
                    rewardedAd = null
                    isShowingAd = false
                    loadRewardedAd()
                    scheduleNextRandomAd(initial = false)
                }
            }
            rew.show(activity) {
                // Random automatic ad view does not auto-grant manual 1h button pass
            }
            return
        }

        loadRewardedAd()
        if (interstitialUnitId.isNotBlank()) {
            loadInterstitialAd(interstitialUnitId)
        }
        scheduleNextRandomAd(initial = false)
    }

    fun setForeground(foreground: Boolean) {
        activity.runOnUiThread {
            isForeground = foreground
            if (foreground) {
                if (rewardedAd == null || (interstitialUnitId.isNotBlank() && interstitialAd == null)) {
                    retryRewardedCount = 0
                    retryInterstitialCount = 0
                    loadRewardedAd()
                    if (interstitialUnitId.isNotBlank()) {
                        loadInterstitialAd(interstitialUnitId)
                    }
                }
                if (!randomScheduled && randomAdsAllowed && !hasAnyAdFreeBypass()) {
                    scheduleNextRandomAd(initial = false)
                }
            } else {
                pendingManualShow = false
                mainHandler.removeCallbacks(manualWaitTimeoutRunnable)
                mainHandler.removeCallbacks(randomAdRunnable)
                randomScheduled = false
            }
        }
    }

    fun destroy() {
        mainHandler.removeCallbacksAndMessages(null)
    }

    @JavascriptInterface
    fun isAdFree(): Boolean = System.currentTimeMillis() < adFreeUntil()

    @JavascriptInterface
    fun minutesLeft(): Int {
        val ms = adFreeUntil() - System.currentTimeMillis()
        return if (ms <= 0) 0 else ((ms + 59_999) / 60_000).toInt()
    }

    @JavascriptInterface
    fun isReady(): Boolean = rewardedAd != null || interstitialAd != null

    @JavascriptInterface
    fun isLoading(): Boolean = loadingRewarded || loadingInterstitial

    @JavascriptInterface
    fun getLastError(): String = lastLoadError

    @JavascriptInterface
    fun setServerAdFree(adFree: Boolean) {
        activity.runOnUiThread {
            serverAdFree = adFree
            if (adFree) {
                mainHandler.removeCallbacks(randomAdRunnable)
                randomScheduled = false
            } else if (!randomScheduled && isForeground && randomAdsAllowed) {
                scheduleNextRandomAd(initial = true)
            }
        }
    }

    @JavascriptInterface
    fun setRandomAdsAllowed(allowed: Boolean) {
        activity.runOnUiThread {
            randomAdsAllowed = allowed
            if (allowed && isForeground && !hasAnyAdFreeBypass()) {
                if (!randomScheduled) {
                    scheduleNextRandomAd(initial = true)
                }
            } else {
                mainHandler.removeCallbacks(randomAdRunnable)
                randomScheduled = false
            }
        }
    }

    @JavascriptInterface
    fun refreshAd() {
        activity.runOnUiThread {
            retryRewardedCount = 0
            retryInterstitialCount = 0
            if (!initialized) {
                MobileAds.initialize(activity) {
                    initialized = true
                    activity.runOnUiThread {
                        loadRewardedAd()
                        if (interstitialUnitId.isNotBlank()) loadInterstitialAd(interstitialUnitId)
                    }
                }
            } else {
                loadRewardedAd()
                if (interstitialUnitId.isNotBlank()) loadInterstitialAd(interstitialUnitId)
            }
        }
    }

    @JavascriptInterface
    fun showRewarded() {
        activity.runOnUiThread {
            val ad = rewardedAd
            if (ad != null) {
                pendingManualShow = false
                mainHandler.removeCallbacks(manualWaitTimeoutRunnable)
                isShowingAd = true
                ad.fullScreenContentCallback = object : FullScreenContentCallback() {
                    override fun onAdDismissedFullScreenContent() {
                        rewardedAd = null
                        isShowingAd = false
                        loadRewardedAd()
                        notifyWeb("dismissed")
                    }

                    override fun onAdFailedToShowFullScreenContent(error: AdError) {
                        rewardedAd = null
                        isShowingAd = false
                        loadRewardedAd()
                        notifyWeb("failed")
                    }
                }

                ad.show(activity) {
                    val until = System.currentTimeMillis() + ONE_HOUR_MS
                    activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                        .edit().putLong(KEY, until).apply()
                    mainHandler.removeCallbacks(randomAdRunnable)
                    randomScheduled = false
                    notifyWeb("rewarded")
                }
                return@runOnUiThread
            }

            val inter = interstitialAd
            if (inter != null) {
                pendingManualShow = false
                mainHandler.removeCallbacks(manualWaitTimeoutRunnable)
                isShowingAd = true
                inter.fullScreenContentCallback = object : FullScreenContentCallback() {
                    override fun onAdDismissedFullScreenContent() {
                        interstitialAd = null
                        isShowingAd = false
                        val until = System.currentTimeMillis() + ONE_HOUR_MS
                        activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                            .edit().putLong(KEY, until).apply()
                        loadInterstitialAd(if (interstitialUnitId.isNotBlank()) interstitialUnitId else rewardedUnitId)
                        notifyWeb("rewarded")
                    }

                    override fun onAdFailedToShowFullScreenContent(error: AdError) {
                        interstitialAd = null
                        isShowingAd = false
                        loadInterstitialAd(if (interstitialUnitId.isNotBlank()) interstitialUnitId else rewardedUnitId)
                        notifyWeb("failed")
                    }
                }
                inter.show(activity)
                return@runOnUiThread
            }

            pendingManualShow = true
            retryRewardedCount = 0
            retryInterstitialCount = 0
            mainHandler.removeCallbacks(manualWaitTimeoutRunnable)
            mainHandler.postDelayed(manualWaitTimeoutRunnable, MANUAL_WAIT_TIMEOUT_MS)

            if (!initialized) {
                MobileAds.initialize(activity) {
                    initialized = true
                    activity.runOnUiThread {
                        loadRewardedAd()
                        if (interstitialUnitId.isNotBlank()) loadInterstitialAd(interstitialUnitId)
                    }
                }
            } else {
                loadRewardedAd()
                if (interstitialUnitId.isNotBlank()) loadInterstitialAd(interstitialUnitId)
            }
            notifyWeb("waiting")
        }
    }
}
