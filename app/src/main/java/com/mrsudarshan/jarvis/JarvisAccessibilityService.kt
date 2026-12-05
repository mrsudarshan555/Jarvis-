package com.mrsudarshan.jarvis

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Path
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.util.Base64
import android.view.Display
import android.view.View
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors

/**
 * Lets Jarvis see and operate the screen of any app, once the user switches it on under
 * Settings -> Accessibility. MainActivity calls run() on the main thread; the answer goes to [cb].
 */
class JarvisAccessibilityService : AccessibilityService() {

    companion object {
        @Volatile
        var instance: JarvisAccessibilityService? = null
    }

    private var nodes = ArrayList<AccessibilityNodeInfo>()   // elements of the last read, by index
    private val exec = Executors.newSingleThreadExecutor()

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
    }

    override fun onUnbind(intent: Intent?): Boolean {
        instance = null
        try { HandsControlService.stop(this) } catch (e: Exception) {}
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        instance = null
        try { HandsControlService.stop(this) } catch (e: Exception) {}
        super.onDestroy()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {}

    override fun onInterrupt() {}

    // ---------------------------------------------------------------- hands touch overlay

    fun addOverlayWindow(v: View, p: WindowManager.LayoutParams): Boolean {
        return try {
            (getSystemService(WINDOW_SERVICE) as WindowManager).addView(v, p)
            true
        } catch (e: Exception) {
            false
        }
    }

    fun removeOverlayWindow(v: View) {
        try { (getSystemService(WINDOW_SERVICE) as WindowManager).removeView(v) } catch (e: Exception) {}
    }

    /** One tap (or a held press) at physical screen pixels from the hand cursor. */
    fun handTap(x: Float, y: Float, long: Boolean): Boolean {
        val path = Path()
        path.moveTo(x, y)
        val ms = if (long) 700L else 55L
        return try {
            dispatchGesture(GestureDescription.Builder()
                .addStroke(GestureDescription.StrokeDescription(path, 0L, ms)).build(), null, null)
        } catch (e: Exception) { false }
    }

    /** A released pinch that moved becomes a real swipe/scroll. */
    fun handSwipe(x1: Float, y1: Float, x2: Float, y2: Float, ms: Long): Boolean {
        val path = Path()
        path.moveTo(x1, y1)
        path.lineTo(x2, y2)
        return try {
            dispatchGesture(GestureDescription.Builder()
                .addStroke(GestureDescription.StrokeDescription(path, 0L, ms.coerceIn(50L, 600L))).build(), null, null)
        } catch (e: Exception) { false }
    }

    fun handGlobal(action: String): Boolean {
        val code = when (action) {
            "home" -> GLOBAL_ACTION_HOME
            "back" -> GLOBAL_ACTION_BACK
            "recents" -> GLOBAL_ACTION_RECENTS
            "notifications" -> GLOBAL_ACTION_NOTIFICATIONS
            else -> return false
        }
        return try { performGlobalAction(code) } catch (e: Exception) { false }
    }

    private fun ok(msg: String): JSONObject = JSONObject().put("ok", true).put("message", msg)

    private fun bad(msg: String): JSONObject = JSONObject().put("ok", false).put("message", msg)

    fun run(name: String, a: JSONObject, cb: (JSONObject) -> Unit) {
        try {
            when (name) {
                "read" -> cb(read(a.optInt("max", 90)))
                "tap_text" -> cb(tapText(a.optString("text"), a.optBoolean("exact", false)))
                "tap_element" -> cb(tapElement(a.optInt("index", -1)))
                "tap_xy" -> {
                    if (!a.has("x") || !a.has("y")) cb(bad("x and y are needed."))
                    else gesture(a.optDouble("x").toFloat(), a.optDouble("y").toFloat(), -1f, -1f, 60L, cb)
                }
                "swipe" -> gesture(
                    a.optDouble("x1").toFloat(), a.optDouble("y1").toFloat(),
                    a.optDouble("x2").toFloat(), a.optDouble("y2").toFloat(),
                    a.optLong("ms", 300L).coerceIn(50L, 3000L), cb
                )
                "scroll" -> cb(scroll(a.optString("direction", "down")))
                "type" -> cb(type(a.optString("text"), a.optBoolean("replace", false), a.optBoolean("submit", false)))
                "global" -> cb(global(a.optString("action")))
                "screenshot" -> shot(cb)
                else -> cb(bad("Unknown screen action: $name"))
            }
        } catch (e: Exception) {
            cb(bad("Screen action failed: ${e.message ?: e.javaClass.simpleName}"))
        }
    }

    // ---------------------------------------------------------------- reading

    private fun read(max: Int): JSONObject {
        val root = rootInActiveWindow ?: return bad("Nothing is readable on the screen (it may be locked or protected).")
        nodes = ArrayList()
        val arr = JSONArray()
        fun walk(n: AccessibilityNodeInfo) {
            if (arr.length() >= max) return
            if (n.isVisibleToUser) {
                val text = (n.text?.toString() ?: "").trim()
                val desc = (n.contentDescription?.toString() ?: "").trim()
                if (text.isNotEmpty() || desc.isNotEmpty() || n.isClickable || n.isEditable) {
                    val r = Rect()
                    n.getBoundsInScreen(r)
                    if (r.width() > 0 && r.height() > 0) {
                        nodes.add(n)
                        val o = JSONObject().put("i", nodes.size - 1).put("x", r.centerX()).put("y", r.centerY())
                        if (text.isNotEmpty()) o.put("t", text.take(140))
                        if (desc.isNotEmpty() && desc != text) o.put("d", desc.take(100))
                        val rid = n.viewIdResourceName
                        if (rid != null) o.put("id", rid.substringAfter('/'))
                        if (n.isClickable) o.put("c", 1)
                        if (n.isEditable) o.put("e", 1)
                        if (n.isScrollable) o.put("s", 1)
                        if (n.isChecked) o.put("on", 1)
                        arr.put(o)
                    }
                }
            }
            for (i in 0 until n.childCount) {
                val c = n.getChild(i) ?: continue
                walk(c)
            }
        }
        walk(root)
        val dm = resources.displayMetrics
        return JSONObject().put("ok", true).put("app", root.packageName?.toString() ?: "")
            .put("w", dm.widthPixels).put("h", dm.heightPixels).put("elements", arr)
    }

    // ---------------------------------------------------------------- tapping

    private fun clickableAncestor(n: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
        var c = n
        var depth = 0
        while (c != null && depth < 8) {
            if (c.isClickable) return c
            c = c.parent
            depth++
        }
        return null
    }

    private fun clickNode(n: AccessibilityNodeInfo, label: String, extra: String): JSONObject {
        val c = clickableAncestor(n)
        if (c != null && c.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return ok("Tapped \"$label\"$extra.")
        val r = Rect()
        n.getBoundsInScreen(r)
        if (r.width() <= 0) return bad("\"$label\" is not tappable.")
        val p = Path()
        p.moveTo(r.exactCenterX(), r.exactCenterY())
        dispatchGesture(GestureDescription.Builder().addStroke(GestureDescription.StrokeDescription(p, 0L, 60L)).build(), null, null)
        return ok("Tapped \"$label\" by position$extra.")
    }

    private fun tapText(text: String, exact: Boolean): JSONObject {
        if (text.isBlank()) return bad("No text was given.")
        val root = rootInActiveWindow ?: return bad("Nothing is readable on the screen.")
        val found = root.findAccessibilityNodeInfosByText(text)
        if (found.isNullOrEmpty()) return bad("Nothing with \"$text\" is on the screen. Call read_screen_elements to see what is there.")
        val lower = text.trim().lowercase()
        val exactHit = found.firstOrNull {
            (it.text?.toString() ?: it.contentDescription?.toString() ?: "").trim().lowercase() == lower
        }
        val pick = exactHit ?: (if (exact) null else found[0]) ?: return bad("No exact match for \"$text\".")
        return clickNode(pick, text, if (found.size > 1) " (${found.size} matches, took the best one)" else "")
    }

    private fun tapElement(index: Int): JSONObject {
        if (index < 0 || index >= nodes.size) return bad("No element $index. Call read_screen_elements first, then use an index from it.")
        return clickNode(nodes[index], "element $index", "")
    }

    private fun gesture(x1: Float, y1: Float, x2: Float, y2: Float, ms: Long, cb: (JSONObject) -> Unit) {
        val p = Path()
        p.moveTo(x1, y1)
        if (x2 >= 0f && y2 >= 0f) p.lineTo(x2, y2)
        val g = GestureDescription.Builder().addStroke(GestureDescription.StrokeDescription(p, 0L, ms)).build()
        val started = dispatchGesture(g, object : GestureResultCallback() {
            override fun onCompleted(gestureDescription: GestureDescription?) {
                cb(ok("Done."))
            }

            override fun onCancelled(gestureDescription: GestureDescription?) {
                cb(bad("The system cancelled the gesture."))
            }
        }, null)
        if (!started) cb(bad("The gesture could not be started."))
    }

    // ---------------------------------------------------------------- scrolling and typing

    private fun findScrollable(n: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        if (n.isScrollable && n.isVisibleToUser) return n
        for (i in 0 until n.childCount) {
            val c = n.getChild(i) ?: continue
            val f = findScrollable(c)
            if (f != null) return f
        }
        return null
    }

    private fun scroll(dir: String): JSONObject {
        val root = rootInActiveWindow ?: return bad("Nothing is readable on the screen.")
        val action = when (dir) {
            "up" -> AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_UP
            "down" -> AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_DOWN
            "left" -> AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_LEFT
            "right" -> AccessibilityNodeInfo.AccessibilityAction.ACTION_SCROLL_RIGHT
            else -> return bad("direction must be up, down, left or right.")
        }
        val sc = findScrollable(root)
        if (sc != null && sc.performAction(action.id)) return ok("Scrolled $dir.")
        val dm = resources.displayMetrics
        val w = dm.widthPixels.toFloat()
        val h = dm.heightPixels.toFloat()
        val p = Path()
        when (dir) {
            "down" -> { p.moveTo(w / 2, h * 0.75f); p.lineTo(w / 2, h * 0.25f) }
            "up" -> { p.moveTo(w / 2, h * 0.25f); p.lineTo(w / 2, h * 0.75f) }
            "left" -> { p.moveTo(w * 0.25f, h / 2); p.lineTo(w * 0.75f, h / 2) }
            else -> { p.moveTo(w * 0.75f, h / 2); p.lineTo(w * 0.25f, h / 2) }
        }
        dispatchGesture(GestureDescription.Builder().addStroke(GestureDescription.StrokeDescription(p, 0L, 300L)).build(), null, null)
        return ok("Scrolled $dir by swiping.")
    }

    private fun firstEditable(n: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        if (n.isEditable && n.isVisibleToUser) return n
        for (i in 0 until n.childCount) {
            val c = n.getChild(i) ?: continue
            val f = firstEditable(c)
            if (f != null) return f
        }
        return null
    }

    private fun type(text: String, replace: Boolean, submit: Boolean): JSONObject {
        val root = rootInActiveWindow ?: return bad("Nothing is readable on the screen.")
        var target = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
        if (target == null || !target.isEditable) target = firstEditable(root)
        val t = target ?: return bad("No text field found. Tap the field first (tap_text or tap_element), then type.")
        val old = if (replace) "" else if (Build.VERSION.SDK_INT >= 26 && t.isShowingHintText) "" else (t.text?.toString() ?: "")
        val args = Bundle()
        args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, old + text)
        if (!t.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) return bad("The field refused the text.")
        if (submit && Build.VERSION.SDK_INT >= 30) {
            t.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id)
        }
        return ok("Typed into the field.")
    }

    // ---------------------------------------------------------------- system buttons and screenshots

    private fun global(action: String): JSONObject {
        val code = when (action) {
            "home" -> GLOBAL_ACTION_HOME
            "back" -> GLOBAL_ACTION_BACK
            "recents" -> GLOBAL_ACTION_RECENTS
            "notifications" -> GLOBAL_ACTION_NOTIFICATIONS
            "quick_settings" -> GLOBAL_ACTION_QUICK_SETTINGS
            "power" -> GLOBAL_ACTION_POWER_DIALOG
            "lock" -> if (Build.VERSION.SDK_INT >= 28) GLOBAL_ACTION_LOCK_SCREEN else return bad("Locking needs Android 9 or newer.")
            "screenshot" -> if (Build.VERSION.SDK_INT >= 28) GLOBAL_ACTION_TAKE_SCREENSHOT else return bad("Screenshots need Android 9 or newer.")
            "jarvis" -> {
                val i = Intent(this, MainActivity::class.java)
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
                startActivity(i)
                return ok("Back in StonicX.")
            }
            else -> return bad("Unknown action: $action")
        }
        return if (performGlobalAction(code)) ok("Done: $action.") else bad("The system refused: $action.")
    }

    private fun shot(cb: (JSONObject) -> Unit) {
        if (Build.VERSION.SDK_INT < 30) {
            cb(bad("Looking at the screen needs Android 11 or newer."))
            return
        }
        takeScreenshot(Display.DEFAULT_DISPLAY, exec, object : TakeScreenshotCallback {
            override fun onSuccess(screenshot: ScreenshotResult) {
                try {
                    val hb = screenshot.hardwareBuffer
                    val hw = Bitmap.wrapHardwareBuffer(hb, screenshot.colorSpace)
                    hb.close()
                    if (hw == null) {
                        cb(bad("Couldn't read the screenshot."))
                        return
                    }
                    val soft = hw.copy(Bitmap.Config.ARGB_8888, false)
                    val scale = minOf(1f, 1280f / maxOf(soft.width, soft.height))
                    val bmp = if (scale < 1f) Bitmap.createScaledBitmap(soft, (soft.width * scale).toInt(), (soft.height * scale).toInt(), true) else soft
                    val bo = ByteArrayOutputStream()
                    bmp.compress(Bitmap.CompressFormat.JPEG, 70, bo)
                    cb(JSONObject().put("ok", true).put("message", "screenshot")
                        .put("jpeg", Base64.encodeToString(bo.toByteArray(), Base64.NO_WRAP)))
                } catch (e: Exception) {
                    cb(bad("Screenshot failed: ${e.message}"))
                }
            }

            override fun onFailure(errorCode: Int) {
                cb(bad("The screenshot failed (code $errorCode). Android limits how fast they can be taken, and some screens are protected."))
            }
        })
    }
}
