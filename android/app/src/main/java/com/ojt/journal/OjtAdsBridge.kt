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
import com.google.android.gms.ads.rewarded.RewardedAd
import com.google.android.gms.ads.rewarded.RewardedAdLoadCallback

class OjtAdsBridge(
    private val activity: Activity,
    private val webView: WebView
) {
    companion object {
        private const val TEST_ID = "ca-app-pub-3940256099942544/5224354917"
        private const val REAL_ID = "ca-app-pub-4482068140906328/2603242796"

        private const val PREFS = "ojt_ads"
        private const val KEY = "adFreeUntil"
        private const val ONE_HOUR_MS = 60L * 60L * 1000L
        private const val MAX_RETRIES = 3
    }

    private var rewardedAd: RewardedAd? = null
    private var loading = false
    private var initialized = false
    private var retryCount = 0
    private val mainHandler = Handler(Looper.getMainLooper())

    private val adUnitId get() = if (BuildConfig.DEBUG) TEST_ID else REAL_ID

    init {
        activity.runOnUiThread {
            MobileAds.initialize(activity) {
                initialized = true
                activity.runOnUiThread { loadAd() }
            }
        }
    }

    private fun loadAd() {
        if (loading || rewardedAd != null) return
        loading = true
        RewardedAd.load(
            activity,
            adUnitId,
            AdRequest.Builder().build(),
            object : RewardedAdLoadCallback() {
                override fun onAdLoaded(ad: RewardedAd) {
                    rewardedAd = ad
                    loading = false
                    retryCount = 0
                    notifyWeb("loaded")
                }

                override fun onAdFailedToLoad(error: LoadAdError) {
                    rewardedAd = null
                    loading = false
                    if (retryCount < MAX_RETRIES) {
                        val delayMs = 3000L * (1L shl retryCount)
                        retryCount++
                        mainHandler.postDelayed({ loadAd() }, delayMs)
                    }
                    notifyWeb("load_failed")
                }
            }
        )
    }

    private fun adFreeUntil(): Long =
        activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getLong(KEY, 0L)

    private fun notifyWeb(result: String) {
        webView.post {
            webView.evaluateJavascript(
                "window.onOjtAdResult && window.onOjtAdResult('$result')", null
            )
        }
    }

    @JavascriptInterface
    fun isAdFree(): Boolean = System.currentTimeMillis() < adFreeUntil()

    @JavascriptInterface
    fun minutesLeft(): Int {
        val ms = adFreeUntil() - System.currentTimeMillis()
        return if (ms <= 0) 0 else ((ms + 59_999) / 60_000).toInt()
    }

    @JavascriptInterface
    fun isReady(): Boolean = rewardedAd != null

    @JavascriptInterface
    fun refreshAd() {
        activity.runOnUiThread {
            retryCount = 0
            if (!initialized) {
                MobileAds.initialize(activity) {
                    initialized = true
                    activity.runOnUiThread { loadAd() }
                }
            } else {
                loadAd()
            }
        }
    }

    @JavascriptInterface
    fun showRewarded() {
        activity.runOnUiThread {
            val ad = rewardedAd
            if (ad == null) {
                retryCount = 0
                loadAd()
                notifyWeb("not_ready")
                return@runOnUiThread
            }

            ad.fullScreenContentCallback = object : FullScreenContentCallback() {
                override fun onAdDismissedFullScreenContent() {
                    rewardedAd = null
                    loadAd()
                    notifyWeb("dismissed")
                }

                override fun onAdFailedToShowFullScreenContent(error: AdError) {
                    rewardedAd = null
                    loadAd()
                    notifyWeb("failed")
                }
            }

            ad.show(activity) {
                val until = System.currentTimeMillis() + ONE_HOUR_MS
                activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                    .edit().putLong(KEY, until).apply()
                notifyWeb("rewarded")
            }
        }
    }
}
