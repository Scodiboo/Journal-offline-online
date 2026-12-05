package com.ojt.journal

import android.app.Activity
import android.content.Context
import android.webkit.JavascriptInterface
import android.webkit.WebView
import com.google.android.gms.ads.AdError
import com.google.android.gms.ads.AdRequest
import com.google.android.gms.ads.FullScreenContentCallback
import com.google.android.gms.ads.LoadAdError
import com.google.android.gms.ads.rewarded.RewardedAd
import com.google.android.gms.ads.rewarded.RewardedAdLoadCallback

class OjtAdsBridge(
    private val activity: Activity,
    private val webView: WebView
) {
    companion object {
        // Set to false ONLY for the version you publish
        private const val USE_TEST_ADS = true

        private const val TEST_ID = "ca-app-pub-3940256099942544/5224354917"
        private const val REAL_ID = "ca-app-pub-4482068140906328/2603242796"

        private const val PREFS = "ojt_ads"
        private const val KEY = "adFreeUntil"
        private const val ONE_HOUR_MS = 60L * 60L * 1000L
    }

    private var rewardedAd: RewardedAd? = null
    private var loading = false

    private val adUnitId get() = if (USE_TEST_ADS) TEST_ID else REAL_ID

    init {
        activity.runOnUiThread { loadAd() }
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
                }

                override fun onAdFailedToLoad(error: LoadAdError) {
                    rewardedAd = null
                    loading = false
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
    fun showRewarded() {
        activity.runOnUiThread {
            val ad = rewardedAd
            if (ad == null) {
                loadAd()
                notifyWeb("not_ready")
                return@runOnUiThread
            }

            ad.fullScreenContentCallback = object : FullScreenContentCallback() {
                override fun onAdDismissedFullScreenContent() {
                    rewardedAd = null
                    loadAd()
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
