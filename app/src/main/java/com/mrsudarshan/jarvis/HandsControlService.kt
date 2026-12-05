package com.mrsudarshan.jarvis

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject

/**
 * Hands touch: a transparent floating camera + hand cursor over ANY app.
 * The page (hands/control.html) tracks the fingertip and sends pinch down/up;
 * this service turns those into real taps, long-presses and swipes through
 * JarvisAccessibilityService. Needs the accessibility service ON once.
 *
 * The window is an accessibility overlay, so no "draw over other apps" dialog.
 * It is NOT_TOUCHABLE, so fingers still reach the app underneath; the small
 * floating bar is the only touchable part (Home / Back / Recents / Stop).
 */
class HandsControlService : Service() {

    companion object {
        private const val TAG = "HandsControl"
        private const val CHANNEL = "jarvis_hands_touch"
        private const val NOTIF_ID = 4720
        const val ACTION_START = "com.mrsudarshan.jarvis.hands.START"
        const val ACTION_STOP = "com.mrsudarshan.jarvis.hands.STOP"
        const val ACTION_HOME = "com.mrsudarshan.jarvis.hands.HOME"
        const val ACTION_BACK = "com.mrsudarshan.jarvis.hands.BACK"

        @Volatile var running = false
            private set

        fun start(ctx: Context) {
            val i = Intent(ctx, HandsControlService::class.java).setAction(ACTION_START)
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i) else ctx.startService(i)
        }

