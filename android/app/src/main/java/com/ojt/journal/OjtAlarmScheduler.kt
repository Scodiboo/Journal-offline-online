package com.ojt.journal

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Locale

object OjtAlarmScheduler {
    private const val PREFS_NAME = "ojt_alarm_prefs"
    private const val KEY_PAYLOAD = "alarms_payload_json"

    const val REQ_BREAK = 101
    const val REQ_LUNCH = 102
    const val REQ_AFTERNOON = 103
    const val REQ_REMINDER = 104
    const val REQ_SNOOZE = 105

    fun saveConfigAndSchedule(context: Context, payloadJson: String) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_PAYLOAD, payloadJson)
            .apply()
        scheduleFromJson(context, payloadJson)
    }

    fun rescheduleFromPrefs(context: Context) {
        val raw = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getString(KEY_PAYLOAD, null) ?: return
        scheduleFromJson(context, raw)
    }

    private fun scheduleFromJson(context: Context, payloadJson: String) {
        cancelSlot(context, REQ_BREAK)
        cancelSlot(context, REQ_LUNCH)
        cancelSlot(context, REQ_AFTERNOON)
        cancelSlot(context, REQ_REMINDER)

        val root = try {
            JSONObject(payloadJson)
        } catch (_: Exception) {
            return
        }

        val alarms = root.optJSONObject("alarms") ?: return
        val settings = root.optJSONObject("settings") ?: JSONObject()

        val workingDaysOnly = alarms.optBoolean("working_days_only", false)
        val soundEnabled = alarms.optBoolean("sound_enabled", true)
        val soundTone = alarms.optString("sound_tone", "loud_ring")

        val workingDays = parseWorkingDays(settings.optJSONArray("working_days"))
        val holidayDates = parseHolidayDates(settings.optJSONArray("holidays"))

        if (alarms.optBoolean("break_enabled", false)) {
            val timeStr = alarms.optString("break_time", "")
            val mins = alarms.optInt("break_minutes", 15).coerceAtLeast(1)
            scheduleNextMatch(
                context = context,
                requestCode = REQ_BREAK,
                kind = "break",
                timeStr = timeStr,
                title = "Break Time!",
                body = "It is ${format12h(timeStr)} — take your ${mins}-minute break.",
                workingDaysOnly = workingDaysOnly,
                workingDays = workingDays,
                holidayDates = holidayDates,
                soundEnabled = soundEnabled,
                soundTone = soundTone
            )
        }

        if (alarms.optBoolean("lunch_enabled", false)) {
            val timeStr = alarms.optString("lunch_time", "")
            val mins = settings.optInt("lunch_minutes", 60).coerceAtLeast(1)
            scheduleNextMatch(
                context = context,
                requestCode = REQ_LUNCH,
                kind = "lunch",
                timeStr = timeStr,
                title = "Lunch Break!",
                body = "It is ${format12h(timeStr)} — enjoy your ${mins}-minute lunch break.",
                workingDaysOnly = workingDaysOnly,
                workingDays = workingDays,
                holidayDates = holidayDates,
                soundEnabled = soundEnabled,
                soundTone = soundTone
            )
        }

        if (alarms.optBoolean("afternoon_enabled", false)) {
            val timeStr = alarms.optString("afternoon_time", "")
            val mins = alarms.optInt("afternoon_minutes", 15).coerceAtLeast(1)
            scheduleNextMatch(
                context = context,
                requestCode = REQ_AFTERNOON,
                kind = "afternoon",
                timeStr = timeStr,
                title = "Afternoon Break!",
                body = "It is ${format12h(timeStr)} — take your ${mins}-minute afternoon break.",
                workingDaysOnly = workingDaysOnly,
                workingDays = workingDays,
                holidayDates = holidayDates,
                soundEnabled = soundEnabled,
                soundTone = soundTone
            )
        }

        if (settings.optBoolean("reminder_enabled", false)) {
            val timeStr = settings.optString("reminder_time", "")
            scheduleNextMatch(
                context = context,
                requestCode = REQ_REMINDER,
                kind = "reminder",
                timeStr = timeStr,
                title = "OJT Journal Reminder",
                body = "Don't forget to log today's OJT hours and journal before heading out!",
                workingDaysOnly = workingDaysOnly,
                workingDays = workingDays,
                holidayDates = holidayDates,
                soundEnabled = soundEnabled,
                soundTone = soundTone
            )
        }
    }

    fun scheduleSnooze(context: Context, title: String, body: String, minutes: Int) {
        val triggerAtMs = System.currentTimeMillis() + minutes.coerceAtLeast(1) * 60_000L
        val raw = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getString(KEY_PAYLOAD, null)
        var soundTone = "loud_ring"
        var soundEnabled = true
        if (raw != null) {
            try {
                val alarms = JSONObject(raw).optJSONObject("alarms")
                if (alarms != null) {
                    soundEnabled = alarms.optBoolean("sound_enabled", true)
                    soundTone = alarms.optString("sound_tone", "loud_ring")
                }
            } catch (_: Exception) {
            }
        }
        setExactAlarmClock(
            context = context,
            requestCode = REQ_SNOOZE,
            triggerAtMs = triggerAtMs,
            kind = "snooze",
            title = title,
            body = body,
            soundEnabled = soundEnabled,
            soundTone = soundTone
        )
    }

    private fun scheduleNextMatch(
        context: Context,
        requestCode: Int,
        kind: String,
        timeStr: String,
        title: String,
        body: String,
        workingDaysOnly: Boolean,
        workingDays: Set<Int>,
        holidayDates: Set<String>,
        soundEnabled: Boolean,
        soundTone: String
    ) {
        val hm = parseHHMM(timeStr) ?: return
        val nowMs = System.currentTimeMillis()
        val isoFmt = SimpleDateFormat("yyyy-MM-dd", Locale.US)

        for (dayOffset in 0..14) {
            val cal = Calendar.getInstance()
            cal.add(Calendar.DAY_OF_YEAR, dayOffset)
            cal.set(Calendar.HOUR_OF_DAY, hm.first)
            cal.set(Calendar.MINUTE, hm.second)
            cal.set(Calendar.SECOND, 0)
            cal.set(Calendar.MILLISECOND, 0)

            if (cal.timeInMillis <= nowMs + 1000L) continue

            if (workingDaysOnly) {
                val jsWeekday = cal.get(Calendar.DAY_OF_WEEK) - 1 // 0=Sun..6=Sat
                if (!workingDays.contains(jsWeekday)) continue
                val dateIso = isoFmt.format(cal.time)
                if (holidayDates.contains(dateIso)) continue
            }

            setExactAlarmClock(
                context = context,
                requestCode = requestCode,
                triggerAtMs = cal.timeInMillis,
                kind = kind,
                title = title,
                body = body,
                soundEnabled = soundEnabled,
                soundTone = soundTone
            )
            return
        }
    }

    private fun setExactAlarmClock(
        context: Context,
        requestCode: Int,
        triggerAtMs: Long,
        kind: String,
        title: String,
        body: String,
        soundEnabled: Boolean,
        soundTone: String
    ) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return

        val alarmIntent = Intent(context, OjtAlarmReceiver::class.java).apply {
            putExtra(OjtAlarmService.EXTRA_KIND, kind)
            putExtra(OjtAlarmService.EXTRA_TITLE, title)
            putExtra(OjtAlarmService.EXTRA_BODY, body)
            putExtra(OjtAlarmService.EXTRA_SOUND_ENABLED, soundEnabled)
            putExtra(OjtAlarmService.EXTRA_TONE, soundTone)
        }
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val alarmPi = PendingIntent.getBroadcast(context, requestCode, alarmIntent, flags)

        val showIntent = Intent(context, MainActivity::class.java)
        val showPi = PendingIntent.getActivity(context, 0, showIntent, flags)

        try {
            val info = AlarmManager.AlarmClockInfo(triggerAtMs, showPi)
            am.setAlarmClock(info, alarmPi)
        } catch (_: SecurityException) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, alarmPi)
                } else {
                    am.set(AlarmManager.RTC_WAKEUP, triggerAtMs, alarmPi)
                }
            } catch (_: Exception) {
            }
        }
    }

    private fun cancelSlot(context: Context, requestCode: Int) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
        val intent = Intent(context, OjtAlarmReceiver::class.java)
        val pi = PendingIntent.getBroadcast(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE
        )
        if (pi != null) {
            am.cancel(pi)
            pi.cancel()
        }
    }

    private fun parseWorkingDays(arr: JSONArray?): Set<Int> {
        if (arr == null || arr.length() == 0) return setOf(1, 2, 3, 4, 5)
        val set = mutableSetOf<Int>()
        for (i in 0 until arr.length()) {
            set.add(arr.optInt(i, -1))
        }
        set.remove(-1)
        return if (set.isEmpty()) setOf(1, 2, 3, 4, 5) else set
    }

    private fun parseHolidayDates(arr: JSONArray?): Set<String> {
        if (arr == null || arr.length() == 0) return emptySet()
        val set = mutableSetOf<String>()
        for (i in 0 until arr.length()) {
            val item = arr.opt(i)
            when (item) {
                is String -> if (item.isNotBlank()) set.add(item.trim())
                is JSONObject -> {
                    val d = item.optString("date", "")
                    if (d.isNotBlank()) set.add(d.trim())
                }
            }
        }
        return set
    }

    private fun parseHHMM(raw: String): Pair<Int, Int>? {
        val parts = raw.trim().split(":")
        if (parts.size < 2) return null
        val h = parts[0].toIntOrNull() ?: return null
        val m = parts[1].toIntOrNull() ?: return null
        if (h !in 0..23 || m !in 0..59) return null
        return Pair(h, m)
    }

    private fun format12h(raw: String): String {
        val hm = parseHHMM(raw) ?: return raw
        val ampm = if (hm.first >= 12) "PM" else "AM"
        val hr12 = if (hm.first % 12 == 0) 12 else hm.first % 12
        return String.format(Locale.US, "%d:%02d %s", hr12, hm.second, ampm)
    }
}
