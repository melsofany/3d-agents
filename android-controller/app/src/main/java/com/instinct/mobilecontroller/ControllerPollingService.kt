package com.instinct.mobilecontroller

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean

class ControllerPollingService : Service() {
    private val running = AtomicBoolean(false)
    private var worker: Thread? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        startForeground(NOTIFICATION_ID, notification())
        if (running.compareAndSet(false, true)) {
            worker = Thread { pollLoop() }.apply { name = "instinct-device-poll"; start() }
        }
        return START_STICKY
    }

    private fun pollLoop() {
        val prefs = getSharedPreferences("controller", MODE_PRIVATE)
        val base = prefs.getString("server", "").orEmpty()
        val token = prefs.getString("deviceToken", "").orEmpty()
        val deviceId = prefs.getString("deviceId", "").orEmpty()
        if (base.isBlank() || token.isBlank() || deviceId.isBlank()) {
            stopSelf(); return
        }
        val api = DeviceApi(base, token)
        while (running.get()) {
            try {
                api.heartbeat(deviceId)
                val inbox = api.inbox(deviceId)
                val commands = inbox.optJSONArray("commands") ?: continue
                for (i in 0 until commands.length()) {
                    val command = commands.getJSONObject(i)
                    val id = command.optString("commandId")
                    try {
                        val service = PhoneAccessibilityService.active
                            ?: throw IllegalStateException("accessibility_service_not_enabled")
                        val result = service.execute(command)
                        api.result(deviceId, id, true, result, null)
                    } catch (e: Exception) {
                        api.result(deviceId, id, false, null, e.message ?: "execution_failed")
                    }
                }
            } catch (_: Exception) {
                try { Thread.sleep(4000) } catch (_: InterruptedException) { break }
            }
        }
    }

    override fun onDestroy() {
        running.set(false)
        worker?.interrupt()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun notification(): Notification {
        val channelId = "instinct_remote_control"
        if (Build.VERSION.SDK_INT >= 26) {
            val channel = NotificationChannel(channelId, "Instinct remote control", NotificationManager.IMPORTANCE_LOW)
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
        val stopIntent = PendingIntent.getService(
            this, 2, Intent(this, ControllerPollingService::class.java).apply { action = "STOP" },
            PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 23) PendingIntent.FLAG_IMMUTABLE else 0)
        )
        return NotificationCompat.Builder(this, channelId)
            .setSmallIcon(android.R.drawable.ic_menu_manage)
            .setContentTitle("Instinct remote control is active")
            .setContentText("الهاتف متصل ويمكن إيقاف التحكم من هنا")
            .setOngoing(true)
            .addAction(0, "إيقاف", stopIntent)
            .build()
    }

    companion object { private const val NOTIFICATION_ID = 7312 }
}
