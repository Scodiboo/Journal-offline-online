package com.ojt.journal

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.webkit.JavascriptInterface
import android.widget.Toast
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileOutputStream

class OjtAndroidBridge(private val activity: MainActivity) {

    companion object {
        private const val DOWNLOAD_CHANNEL_ID = "ojt_downloads_v1"
    }

    @JavascriptInterface
    fun isAndroidApp(): Boolean = true

    @JavascriptInterface
    fun syncAlarms(payloadJson: String) {
        OjtAlarmScheduler.saveConfigAndSchedule(activity.applicationContext, payloadJson)
    }

    @JavascriptInterface
    fun scheduleSnooze(title: String, body: String, minutes: Int) {
        OjtAlarmScheduler.scheduleSnooze(activity.applicationContext, title, body, minutes)
    }

    @JavascriptInterface
    fun stopRingingAlarm() {
        val i = Intent(activity, OjtAlarmService::class.java).apply {
            action = OjtAlarmService.ACTION_DISMISS
        }
        activity.startService(i)
    }

    @JavascriptInterface
    fun testAlarm(tone: String) {
        val i = Intent(activity, OjtAlarmService::class.java).apply {
            action = OjtAlarmService.ACTION_START
            putExtra(OjtAlarmService.EXTRA_KIND, "test")
            putExtra(OjtAlarmService.EXTRA_TITLE, "Test Break & Lunch Alarm")
            putExtra(OjtAlarmService.EXTRA_BODY, "Your loud native Android OJT alarm is ringing!")
            putExtra(OjtAlarmService.EXTRA_SOUND_ENABLED, true)
            putExtra(OjtAlarmService.EXTRA_TONE, tone)
        }
        ContextCompat.startForegroundService(activity, i)
    }

    @JavascriptInterface
    fun saveExportedFile(base64Data: String, fileName: String, mimeType: String): Boolean {
        return try {
            val cleanBase64 = base64Data.substringAfter(",", base64Data)
            val bytes = Base64.decode(cleanBase64, Base64.DEFAULT)
            val safeName = fileName.replace(Regex("[^a-zA-Z0-9._-]"), "_")
            val resolvedMime = mimeType.ifBlank { "application/octet-stream" }
            val uri = writeBytesToDownloads(bytes, safeName, resolvedMime)

            activity.runOnUiThread {
                Toast.makeText(activity, "Saved $safeName to Downloads", Toast.LENGTH_LONG).show()
                if (uri != null) {
                    notifyAndPromptOpen(uri, safeName, resolvedMime)
                }
            }
            true
        } catch (e: Exception) {
            activity.runOnUiThread {
                Toast.makeText(activity, "Could not save file: ${e.message}", Toast.LENGTH_LONG).show()
            }
            false
        }
    }

    private fun writeBytesToDownloads(bytes: ByteArray, fileName: String, mimeType: String): Uri? {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, fileName)
                put(MediaStore.Downloads.MIME_TYPE, mimeType)
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val resolver = activity.contentResolver
            val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return null
            resolver.openOutputStream(uri)?.use { it.write(bytes) }
            values.clear()
            values.put(MediaStore.Downloads.IS_PENDING, 0)
            resolver.update(uri, values, null, null)
            return uri
        } else {
            @Suppress("DEPRECATION")
            val dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
            if (!dir.exists()) dir.mkdirs()
            val outFile = File(dir, fileName)
            FileOutputStream(outFile).use { it.write(bytes) }
            return FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", outFile)
        }
    }

    private fun notifyAndPromptOpen(uri: Uri, fileName: String, mimeType: String) {
        val nm = activity.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm.getNotificationChannel(DOWNLOAD_CHANNEL_ID) == null) {
            nm.createNotificationChannel(
                NotificationChannel(
                    DOWNLOAD_CHANNEL_ID,
                    "Exported OJT Reports",
                    NotificationManager.IMPORTANCE_DEFAULT
                )
            )
        }

        val viewIntent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, mimeType)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        val pi = PendingIntent.getActivity(
            activity,
            305,
            viewIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val notif = NotificationCompat.Builder(activity, DOWNLOAD_CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("Downloaded $fileName")
            .setContentText("Tap to open your exported OJT file")
            .setAutoCancel(true)
            .setContentIntent(pi)
            .build()
        nm.notify(305, notif)

        try {
            activity.startActivity(Intent.createChooser(viewIntent, "Open $fileName"))
        } catch (_: Exception) {
        }
    }
}