        fun stop(ctx: Context) {
            ctx.stopService(Intent(ctx, HandsControlService::class.java).setAction(ACTION_STOP))
        }
    }

    private val main = Handler(Looper.getMainLooper())
    private var web: WebView? = null
    private var bar: View? = null
    private var downSet = false
    private var downAt = 0L
    private var downX = 0f
    private var downY = 0f

    private val screenReceiver = object : BroadcastReceiver() {
        override fun onReceive(c: Context?, i: Intent?) {
            if (i?.action == Intent.ACTION_SCREEN_OFF) stopSelf()
        }
    }

    override fun onCreate() {
        super.onCreate()
        makeChannel()
        try { registerReceiver(screenReceiver, IntentFilter(Intent.ACTION_SCREEN_OFF)) } catch (e: Exception) {}
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> { stopSelf(); return START_NOT_STICKY }
            ACTION_HOME -> { JarvisAccessibilityService.instance?.handGlobal("home"); return START_NOT_STICKY }
            ACTION_BACK -> { JarvisAccessibilityService.instance?.handGlobal("back"); return START_NOT_STICKY }
            else -> if (!startControl()) return START_NOT_STICKY
        }
        return START_NOT_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun makeChannel() {
        if (Build.VERSION.SDK_INT < 26) return
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (nm.getNotificationChannel(CHANNEL) != null) return
        nm.createNotificationChannel(NotificationChannel(CHANNEL,
            getString(R.string.hands_ctl_channel), NotificationManager.IMPORTANCE_LOW).apply {
            description = getString(R.string.hands_ctl_text)
            setShowBadge(false)
        })
    }

    private fun pending(action: String, code: Int): PendingIntent {
        val i = Intent(this, HandsControlService::class.java).setAction(action)
        val f = PendingIntent.FLAG_UPDATE_CURRENT or
            (if (Build.VERSION.SDK_INT >= 23) PendingIntent.FLAG_IMMUTABLE else 0)
        return PendingIntent.getService(this, code, i, f)
    }

    private fun notification(): Notification {
        val open = PendingIntent.getActivity(this, 31,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT),
            PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 23) PendingIntent.FLAG_IMMUTABLE else 0))
        val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL)
                else @Suppress("DEPRECATION") Notification.Builder(this)
        b.setSmallIcon(android.R.drawable.ic_menu_view)
            .setContentTitle(getString(R.string.hands_ctl_title))
            .setContentText(getString(R.string.hands_ctl_text))
            .setOngoing(true)
            .setShowWhen(false)
            .setCategory(Notification.CATEGORY_SERVICE)
            .setContentIntent(open)
            .addAction(Notification.Action.Builder(null, getString(R.string.hands_ctl_home), pending(ACTION_HOME, 32)).build())
            .addAction(Notification.Action.Builder(null, getString(R.string.hands_ctl_back), pending(ACTION_BACK, 33)).build())
            .addAction(Notification.Action.Builder(null, getString(R.string.hands_ctl_stop), pending(ACTION_STOP, 34)).build())
        return b.build()
    }

    private fun startControl(): Boolean {
        if (running) return true
        // satisfy the foreground-service contract before any early-exit check
        val n = notification()
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA)
            } else {
                startForeground(NOTIF_ID, n)
            }
        } catch (e: Exception) {
            Log.w(TAG, "startForeground failed: ${e.message}")
            try { startForeground(NOTIF_ID, n) } catch (e2: Exception) {
                Toast.makeText(this, R.string.hands_ctl_no_cam, Toast.LENGTH_LONG).show()
                stopSelf(); return false
            }
        }
        if (JarvisAccessibilityService.instance == null) {
            Toast.makeText(this, R.string.hands_ctl_no_a11y, Toast.LENGTH_LONG).show()
            try { startActivity(Intent(android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (e: Exception) {}
            stopSelf()
            return false
        }
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            Toast.makeText(this, R.string.hands_ctl_no_cam, Toast.LENGTH_LONG).show()
            stopSelf()
            return false
        }

        val w = buildWeb()
        val b = buildBar()
        val svc = JarvisAccessibilityService.instance
        if (svc == null || !svc.addOverlayWindow(w, webParams()) || !svc.addOverlayWindow(b, barParams())) {
            try { svc?.removeOverlayWindow(w) } catch (e: Exception) {}
            try { w.destroy() } catch (e: Exception) {}
            Toast.makeText(this, R.string.hands_ctl_no_a11y, Toast.LENGTH_LONG).show()
            stopSelf()
            return false
        }
        web = w
        bar = b
        running = true
        return true
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun buildWeb(): WebView {
        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()
        val w = WebView(this)
        w.setBackgroundColor(Color.TRANSPARENT)
        w.setLayerType(View.LAYER_TYPE_HARDWARE, null)
        w.settings.javaScriptEnabled = true
        w.settings.domStorageEnabled = true
        w.settings.mediaPlaybackRequiresUserGesture = false
        w.settings.allowFileAccess = false
        w.settings.allowContentAccess = false
        w.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                loader.shouldInterceptRequest(request.url)
        }
        w.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                try {
                    val video = PermissionRequest.RESOURCE_VIDEO_CAPTURE
                    if (request.resources.contains(video)) request.grant(arrayOf(video)) else request.deny()
                } catch (e: Exception) { request.deny() }
            }
        }
        w.addJavascriptInterface(Bridge(), "HandsCtl")
        w.loadUrl("https://appassets.androidplatform.net/assets/www/hands/control.html")
        return w
    }

    private fun dp(v: Int): Int = Math.round(v * resources.displayMetrics.density)

    private fun webParams(): WindowManager.LayoutParams = WindowManager.LayoutParams(
        WindowManager.LayoutParams.MATCH_PARENT,
        WindowManager.LayoutParams.MATCH_PARENT,
        WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
            WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
            WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or
            WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON,
        android.graphics.PixelFormat.TRANSLUCENT
    ).apply {
        gravity = Gravity.TOP or Gravity.START
        title = "StonicX hands cursor"
    }

    private fun barParams(): WindowManager.LayoutParams = WindowManager.LayoutParams(
        WindowManager.LayoutParams.WRAP_CONTENT,
        WindowManager.LayoutParams.WRAP_CONTENT,
        WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
            WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON,
        android.graphics.PixelFormat.TRANSLUCENT
    ).apply {
        gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
        y = dp(42)
        title = "StonicX hands bar"
    }

    private fun buildBar(): View {
        val bar = LinearLayout(this)
        bar.orientation = LinearLayout.HORIZONTAL
        bar.gravity = Gravity.CENTER
        bar.setPadding(dp(4), dp(3), dp(4), dp(3))
        val bg = GradientDrawable()
        bg.cornerRadius = dp(24).toFloat()
        bg.setColor(0xD904140B.toInt())
        bg.setStroke(dp(1), 0x805FFFB0.toInt())
        bar.background = bg

        fun button(label: String, action: String) {
            val t = TextView(this)
            t.text = label
            t.setTextColor(0xFF9EFFCF.toInt())
            t.textSize = 17f
            t.gravity = Gravity.CENTER
            val lp = LinearLayout.LayoutParams(dp(48), dp(42))
            t.layoutParams = lp
            t.setOnClickListener { command(action) }
            bar.addView(t)
        }
        button("\u2302", "home")
        button("\u2190", "back")
        button("\u25A3", "recents")
        button("\u2715", "stop")
        return bar
    }

    private fun command(c: String) {
        if (c == "stop") { stopSelf(); return }
        val svc = JarvisAccessibilityService.instance
        if (svc == null) { Toast.makeText(this, R.string.hands_ctl_no_a11y, Toast.LENGTH_SHORT).show(); stopSelf(); return }
        svc.handGlobal(c)
    }

    private fun px(nx: Float, ny: Float): Pair<Float, Float> {
        val w = web?.width?.toFloat()?.takeIf { it > 1 } ?: resources.displayMetrics.widthPixels.toFloat()
        val h = web?.height?.toFloat()?.takeIf { it > 1 } ?: resources.displayMetrics.heightPixels.toFloat()
        return Pair(nx.coerceIn(0f, 1f) * w, ny.coerceIn(0f, 1f) * h)
    }

    private fun onDown(x: Float, y: Float) {
        downSet = true
        downAt = SystemClock.uptimeMillis()
        downX = x
        downY = y
    }

    private fun onUp(x: Float, y: Float) {
        if (!downSet) return
        downSet = false
        val svc = JarvisAccessibilityService.instance
        if (svc == null) { Toast.makeText(this, R.string.hands_ctl_no_a11y, Toast.LENGTH_SHORT).show(); stopSelf(); return }
        val a = px(downX, downY)
        val b = px(x, y)
        val moved = Math.hypot((b.first - a.first).toDouble(), (b.second - a.second).toDouble()).toFloat()
        val held = SystemClock.uptimeMillis() - downAt
        val tapSlop = dp(16).toFloat()
        when {
            moved <= tapSlop && held < 650 -> svc.handTap(b.first, b.second, false)
            moved <= tapSlop -> svc.handTap(a.first, a.second, true)
            else -> svc.handSwipe(a.first, a.second, b.first, b.second, held.coerceIn(90L, 550L))
        }
    }

    private inner class Bridge {
        @android.webkit.JavascriptInterface
        fun event(json: String) {
            main.post {
                try {
                    val o = JSONObject(json)
                    val x = o.optDouble("x", 0.5).toFloat()
                    val y = o.optDouble("y", 0.5).toFloat()
                    when (o.optString("t")) {
                        "down" -> onDown(x, y)
                        "up" -> onUp(x, y)
                        "cancel" -> downSet = false
                        "home" -> command("home")
                        "back" -> command("back")
                        "recents" -> command("recents")
                        "stop" -> stopSelf()
                        "error" -> {
                            val m = o.optString("message", "")
                            if (m.isNotEmpty()) Toast.makeText(this@HandsControlService, m, Toast.LENGTH_LONG).show()
                        }
                    }
                } catch (e: Exception) {}
            }
        }
    }

    override fun onDestroy() {
        running = false
        try { unregisterReceiver(screenReceiver) } catch (e: Exception) {}
        val w = web
        val b = bar
        val svc = JarvisAccessibilityService.instance
        try { if (w != null) svc?.removeOverlayWindow(w) } catch (e: Exception) {}
        try { if (b != null) svc?.removeOverlayWindow(b) } catch (e: Exception) {}
        web = null
        bar = null
        try {
            w?.stopLoading()
            w?.loadUrl("about:blank")
            w?.destroy()
        } catch (e: Exception) {}
        try { stopForeground(true) } catch (e: Exception) {}
        super.onDestroy()
    }
}
