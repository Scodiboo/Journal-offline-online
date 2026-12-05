package com.ojt.journal

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class OjtBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        if (
            action == Intent.ACTION_BOOT_COMPLETED ||
            action == Intent.ACTION_TIME_CHANGED ||
            action == Intent.ACTION_TIMEZONE_CHANGED ||
            action == "android.intent.action.QUICKBOOT_POWERON"
        ) {
            OjtAlarmScheduler.rescheduleFromPrefs(context)
        }
    }
}
