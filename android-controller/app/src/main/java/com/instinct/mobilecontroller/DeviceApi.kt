package com.instinct.mobilecontroller

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.util.concurrent.TimeUnit

class DeviceApi(private val baseUrl: String, private val token: String) {
    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(35, TimeUnit.SECONDS)
        .writeTimeout(15, TimeUnit.SECONDS)
        .build()
    private val jsonType = "application/json; charset=utf-8".toMediaType()

    fun pair(code: String): Pair<String, String> {
        val body = JSONObject().put("pairingCode", code).put("deviceName", android.os.Build.MODEL).toString()
        val request = Request.Builder().url("$baseUrl/device/pair").post(body.toRequestBody(jsonType)).build()
        val obj = execute(request)
        return Pair(obj.getString("deviceId"), obj.getString("deviceToken"))
    }

    fun inbox(deviceId: String): JSONObject {
        val request = auth(Request.Builder().url("$baseUrl/device/inbox?deviceId=$deviceId&wait=25").get()).build()
        return execute(request)
    }

    fun result(deviceId: String, commandId: String, ok: Boolean, result: JSONObject?, error: String?) {
        val body = JSONObject()
            .put("deviceId", deviceId)
            .put("commandId", commandId)
            .put("ok", ok)
            .put("result", result ?: JSONObject.NULL)
            .put("error", error ?: JSONObject.NULL)
        execute(auth(Request.Builder().url("$baseUrl/device/result").post(body.toString().toRequestBody(jsonType))).build())
    }

    fun heartbeat(deviceId: String) {
        val body = JSONObject().put("deviceId", deviceId).put("model", android.os.Build.MODEL)
            .put("androidVersion", android.os.Build.VERSION.RELEASE)
        execute(auth(Request.Builder().url("$baseUrl/device/heartbeat").post(body.toString().toRequestBody(jsonType))).build())
    }

    private fun auth(builder: Request.Builder): Request.Builder = builder.header("Authorization", "Bearer $token")

    private fun execute(request: Request): JSONObject {
        client.newCall(request).execute().use { response ->
            val text = response.body?.string().orEmpty()
            if (!response.isSuccessful) throw IllegalStateException("HTTP ${response.code}: ${text.take(240)}")
            return if (text.isBlank()) JSONObject() else JSONObject(text)
        }
    }
}
