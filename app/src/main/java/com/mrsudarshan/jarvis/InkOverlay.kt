package com.mrsudarshan.jarvis

import android.annotation.SuppressLint
import android.graphics.Color
import android.graphics.PixelFormat
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import org.json.JSONArray
import org.json.JSONObject

/**
 * The JARVIS "ink" layer: one full-screen, see-through, touch-through WebView over whatever app is open. It draws the
 * LED globe, its speech bubble, the reticle cursor and the typing HUD window (www/ink/ink.js). All the looks and the
 * animation live in JavaScript; this class only opens the window, queues commands until the page is ready and removes
 * the window when the page says the screen is empty again.
 *
 * The big window never takes a touch. The few things that can be tapped (a window's close x, "Clear all") get a tiny
 * transparent window of their own at the spot the page reports, so everything else still reaches the app underneath.
 */
class InkOverlay(
    private val svc: JarvisAccessibilityService,
    private val onClosed: () -> Unit
) {
    private val main = Handler(Looper.getMainLooper())
    private var frame: FrameLayout? = null
    private var web: WebView? = null
    private var ready = false
    private val pending = ArrayList<String>()
    private val hitViews = HashMap<String, View>()
    private var dragX = 0f
    private var dragY = 0f

    val isShowing: Boolean get() = frame != null

    /** [json] is one ink command, e.g. {"op":"explain","title":"Black hole","lines":["…"]}. Main thread. */
    @SuppressLint("SetJavaScriptEnabled")
    fun run(json: String): Boolean {
        if (frame != null) {
            send(json)
            return true
        }
        val f = FrameLayout(svc)
        f.setBackgroundColor(Color.TRANSPARENT)
        val w = try { WebView(svc) } catch (e: Exception) { return false }
        w.setBackgroundColor(Color.TRANSPARENT)
        w.setLayerType(View.LAYER_TYPE_HARDWARE, null)
        w.settings.javaScriptEnabled = true
        w.settings.allowFileAccess = true
        w.isVerticalScrollBarEnabled = false
        w.overScrollMode = View.OVER_SCROLL_NEVER
        w.addJavascriptInterface(HostBridge(), "StonicHost")
        w.webViewClient = object : WebViewClient() {
            @android.annotation.TargetApi(26)
            override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
                main.post { hide() }
                return true
            }
        }
        f.addView(w, FrameLayout.LayoutParams(-1, -1))

        // Never takes a touch: the app underneath stays fully usable.
        val lp = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT
        )
        if (!svc.addOverlayWindow(f, lp)) {
            try { w.destroy() } catch (e: Exception) {}
            return false
        }
        frame = f
        web = w
        ready = false
        pending.clear()
        // Safe areas in CSS px (the WebView's CSS px are dp).
        val dm = svc.resources.displayMetrics
        val sbId = svc.resources.getIdentifier("status_bar_height", "dimen", "android")
        val navId = svc.resources.getIdentifier("navigation_bar_height", "dimen", "android")
        val top = if (sbId > 0) svc.resources.getDimensionPixelSize(sbId) / dm.density else 28f
        val bottom = if (navId > 0) svc.resources.getDimensionPixelSize(navId) / dm.density else 20f
        pending.add("{\"op\":\"insets\",\"top\":${top.toInt()},\"bottom\":${(bottom + 8f).toInt()}}")
        pending.add(json)
        w.loadUrl("file:///android_asset/www/ink/ink.html")
        return true
    }

    /** The screen scrolled or changed under the marks: they fade out. */
    fun marksOff() {
        if (frame != null) send("{\"op\":\"marks_off\"}")
    }

    private fun clearHits() {
        for (v in hitViews.values) try { svc.removeOverlayWindow(v) } catch (e: Exception) {}
        hitViews.clear()
    }

    private fun hitParams(r: IntArray): WindowManager.LayoutParams {
        val lp = WindowManager.LayoutParams(
            maxOf(1, r[2]), maxOf(1, r[3]),
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT
        )
        lp.gravity = Gravity.TOP or Gravity.START
        lp.x = r[0]
        lp.y = r[1]
        return lp
    }

    /**
     * A window's title bar: dragging it moves the window. The page is told the finger's distance from where it went down
     * (in dp); the page moves the window and then reports the new spot, which moves this tiny touch window with it.
     */
    private fun dragListener(id: String): View.OnTouchListener = View.OnTouchListener { _, ev ->
        val d = svc.resources.displayMetrics.density
        val q = JSONObject.quote(id)
        when (ev.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                dragX = ev.rawX
                dragY = ev.rawY
                send("{\"op\":\"dragstart\",\"id\":$q}")
                true
            }
            MotionEvent.ACTION_MOVE -> {
                val dx = Math.round((ev.rawX - dragX) / d * 10f) / 10.0
                val dy = Math.round((ev.rawY - dragY) / d * 10f) / 10.0
                send("{\"op\":\"drag\",\"id\":$q,\"dx\":$dx,\"dy\":$dy}")
                true
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                send("{\"op\":\"dragend\"}")
                true
            }
            else -> false
        }
    }

    /** [arr] is the page's list of tap spots, [{id,x,y,w,h}] in dp. Adds, moves and removes the tiny windows to match. */
    private fun setHits(arr: JSONArray?) {
        if (frame == null) return
        val d = svc.resources.displayMetrics.density
        val want = HashMap<String, IntArray>()
        if (arr != null) for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val id = o.optString("id")
            if (id.isEmpty()) continue
            want[id] = intArrayOf((o.optDouble("x") * d).toInt(), (o.optDouble("y") * d).toInt(), (o.optDouble("w") * d).toInt(), (o.optDouble("h") * d).toInt())
        }
        val it = hitViews.entries.iterator()
        while (it.hasNext()) {
            val e = it.next()
            if (!want.containsKey(e.key)) {
                try { svc.removeOverlayWindow(e.value) } catch (ex: Exception) {}
                it.remove()
            }
        }
        for ((id, r) in want) {
            val lp = hitParams(r)
            val v = hitViews[id]
            if (v == null) {
                val nv = View(svc)
                nv.setBackgroundColor(Color.TRANSPARENT)
                if (id.startsWith("d:")) nv.setOnTouchListener(dragListener(id))
                else nv.setOnClickListener { send("{\"op\":\"tap\",\"id\":" + JSONObject.quote(id) + "}") }
                if (svc.addOverlayWindow(nv, lp)) hitViews[id] = nv
            } else {
                svc.updateOverlayWindow(v, lp)
            }
        }
    }

    fun hide() {
        val f = frame ?: return
        clearHits()
        val w = web
        frame = null
        web = null
        ready = false
        pending.clear()
        try { svc.removeOverlayWindow(f) } catch (e: Exception) {}
        try { f.removeAllViews(); w?.destroy() } catch (e: Exception) {}
        try { OverlayOrbService.setHidden(false) } catch (e: Exception) {}
        onClosed()
    }

    private fun send(json: String) {
        val w = web ?: return
        if (!ready) {
            pending.add(json)
            return
        }
        // The command goes in as a JSON string literal and is parsed inside the page.
        val js = "try{StonicInk.cmd(" + JSONObject.quote(json) + ")}catch(e){}"
        try { w.evaluateJavascript(js, null) } catch (e: Exception) {}
    }

    private fun handle(json: String) {
        val type = try { JSONObject(json).optString("type") } catch (e: Exception) { return }
        when (type) {
            "ready" -> {
                ready = true
                val list = ArrayList(pending)
                pending.clear()
                for (p in list) send(p)
            }
            "hits" -> setHits(try { JSONObject(json).optJSONArray("rects") } catch (e: Exception) { null })
            "empty" -> hide()
        }
    }

    inner class HostBridge {
        @JavascriptInterface
        fun post(json: String) {
            main.post { handle(json) }
        }
    }
}
