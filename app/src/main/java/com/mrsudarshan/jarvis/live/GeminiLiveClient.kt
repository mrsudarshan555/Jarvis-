package com.mrsudarshan.jarvis.live

import android.util.Base64
import android.util.Log
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/** Constants copied from Mayra (data/model/GeminiLiveModels.kt: GeminiConstants). */
object LiveConst {
    const val WS_BASE_URL =
        "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"
    const val MODEL_3_8_LIVE = "models/gemini-3.8-live"
    const val MODEL_3_1_FLASH = "models/gemini-3.1-flash-live-preview"
    const val SESSION_RENEWAL_MS = 9 * 60 * 1000L
    const val MAX_RETRIES = 6

    /** "gemini-3.8-live" -> "models/gemini-3.8-live". */
    fun normModel(m: String): String {
        val t = m.trim().removePrefix("models/").trim()
        return if (t.isEmpty()) "" else "models/$t"
    }

    /** Same cleaning as Jarvis settings.js cleanKey(): no "Bearer ", spaces, quotes. */
    fun cleanKey(k: String?): String =
        (k ?: "").replace(Regex("^\\s*bearer\\s+", RegexOption.IGNORE_CASE), "")
            .replace(Regex("[\\s\"'`]+"), "")
}

/**
 * Native Gemini Live WebSocket client. This is a port of Mayra's network/GeminiLiveWebSocket.kt:
 * same URL (key in the query string), same BidiGenerateContent setup message, same realtimeInput
 * audio message (audio/pcm;rate=16000), same tool_response / client_content messages, same 9 minute
 * session renewal and same reconnect idea. Differences are listed in LIVE_VOICE_CHANGES.md.
 */
