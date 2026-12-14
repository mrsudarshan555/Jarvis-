package com.mrsudarshan.jarvis

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.media.AudioManager
import android.os.Build
import android.os.IBinder
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min

/**
 * The floating green StonicX orb. It lives above other apps, can be dragged,
 * snaps to a screen edge on release, resizes from the corner, and exposes
 * Mute / Build / Code / Terminal without reopening the full app first.
 */
class OverlayOrbService : Service() {
    private lateinit var wm: WindowManager
    private lateinit var root: LinearLayout
    private lateinit var web: WebView
    private lateinit var bar: LinearLayout
    private lateinit var muteBtn: TextView
    private lateinit var params: WindowManager.LayoutParams
    private lateinit var audio: AudioManager
    private val prefs by lazy { getSharedPreferences("stonicx_orb", MODE_PRIVATE) }

    private var size = 0
    private var muted = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        running = true
        instance = this
        wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        audio = getSystemService(Context.AUDIO_SERVICE) as AudioManager
        muted = audio.isStreamMute(AudioManager.STREAM_MUSIC)
        startForeground(NOTIF_ID, notification())
        build()
        com.mrsudarshan.jarvis.live.LiveService.orbSink = object : com.mrsudarshan.jarvis.live.OrbSink {
            private var lastLevel = 0L
            override fun onState(state: String) {
                web.post { try { web.evaluateJavascript("try{setState('" + state + "')}catch(e){}", null) } catch (_: Exception) {} }
            }
            override fun onLevel(mic: Float, out: Float) {
                val now = System.currentTimeMillis()
                if (now - lastLevel < 66) return
                lastLevel = now
                web.post { try { web.evaluateJavascript("try{setLevel($mic,$out)}catch(e){}", null) } catch (_: Exception) {} }
            }
        }
        val cur = com.mrsudarshan.jarvis.live.LiveService.currentState()
        if (cur != "idle") web.post { try { web.evaluateJavascript("try{setState('" + cur + "')}catch(e){}", null) } catch (_: Exception) {} }
    }

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density + 0.5f).toInt()

    private fun screen(): Pair<Int, Int> {
        val m = resources.displayMetrics
        return Pair(m.widthPixels, m.heightPixels)
    }

    private fun build() {
        size = prefs.getInt("size", dp(176)).coerceIn(dp(116), dp(280))
        root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = GradientDrawable().apply {
                setColor(0x99020a06.toInt())
                cornerRadius = dp(18).toFloat()
                setStroke(dp(1), 0xFF2F7A52.toInt())
            }
            clipToOutline = false
        }

        bar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(5), 0, dp(2), 0)
        }
        val grip = TextView(this).apply {
            text = "⠿"
            setTextColor(0xFF8FE0B2.toInt())
            textSize = 12f
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(dp(22), dp(24))
            setOnTouchListener(dragListener())
        }
        val title = TextView(this).apply {
            text = "STONICX"
            setTextColor(0xFF9FE6BD.toInt())
            textSize = 8f
            letterSpacing = 0.18f
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, dp(24), 1f)
        }
        val resize = TextView(this).apply {
            text = "⤡"
            setTextColor(0xFF9FE6BD.toInt())
            textSize = 13f
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(dp(26), dp(24))
            setOnTouchListener(resizeListener())
        }
        val close = TextView(this).apply {
            text = "×"
            setTextColor(0xFFB7D8C7.toInt())
            textSize = 16f
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(dp(26), dp(24))
            setOnClickListener { stopSelf() }
        }
        bar.addView(grip)
        bar.addView(title)
        bar.addView(resize)
        bar.addView(close)
        root.addView(bar, LinearLayout.LayoutParams(size, dp(24)))

        web = WebView(this)
        web.setBackgroundColor(Color.TRANSPARENT)
        web.setLayerType(View.LAYER_TYPE_HARDWARE, null)
        web.settings.javaScriptEnabled = true
        web.settings.domStorageEnabled = true
        web.settings.allowFileAccess = true
        web.settings.mediaPlaybackRequiresUserGesture = false
        web.webViewClient = object : WebViewClient() {}
        web.loadUrl("file:///android_asset/www/orb/ledorb.html")
        root.addView(web, LinearLayout.LayoutParams(size, size))

        val controls = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            setPadding(dp(4), dp(3), dp(4), dp(4))
        }
        muteBtn = chip(if (muted) "UNMUTE" else "MUTE") { toggleMute() }
        controls.addView(muteBtn)
        controls.addView(chip("BUILD") { open("build") })
        controls.addView(chip("CODE") { open("code") })
        controls.addView(chip("TERM") { open("terminal") })
        controls.addView(chip("DRAW") { open("draw") })
        controls.addView(chip("HIDE") { open("hide") })
        root.addView(controls, LinearLayout.LayoutParams(size, dp(30)))

        params = WindowManager.LayoutParams(
            size,
            size + dp(54),
            if (Build.VERSION.SDK_INT >= 26) WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
            else @Suppress("DEPRECATION") WindowManager.LayoutParams.TYPE_PHONE,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            val (sw, sh) = screen()
            x = prefs.getInt("x", sw - size - dp(8)).coerceIn(0, max(0, sw - size))
            y = prefs.getInt("y", sh / 3).coerceIn(0, max(0, sh - size - dp(54)))
        }
        wm.addView(root, params)
    }

    private fun chip(label: String, tap: () -> Unit): TextView = TextView(this).apply {
        text = label
        setTextColor(0xFF9FE6BD.toInt())
        textSize = 7f
        letterSpacing = 0.04f
        gravity = Gravity.CENTER
        isClickable = true
        isFocusable = false
        setPadding(dp(1), 0, dp(1), 0)
        layoutParams = LinearLayout.LayoutParams(0, dp(23), 1f).apply { marginEnd = dp(3) }
        background = GradientDrawable().apply {
            setColor(0xAA04120B.toInt())
            cornerRadius = dp(7).toFloat()
            setStroke(dp(1), 0xFF244C39.toInt())
        }
        setOnClickListener { tap() }
    }

    private fun dragListener() = object : View.OnTouchListener {
        private var downX = 0f
        private var downY = 0f
        private var startX = 0
        private var startY = 0
        private var lastX = 0f
        private var lastY = 0f
        private var lastT = 0L
        private var vx = 0f
        private var vy = 0f
        override fun onTouch(v: View, e: MotionEvent): Boolean {
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downX = e.rawX; downY = e.rawY
                    startX = params.x; startY = params.y
                    lastX = e.rawX; lastY = e.rawY; lastT = System.currentTimeMillis()
                    vx = 0f; vy = 0f
                }
                MotionEvent.ACTION_MOVE -> {
                    val (sw, sh) = screen()
                    params.x = (startX + (e.rawX - downX).toInt()).coerceIn(0, max(0, sw - params.width))
                    params.y = (startY + (e.rawY - downY).toInt()).coerceIn(0, max(0, sh - params.height))
                    wm.updateViewLayout(root, params)
                    val now = System.currentTimeMillis()
                    val dt = (now - lastT).coerceAtLeast(1L)
                    if (now - lastT < 120) {
                        vx = (e.rawX - lastX) / dt * 1000f
                        vy = (e.rawY - lastY) / dt * 1000f
                    }
                    lastX = e.rawX; lastY = e.rawY; lastT = now
                }
                MotionEvent.ACTION_UP -> {
                    if (hypot(vx, vy) > 1200f) fling(vx, vy) else snap()
                }
                MotionEvent.ACTION_CANCEL -> snap()
            }
            return true
        }
    }

    /** Throw the orb: it keeps flying, bounces off the screen edges and settles with a particle burst. */
    private fun fling(vxIn: Float, vyIn: Float) {
        val (sw, sh) = screen()
        var vx = vxIn.coerceIn(-7000f, 7000f)
        var vy = vyIn.coerceIn(-7000f, 7000f)
        try {
            web.evaluateJavascript(
                "try{window.__orbThrow&&window.__orbThrow(" + (hypot(vx, vy) / 1400f) + ")}catch(e){}", null
            )
        } catch (e: Exception) { }
        val started = System.currentTimeMillis()
        var last = started
        val step = object : Runnable {
            override fun run() {
                val now = System.currentTimeMillis()
                val dt = ((now - last).coerceIn(1L, 40L)) / 1000f
                last = now
                params.x += (vx * dt).toInt()
                params.y += (vy * dt).toInt()
                if (params.x <= 0) { params.x = 0; vx = -vx * 0.55f }
                else if (params.x >= sw - params.width) { params.x = sw - params.width; vx = -vx * 0.55f }
                if (params.y <= 0) { params.y = 0; vy = -vy * 0.55f }
                else if (params.y >= sh - params.height) { params.y = sh - params.height; vy = -vy * 0.55f }
                wm.updateViewLayout(root, params)
                vx *= 0.93f; vy *= 0.93f
                if (hypot(vx, vy) > dp(90).toFloat() && now - started < 1600) root.postOnAnimation(this)
                else snap()
            }
        }
        root.postOnAnimation(step)
    }

    private fun resizeListener() = object : View.OnTouchListener {
        private var downX = 0f
        private var downY = 0f
        private var base = 0
        override fun onTouch(v: View, e: MotionEvent): Boolean {
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downX = e.rawX; downY = e.rawY; base = size
                }
                MotionEvent.ACTION_MOVE -> {
                    val d = max(e.rawX - downX, e.rawY - downY).toInt()
                    resize((base + d).coerceIn(dp(104), dp(280)))
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    prefs.edit().putInt("size", size).apply()
                    snap()
                }
            }
            return true
        }
    }

    private fun resize(next: Int) {
        if (next == size) return
        size = next
        params.width = size
        params.height = size + dp(54)
        root.layoutParams.width = size
        root.layoutParams.height = size + dp(54)
        bar.layoutParams = LinearLayout.LayoutParams(size, dp(24))
        web.layoutParams = LinearLayout.LayoutParams(size, size)
        val controls = root.getChildAt(2)
        controls.layoutParams = LinearLayout.LayoutParams(size, dp(30))
        val (sw, sh) = screen()
        params.x = params.x.coerceIn(0, max(0, sw - size))
        params.y = params.y.coerceIn(0, max(0, sh - size - dp(54)))
        wm.updateViewLayout(root, params)
    }

    private fun snap() {
        val (sw, sh) = screen()
        params.x = if (params.x + params.width / 2 < sw / 2) dp(4) else sw - params.width - dp(4)
        params.y = params.y.coerceIn(0, max(0, sh - params.height))
        wm.updateViewLayout(root, params)
        prefs.edit().putInt("x", params.x).putInt("y", params.y).apply()
    }

    private fun toggleMute() {
        muted = !muted
        audio.adjustStreamVolume(
            AudioManager.STREAM_MUSIC,
            if (muted) AudioManager.ADJUST_MUTE else AudioManager.ADJUST_UNMUTE,
            AudioManager.FLAG_SHOW_UI
        )
        muteBtn.text = if (muted) "UNMUTE" else "MUTE"
        Toast.makeText(this, if (muted) "StonicX muted" else "StonicX unmuted", Toast.LENGTH_SHORT).show()
    }

    private fun open(where: String) {
        if (where == "draw") {
            val a = JarvisAccessibilityService.instance
            if (a != null) {
                a.openDrawOverlay()
                return
            }
        }
        val i = Intent(this, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            putExtra("overlay_cmd", where)
        }
        startActivity(i)
    }

    private fun notification(): Notification {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26) {
            nm.createNotificationChannel(NotificationChannel(CHANNEL, "StonicX orb", NotificationManager.IMPORTANCE_LOW))
        }
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL) else @Suppress("DEPRECATION") Notification.Builder(this)
        return b.setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("StonicX orb")
            .setContentText("Floating controls are active")
            .setContentIntent(open)
            .setOngoing(true)
            .build()
    }

    override fun onDestroy() {
        if (instance === this) instance = null
        running = false
        com.mrsudarshan.jarvis.live.LiveService.orbSink = null
        try { if (this::root.isInitialized) wm.removeView(root) } catch (e: Exception) {}
        try { if (this::web.isInitialized) web.destroy() } catch (e: Exception) {}
        super.onDestroy()
    }

    companion object {
        const val CHANNEL = "stonicx_orb"
        const val NOTIF_ID = 9021
        @Volatile var running = false
            private set
        @Volatile private var instance: OverlayOrbService? = null

        /** Centre of the floating orb in dp (= CSS px), or null when it is not showing. The ink scene starts from here. */
        fun centerDp(): FloatArray? {
            val o = instance ?: return null
            if (!o::root.isInitialized || o.root.visibility != View.VISIBLE) return null
            val d = o.resources.displayMetrics.density
            return floatArrayOf((o.params.x + o.size / 2f) / d, (o.params.y + o.dp(24) + o.size / 2f) / d)
        }

        /** Hide the floating orb while the ink scene shows its own (same) orb, show it again afterwards. */
        fun setHidden(hide: Boolean) {
            val o = instance ?: return
            o.root.post { if (o::root.isInitialized) o.root.visibility = if (hide) View.INVISIBLE else View.VISIBLE }
        }

        fun start(ctx: Context) {
            val i = Intent(ctx, OverlayOrbService::class.java)
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i) else ctx.startService(i)
        }

        fun stop(ctx: Context) {
            ctx.stopService(Intent(ctx, OverlayOrbService::class.java))
        }
    }
}
