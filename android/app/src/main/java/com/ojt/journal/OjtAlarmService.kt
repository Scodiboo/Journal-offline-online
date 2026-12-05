package com.ojt.journal

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.media.ToneGenerator
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

class OjtAlarmService : Service() {

    companion object {
        const val CHANNEL_ID = "ojt_alarm_channel_v1"
        const val ALARM_NOTIF_ID = 7001
        const val ACTION_START = "com.ojt.journal.ACTION_START_ALARM"
        const val ACTION_DISMISS = "com.ojt.journal.ACTION_DISMISS_ALARM"
        const val ACTION_SNOOZE = "com.ojt.journal.ACTION_SNOOZE_ALARM"
        const val ACTION_ALARM_DISMISSED = "com.ojt.journal.ACTION_ALARM_DISMISSED"

        const val EXTRA_KIND = "kind"
        const val EXTRA_TITLE = "title"
        const val EXTRA_BODY = "body"
        const val EXTRA_SOUND_ENABLED = "sound_enabled"
        const val EXTRA_TONE = "tone"
    }

    private val handler = Handler(Looper.getMainLooper())
    private var mediaPlayer: MediaPlayer? = null
    private var toneGenerator: ToneGenerator? = null
    private var toneRunnable: Runnable? = null
    private var autoStopRunnable: Runnable? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var currentTitle: String = "OJT Break Alarm"
    private var currentBody: String = "Your OJT break alarm is ringing!"

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_DISMISS -> {
                stopAllOutputs()
                sendBroadcast(Intent(ACTION_ALARM_DISMISSED).setPackage(packageName))
                ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }

            ACTION_SNOOZE -> {
                val title = intent.getStringExtra(EXTRA_TITLE) ?: currentTitle
                val body = intent.getStringExtra(EXTRA_BODY) ?: currentBody
                stopAllOutputs()
                OjtAlarmScheduler.scheduleSnooze(this, title, body, 5)
                sendBroadcast(Intent(ACTION_ALARM_DISMISSED).setPackage(packageName))
                ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }

            else -> {
                currentTitle = intent?.getStringExtra(EXTRA_TITLE) ?: "OJT Break Alarm"
                currentBody = intent?.getStringExtra(EXTRA_BODY) ?: "Your OJT break alarm is ringing!"
                val soundEnabled = intent?.getBooleanExtra(EXTRA_SOUND_ENABLED, true) ?: true

                ensureAlarmChannel()
                acquireWakeLock()

                val notification = buildAlarmNotification(currentTitle, currentBody)
                val fgType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                } else {
                    0
                }
                ServiceCompat.startForeground(this, ALARM_NOTIF_ID, notification, fgType)

                stopAudioAndVibrationOnly()
                if (soundEnabled) {
                    startLoudAlarmAudio()
                    startContinuousVibration()
                }

