package com.ojt.journal

import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class AlarmRingingActivity : AppCompatActivity() {

    private val dismissReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            finish()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
            val km = getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
            km?.requestDismissKeyguard(this, null)
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(
                WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
                    WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON or
                    WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
            )
        }

        val titleText = intent.getStringExtra(OjtAlarmService.EXTRA_TITLE) ?: "OJT Break Alarm"
        val bodyText = intent.getStringExtra(OjtAlarmService.EXTRA_BODY) ?: "Time for your OJT break!"

        val dp = { v: Int -> (v * resources.displayMetrics.density).toInt() }

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setBackgroundColor(Color.parseColor("#1E0B16"))
            setPadding(dp(28), dp(48), dp(28), dp(48))
        }

        ViewCompat.setOnApplyWindowInsetsListener(root) { view, windowInsets ->
            val insets = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars())
            view.setPadding(
                dp(28) + insets.left,
                dp(48) + insets.top,
                dp(28) + insets.right,
                dp(48) + insets.bottom
            )
            WindowInsetsCompat.CONSUMED
        }

        val kickerView = TextView(this).apply {
            text = "OJT DIGITAL JOURNAL ALARM"
            textSize = 13f
            setTextColor(Color.parseColor("#F472B6"))
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
            setPadding(0, 0, 0, dp(12))
        }

        val titleView = TextView(this).apply {
            text = titleText
            textSize = 32f
            setTextColor(Color.WHITE)
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER
            setPadding(0, 0, 0, dp(12))
        }

        val bodyView = TextView(this).apply {
            text = bodyText
            textSize = 17f
            setTextColor(Color.parseColor("#FBCFE8"))
            gravity = Gravity.CENTER
            setPadding(0, 0, 0, dp(36))
        }

        val dismissBtn = Button(this).apply {
            text = "DISMISS ALARM"
            textSize = 16f
            setTextColor(Color.WHITE)
            typeface = Typeface.DEFAULT_BOLD
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#DB2777"))
                cornerRadius = dp(14).toFloat()
            }
            setPadding(dp(24), dp(18), dp(24), dp(18))
            setOnClickListener {
                startService(
                    Intent(this@AlarmRingingActivity, OjtAlarmService::class.java).apply {
                        action = OjtAlarmService.ACTION_DISMISS
                    }
                )
                finish()
            }
        }

        val snoozeBtn = Button(this).apply {
            text = "Snooze 5 Minutes"
            textSize = 15f
            setTextColor(Color.WHITE)
            typeface = Typeface.DEFAULT_BOLD
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#3E2234"))
                cornerRadius = dp(14).toFloat()
            }
            setPadding(dp(24), dp(16), dp(24), dp(16))
            setOnClickListener {
                startService(
                    Intent(this@AlarmRingingActivity, OjtAlarmService::class.java).apply {
                        action = OjtAlarmService.ACTION_SNOOZE
                        putExtra(OjtAlarmService.EXTRA_TITLE, titleText)
                        putExtra(OjtAlarmService.EXTRA_BODY, bodyText)
                    }
                )
                finish()
            }
        }

        val btnParams = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ).apply {
            topMargin = dp(14)
        }

        root.addView(kickerView)
        root.addView(titleView)
        root.addView(bodyView)
        root.addView(dismissBtn, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT))
        root.addView(snoozeBtn, btnParams)

        setContentView(root)

        val filter = IntentFilter(OjtAlarmService.ACTION_ALARM_DISMISSED)
        ContextCompat.registerReceiver(this, dismissReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
    }

    override fun onDestroy() {
        try {
            unregisterReceiver(dismissReceiver)
        } catch (_: Exception) {
        }
        super.onDestroy()
    }
}
