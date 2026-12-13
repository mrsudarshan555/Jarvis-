package com.mrsudarshan.jarvis.live

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import com.mrsudarshan.jarvis.MainActivity
import com.mrsudarshan.jarvis.R
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentLinkedQueue

/** What the page (through MainActivity) must be told. All calls may come from any thread. */
interface LiveSink {
    fun onState(state: String)                                  // connecting | listening | thinking | speaking | idle | error
    fun onTranscript(role: String, text: String, final: Boolean) // role: user | jarvis
    fun onToolCall(id: String, name: String, argsJson: String)
    fun onError(code: String, detail: String, fatal: Boolean)
    fun onLevel(mic: Float, out: Float)
}

/** The floating orb (OverlayOrbService) listens to the live session too. */
interface OrbSink {
    fun onState(state: String)
    fun onLevel(mic: Float, out: Float)
}

class LiveConfig(
    val apiKey: String,
    val models: List<String>,
    val voice: String,
    val systemPrompt: String,
    val toolsJson: String            // JSON array of Gemini function declarations
)

/**
 * Foreground service that owns the Gemini Live session: WebSocket + microphone + speaker.
 * It keeps running with the screen off (microphone | mediaPlayback foreground service types).
 */
class LiveService : Service(), GeminiLiveClient.Listener {

    companion object {
        private const val TAG = "LiveService"
        private const val CHANNEL = "jarvis_live"
        private const val NOTIF_ID = 4711
        const val ACTION_START = "com.mrsudarshan.jarvis.live.START"
        const val ACTION_STOP = "com.mrsudarshan.jarvis.live.STOP"
        private const val TOOL_TIMEOUT_MS = 60000L
        private const val PRE_CONNECT_MAX = 150          // ~3 s of 20 ms chunks

        @Volatile var sink: LiveSink? = null
        @Volatile var orbSink: OrbSink? = null
        @Volatile var pending: LiveConfig? = null
        @Volatile private var instance: LiveService? = null

        fun isRunning(): Boolean = instance != null
        fun currentState(): String = instance?.state ?: "idle"

        fun start(ctx: Context, cfg: LiveConfig) {
            pending = cfg
            val i = Intent(ctx, LiveService::class.java).setAction(ACTION_START)
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i) else ctx.startService(i)
        }

        fun stop(ctx: Context) {
            val s = instance
            if (s != null) s.shutdown(notify = true) else ctx.stopService(Intent(ctx, LiveService::class.java))
        }

