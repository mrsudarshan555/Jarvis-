package com.mrsudarshan.jarvis

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.provider.Settings
import android.os.SystemClock
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.view.Display
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.TextView
import android.widget.Toast
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors
import kotlin.math.min

/**
 * Lets Jarvis see and operate the screen of any app, once the user switches it on under
 * Settings -> Accessibility. MainActivity calls run() on the main thread; the answer goes to [cb].
 */
class JarvisAccessibilityService : AccessibilityService() {

    companion object {
        @Volatile
        var instance: JarvisAccessibilityService? = null

        /** Events from the board shown over another app (quiz answered, list ticked...). MainActivity sets this. */
        @Volatile
        var boardEventSink: ((String) -> Unit)? = null

        /** True when the switch for this service is ON in Android's Accessibility settings (even if Android has not connected it yet). */
        fun listedEnabled(ctx: Context): Boolean {
            return try {
                val cr = ctx.contentResolver
                if (Settings.Secure.getInt(cr, Settings.Secure.ACCESSIBILITY_ENABLED, 0) != 1) return false
                val me = ComponentName(ctx, JarvisAccessibilityService::class.java)
                (Settings.Secure.getString(cr, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES) ?: "").split(':').any { ComponentName.unflattenFromString(it) == me }
            } catch (e: Exception) { false }
        }

        /**
         * The connected service, or null. The switch can be ON in Settings while the service is not connected for a moment (the phone's
         * battery manager stopped the app, the app was updated or restarted): then wait a few seconds for Android to reconnect it, and,
         * if this app was given WRITE_SECURE_SETTINGS once (adb shell pm grant com.mrsudarshan.jarvis android.permission.WRITE_SECURE_SETTINGS),
         * flip the switch off and on again by itself. Never call this on the main thread (it can wait).
         */
        fun await(ctx: Context, ms: Long = 4000): JarvisAccessibilityService? {
            instance?.let { return it }
            if (!listedEnabled(ctx)) return null
            try { rebind(ctx) } catch (e: Exception) {}
            val end = SystemClock.uptimeMillis() + (if (Looper.myLooper() == Looper.getMainLooper()) 0L else ms)
            while (SystemClock.uptimeMillis() < end) { instance?.let { return it }; try { Thread.sleep(120) } catch (e: Exception) { break } }
            return instance
        }

        private fun rebind(ctx: Context) {
            if (ctx.checkSelfPermission("android.permission.WRITE_SECURE_SETTINGS") != PackageManager.PERMISSION_GRANTED) return
            val cr = ctx.contentResolver
            val me = ComponentName(ctx, JarvisAccessibilityService::class.java).flattenToString()
            val cur = Settings.Secure.getString(cr, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES) ?: ""
            val without = cur.split(':').filter { it.isNotEmpty() && it != me }.joinToString(":")
            Settings.Secure.putString(cr, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES, without)
            Settings.Secure.putString(cr, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES, cur)
            Settings.Secure.putInt(cr, Settings.Secure.ACCESSIBILITY_ENABLED, 1)
        }
    }

