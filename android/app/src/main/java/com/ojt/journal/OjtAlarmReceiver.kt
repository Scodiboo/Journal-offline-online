package com.ojt.journal

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.content.ContextCompat

class OjtAlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val kind = intent.getStringExtra(OjtAlarmService.EXTRA_KIND) ?: "break"
        val title = intent.getStringExtra(OjtAlarmService.EXTRA_TITLE) ?: "OJT Break Alarm"
        val body = intent.getStringExtra(OjtAlarmService.EXTRA_BODY) ?: "Your OJT break alarm is ringing!"
        val soundEnabled = intent.getBooleanExtra(OjtAlarmService.EXTRA_SOUND_ENABLED, true)
        val tone = intent.getStringExtra(OjtAlarmService.EXTRA_TONE) ?: "loud_ring"

        if (kind != "snooze" && kind != "test") {
            OjtAlarmScheduler.rescheduleFromPrefs(context)
        }

        val serviceIntent = Intent(context, OjtAlarmService::class.java).apply {
            action = OjtAlarmService.ACTION_START
            putExtra(OjtAlarmService.EXTRA_KIND, kind)
            putExtra(OjtAlarmService.EXTRA_TITLE, title)
            putExtra(OjtAlarmService.EXTRA_BODY, body)
            putExtra(OjtAlarmService.EXTRA_SOUND_ENABLED, soundEnabled)
            putExtra(OjtAlarmService.EXTRA_TONE, tone)
        }
        ContextCompat.startForegroundService(context, serviceIntent)
    }
}