        fun interrupt() { instance?.interruptSpeech() }
        fun sendText(t: String) { instance?.client?.sendText(t) }
        fun sendFrame(jpeg: ByteArray) { instance?.client?.sendVideoFrame(jpeg) }
        fun toolResult(id: String, name: String, resultJson: String) { instance?.finishTool(id, name, resultJson) }
    }

    private val main = Handler(Looper.getMainLooper())
    @Volatile private var client: GeminiLiveClient? = null
    private var engine: LiveAudioEngine? = null
    private var wakeLock: PowerManager.WakeLock? = null

    private val preConnect = ConcurrentLinkedQueue<ByteArray>()
    private val pendingTools = ConcurrentHashMap<String, Runnable>()
    private val userBuf = StringBuilder()
    private val botBuf = StringBuilder()
    @Volatile private var suppressAudio = false
    @Volatile private var speaking = false
    @Volatile private var state = "idle"
    @Volatile private var stopped = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) { shutdown(notify = true); return START_NOT_STICKY }
        instance = this
        startInForeground()
        val cfg = pending
        if (cfg == null) { fail("CONNECT_FAILED", "no configuration"); return START_NOT_STICKY }
        pending = null
        begin(cfg)
        return START_NOT_STICKY
    }

    // ---------------- foreground notification ----------------
    private fun buildNotification(): Notification {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(NotificationChannel(CHANNEL, getString(R.string.live_channel), NotificationManager.IMPORTANCE_LOW))
        }
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 23) PendingIntent.FLAG_IMMUTABLE else 0)
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), flags)
        val stop = PendingIntent.getService(this, 1, Intent(this, LiveService::class.java).setAction(ACTION_STOP), flags)
        val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL) else Notification.Builder(this)
        b.setContentTitle(getString(R.string.live_notif_title))
            .setContentText(getString(R.string.live_notif_text))
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setOngoing(true)
            .setContentIntent(open)
            .addAction(Notification.Action.Builder(null, getString(R.string.live_notif_stop), stop).build())
        return b.build()
    }

    private fun startInForeground() {
        val n = buildNotification()
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                var type = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                if (Build.VERSION.SDK_INT >= 30) type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                startForeground(NOTIF_ID, n, type)
            } else startForeground(NOTIF_ID, n)
        } catch (e: Exception) {
            Log.w(TAG, "startForeground with types failed: ${e.message}")
            try { startForeground(NOTIF_ID, n) } catch (e2: Exception) { Log.e(TAG, "startForeground failed", e2) }
        }
    }

    // ---------------- session ----------------
    private fun begin(cfg: LiveConfig) {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            fail("MIC_PERMISSION", ""); return
        }
        try {
            val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
            wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "jarvis:live").apply { setReferenceCounted(false); acquire(4 * 60 * 60 * 1000L) }
        } catch (_: Exception) {}

        setState("connecting")
        val eng = LiveAudioEngine(this,
            onMicChunk = { chunk ->
                val c = client
                if (c != null && c.isSessionReady()) {
                    while (true) { val q = preConnect.poll() ?: break; c.sendAudioChunk(q) }
                    c.sendAudioChunk(chunk)
                } else {
                    preConnect.offer(chunk)                         // keep what is said during the handshake
                    while (preConnect.size > PRE_CONNECT_MAX) preConnect.poll()
                }
            },
            onLevel = { mic, out -> sink?.onLevel(mic, out); orbSink?.onLevel(mic, out) },
            onSpeaking = { on ->
                speaking = on
                if (on) setState("speaking") else if (state == "speaking") setState("listening")
            },
            onBargeIn = {
                Log.i(TAG, "voice barge-in")
                suppressAudio = true
                engine?.flush()
                setState("listening")
            })
        engine = eng
        eng.startPlayer()
        if (!eng.startMic()) { fail("MIC_FAILED", ""); return }

        val tools = try { JSONArray(cfg.toolsJson) } catch (_: Exception) { JSONArray() }
        val c = GeminiLiveClient(cfg.apiKey, cfg.models, cfg.voice, cfg.systemPrompt, tools, this)
        client = c
        c.connect()
    }

    private fun emitState(s: String) { sink?.onState(s); orbSink?.onState(s) }

    private fun setState(s: String) {
        if (state == s || stopped) return
        state = s
        emitState(s)
    }

    private fun fail(code: String, detail: String) {
        sink?.onError(code, detail, true)
        shutdown(notify = false)
        emitState("error")
    }

    private fun interruptSpeech() {
        suppressAudio = true
        engine?.flush()
        flushBot(true)
        if (state == "speaking") setState("listening")
    }

    private fun flushUser() {
        if (userBuf.isNotEmpty()) { sink?.onTranscript("user", userBuf.toString().trim(), true); userBuf.setLength(0) }
    }

    private fun flushBot(final: Boolean) {
        if (botBuf.isNotEmpty()) { sink?.onTranscript("jarvis", botBuf.toString().trim(), final); if (final) botBuf.setLength(0) }
    }

    fun shutdown(notify: Boolean) {
        if (stopped) return
        stopped = true
        pendingTools.values.forEach { main.removeCallbacks(it) }
        pendingTools.clear()
        try { client?.disconnect() } catch (_: Exception) {}
        client = null
        try { engine?.release() } catch (_: Exception) {}
        engine = null
        try { wakeLock?.let { if (it.isHeld) it.release() } } catch (_: Exception) {}
        if (notify) emitState("idle")
        instance = null
        try { stopForeground(true) } catch (_: Exception) {}
        stopSelf()
    }

    override fun onDestroy() {
        if (!stopped) shutdown(notify = true)
        super.onDestroy()
    }

    // ---------------- GeminiLiveClient.Listener ----------------
    override fun onStatus(status: String) {
        when (status) {
            "LIVE" -> {
                val c = client
                if (c != null) while (true) { val q = preConnect.poll() ?: break; c.sendAudioChunk(q) }
                setState(if (speaking) "speaking" else "listening")
            }
            "CONNECTING", "CONFIGURING", "RECONNECTING" -> setState("connecting")
        }
    }

    override fun onAudio(pcm24k: ByteArray) {
        if (suppressAudio) return
        flushUser()
        engine?.enqueue(pcm24k)
    }

    override fun onAssistantText(chunk: String) {
        if (suppressAudio) return
        flushUser()
        botBuf.append(chunk)
        sink?.onTranscript("jarvis", botBuf.toString().trim(), false)
    }

    override fun onUserText(chunk: String) {
        if (botBuf.isNotEmpty()) flushBot(true)
        userBuf.append(if (userBuf.isNotEmpty() && !chunk.startsWith(" ")) " " else "").append(chunk)
        sink?.onTranscript("user", userBuf.toString().trim(), false)
        if (!speaking) setState("thinking")
    }

    override fun onInterrupted() {
        suppressAudio = false
        engine?.flush()
        flushBot(true)
        setState("listening")
    }

    override fun onTurnComplete() {
        suppressAudio = false
        engine?.notifyTurnComplete()
        flushUser()
        flushBot(true)
        if (!speaking && pendingTools.isEmpty()) setState("listening")
        sink?.onTranscript("jarvis", "", true)          // tells the page the turn is over
    }

    override fun onError(code: String, detail: String, fatal: Boolean) {
        sink?.onError(code, detail, fatal)
        if (fatal) { shutdown(notify = false); emitState("error") }
    }

    override fun onToolCall(callId: String, name: String, args: JSONObject) {
        val s = sink
        if (s == null) {
            client?.sendToolResponse(callId, name, JSONObject().put("error", "The StonicX screen is not available right now."))
            return
        }
        setState("thinking")
        val timeout = Runnable {
            if (pendingTools.remove(callId) != null) {
                client?.sendToolResponse(callId, name, JSONObject().put("error", "The tool took too long and was stopped."))
            }
        }
        pendingTools[callId] = timeout
        main.postDelayed(timeout, TOOL_TIMEOUT_MS)
        s.onToolCall(callId, name, args.toString())
    }

    override fun onToolCancel(ids: List<String>) {
        ids.forEach { id -> pendingTools.remove(id)?.let { main.removeCallbacks(it) } }
    }

    private fun finishTool(id: String, name: String, resultJson: String) {
        val t = pendingTools.remove(id) ?: return          // timed out or cancelled already
        main.removeCallbacks(t)
        val obj = try { JSONObject(resultJson) } catch (_: Exception) { JSONObject().put("result", resultJson) }
        client?.sendToolResponse(id, name, obj)
    }
}
