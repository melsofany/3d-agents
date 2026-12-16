package com.instinct.mobilecontroller

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.provider.Settings
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.view.ViewGroup
import androidx.core.content.ContextCompat

class MainActivity : Activity() {
    private lateinit var server: EditText
    private lateinit var pairingCode: EditText
    private lateinit var status: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(28, 36, 28, 28)
        }
        fun label(value: String) = TextView(this).apply { text = value; textSize = 16f }
        server = EditText(this).apply {
            hint = "https://your-instinct-server.example"
            setText(getSharedPreferences("controller", MODE_PRIVATE).getString("server", ""))
            singleLine = true
        }
        pairingCode = EditText(this).apply { hint = "One-time pairing code"; singleLine = true }
        status = label("الحالة: غير متصل")
        root.addView(label("Instinct Mobile Controller"))
        root.addView(label("عنوان خادم Instinct"))
        root.addView(server, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        root.addView(label("رمز الاقتران لمرة واحدة"))
        root.addView(pairingCode, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        root.addView(Button(this).apply {
            text = "ربط الهاتف بـ Instinct"
            setOnClickListener { pairDevice() }
        })
        root.addView(Button(this).apply {
            text = "تفعيل صلاحية التحكم"
            setOnClickListener { startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) }
        })
        root.addView(Button(this).apply {
            text = "بدء الاتصال عن بُعد"
            setOnClickListener {
                getSharedPreferences("controller", MODE_PRIVATE).edit().putString("server", server.text.toString().trim()).apply()
                ContextCompat.startForegroundService(this@MainActivity, Intent(this@MainActivity, ControllerPollingService::class.java))
                status.text = "الحالة: جاري الاتصال بالخادم"
            }
        })
        root.addView(Button(this).apply {
            text = "إيقاف التحكم عن بُعد"
            setOnClickListener { stopService(Intent(this@MainActivity, ControllerPollingService::class.java)); status.text = "الحالة: متوقف" }
        })
        root.addView(status)
        root.addView(label("يجب تفعيل Accessibility يدويًا. يظهر إشعار دائم أثناء الاتصال، ويمكن إيقاف التحكم منه."))
        setContentView(root)
    }

    private fun pairDevice() {
        val base = server.text.toString().trim().trimEnd('/')
        val code = pairingCode.text.toString().trim()
        if (!base.startsWith("https://") || code.isBlank()) {
            status.text = "أدخل عنوان HTTPS ورمز الاقتران."
            return
        }
        Thread {
            try {
                val result = DeviceApi(base, "").pair(code)
                getSharedPreferences("controller", MODE_PRIVATE).edit()
                    .putString("server", base)
                    .putString("deviceId", result.first)
                    .putString("deviceToken", result.second)
                    .apply()
                runOnUiThread { status.text = "تم ربط الهاتف: " + result.first }
            } catch (e: Exception) {
                runOnUiThread { status.text = "فشل الاقتران: " + (e.message ?: "خطأ غير معروف") }
            }
        }.start()
    }
}