                // Launch lockscreen ringing screen directly when ringing
                val fullIntent = Intent(this, AlarmRingingActivity::class.java).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                    putExtra(EXTRA_TITLE, currentTitle)
                    putExtra(EXTRA_BODY, currentBody)
                }
                try {
                    startActivity(fullIntent)
                } catch (_: Exception) {
                }

                autoStopRunnable?.let { handler.removeCallbacks(it) }
                autoStopRunnable = Runnable {
                    stopAllOutputs()
                    sendBroadcast(Intent(ACTION_ALARM_DISMISSED).setPackage(packageName))
                    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
                    stopSelf()
                }
                handler.postDelayed(autoStopRunnable!!, 5 * 60_000L)
                return START_NOT_STICKY
            }
        }
    }

    private fun ensureAlarmChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (nm.getNotificationChannel(CHANNEL_ID) == null) {
                val ch = NotificationChannel(
                    CHANNEL_ID,
                    "OJT Break & Lunch Alarms",
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = "Loud exact alarms for OJT break and lunch times"
                    setSound(null, null)
                    enableVibration(true)
                    lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                    setBypassDnd(true)
                }
                nm.createNotificationChannel(ch)
            }
        }
    }

    private fun buildAlarmNotification(title: String, body: String): Notification {
        val piFlags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE

        val fullScreenIntent = Intent(this, AlarmRingingActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            putExtra(EXTRA_TITLE, title)
            putExtra(EXTRA_BODY, body)
        }
        val fullScreenPi = PendingIntent.getActivity(this, 201, fullScreenIntent, piFlags)

        val dismissIntent = Intent(this, OjtAlarmService::class.java).apply {
            action = ACTION_DISMISS
        }
        val dismissPi = PendingIntent.getService(this, 202, dismissIntent, piFlags)

        val snoozeIntent = Intent(this, OjtAlarmService::class.java).apply {
            action = ACTION_SNOOZE
            putExtra(EXTRA_TITLE, title)
            putExtra(EXTRA_BODY, body)
        }
        val snoozePi = PendingIntent.getService(this, 203, snoozeIntent, piFlags)

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(body)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setAutoCancel(false)
            .setContentIntent(fullScreenPi)
            .setFullScreenIntent(fullScreenPi, true)
            .addAction(0, "Dismiss", dismissPi)
            .addAction(0, "Snooze 5 min", snoozePi)
            .build()
    }

    private fun startLoudAlarmAudio() {
        try {
            val am = getSystemService(Context.AUDIO_SERVICE) as? AudioManager
            if (am != null) {
                val maxVol = am.getStreamMaxVolume(AudioManager.STREAM_ALARM)
                val curVol = am.getStreamVolume(AudioManager.STREAM_ALARM)
                if (maxVol > 0 && curVol < (maxVol * 0.7).toInt()) {
                    try {
                        am.setStreamVolume(AudioManager.STREAM_ALARM, (maxVol * 0.85).toInt(), 0)
                    } catch (_: SecurityException) {
                    }
                }
            }

            val alarmUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
                ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
                ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)

            if (alarmUri != null) {
                val attrs = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()
                val mp = MediaPlayer()
                mp.setDataSource(this, alarmUri)
                mp.setAudioAttributes(attrs)
                mp.isLooping = true
                mp.setVolume(1.0f, 1.0f)
                mp.prepare()
                mp.start()
                mediaPlayer = mp
                return
            }
        } catch (_: Exception) {
            mediaPlayer?.release()
            mediaPlayer = null
        }

        // Fallback: loud continuous alarm tone generator on STREAM_ALARM
        try {
            val tg = ToneGenerator(AudioManager.STREAM_ALARM, 100)
            toneGenerator = tg
            val r = object : Runnable {
                override fun run() {
                    try {
                        tg.startTone(ToneGenerator.TONE_CDMA_EMERGENCY_RINGBACK, 750)
                    } catch (_: Exception) {
                    }
                    handler.postDelayed(this, 950L)
                }
            }
            toneRunnable = r
            handler.post(r)
        } catch (_: Exception) {
        }
    }

    private fun startContinuousVibration() {
        val pattern = longArrayOf(0L, 600L, 200L, 600L, 200L)
        try {
            val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val vm = getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
                vm?.defaultVibrator
            } else {
                @Suppress("DEPRECATION")
                getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
            } ?: return

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vibrator.vibrate(VibrationEffect.createWaveform(pattern, 0))
            } else {
                @Suppress("DEPRECATION")
                vibrator.vibrate(pattern, 0)
            }
        } catch (_: Exception) {
        }
    }

    private fun stopVibration() {
        try {
            val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val vm = getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
                vm?.defaultVibrator
            } else {
                @Suppress("DEPRECATION")
                getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
            }
            vibrator?.cancel()
        } catch (_: Exception) {
        }
    }

    private fun acquireWakeLock() {
        try {
            if (wakeLock == null) {
                val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "OjtJournal:AlarmWakeLock")
            }
            if (wakeLock?.isHeld == false) {
                wakeLock?.acquire(5 * 60_000L + 15_000L)
            }
        } catch (_: Exception) {
        }
    }

    private fun stopAudioAndVibrationOnly() {
        toneRunnable?.let { handler.removeCallbacks(it) }
        toneRunnable = null
        try {
            toneGenerator?.stopTone()
            toneGenerator?.release()
        } catch (_: Exception) {
        }
        toneGenerator = null

        try {
            mediaPlayer?.stop()
            mediaPlayer?.release()
        } catch (_: Exception) {
        }
        mediaPlayer = null
        stopVibration()
    }

    private fun stopAllOutputs() {
        autoStopRunnable?.let { handler.removeCallbacks(it) }
        autoStopRunnable = null
        stopAudioAndVibrationOnly()
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (_: Exception) {
        }
    }

    override fun onDestroy() {
        stopAllOutputs()
        super.onDestroy()
    }
}
