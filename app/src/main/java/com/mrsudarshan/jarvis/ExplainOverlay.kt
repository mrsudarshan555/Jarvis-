package com.mrsudarshan.jarvis

import android.annotation.SuppressLint
import android.graphics.Color
import android.graphics.PixelFormat
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import org.json.JSONObject

/**
 * "Explains anything": the StonicX draw board (cards, charts, timelines, flows, quizzes...) slides up as a
 * bottom sheet over whatever app the user is in. The window only covers the lower part of the screen and does
 * not take touches outside itself, so the app above stays usable. The same draw/board.html that runs inside
 * StonicX runs here; when it finds the [HostBridge] named StonicHost it talks to Kotlin instead of to a parent page.
 */
class ExplainOverlay(
    private val svc: JarvisAccessibilityService,
    private val onEvent: (String) -> Unit,
    private val onClosed: () -> Unit
) {
    private val main = Handler(Looper.getMainLooper())
    private var frame: FrameLayout? = null
    private var web: WebView? = null
    private var ready = false
    private var pending: String? = null
    private var sheetHeight = 0

    val isShowing: Boolean get() = frame != null

    /** [payloadJson] is {"mode":"draw","payload":{...}}. A second call while open replaces the drawing. */
    @SuppressLint("SetJavaScriptEnabled")
    fun show(payloadJson: String): Boolean {
        if (frame != null) {
            deliver(payloadJson)
            return true
        }
        val dm = svc.resources.displayMetrics
        sheetHeight = (dm.heightPixels * 0.68f).toInt().coerceAtLeast((320 * dm.density).toInt())

        val f = FrameLayout(svc)
        f.setBackgroundColor(Color.TRANSPARENT)

        val w = try { WebView(svc) } catch (e: Exception) { return false }
        w.setBackgroundColor(Color.TRANSPARENT)
        w.setLayerType(View.LAYER_TYPE_HARDWARE, null)
        w.settings.javaScriptEnabled = true
        w.settings.domStorageEnabled = true
        w.settings.allowFileAccess = true
        w.settings.cacheMode = WebSettings.LOAD_DEFAULT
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

        val lp = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            sheetHeight,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply { gravity = Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL }

        if (!svc.addOverlayWindow(f, lp)) {
            try { w.destroy() } catch (e: Exception) {}
            return false
        }
        frame = f
        web = w
        ready = false
        pending = payloadJson

        f.translationY = sheetHeight.toFloat()
        f.animate().translationY(0f).setDuration(260).start()
        w.loadUrl("file:///android_asset/www/draw/board.html")
        return true
    }

    fun hide() {
        val f = frame ?: return
        val w = web
        frame = null
        web = null
        ready = false
        pending = null
        try {
            f.animate().translationY(sheetHeight.toFloat()).setDuration(200).withEndAction {
                try { svc.removeOverlayWindow(f) } catch (e: Exception) {}
                try { f.removeAllViews(); w?.destroy() } catch (e: Exception) {}
            }.start()
        } catch (e: Exception) {
            try { svc.removeOverlayWindow(f) } catch (e2: Exception) {}
            try { f.removeAllViews(); w?.destroy() } catch (e2: Exception) {}
        }
        onClosed()
    }

    private fun deliver(payloadJson: String) {
        val w = web ?: return
        if (!ready) {
            pending = payloadJson
            return
        }
        val js = "try{window.postMessage({__stonicx:1,board:" + payloadJson + "},'*')}catch(e){}"
        try { w.evaluateJavascript(js, null) } catch (e: Exception) {}
    }

    private fun handle(json: String) {
        val type = try { JSONObject(json).optString("type") } catch (e: Exception) { return }
        when (type) {
            "ready" -> {
                ready = true
                val p = pending
                pending = null
                if (p != null) deliver(p)
            }
            "close" -> hide()
            else -> try { onEvent(json) } catch (e: Exception) {}
        }
    }

    /** Called by board.html as StonicHost.post(jsonString); JavaScript calls arrive on a background thread. */
    inner class HostBridge {
        @JavascriptInterface
        fun post(json: String) {
            main.post { handle(json) }
        }
    }
}