    private var nodes = ArrayList<AccessibilityNodeInfo>()   // elements of the last read, by index
    private val exec = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private var drawOverlay: DrawOverlay? = null
    private var drawCapturing = false
    private var answerBubble: View? = null
    private var explain: ExplainOverlay? = null
    private var ink: InkOverlay? = null
    private var cursor: AiCursor? = null
    private var guideRect: Rect? = null
    private var guideCb: ((JSONObject) -> Unit)? = null
    private var guideTimeout: Runnable? = null

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
    }

    override fun onUnbind(intent: Intent?): Boolean {
        instance = null
        try { drawOverlay?.hide() } catch (e: Exception) {}
        try { hideExplain() } catch (e: Exception) {}
        try { hideInk() } catch (e: Exception) {}
        try { endGuide(null) } catch (e: Exception) {}
        try { cursor?.release() } catch (e: Exception) {}
        cursor = null
        try { answerBubble?.let { removeOverlayWindow(it) } } catch (e: Exception) {}
        answerBubble = null
        try { HandsControlService.stop(this) } catch (e: Exception) {}
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        instance = null
        try { cursor?.release() } catch (e: Exception) {}
        cursor = null
        try { drawOverlay?.hide() } catch (e: Exception) {}
        try { hideExplain() } catch (e: Exception) {}
        try { hideInk() } catch (e: Exception) {}
        try { answerBubble?.let { removeOverlayWindow(it) } } catch (e: Exception) {}
        answerBubble = null
        try { HandsControlService.stop(this) } catch (e: Exception) {}
        super.onDestroy()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        val e = event ?: return
        // A scroll moves what the ink marks were drawn on, so they fade out instead of pointing at the wrong place.
        if (e.eventType == AccessibilityEvent.TYPE_VIEW_SCROLLED) { try { ink?.marksOff() } catch (_: Exception) {} }
        val gr = guideRect ?: return
        if (e.eventType != AccessibilityEvent.TYPE_VIEW_CLICKED) return
        var hit = false
        try {
            val src = e.source
            if (src != null) {
                val r = Rect(); src.getBoundsInScreen(r)
                val big = Rect(gr); big.inset(-dp(14), -dp(14))
                hit = Rect.intersects(r, big)
            }
        } catch (_: Exception) {}
        endGuide(JSONObject().put("ok", true).put("clicked", true).put("on_target", hit).put("message",
            if (hit) "The user tapped the highlighted element. Read the screen again for the next step."
            else "The user tapped somewhere else, not on the highlighted element. Read the screen again to see where they are."))
    }

    // ---------------------------------------------------------------- "shows you how": ring + caption on the real screen

    private fun endGuide(result: JSONObject?) {
        guideTimeout?.let { main.removeCallbacks(it) }
        guideTimeout = null
        try { cursor?.clearGuide() } catch (_: Exception) {}
        guideRect = null
        val cb = guideCb
        guideCb = null
        if (result != null) cb?.invoke(result)
    }

    private fun guideRectFor(a: JSONObject): Rect? {
        val idx = a.optInt("index", -1)
        if (idx >= 0 && idx < nodes.size) {
            val r = Rect(); nodes[idx].getBoundsInScreen(r)
            if (r.width() > 0 && r.height() > 0) return r
        }
        val txt = a.optString("text")
        if (txt.isNotBlank()) {
            val root = rootInActiveWindow
            val found = root?.findAccessibilityNodeInfosByText(txt)
            val n = found?.firstOrNull { it.isVisibleToUser }
            if (n != null) { val r = Rect(); n.getBoundsInScreen(r); if (r.width() > 0 && r.height() > 0) return r }
        }
        if (a.has("x") && a.has("y")) {
            val x = a.optInt("x"); val y = a.optInt("y")
            return Rect(x - dp(34), y - dp(34), x + dp(34), y + dp(34))
        }
        return null
    }

    private fun guideLabelFor(a: JSONObject): String {
        val l = a.optString("label")
        if (l.isNotBlank()) return l.trim().take(18)
        try {
            val idx = a.optInt("index", -1)
            if (idx >= 0 && idx < nodes.size) {
                val n = nodes[idx]
                val t = (n.text?.toString() ?: n.contentDescription?.toString() ?: "").trim()
                if (t.isNotEmpty()) return t.take(18)
            }
        } catch (_: Exception) {}
        return a.optString("text").trim().take(18)
    }

    private fun startGuide(a: JSONObject, cb: (JSONObject) -> Unit) {
        main.post {
            endGuide(JSONObject().put("ok", true).put("clicked", false).put("message", "Replaced by a new highlight."))
            val r = guideRectFor(a)
            if (r == null) { cb(bad("Could not find that element on the screen. Call read_screen_elements and give its index.")); return@post }
            val wait = a.optBoolean("wait_for_tap", true)
            val g = cursor ?: AiCursor(this).also { cursor = it }
            if (!g.point(RectF(r), guideLabelFor(a), a.optString("caption"))) { cb(bad("Could not draw on the screen.")); return@post }
            if (!wait) {
                guideCb = null
                val t = Runnable { endGuide(null) }
                guideTimeout = t
                main.postDelayed(t, 8000)
                cb(ok("Highlighted it for 8 seconds."))
                return@post
            }
            guideRect = r
            guideCb = cb
            val t = Runnable { endGuide(JSONObject().put("ok", true).put("clicked", false).put("message", "The user did not tap yet (waited 90 seconds). Ask if they need help or want to skip this step.")) }
            guideTimeout = t
            main.postDelayed(t, 90000)
        }
    }

    override fun onInterrupt() {}

    // ---------------------------------------------------------------- JARVIS cursor: it glides to what it touches, then taps

    fun releaseCursor() {
        try { cursor?.release() } catch (e: Exception) {}
        cursor = null
    }

    private fun cursorEnabled(): Boolean =
        try { getSharedPreferences("jarvis", MODE_PRIVATE).getBoolean("ai_cursor", true) } catch (e: Exception) { true }

    private fun cursorOrNull(): AiCursor? {
        if (!cursorEnabled()) return null
        return cursor ?: AiCursor(this).also { cursor = it }
    }

    /** Glide the cursor to [r], press, then run [perform] (the real tap). With no cursor (off, or no overlay) it just runs. */
    private fun cursorTap(r: Rect?, perform: () -> Unit) {
        main.post {
            val c = cursorOrNull()
            if (r == null || c == null || !c.tap(r.exactCenterX(), r.exactCenterY(), perform)) perform()
        }
    }

    private fun cursorDrag(x1: Float, y1: Float, x2: Float, y2: Float, ms: Long, perform: () -> Unit) {
        main.post {
            val c = cursorOrNull()
            if (c == null || !c.drag(x1, y1, x2, y2, ms, perform)) perform()
        }
    }

    private fun safe(cb: (JSONObject) -> Unit, f: () -> Unit) {
        try { f() } catch (e: Exception) { cb(bad("Screen action failed: ${e.message ?: e.javaClass.simpleName}")) }
    }

    private fun boundsOf(n: AccessibilityNodeInfo): Rect? {
        val r = Rect()
        n.getBoundsInScreen(r)
        return if (r.width() > 0 && r.height() > 0) r else null
    }

    private fun textTargetRect(text: String, exact: Boolean): Rect? {
        if (text.isBlank()) return null
        val root = rootInActiveWindow ?: return null
        val found = root.findAccessibilityNodeInfosByText(text)
        if (found.isNullOrEmpty()) return null
        val lower = text.trim().lowercase()
        val exactHit = found.firstOrNull {
            (it.text?.toString() ?: it.contentDescription?.toString() ?: "").trim().lowercase() == lower
        }
        val pick = exactHit ?: (if (exact) null else found[0]) ?: return null
        return boundsOf(clickableAncestor(pick) ?: pick)
    }

    private fun elementRect(index: Int): Rect? {
        if (index < 0 || index >= nodes.size) return null
        val n = nodes[index]
        return boundsOf(clickableAncestor(n) ?: n)
    }

    private fun typeTargetRect(): Rect? {
        val root = rootInActiveWindow ?: return null
        var t = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
        if (t == null || !t.isEditable) t = firstEditable(root)
        return if (t != null) boundsOf(t) else null
    }

    /** x1, y1, x2, y2 of the swipe a scroll in [dir] stands for, or null for an unknown direction. */
    private fun scrollPath(dir: String): FloatArray? {
        val dm = resources.displayMetrics
        val w = dm.widthPixels.toFloat()
        val h = dm.heightPixels.toFloat()
        return when (dir) {
            "down" -> floatArrayOf(w / 2, h * 0.70f, w / 2, h * 0.30f)
            "up" -> floatArrayOf(w / 2, h * 0.30f, w / 2, h * 0.70f)
            "left" -> floatArrayOf(w * 0.30f, h / 2, w * 0.70f, h / 2)
            "right" -> floatArrayOf(w * 0.70f, h / 2, w * 0.30f, h / 2)
            else -> null
        }
    }

    // ---------------------------------------------------------------- "explains anything": the draw board over any app

    /** Shows (or replaces) the board as a bottom sheet over the current app. [json] is {"mode":"draw","payload":{...}}. Main thread. */
    fun showExplain(json: String): Boolean {
        val existing = explain
        if (existing != null && existing.isShowing) return existing.show(json)
        val o = ExplainOverlay(this, { ev -> boardEventSink?.invoke(ev) }, { explain = null })
        explain = o
        val ok = o.show(json)
        if (!ok) explain = null
        return ok
    }

    fun hideExplain() {
        val o = explain ?: return
        explain = null
        try { o.hide() } catch (e: Exception) {}
    }

    // ---------------------------------------------------------------- the JARVIS ink layer (globe, bubble, HUD window)

    /** Runs one ink command (see www/ink/ink.js, StonicInk.cmd) in the see-through layer over the current app. Main thread. */
    fun runInk(rawJson: String): Boolean {
        val json = inkPrepare(rawJson)
        val existing = ink
        if (existing != null && existing.isShowing) return existing.run(json)
        val o = InkOverlay(this) { ink = null }
        ink = o
        val ok = o.run(json)
        if (!ok) ink = null
        return ok
    }

    /** Set by the last [runInk] when a mark asked for text that is not on screen; the brain reads it through the bridge. */
    @Volatile var inkNote: String = ""

    /**
     * Fills in what only the phone knows before a command goes to the page: the boxes of the text on screen (so windows
     * keep off it) and, for every mark that names a piece of text, the line boxes of that text.
     */
    private fun inkPrepare(json: String): String {
        val o = try { JSONObject(json) } catch (e: Exception) { return json }
        val op = o.optString("op")
        if (op != "explain" && op != "mark") return json
        inkNote = ""
        val d = resources.displayMetrics.density
        if (op == "explain" && !o.has("x")) {
            // start from the floating orb, if it is showing, so there is one orb, not two
            OverlayOrbService.centerDp()?.let { o.put("x", it[0].toDouble()); o.put("y", it[1].toDouble()); OverlayOrbService.setHidden(true) }
        }
        val root = try { rootInActiveWindow } catch (e: Exception) { null }
        val missing = ArrayList<String>()
        fun fix(m: JSONObject) {
            if (m.has("rect") || m.has("rects")) return
            val t = m.optString("text")
            if (t.isBlank()) return
            val rs = InkScreen.textRects(root, t, d)
            if (rs.length() > 0) m.put("rects", rs) else missing.add(t)
        }
        try {
            if (op == "mark") fix(o) else {
                val steps = o.optJSONArray("steps")
                if (steps != null) for (i in 0 until steps.length()) steps.optJSONObject(i)?.optJSONObject("mark")?.let { fix(it) }
                val dm = resources.displayMetrics
                o.put("busy", InkScreen.busyRects(root, d, dm.widthPixels, dm.heightPixels))
            }
        } catch (e: Exception) { return json }
        if (missing.isNotEmpty()) inkNote = "Could not find this text on screen, so it was not marked: " + missing.joinToString("; ") { "\"$it\"" } + "."
        return o.toString()
    }

    fun hideInk() {
        val o = ink ?: return
        ink = null
        try { o.hide() } catch (e: Exception) {}
    }

    // ---------------------------------------------------------------- hands touch overlay

    fun addOverlayWindow(v: View, p: WindowManager.LayoutParams): Boolean {
        return try {
            (getSystemService(WINDOW_SERVICE) as WindowManager).addView(v, p)
            true
        } catch (e: Exception) {
            false
        }
    }

    fun updateOverlayWindow(v: View, p: WindowManager.LayoutParams) {
        try { (getSystemService(WINDOW_SERVICE) as WindowManager).updateViewLayout(v, p) } catch (e: Exception) {}
    }

    fun removeOverlayWindow(v: View) {
        try { (getSystemService(WINDOW_SERVICE) as WindowManager).removeView(v) } catch (e: Exception) {}
    }

    private fun dp(v: Int): Int = (resources.displayMetrics.density * v + 0.5f).toInt()

    fun openDrawOverlay() {
        if (Build.VERSION.SDK_INT < 30) {
            Toast.makeText(this, "Screen drawing needs Android 11 or newer.", Toast.LENGTH_LONG).show()
            return
        }
        if (drawOverlay != null || drawCapturing) return
        drawCapturing = true
        captureFull { bmp ->
            drawCapturing = false
            if (drawOverlay != null) {
                try { bmp?.recycle() } catch (e: Exception) {}
                return@captureFull
            }
            if (bmp == null) {
                Toast.makeText(this, "Screen capture failed. Wait a second and tap DRAW again.", Toast.LENGTH_LONG).show()
                return@captureFull
            }
            val overlay = DrawOverlay(this, bmp) { drawOverlay = null }
            drawOverlay = overlay
            if (!overlay.show()) drawOverlay = null
        }
    }

    private fun captureFull(cb: (Bitmap?) -> Unit) {
        if (Build.VERSION.SDK_INT < 30) { cb(null); return }
        takeScreenshot(Display.DEFAULT_DISPLAY, exec, object : TakeScreenshotCallback {
            override fun onSuccess(screenshot: ScreenshotResult) {
                var out: Bitmap? = null
                try {
                    val hb = screenshot.hardwareBuffer
                    val hw = Bitmap.wrapHardwareBuffer(hb, screenshot.colorSpace)
                    hb.close()
                    out = hw?.copy(Bitmap.Config.ARGB_8888, false)
                } catch (e: Exception) {
                    out = null
                }
                main.post { cb(out) }
            }

            override fun onFailure(errorCode: Int) {
                main.post { cb(null) }
            }
        })
    }

    fun startDrawExplain(path: String) {
        val i = Intent(this, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
            putExtra("draw_image", path)
        }
        startActivity(i)
    }

    fun showAnswerBubble(text: String) {
        main.post {
            answerBubble?.let { removeOverlayWindow(it) }
            answerBubble = null
            val clean = if (text.length > 900) text.take(900) + "…" else text
            val tv = TextView(this).apply {
                this.text = clean
                setTextColor(Color.WHITE)
                textSize = 15f
                setLineSpacing(0f, 1.15f)
                setPadding(dp(18), dp(14), dp(18), dp(14))
                background = GradientDrawable().apply {
                    setColor(0xF21A211C.toInt())
                    cornerRadius = dp(18).toFloat()
                    setStroke(dp(1), 0xFF3C7253.toInt())
                }
                elevation = dp(8).toFloat()
                isClickable = true
                setOnClickListener {
                    answerBubble?.let { removeOverlayWindow(it) }
                    answerBubble = null
                }
            }
            val sw = resources.displayMetrics.widthPixels
            val width = min(sw - dp(48), dp(520)).coerceAtLeast(dp(240))
            val lp = WindowManager.LayoutParams(
                width,
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                    WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
                PixelFormat.TRANSLUCENT
            ).apply {
                gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
                y = (resources.displayMetrics.heightPixels * 0.56f).toInt()
            }
            try {
                (getSystemService(WINDOW_SERVICE) as WindowManager).addView(tv, lp)
                answerBubble = tv
            } catch (e: Exception) {
                return@post
            }
            main.postDelayed({
                if (answerBubble === tv) {
                    removeOverlayWindow(tv)
                    answerBubble = null
                }
            }, 30000)
        }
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
                "tap_text" -> {
                    val txt = a.optString("text")
                    val exact = a.optBoolean("exact", false)
                    cursorTap(textTargetRect(txt, exact)) { safe(cb) { cb(tapText(txt, exact)) } }
                }
                "tap_element" -> {
                    val idx = a.optInt("index", -1)
                    cursorTap(elementRect(idx)) { safe(cb) { cb(tapElement(idx)) } }
                }
                "tap_xy" -> {
                    if (!a.has("x") || !a.has("y")) cb(bad("x and y are needed."))
                    else {
                        val x = a.optDouble("x").toFloat()
                        val y = a.optDouble("y").toFloat()
                        cursorTap(Rect(x.toInt() - 1, y.toInt() - 1, x.toInt() + 1, y.toInt() + 1)) {
                            safe(cb) { gesture(x, y, -1f, -1f, 60L, cb) }
                        }
                    }
                }
                "swipe" -> {
                    val x1 = a.optDouble("x1").toFloat()
                    val y1 = a.optDouble("y1").toFloat()
                    val x2 = a.optDouble("x2").toFloat()
                    val y2 = a.optDouble("y2").toFloat()
                    val ms = a.optLong("ms", 300L).coerceIn(50L, 3000L)
                    cursorDrag(x1, y1, x2, y2, ms) { safe(cb) { gesture(x1, y1, x2, y2, ms, cb) } }
                }
                "scroll" -> {
                    val dir = a.optString("direction", "down")
                    val sp = scrollPath(dir)
                    if (sp == null) cb(scroll(dir))
                    else cursorDrag(sp[0], sp[1], sp[2], sp[3], 320L) { safe(cb) { cb(scroll(dir)) } }
                }
                "type" -> {
                    val txt = a.optString("text")
                    val rep = a.optBoolean("replace", false)
                    val sub = a.optBoolean("submit", false)
                    cursorTap(typeTargetRect()) { safe(cb) { cb(type(txt, rep, sub)) } }
                }
                "global" -> cb(global(a.optString("action")))
                "screenshot" -> shot(cb)
                "guide" -> startGuide(a, cb)
                "guide_clear" -> { main.post { endGuide(JSONObject().put("ok", true).put("clicked", false).put("message", "Cleared.")) }; cb(ok("Cleared.")) }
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
        val c = cursor
        if (c != null && c.isShowing) {
            c.veil(true)
            main.postDelayed({ shotNow { r -> main.post { c.veil(false) }; cb(r) } }, 90L)
        } else shotNow(cb)
    }

    private fun shotNow(cb: (JSONObject) -> Unit) {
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
