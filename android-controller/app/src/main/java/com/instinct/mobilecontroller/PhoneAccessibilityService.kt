package com.instinct.mobilecontroller

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.Intent
import android.graphics.Path
import android.os.Bundle
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray
import org.json.JSONObject

class PhoneAccessibilityService : AccessibilityService() {
    companion object {
        @Volatile var active: PhoneAccessibilityService? = null
    }

    override fun onServiceConnected() { active = this }
    override fun onAccessibilityEvent(event: AccessibilityEvent?) {}
    override fun onInterrupt() {}
    override fun onDestroy() { if (active === this) active = null; super.onDestroy() }

    fun execute(command: JSONObject): JSONObject {
        val action = command.optString("action")
        return when (action) {
            "device_status" -> status()
            "launch_app" -> launchApp(command.getString("packageName"))
            "tap_text" -> tapText(command.getString("text"))
            "tap_id" -> tapId(command.getString("resourceId"))
            "input_text" -> inputText(command.getString("text"))
            "scroll" -> scroll(command.optString("direction", "down"))
            "back" -> JSONObject().put("performed", performGlobalAction(GLOBAL_ACTION_BACK))
            "home" -> JSONObject().put("performed", performGlobalAction(GLOBAL_ACTION_HOME))
            "tap" -> tapCoordinates(command.getInt("x"), command.getInt("y"))
            else -> throw IllegalArgumentException("unsupported_action")
        }
    }

    private fun status(): JSONObject {
        val root = rootInActiveWindow
        val labels = JSONArray()
        if (root != null) collectLabels(root, labels, 0)
        return JSONObject().put("packageName", root?.packageName?.toString() ?: "")
            .put("windowLabels", labels).put("screenWidth", resources.displayMetrics.widthPixels)
            .put("screenHeight", resources.displayMetrics.heightPixels)
    }

    private fun collectLabels(node: AccessibilityNodeInfo, out: JSONArray, depth: Int) {
        if (depth > 18 || out.length() >= 120) return
        val text = node.text?.toString()?.take(120).orEmpty()
        val desc = node.contentDescription?.toString()?.take(120).orEmpty()
        if (text.isNotBlank() || desc.isNotBlank()) {
            out.put(JSONObject().put("text", text).put("description", desc)
                .put("viewId", node.viewIdResourceName ?: "").put("clickable", node.isClickable))
        }
        for (i in 0 until node.childCount) node.getChild(i)?.let { child ->
            collectLabels(child, out, depth + 1)
            child.recycle()
        }
    }

    private fun find(root: AccessibilityNodeInfo?, predicate: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo? {
        if (root == null) return null
        if (predicate(root)) return root
        for (i in 0 until root.childCount) {
            val child = root.getChild(i) ?: continue
            val found = find(child, predicate)
            if (found != null) return found
            child.recycle()
        }
        return null
    }

    private fun tapText(value: String): JSONObject {
        val node = find(rootInActiveWindow) {
            it.isVisibleToUser && (it.text?.toString()?.equals(value, true) == true ||
                it.contentDescription?.toString()?.equals(value, true) == true)
        } ?: throw IllegalStateException("text_not_found")
        val target = clickableAncestor(node) ?: node
        val ok = target.performAction(AccessibilityNodeInfo.ACTION_CLICK)
        return JSONObject().put("performed", ok).put("matched", value)
    }

    private fun tapId(value: String): JSONObject {
        val node = find(rootInActiveWindow) { it.viewIdResourceName == value }
            ?: throw IllegalStateException("resource_id_not_found")
        val ok = (clickableAncestor(node) ?: node).performAction(AccessibilityNodeInfo.ACTION_CLICK)
        return JSONObject().put("performed", ok).put("resourceId", value)
    }

    private fun clickableAncestor(node: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        var current: AccessibilityNodeInfo? = node
        repeat(8) {
            if (current?.isClickable == true) return current
            current = current?.parent
        }
        return null
    }

    private fun inputText(value: String): JSONObject {
        require(value.length <= 2000) { "text_too_long" }
        val node = find(rootInActiveWindow) { it.isFocused && it.isEditable }
            ?: throw IllegalStateException("no_focused_editable_field")
        val args = Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value) }
        val ok = node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
        return JSONObject().put("performed", ok).put("characters", value.length)
    }

    private fun scroll(direction: String): JSONObject {
        val root = rootInActiveWindow ?: throw IllegalStateException("no_active_window")
        val node = find(root) { it.isScrollable } ?: throw IllegalStateException("no_scrollable_node")
        val action = when (direction) {
            "up" -> AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD
            "down" -> AccessibilityNodeInfo.ACTION_SCROLL_FORWARD
            else -> throw IllegalArgumentException("unsupported_scroll_direction")
        }
        return JSONObject().put("performed", node.performAction(action)).put("direction", direction)
    }

    private fun launchApp(packageName: String): JSONObject {
        require(packageName.matches(Regex("[A-Za-z0-9_.]{3,180}"))) { "invalid_package_name" }
        val intent = packageManager.getLaunchIntentForPackage(packageName) ?: throw IllegalStateException("app_not_found")
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        startActivity(intent)
        return JSONObject().put("launched", packageName)
    }

    private fun tapCoordinates(x: Int, y: Int): JSONObject {
        require(x in 0 until resources.displayMetrics.widthPixels && y in 0 until resources.displayMetrics.heightPixels) { "coordinates_out_of_bounds" }
        val path = Path().apply { moveTo(x.toFloat(), y.toFloat()) }
        val gesture = GestureDescription.Builder()
            .addStroke(GestureDescription.StrokeDescription(path, 0, 90))
            .build()
        val dispatched = dispatchGesture(gesture, null, null)
        return JSONObject().put("dispatched", dispatched).put("x", x).put("y", y)
    }
}