class GeminiLiveClient(
    apiKey: String,
    models: List<String>,
    private val voiceName: String,
    private val systemPrompt: String,
    private val toolDeclarations: JSONArray,
    private val listener: Listener
) {
    interface Listener {
        fun onStatus(status: String)                       // CONNECTING, CONFIGURING, LIVE, RECONNECTING, OFFLINE
        fun onAudio(pcm24k: ByteArray)
        fun onAssistantText(chunk: String)
        fun onUserText(chunk: String)
        fun onInterrupted()
        fun onTurnComplete()
        fun onError(code: String, detail: String, fatal: Boolean)
        fun onToolCall(callId: String, name: String, args: JSONObject)
        fun onToolCancel(ids: List<String>)
    }

    companion object {
        private const val TAG = "GeminiLiveClient"
        // Same shared client settings as Mayra: no read timeout, 5 s connect, 60 s ping.
        private val sharedClient = OkHttpClient.Builder()
            .readTimeout(0, TimeUnit.MILLISECONDS)
            .connectTimeout(5, TimeUnit.SECONDS)
            .retryOnConnectionFailure(true)
            .pingInterval(60, TimeUnit.SECONDS)
            .build()
    }

    private val apiKey = LiveConst.cleanKey(apiKey)
    private val modelList: List<String> =
        models.map { LiveConst.normModel(it) }.filter { it.isNotEmpty() }.distinct()
            .ifEmpty { listOf(LiveConst.MODEL_3_8_LIVE, LiveConst.MODEL_3_1_FLASH) }
    private var modelIdx = 0
    private val triedModels = HashSet<String>()
    private val activeModel: String get() = modelList[modelIdx.coerceIn(0, modelList.size - 1)]

    private val exec = Executors.newSingleThreadScheduledExecutor()
    private var webSocket: WebSocket? = null
    private var generation = 0
    private val connected = AtomicBoolean(false)
    private val setupComplete = AtomicBoolean(false)
    private val manuallyStopped = AtomicBoolean(false)
    private var renewalTask: ScheduledFuture<*>? = null
    private var reconnectTask: ScheduledFuture<*>? = null
    private var retries = 0
    private var useTranscription = true
    @Volatile private var fatalSent = false

    fun isSessionReady(): Boolean = connected.get() && setupComplete.get()
    fun currentModel(): String = activeModel

    fun connect() {
        manuallyStopped.set(false)
        fatalSent = false
        try { exec.execute(Runnable { initiateConnection() }) } catch (_: Exception) {}
    }

    private fun fatal(code: String, detail: String) {
        if (fatalSent) return
        fatalSent = true
        manuallyStopped.set(true)          // no more reconnects after a fatal error
        cancelTimers()
        listener.onError(code, detail, true)
        listener.onStatus("OFFLINE")
    }

    private fun initiateConnection() {
        if (manuallyStopped.get()) return
        if (apiKey.isBlank()) { fatal("KEY_MISSING", ""); return }
        listener.onStatus(if (retries == 0) "CONNECTING" else "RECONNECTING")
        val myGen = ++generation
        try {
            val request = Request.Builder().url("${LiveConst.WS_BASE_URL}?key=$apiKey").build()
            webSocket = sharedClient.newWebSocket(request, object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    if (myGen != generation) return
                    Log.d(TAG, "WebSocket open, sending setup for $activeModel")
                    connected.set(true)
                    setupComplete.set(false)
                    listener.onStatus("CONFIGURING")
                    sendSetup(webSocket)
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    if (myGen == generation) handleMessage(text)
                }

                override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                    if (myGen == generation) handleMessage(bytes.utf8())
                }

                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    Log.d(TAG, "closing $code / $reason")
                    try { webSocket.close(1000, null) } catch (_: Exception) {}
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    if (myGen != generation) return
                    Log.d(TAG, "closed $code / $reason")
                    connected.set(false)
                    setupComplete.set(false)
                    cancelRenewal()
                    handleClose(code, reason)
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    if (myGen != generation) return
                    val code = response?.code ?: 0
                    val body = try { response?.body?.string() } catch (_: Exception) { null }
                    Log.e(TAG, "failure code=$code msg=${t.message} body=$body")
                    connected.set(false)
                    setupComplete.set(false)
                    cancelRenewal()
                    handleFailure(code, t, body)
                }
            })
        } catch (e: Exception) {
            Log.e(TAG, "connect failed", e)
            fatal("CONNECT_FAILED", e.message ?: "")
        }
    }

    // ---- error classification (Mayra's rules, plus model rotation and a real error text) ----

    private fun extractMessage(raw: String?): String {
        if (raw.isNullOrBlank()) return ""
        return try {
            val j = JSONObject(raw)
            val e = j.optJSONObject("error")
            (e?.optString("message") ?: j.optString("message", "")).ifBlank { raw }.take(300)
        } catch (_: Exception) { raw.take(300) }
    }

    private fun isKeyError(text: String): Boolean =
        text.contains("API_KEY_INVALID", true) || text.contains("API key not valid", true) ||
            text.contains("API key", true) || text.contains("key invalid", true) ||
            text.contains("UNAUTHENTICATED", true) || text.contains("PERMISSION_DENIED", true)

    private fun isQuotaError(text: String): Boolean =
        text.contains("RESOURCE_EXHAUSTED", true) || text.contains("quota", true) || text.contains("rate limit", true)

    private fun isModelError(text: String): Boolean =
        text.contains("BidiGenerateContent", true) || text.contains("not found", true) ||
            text.contains("not supported", true) || text.contains("is not available", true) ||
            (text.contains("model", true) && (text.contains("invalid", true) || text.contains("unknown", true)))

    private fun isTranscriptionConfigError(text: String): Boolean =
        text.contains("transcription", true) || text.contains("Unknown name", true)

    /** Try the other Live model. Returns false when every model has been tried. */
    private fun rotateModel(): Boolean {
        triedModels.add(activeModel)
        val next = modelList.indices.firstOrNull { !triedModels.contains(modelList[it]) } ?: return false
        Log.w(TAG, "model ${activeModel} failed, switching to ${modelList[next]}")
        modelIdx = next
        return true
    }

    private fun handleClose(code: Int, reason: String) {
        if (manuallyStopped.get()) { listener.onStatus("OFFLINE"); return }
        if (isKeyError(reason)) { fatal("KEY_INVALID", reason); return }
        if (isQuotaError(reason)) { fatal("QUOTA", reason); return }
        if (code == 1008 || code == 1007 || code == 1003) {
            if (useTranscription && isTranscriptionConfigError(reason)) {
                useTranscription = false
                scheduleReconnect(0)
                return
            }
            if (isModelError(reason)) {
                if (rotateModel()) { listener.onError("MODEL_SWITCH", activeModel, false); scheduleReconnect(0); return }
                fatal("MODEL_NOT_FOUND", reason); return
            }
            fatal("SETUP_REJECTED", "($code) $reason"); return
        }
        // closed by the server (timeout, renewal, 1011 ...): reconnect like Mayra does
        scheduleReconnect(retries)
    }

    private fun handleFailure(code: Int, t: Throwable, body: String?) {
        if (manuallyStopped.get()) { listener.onStatus("OFFLINE"); return }
        val msg = t.message ?: ""
        val detail = extractMessage(body).ifBlank { msg }
        val all = "$msg $body"
        if (code == 400 || code == 401 || code == 403 || isKeyError(all)) {
            fatal("KEY_INVALID", "HTTP $code $detail"); return
        }
        if (code == 429 || isQuotaError(all)) { fatal("QUOTA", "HTTP $code $detail"); return }
        if (code == 404 || isModelError(all)) {
            if (rotateModel()) { listener.onError("MODEL_SWITCH", activeModel, false); scheduleReconnect(0); return }
            fatal("MODEL_NOT_FOUND", "HTTP $code $detail"); return
        }
        if (retries >= LiveConst.MAX_RETRIES) { fatal("NETWORK", detail); return }
        listener.onError("NETWORK", detail, false)
        scheduleReconnect(retries)
    }

    private fun scheduleReconnect(attempt: Int) {
        if (manuallyStopped.get()) return
        retries++
        reconnectTask?.cancel(false)
        val delayMs = if (attempt == 0) 500L else minOf(500L * attempt, 4000L)
        listener.onStatus("RECONNECTING")
        try { reconnectTask = exec.schedule(Runnable { initiateConnection() }, delayMs, TimeUnit.MILLISECONDS) } catch (_: Exception) {}
    }

    private fun startRenewal() {
        renewalTask?.cancel(false)
        renewalTask = try { exec.schedule(Runnable {
            if (!manuallyStopped.get()) {
                Log.d(TAG, "9 minute threshold, renewing session")
                try { webSocket?.close(1000, "Session renewal") } catch (_: Exception) {}
            }
        }, LiveConst.SESSION_RENEWAL_MS, TimeUnit.MILLISECONDS) } catch (_: Exception) { null }
    }

    private fun cancelRenewal() { renewalTask?.cancel(false); renewalTask = null }
    private fun cancelTimers() { cancelRenewal(); reconnectTask?.cancel(false); reconnectTask = null }

    // ---- setup message (same structure as Mayra's sendSetupMessage) ----

    private fun sendSetup(ws: WebSocket) {
        val setup = JSONObject().apply {
            put("setup", JSONObject().apply {
                put("model", activeModel)
                put("system_instruction", JSONObject().apply {
                    put("parts", JSONArray().put(JSONObject().put("text", systemPrompt)))
                })
                put("generation_config", JSONObject().apply {
                    put("response_modalities", JSONArray().put("AUDIO"))
                    put("speech_config", JSONObject().apply {
                        put("voice_config", JSONObject().apply {
                            put("prebuilt_voice_config", JSONObject().apply { put("voice_name", voiceName) })
                        })
                    })
                    put("temperature", 0.6)
                })
                if (toolDeclarations.length() > 0) {
                    put("tools", JSONArray().put(JSONObject().apply { put("functionDeclarations", toolDeclarations) }))
                }
                // ADDED vs Mayra (Mayra only parses these fields): ask the server for transcripts so the UI can show them.
                if (useTranscription) {
                    put("input_audio_transcription", JSONObject())
                    put("output_audio_transcription", JSONObject())
                }
            })
        }
        ws.send(setup.toString())
    }

    // ---- incoming messages (same fields as Mayra's handleIncomingMessage) ----

    private fun textOf(o: JSONObject?): String {
        if (o == null) return ""
        var t = o.optString("text", "")
        if (t.isEmpty()) {
            val parts = o.optJSONArray("parts")
            if (parts != null) {
                val sb = StringBuilder()
                for (p in 0 until parts.length()) sb.append(parts.optJSONObject(p)?.optString("text", "") ?: "")
                t = sb.toString()
            }
        }
        return t
    }

    private fun dispatchCalls(arr: JSONArray?) {
        if (arr == null) return
        for (i in 0 until arr.length()) {
            val c = arr.optJSONObject(i) ?: continue
            val name = c.optString("name", "")
            if (name.isNotEmpty()) listener.onToolCall(c.optString("id", ""), name, c.optJSONObject("args") ?: JSONObject())
        }
    }

    private fun markLive() {
        if (!setupComplete.getAndSet(true)) {
            retries = 0
            listener.onStatus("LIVE")
            startRenewal()
        }
    }

    private fun handleMessage(raw: String) {
        try {
            val json = JSONObject(raw)
            if (json.has("error")) {
                val eo = json.optJSONObject("error")
                val msg = eo?.optString("message", "") ?: json.optString("error", "")
                val code = eo?.optInt("code", 0) ?: 0
                val all = "$msg ${eo?.optString("status", "")}"
                when {
                    isKeyError(all) || code == 400 || code == 401 || code == 403 -> fatal("KEY_INVALID", "($code) $msg")
                    isQuotaError(all) || code == 429 -> fatal("QUOTA", "($code) $msg")
                    isModelError(all) -> {
                        if (rotateModel()) { listener.onError("MODEL_SWITCH", activeModel, false); reconnectNow() }
                        else fatal("MODEL_NOT_FOUND", msg)
                    }
                    else -> listener.onError("SERVER", "($code) $msg", false)
                }
                return
            }
            if (json.has("setupComplete")) { markLive(); return }
            if (!setupComplete.get() && (json.has("serverContent") || json.has("toolCall"))) markLive()

            json.optJSONObject("toolCall")?.let { dispatchCalls(it.optJSONArray("functionCalls")); return }
            json.optJSONObject("toolCallCancellation")?.let { tc ->
                val ids = ArrayList<String>()
                val a = tc.optJSONArray("ids")
                if (a != null) for (i in 0 until a.length()) ids.add(a.optString(i))
                listener.onToolCancel(ids); return
            }

            val sc = json.optJSONObject("serverContent") ?: return
            sc.optJSONObject("toolCall")?.let { dispatchCalls(it.optJSONArray("functionCalls")) }

            val userText = textOf(sc.optJSONObject("inputTranscription")).trim()
            if (userText.isNotEmpty()) listener.onUserText(userText)

            val outText = textOf(sc.optJSONObject("outputTranscription"))
            val hasOutText = outText.isNotEmpty()
            if (hasOutText) listener.onAssistantText(outText)

            if (sc.optBoolean("interrupted", false)) listener.onInterrupted()

            val parts = sc.optJSONObject("modelTurn")?.optJSONArray("parts")
            if (parts != null) {
                for (i in 0 until parts.length()) {
                    val part = parts.optJSONObject(i) ?: continue
                    if (part.optBoolean("thought", false)) continue
                    val text = part.optString("text", "")
                    if (text.isNotEmpty() && !hasOutText) listener.onAssistantText(text)
                    val inline = part.optJSONObject("inlineData")
                    if (inline != null) {
                        val b64 = inline.optString("data", "")
                        if (b64.length > 8) {
                            val pcm = Base64.decode(b64, Base64.DEFAULT)
                            if (pcm.size >= 16) {
                                val validLen = pcm.size and 1.inv()
                                listener.onAudio(if (validLen == pcm.size) pcm else pcm.copyOf(validLen))
                            }
                        }
                    }
                }
            }
            if (sc.optBoolean("turnComplete", false) || sc.optBoolean("generationComplete", false) ||
                sc.optBoolean("endOfTurn", false)) listener.onTurnComplete()
        } catch (e: Exception) {
            Log.e(TAG, "parse error: ${e.message}", e)
        }
    }

    private fun reconnectNow() {
        try { webSocket?.close(1000, "model switch") } catch (_: Exception) {}
        generation++            // ignore callbacks of the old socket
        connected.set(false); setupComplete.set(false)
        scheduleReconnect(0)
    }

    // ---- outgoing ----

    fun sendToolResponse(callId: String, functionName: String, result: JSONObject) {
        try {
            val msg = JSONObject().put("tool_response", JSONObject().put("function_responses",
                JSONArray().put(JSONObject().put("id", callId).put("name", functionName).put("response", result))))
            webSocket?.send(msg.toString())
        } catch (e: Exception) { Log.e(TAG, "sendToolResponse failed: ${e.message}", e) }
    }

    fun sendAudioChunk(pcm16k: ByteArray) {
        if (!isSessionReady() || pcm16k.isEmpty()) return
        try {
            val b64 = Base64.encodeToString(pcm16k, Base64.NO_WRAP)
            webSocket?.send("{\"realtimeInput\":{\"audio\":{\"mimeType\":\"audio/pcm;rate=16000\",\"data\":\"$b64\"}}}")
        } catch (e: Exception) { Log.e(TAG, "audio send failed: ${e.message}") }
    }

    fun sendVideoFrame(jpeg: ByteArray) {
        if (!isSessionReady() || jpeg.isEmpty()) return
        try {
            val b64 = Base64.encodeToString(jpeg, Base64.NO_WRAP)
            webSocket?.send("{\"realtimeInput\":{\"video\":{\"mimeType\":\"image/jpeg\",\"data\":\"$b64\"}}}")
        } catch (e: Exception) { Log.e(TAG, "video send failed: ${e.message}") }
    }

    fun sendText(text: String) {
        if (!isSessionReady() || text.isBlank()) return
        try {
            val msg = JSONObject().put("client_content", JSONObject()
                .put("turns", JSONArray().put(JSONObject().put("role", "user")
                    .put("parts", JSONArray().put(JSONObject().put("text", text)))))
                .put("turn_complete", true))
            webSocket?.send(msg.toString())
        } catch (e: Exception) { Log.e(TAG, "sendText failed: ${e.message}", e) }
    }

    fun disconnect() {
        manuallyStopped.set(true)
        cancelTimers()
        connected.set(false); setupComplete.set(false)
        generation++
        try { webSocket?.close(1000, "Client stopped session") } catch (_: Exception) {}
        webSocket = null
        try { exec.shutdownNow() } catch (_: Exception) {}
    }
}
