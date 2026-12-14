package com.mrsudarshan.jarvis

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.app.PendingIntent
import android.content.Context
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.graphics.Color
import android.graphics.drawable.Icon
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.net.Uri
import android.provider.Settings
import android.os.Build
import android.os.Environment
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.provider.AlarmClock
import android.provider.ContactsContract
import android.provider.ContactsContract.CommonDataKinds.Phone
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.provider.MediaStore
import android.telephony.SmsManager
import android.widget.Toast
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewAssetLoader
import com.mrsudarshan.jarvis.live.LiveConfig
import com.mrsudarshan.jarvis.live.LiveConst
import com.mrsudarshan.jarvis.live.LiveService
import com.mrsudarshan.jarvis.live.LiveSink
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.Locale

/**
 * Thin native shell. The whole app (original ai-visualizer faces, brain, memory logic) is
 * JavaScript in assets/www. This class only provides what a WebView cannot:
 * text-to-speech, speech recognition, the microphone permission, the notes folder and the
 * phone actions (call, SMS, alarm, timer, torch, open app, volume).
 */
class MainActivity : Activity() {

    private lateinit var web: WebView
    private lateinit var vaultRoot: File
    private lateinit var projRoot: File
    private val extras by lazy { Extras(this) }
    private var printWeb: WebView? = null
    private var pickId: String? = null
    private var pickSlug: String = ""
    private var attachId: String? = null
    private var camFile: File? = null
    private var safPickId: String? = null
    private var fileChooserCb: ValueCallback<Array<Uri>>? = null

    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private val ttsBacklog = ArrayList<Triple<String, String, String>>()

    private var recognizer: SpeechRecognizer? = null
    private var pendingListenLang: String? = null

    // duck music while Jarvis talks, like the desktop player does
    private var focusReq: AudioFocusRequest? = null
    private val focusListener = AudioManager.OnAudioFocusChangeListener { }

    // share from other apps -> the page
    private var pageReady = false
    private var pendingShare: String? = null
    private var sharedFlushed = false
    private var pendingOverlay: String? = null
    private var pendingShortcut: String? = null
    private var pendingDraw: String? = null

    // true while StonicX itself is on screen; the draw tool uses it to decide between the in-app board and the board over another app
    @Volatile
    private var inForeground = false

    // Gemini Live voice (service owns the session; this sink forwards its events to the page)
    private var pendingLiveCfg: LiveConfig? = null
    private var pendingCamFront = true
    private var termuxCb: String? = null
    private var termuxLast: Long = 0L
    private val liveSink = object : LiveSink {
        override fun onState(state: String) = js("onLiveState(${q(state)})")
        override fun onTranscript(role: String, text: String, final: Boolean) =
            js("onLiveTranscript(${q(role)},${q(text)},$final)")
        override fun onToolCall(id: String, name: String, argsJson: String) =
            js("onLiveToolCall(${q(id)},${q(name)},${q(argsJson)})")
        override fun onError(code: String, detail: String, fatal: Boolean) =
            js("onLiveError(${q(code)},${q(detail)},$fatal)")
        override fun onLevel(mic: Float, out: Float) = js("onLiveLevel($mic,$out)")
    }

    // phone actions
    private val permCallbacks = HashMap<Int, () -> Unit>()
    private var permSeq = 100
    internal val pendingLaunch = HashMap<String, () -> Unit>()
    private var torchOn = false
    private var torchId: String? = null
    private var torchCb: CameraManager.TorchCallback? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        ShareBus.listener = { kind, on -> js("onShareState(${q(kind)},$on)") }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        if (Build.VERSION.SDK_INT >= 28) {
            val lp = window.attributes
            lp.layoutInDisplayCutoutMode =
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            window.attributes = lp
        }

        vaultRoot = File(getExternalFilesDir(null) ?: filesDir, "vault")
        vaultRoot.mkdirs()
        projRoot = File(filesDir, "projects")
        projRoot.mkdirs()

        web = WebView(this)
        web.setBackgroundColor(Color.BLACK)
        setContentView(web)
        // events from the board shown over another app (quiz answered, list ticked) go to the same page handler as the in-app board
        JarvisAccessibilityService.boardEventSink = { ev ->
            web.post { try { web.evaluateJavascript("try{window.postMessage(" + ev + ",'*')}catch(e){}", null) } catch (e: Exception) { } }
        }

        val s = web.settings
        s.javaScriptEnabled = true
        s.domStorageEnabled = true
        s.mediaPlaybackRequiresUserGesture = false
        s.allowFileAccess = false
        s.allowContentAccess = false

        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()
        val artifactLoader = previewLoader()
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest?
            ): WebResourceResponse? {
                val u = request?.url ?: return null
                // The artifact iframe is a different, bridge-free preview origin.
                if (u.host == "preview.jarvis.local") return artifactLoader.shouldInterceptRequest(u)
                return loader.shouldInterceptRequest(u)
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                pageReady = true
                flushShare()
                handleOverlayCmd(pendingOverlay)
                dispatchShortcut(pendingShortcut)
                pendingShortcut = null
                dispatchDraw(pendingDraw)
                pendingDraw = null
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest?) {
                val r = request ?: return
                runOnUiThread {
                    val canAudio = hasMic()
                    val canCam = has(Manifest.permission.CAMERA)
                    if (canAudio || canCam) {
                        val allowed = r.resources.filter { res ->
                            when {
                                res.contains("AUDIO") -> canAudio
                                res.contains("VIDEO") || res.contains("CAMERA") -> canCam
                                else -> false
                            }
                        }
                        if (allowed.isNotEmpty()) r.grant(allowed.toTypedArray()) else r.deny()
                    } else r.deny()
                }
            }

            override fun onShowFileChooser(webView: WebView?, filePathCallback: ValueCallback<Array<Uri>>?, fileChooserParams: WebChromeClient.FileChooserParams?): Boolean {
                fileChooserCb?.onReceiveValue(null)
                fileChooserCb = filePathCallback
                return try {
                    val intent = fileChooserParams?.createIntent() ?: Intent(Intent.ACTION_GET_CONTENT).apply {
                        type = "*/*"
                        addCategory(Intent.CATEGORY_OPENABLE)
                    }
                    startActivityForResult(Intent.createChooser(intent, "Choose a skill file"), REQ_FILE)
                    true
                } catch (e: Exception) {
                    fileChooserCb = null
                    false
                }
            }
        }
        s.mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
        WebView.setWebContentsDebuggingEnabled(true)
        web.addJavascriptInterface(Bridge(), "AndroidBridge")
        TermuxResultReceiver.onResult = { b -> onTermuxResult(b) }
        LiveService.sink = liveSink

        initTts()
        initTorchWatcher()
        // ask for everything once, in one go, the first time the app runs
        autoAskAllPermissions()
        handleShareIntent(intent)
        handleShortcut(intent)
        handleDrawIntent(intent)
        installShortcuts()

        web.loadUrl("https://appassets.androidplatform.net/assets/www/index.html")
        hideSystemUi()
    }

    // ------------------------------------------------------------------ helpers

    private fun hasMic(): Boolean =
        Build.VERSION.SDK_INT < 23 ||
            checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    /** Every runtime permission this app can use, asked in one batch. */
    private fun allPermissions(): Array<String> {
        val list = ArrayList<String>()
        list.add(Manifest.permission.RECORD_AUDIO)
        list.add(Manifest.permission.CAMERA)
        list.add(Manifest.permission.CALL_PHONE)
        list.add(Manifest.permission.SEND_SMS)
        list.add(Manifest.permission.READ_SMS)
        list.add(Manifest.permission.READ_CONTACTS)
        list.add(Manifest.permission.ACCESS_FINE_LOCATION)
        list.add(Manifest.permission.ACCESS_COARSE_LOCATION)
        list.add(Manifest.permission.READ_CALL_LOG)
        list.add(Manifest.permission.ANSWER_PHONE_CALLS)
        list.add(Manifest.permission.READ_CALENDAR)
        list.add(Manifest.permission.WRITE_CALENDAR)
        list.add(Manifest.permission.READ_PHONE_STATE)
        if (Build.VERSION.SDK_INT >= 33) {
            list.add("android.permission.POST_NOTIFICATIONS")
            list.add("android.permission.READ_MEDIA_IMAGES")
            list.add("android.permission.READ_MEDIA_VIDEO")
            list.add("android.permission.READ_MEDIA_AUDIO")
        } else {
            list.add(Manifest.permission.READ_EXTERNAL_STORAGE)
            if (Build.VERSION.SDK_INT <= 28) list.add(Manifest.permission.WRITE_EXTERNAL_STORAGE)
        }
        return list.toTypedArray()
    }

    private fun missingPermissions(): Array<String> =
        if (Build.VERSION.SDK_INT < 23) emptyArray()
        else allPermissions().filter { !has(it) }.toTypedArray()

    /** First launch: one dialog (or a few grouped) for everything the user allowed us to ask. */
    private fun autoAskAllPermissions() {
        if (Build.VERSION.SDK_INT < 23) return
        val prefs = getSharedPreferences("jarvis", MODE_PRIVATE)
        if (prefs.getBoolean("asked_all_permissions", false)) return
        prefs.edit().putBoolean("asked_all_permissions", true).apply()
        val missing = missingPermissions()
        if (missing.isNotEmpty()) {
            try { requestPermissions(missing, REQ_ALL) } catch (e: Exception) { }
        }
    }

    // ---- sharing from another app (text, picture, PDF) into Jarvis

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        if (intent != null) {
            setIntent(intent)
            handleShareIntent(intent)
            handleShortcut(intent)
            handleDrawIntent(intent)
        }
    }

    private fun handleDrawIntent(intent: Intent?) {
        val path = intent?.getStringExtra("draw_image") ?: return
        intent.removeExtra("draw_image")
        if (path.isBlank()) return
        if (!pageReady) { pendingDraw = path; return }
        dispatchDraw(path)
    }

    private fun dispatchDraw(path: String?) {
        if (path.isNullOrBlank()) return
        val js = "try{if(J.roamies&&J.roamies.explainDraw)J.roamies.explainDraw(" + q(path) + ")}catch(e){}"
        web.post { try { web.evaluateJavascript(js, null) } catch (e: Exception) {} }
    }

    // ---- launcher shortcuts (Circle, Ask, Focus, Orb, Hide)

    private fun handleShortcut(intent: Intent?) {
        val action = intent?.getStringExtra("shortcut_action") ?: return
        if (!pageReady) { pendingShortcut = action; return }
        dispatchShortcut(action)
    }

    private fun dispatchShortcut(action: String?) {
        if (action.isNullOrBlank()) return
        val js = when (action) {
            "circle" -> "try{if(J.roamies)J.roamies.quickCircle()}catch(e){}"
            "ask" -> "try{if(J.app)J.app.tapMic()}catch(e){}"
            "focus" -> "try{if(J.roamies)J.roamies.quickFocus(25)}catch(e){}"
            "weather" -> "try{if(J.roamies)J.roamies.quickWeather('Miami, Florida')}catch(e){}"
            "orb" -> "try{if(J.ui)J.ui.overlayToggle()}catch(e){}"
            "hide" -> "try{if(AndroidBridge&&AndroidBridge.hideApp)AndroidBridge.hideApp()}catch(e){}"
            else -> ""
        }
        if (js.isNotEmpty()) web.post { try { web.evaluateJavascript(js, null) } catch (e: Exception) {} }
    }

    private fun installShortcuts() {
        if (Build.VERSION.SDK_INT < 25) return
        try {
            val sm = getSystemService(ShortcutManager::class.java) ?: return
            fun sc(id: String, label: String, long: String, icon: Int): ShortcutInfo {
                val i = Intent(this, MainActivity::class.java)
                    .setAction(Intent.ACTION_MAIN)
                    .addCategory(Intent.CATEGORY_LAUNCHER)
                    .putExtra("shortcut_action", id)
                    .setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                return ShortcutInfo.Builder(this, id)
                    .setShortLabel(label)
                    .setLongLabel(long)
                    .setIcon(Icon.createWithResource(this, icon))
                    .setIntent(i)
                    .build()
            }
            sm.dynamicShortcuts = listOf(
                sc("circle", "Circle & ask", "Screenshot and circle anything", android.R.drawable.ic_menu_camera),
                sc("ask", "Ask StonicX", "Start talking to StonicX", android.R.drawable.ic_menu_search),
                sc("focus", "Focus 25 min", "Start a focus block", android.R.drawable.ic_menu_recent_history),
                sc("orb", "Show or hide orb", "Toggle the floating orb", android.R.drawable.ic_menu_view),
                sc("hide", "Hide StonicX", "Send StonicX to the background", android.R.drawable.ic_menu_close_clear_cancel)
            )
        } catch (e: Exception) {
            // some launchers do not support dynamic shortcuts: never crash for it
        }
    }

    private fun handleShareIntent(intent: Intent?) {
        val i = intent ?: return
        val overlay = i.getStringExtra("overlay_cmd")
        if (!overlay.isNullOrBlank()) { handleOverlayCmd(overlay); return }
        try {
            val payload = JSONObject()
            if (i.action == Intent.ACTION_SEND) {
                val text = i.getStringExtra(Intent.EXTRA_TEXT)
                if (!text.isNullOrBlank()) payload.put("text", text)
                val uri: Uri? = if (Build.VERSION.SDK_INT >= 33)
                    i.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
                else @Suppress("DEPRECATION") i.getParcelableExtra(Intent.EXTRA_STREAM)
                if (uri != null) {
                    try {
                        val att = readAttachment(uri, attachName(uri))
                        if (att.optBoolean("ok")) payload.put("attachment", att)
                    } catch (e: Exception) {
                        payload.put("error", "Could not read the shared file: ${e.message}")
                    }
                }
            } else if (i.action == Intent.ACTION_PROCESS_TEXT) {
                val text = i.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT)?.toString()
                if (!text.isNullOrBlank()) payload.put("text", text)
            } else return
            if (payload.length() > 0) {
                pendingShare = payload.toString()
                sharedFlushed = false
                if (pageReady) flushShare()
            }
        } catch (e: Exception) {
            // a bad share must never crash the app
        }
    }

    private fun handleOverlayCmd(cmd: String?) {
        if (cmd.isNullOrBlank()) return
        if (!pageReady) { pendingOverlay = cmd; return }
        pendingOverlay = null
        val js = when (cmd) {
            "build" -> "J.ui.openPanel('build')"
            "code" -> "J.ui.openPanel('build');setTimeout(function(){var e=document.getElementById('cdPrompt');if(e){e.focus();e.scrollIntoView({block:'center'});}},420)"
            "terminal" -> "J.ui.openTerm()"
            "chat" -> "if(J.chat)J.chat.open()"
            "draw" -> "try{if(window.AndroidBridge)window.AndroidBridge.startDraw()}catch(e){}"
            "hide" -> "try{if(window.AndroidBridge)window.AndroidBridge.hideApp()}catch(e){}"
            else -> ""
        }
        if (js.isNotEmpty()) web.post { try { web.evaluateJavascript("try{" + js + "}catch(e){}", null) } catch (e: Exception) {} }
    }

    private fun overlayStatus(): JSONObject = JSONObject()
        .put("permission", Settings.canDrawOverlays(this))
        .put("running", OverlayOrbService.running)

    private fun openOverlaySettings() {
        try {
            startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")))
        } catch (e: Exception) {
            try { startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION)) } catch (e2: Exception) {}
        }
    }

    // ---- whole-phone file access (like Termux): "All files access" + the FsBridge file tools
    private val fsHome: File by lazy {
        val sd = Environment.getExternalStorageDirectory()
        if (sd != null && sd.isDirectory) sd else filesDir
    }
    private val fsBridge: FsBridge by lazy { FsBridge(fsHome) }

    private fun allFilesGranted(): Boolean =
        if (Build.VERSION.SDK_INT >= 30) Environment.isExternalStorageManager()
        else checkSelfPermission(Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED

    private fun openAllFilesSettings() {
        try {
            if (Build.VERSION.SDK_INT >= 30) {
                startActivity(Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:$packageName")))
            } else {
                requestPermissions(arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE, Manifest.permission.WRITE_EXTERNAL_STORAGE), 4411)
            }
        } catch (e: Exception) {
            try { startActivity(Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION)) } catch (e2: Exception) {}
        }
    }

    private fun flushShare() {
        if (!pageReady || sharedFlushed) return
        val p = pendingShare ?: return
        sharedFlushed = true
        web.post {
            web.evaluateJavascript(
                "try{window.__jarvisShare&&window.__jarvisShare($p)}catch(e){}", null
            )
        }
    }

    @Suppress("DEPRECATION")
    private fun hideSystemUi() {
        window.decorView.systemUiVisibility = (View.SYSTEM_UI_FLAG_LAYOUT_STABLE
            or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
            or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
            or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
            or View.SYSTEM_UI_FLAG_FULLSCREEN
            or View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY)
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) hideSystemUi()
    }

    /** Call window.__native.<call> in the page. */
    private fun js(call: String) {
        web.post {
            web.evaluateJavascript(
                "try{window.__native&&window.__native.$call}catch(e){}", null
            )
        }
    }

    private fun q(s: String): String = JSONObject.quote(s)

    // ------------------------------------------------------------------ text to speech

    private fun initTts() {
        tts = TextToSpeech(applicationContext) { status ->
            if (status == TextToSpeech.SUCCESS) {
                tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                    override fun onStart(utteranceId: String?) {
                        js("onTtsStart(${q(utteranceId ?: "")})")
                    }

                    override fun onDone(utteranceId: String?) {
                        js("onTtsDone(${q(utteranceId ?: "")})")
                    }

                    @Deprecated("Deprecated in Java")
                    override fun onError(utteranceId: String?) {
                        js("onTtsError(${q(utteranceId ?: "")})")
                    }

                    override fun onError(utteranceId: String?, errorCode: Int) {
                        js("onTtsError(${q(utteranceId ?: "")})")
                    }
                })
                ttsReady = true
                val queued = ArrayList(ttsBacklog)
                ttsBacklog.clear()
                for (t in queued) doSpeak(t.first, t.second, t.third)
            }
        }
    }

    private fun duckAudio(on: Boolean) {
        try {
            val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
            if (on) {
                if (Build.VERSION.SDK_INT >= 26) {
                    if (focusReq == null) {
                        focusReq = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                            .setAudioAttributes(AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_ASSISTANT)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                                .build())
                            .setWillPauseWhenDucked(false)
                            .setOnAudioFocusChangeListener(focusListener)
                            .build()
                    }
                    am.requestAudioFocus(focusReq!!)
                } else {
                    @Suppress("DEPRECATION")
                    am.requestAudioFocus(focusListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                }
            } else {
                if (Build.VERSION.SDK_INT >= 26) {
                    focusReq?.let { am.abandonAudioFocusRequest(it) }
                } else {
                    @Suppress("DEPRECATION")
                    am.abandonAudioFocus(focusListener)
                }
            }
        } catch (e: Exception) {
            // audio focus is best-effort; never break speech over it
        }
    }

    private fun doSpeak(text: String, lang: String, id: String) {
        val t = tts
        if (t == null || !ttsReady) {
            ttsBacklog.add(Triple(text, lang, id))
            return
        }
        val r = t.setLanguage(Locale.forLanguageTag(lang))
        if (r == TextToSpeech.LANG_MISSING_DATA || r == TextToSpeech.LANG_NOT_SUPPORTED) {
            if (!lang.startsWith("hi")) t.setLanguage(Locale.US)
        }
        t.speak(text, TextToSpeech.QUEUE_ADD, null, id)
    }

    // ------------------------------------------------------------------ speech recognition

    private fun beginListening(lang: String) {
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            js("onSttError('unsupported')")
            return
        }
        if (!hasMic()) {
            pendingListenLang = lang
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQ_MIC)
            return
        }
        tts?.stop() // never listen to ourselves

        recognizer?.destroy()
        val r = SpeechRecognizer.createSpeechRecognizer(this)
        recognizer = r
        r.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {}
            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(rmsdB: Float) {
                val level = ((rmsdB + 2f) / 12f).coerceIn(0f, 1f)
                js("onSttRms($level)")
            }

            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {}
            override fun onEvent(eventType: Int, params: Bundle?) {}

            override fun onError(error: Int) {
                val code = when (error) {
                    SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "no_match"
                    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "permission"
                    SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "network"
                    SpeechRecognizer.ERROR_CLIENT -> "aborted"
                    SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "busy"
                    else -> "error_$error"
                }
                js("onSttError(${q(code)})")
            }

            override fun onResults(results: Bundle?) {
                val list = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                js("onSttFinal(${q(list?.firstOrNull() ?: "")})")
            }

            override fun onPartialResults(partialResults: Bundle?) {
                val list = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                val t = list?.firstOrNull()
                if (!t.isNullOrEmpty()) js("onSttPartial(${q(t)})")
            }
        })
        val i = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang)
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, packageName)
            // do not cut the user off at the first short pause
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 2200L)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 1800L)
        }
        r.startListening(i)
    }

    private fun termuxRunInternal(path: String, args: Array<String>, cwd: String, stdin: String,
                                  background: Boolean, label: String, callbackId: String) {
        if (termuxCb != null && System.currentTimeMillis() - termuxLast < 15_000L) {
            js("onTermuxResult(${q(callbackId)},${q(JSONObject().put("err", true).put("errmsg", "Another Termux command is still starting").toString())})")
            return
        }
        termuxCb = callbackId
        termuxLast = System.currentTimeMillis()
        val home = "/data/data/com.termux/files/home"
        try {
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or
                (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
            val resultIntent = Intent(this, TermuxResultReceiver::class.java)
                .setAction("com.mrsudarshan.jarvis.TERMUX_RESULT")
            val pending = PendingIntent.getBroadcast(this, 8801, resultIntent, flags)
            val i = Intent().apply {
                setClassName("com.termux", "com.termux.app.RunCommandService")
                action = "com.termux.RUN_COMMAND"
                putExtra("com.termux.RUN_COMMAND_PATH", path)
                putExtra("com.termux.RUN_COMMAND_ARGUMENTS", args)
                putExtra("com.termux.RUN_COMMAND_WORKDIR", cwd.ifBlank { home })
                putExtra("com.termux.RUN_COMMAND_BACKGROUND", background)
                putExtra("com.termux.RUN_COMMAND_SESSION_ACTION", "0")
                putExtra("com.termux.RUN_COMMAND_COMMAND_LABEL", label)
                putExtra("com.termux.RUN_COMMAND_PENDING_INTENT", pending)
                if (stdin.isNotEmpty()) putExtra("com.termux.RUN_COMMAND_STDIN", stdin)
            }
            startService(i)
        } catch (e: Exception) {
            termuxCb = null
            js("onTermuxResult(${q(callbackId)},${q(JSONObject().put("err", true).put("errmsg", e.message ?: "Termux start failed").toString())})")
        }
    }

    private fun onTermuxResult(bundle: android.os.Bundle?) {
        val cb = termuxCb ?: return
        termuxCb = null
        val o = JSONObject()
        if (bundle == null) {
            o.put("err", true).put("errmsg", "No result from Termux")
        } else {
            for (k in bundle.keySet()) o.put(k, bundle.get(k)?.toString() ?: "")
        }
        js("onTermuxResult(${q(cb)},${q(o.toString())})")
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        permCallbacks.remove(requestCode)?.let { it(); return }
        if (requestCode == REQ_TERMUX) {
            val ok = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
            js("onTermuxPermission($ok)")
            return
        }
        if (requestCode == REQ_LIVE) {
            val cfg = pendingLiveCfg
            pendingLiveCfg = null
            if (cfg == null) return
            // notifications may be denied: the session still runs, only the notification is hidden
            if (hasMic()) LiveService.start(this, cfg) else js("onLiveError('MIC_PERMISSION','',true)")
            return
        }
        if (requestCode == REQ_CAM_SHARE) {
            val front = pendingCamFront
            if (grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED) CameraShareService.start(this, front)
            else ShareBus.fire("cam", false)
            return
        }
        if (requestCode != REQ_MIC) return
        val granted = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
        val lang = pendingListenLang
        pendingListenLang = null
        if (lang != null) {
            if (granted) beginListening(lang) else js("onSttError('permission')")
        }
    }

    // ------------------------------------------------------------------ notes folder

    private fun safe(path: String): File? {
        return try {
            val root = vaultRoot.canonicalFile
            val f = File(root, path).canonicalFile
            if (f.path == root.path || f.path.startsWith(root.path + File.separator)) f else null
        } catch (e: Exception) {
            null
        }
    }


    // ------------------------------------------------------------------ phone actions

    internal fun has(p: String): Boolean =
        Build.VERSION.SDK_INT < 23 || checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED

    /** Ask for any missing permissions, then run [then] (also when they were denied: check has() inside). */
    internal fun ensure(perms: Array<String>, then: () -> Unit) {
        val missing = perms.filter { !has(it) }
        if (missing.isEmpty() || Build.VERSION.SDK_INT < 23) {
            then()
            return
        }
        val code = ++permSeq
        permCallbacks[code] = then
        requestPermissions(missing.toTypedArray(), code)
    }

    /** Answer the JavaScript side. [defer] = a launch is staged and waits for phoneCommit(). */
    internal fun done(id: String, ok: Boolean, msg: String, defer: Boolean = false) {
        val o = JSONObject().put("ok", ok).put("message", msg).put("defer", defer)
        js("onPhoneResult(${q(id)}, ${q(o.toString())})")
    }

    /** Run [block]; any exception becomes an error answer instead of a crash. */
    private fun guard(id: String, block: () -> Unit) {
        try {
            block()
        } catch (e: SecurityException) {
            done(id, false, "Android blocked this: ${e.message ?: "permission"}")
        } catch (e: Exception) {
            done(id, false, "Failed: ${e.message ?: e.javaClass.simpleName}")
        }
    }

    private fun handlePhone(id: String, name: String, argsJson: String) {
        val a = try { JSONObject(argsJson) } catch (e: Exception) { JSONObject() }
        guard(id) {
            when (name) {
                "call" -> phoneCall(id, a)
                "send_sms" -> phoneSms(id, a)
                "set_alarm" -> phoneAlarm(id, a)
                "set_timer" -> phoneTimer(id, a)
                "torch" -> phoneTorch(id, a)
                "open_app" -> phoneOpenApp(id, a)
                "volume" -> phoneVolume(id, a)
                else -> extras.handle(id, name, a)
            }
        }
    }

    // ---- name matching (contacts and apps)

    /** Lower-case, keep letters (including Devanagari marks) and digits only. */
    internal fun norm(s: String): String =
        java.text.Normalizer.normalize(s, java.text.Normalizer.Form.NFC)
            .replace("\u200c", "").replace("\u200d", "")
            .lowercase(Locale.ROOT)
            .replace(Regex("[^\\p{L}\\p{M}\\p{N}\\s]"), " ")
            .replace(Regex("\\s+"), " ")
            .trim()

    /** "Mummy" in the phone book vs "मम्मी" / "mom" when speaking: treat these as the same person. */
    private val family = listOf(
        setOf("mummy", "mommy", "mom", "mother", "mama", "mumma", "mummi", "mum", "maa", "mata",
            "मम्मी", "मां", "माँ", "माता", "ममा", "मॉम", "मम्मा"),
        setOf("papa", "pappa", "dad", "daddy", "father", "pita", "पापा", "पिता", "पिताजी", "डैड"),
        setOf("bhai", "bhaiya", "bhaiyya", "brother", "भाई", "भैया"),
        setOf("didi", "behen", "behan", "sister", "दीदी", "बहन"),
    )

    private fun termsFor(query: String): List<String> {
        val n = norm(query)
        val g = family.firstOrNull { n in it }
        return if (g != null) (listOf(n) + g.toList()).distinct() else listOf(n)
    }

    internal fun score(name: String, terms: List<String>): Int {
        val n = norm(name)
        val words = n.split(' ')
        var best = 0
        for (t in terms) {
            if (t.isEmpty()) continue
            val s = when {
                n == t -> 100
                n.replace(" ", "") == t.replace(" ", "") -> 90
                words.contains(t) -> 70
                n.startsWith(t) -> 50
                t.length >= 3 && n.contains(t) -> 30
                else -> 0
            }
            if (s > best) best = s
        }
        return best
    }

    private fun looksLikeNumber(s: String): Boolean =
        Regex("^\\+?[0-9][0-9 \\-().]{4,}$").matches(s.trim())

    /** Contacts that match best (name to number). Several entries = ambiguous. Run off the main thread. */
    internal fun findContacts(query: String): List<Pair<String, String>> {
        val terms = termsFor(query)
        val found = LinkedHashMap<String, Pair<String, String>>()
        val scores = HashMap<String, Int>()
        contentResolver.query(
            Phone.CONTENT_URI, arrayOf(Phone.DISPLAY_NAME, Phone.NUMBER), null, null, null
        )?.use { c ->
            while (c.moveToNext()) {
                val name = c.getString(0) ?: continue
                val num = c.getString(1) ?: continue
                val s = score(name, terms)
                if (s > 0 && !found.containsKey(name)) {
                    found[name] = name to num
                    scores[name] = s
                }
            }
        }
        val top = scores.values.maxOrNull() ?: return emptyList()
        return found.filter { scores[it.key] == top }.values.toList()
    }

    /** Turn "Mummy" or "+91 98..." into a (display name, number) pair, or answer with why not. */
    internal fun resolveRecipient(id: String, who: String, ok: (String, String) -> Unit) {
        if (who.isBlank()) {
            done(id, false, "No recipient was given.")
            return
        }
        if (looksLikeNumber(who)) {
            ok(who.trim(), who.trim())
            return
        }
        ensure(arrayOf(Manifest.permission.READ_CONTACTS)) {
            if (!has(Manifest.permission.READ_CONTACTS)) {
                done(id, false, "Contacts permission was denied, so names can't be looked up. Ask the user for the phone number instead.")
                return@ensure
            }
            Thread {
                val hits = try { findContacts(who) } catch (e: Exception) { null }
                runOnUiThread {
                    guard(id) {
                        when {
                            hits == null -> done(id, false, "Couldn't read the contacts.")
                            hits.isEmpty() -> done(id, false,
                                "No contact matches \"$who\". Try another spelling (Latin or Devanagari letters, or a nickname), or ask the user for the number.")
                            hits.size > 1 -> done(id, false,
                                "Several contacts match \"$who\": ${hits.take(5).joinToString { it.first }}. Ask the user which one.")
                            else -> ok(hits[0].first, hits[0].second)
                        }
                    }
                }
            }.start()
        }
    }

    // ---- call

    private fun phoneCall(id: String, a: JSONObject) {
        resolveRecipient(id, a.optString("name")) { name, number ->
            ensure(arrayOf(Manifest.permission.CALL_PHONE)) {
                guard(id) {
                    val direct = has(Manifest.permission.CALL_PHONE)
                    // staged: JavaScript commits it once Jarvis has finished speaking
                    pendingLaunch[id] = {
                        try {
                            val action = if (direct) Intent.ACTION_CALL else Intent.ACTION_DIAL
                            startActivity(Intent(action, Uri.fromParts("tel", number, null)))
                        } catch (e: Exception) {
                            Toast.makeText(this, "Call failed: ${e.message}", Toast.LENGTH_LONG).show()
                        }
                    }
                    done(
                        id, true,
                        if (direct) "Calling $name; the call starts as soon as you finish speaking."
                        else "Call permission was denied, so the dialer will open with $name's number ready and the user has to press call.",
                        true
                    )
                }
            }
        }
    }

    // ---- SMS

    @Suppress("DEPRECATION")
    private fun sendSms(number: String, text: String) {
        val sm: SmsManager =
            if (Build.VERSION.SDK_INT >= 31) getSystemService(SmsManager::class.java) else SmsManager.getDefault()
        val parts = sm.divideMessage(text)
        if (parts.size > 1) sm.sendMultipartTextMessage(number, null, parts, null, null)
        else sm.sendTextMessage(number, null, text, null, null)
    }

    private fun phoneSms(id: String, a: JSONObject) {
        val text = a.optString("message").trim()
        if (text.isEmpty()) {
            done(id, false, "The message text is empty.")
            return
        }
        resolveRecipient(id, a.optString("to")) { name, number ->
            ensure(arrayOf(Manifest.permission.SEND_SMS)) {
                guard(id) {
                    if (!has(Manifest.permission.SEND_SMS)) {
                        done(id, false, "SMS permission was denied. On some phones it needs App info > menu > Allow restricted settings first.")
                        return@guard
                    }
                    val send = {
                        guard(id) {
                            sendSms(number, text)
                            done(id, true, "SMS handed to the phone to send to $name.")
                        }
                    }
                    val conf = a.optJSONObject("_confirm")
                    if (conf == null) {
                        send()
                    } else {
                        val cancelled = { done(id, false, "The user cancelled, so the SMS was not sent.") }
                        AlertDialog.Builder(this)
                            .setTitle(conf.optString("title"))
                            .setMessage("${conf.optString("to")}: $name\n\n$text")
                            .setPositiveButton(conf.optString("send")) { _, _ -> send() }
                            .setNegativeButton(conf.optString("cancel")) { _, _ -> cancelled() }
                            .setOnCancelListener { cancelled() }
                            .show()
                    }
                }
            }
        }
    }

    // ---- alarm and timer (the phone's own clock app does the work)

    private fun phoneAlarm(id: String, a: JSONObject) {
        val h = a.optInt("hour", -1)
        val m = a.optInt("minute", 0)
        if (h !in 0..23 || m !in 0..59) {
            done(id, false, "That is not a valid time.")
            return
        }
        val i = Intent(AlarmClock.ACTION_SET_ALARM)
            .putExtra(AlarmClock.EXTRA_HOUR, h)
            .putExtra(AlarmClock.EXTRA_MINUTES, m)
            .putExtra(AlarmClock.EXTRA_SKIP_UI, true)
        val label = a.optString("label")
        if (label.isNotBlank()) i.putExtra(AlarmClock.EXTRA_MESSAGE, label)
        val days = a.optJSONArray("days")
        if (days != null && days.length() > 0) {
            val l = ArrayList<Int>()
            for (k in 0 until days.length()) if (days.optInt(k) in 1..7) l.add(days.optInt(k))
            if (l.isNotEmpty()) i.putIntegerArrayListExtra(AlarmClock.EXTRA_DAYS, l)
        }
        startActivity(i)
        done(id, true, "Alarm set for %02d:%02d.".format(h, m))
    }

    private fun phoneTimer(id: String, a: JSONObject) {
        val secs = a.optInt("seconds", 0)
        if (secs < 1 || secs > 86400) {
            done(id, false, "The timer length must be between 1 second and 24 hours.")
            return
        }
        val i = Intent(AlarmClock.ACTION_SET_TIMER)
            .putExtra(AlarmClock.EXTRA_LENGTH, secs)
            .putExtra(AlarmClock.EXTRA_SKIP_UI, true)
        val label = a.optString("label")
        if (label.isNotBlank()) i.putExtra(AlarmClock.EXTRA_MESSAGE, label)
        startActivity(i)
        done(id, true, "Timer started for ${secs / 60} min ${secs % 60} sec.")
    }

    // ---- torch

    private fun initTorchWatcher() {
        try {
            val cm = getSystemService(Context.CAMERA_SERVICE) as CameraManager
            val cb = object : CameraManager.TorchCallback() {
                override fun onTorchModeChanged(cameraId: String, enabled: Boolean) {
                    if (torchId == null || cameraId == torchId) torchOn = enabled
                }
            }
            cm.registerTorchCallback(cb, Handler(Looper.getMainLooper()))
            torchCb = cb
        } catch (e: Exception) {
            // torch state just won't be tracked
        }
    }

    private fun phoneTorch(id: String, a: JSONObject) {
        val cm = getSystemService(Context.CAMERA_SERVICE) as CameraManager
        val withFlash = cm.cameraIdList.filter {
            cm.getCameraCharacteristics(it).get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true
        }
        val camId = torchId
            ?: withFlash.firstOrNull {
                cm.getCameraCharacteristics(it).get(CameraCharacteristics.LENS_FACING) == CameraCharacteristics.LENS_FACING_BACK
            }
            ?: withFlash.firstOrNull()
        if (camId == null) {
            done(id, false, "This phone has no flashlight.")
            return
        }
        torchId = camId
        val want = when (a.optString("state", "toggle")) {
            "on" -> true
            "off" -> false
            else -> !torchOn
        }
        cm.setTorchMode(camId, want)
        torchOn = want
        done(id, true, "The torch is now ${if (want) "on" else "off"}.")
    }

    // ---- open an app

    @Suppress("DEPRECATION")
    private fun phoneOpenApp(id: String, a: JSONObject) {
        val query = a.optString("name")
        val pm = packageManager
        val terms = listOf(norm(query))
        val apps = pm.queryIntentActivities(
            Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0
        )
        val hits = LinkedHashMap<String, Pair<String, Int>>() // package -> label, score
        for (ri in apps) {
            val label = ri.loadLabel(pm).toString()
            val s = score(label, terms)
            if (s > 0) hits[ri.activityInfo.packageName] = label to s
        }
        val top = hits.values.maxOfOrNull { it.second }
        if (top == null) {
            done(id, false, "No installed app matches \"$query\". Try the name as it appears on the phone.")
            return
        }
        val best = hits.filter { it.value.second == top }
        if (best.size > 1) {
            done(id, false, "Several apps match \"$query\": ${best.values.take(5).joinToString { it.first }}. Ask the user which one.")
            return
        }
        val pkg = best.keys.first()
        val label = best.values.first().first
        val launch = pm.getLaunchIntentForPackage(pkg)
        if (launch == null) {
            done(id, false, "$label can't be opened.")
            return
        }
        pendingLaunch[id] = {
            try {
                startActivity(launch)
            } catch (e: Exception) {
                Toast.makeText(this, "Couldn't open $label: ${e.message}", Toast.LENGTH_LONG).show()
            }
        }
        done(id, true, "Opening $label as soon as you finish speaking.", true)
    }

    // ---- volume

    private fun phoneVolume(id: String, a: JSONObject) {
        val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val (stream, label) = when (a.optString("stream", "media")) {
            "ring" -> AudioManager.STREAM_RING to "ringer"
            "alarm" -> AudioManager.STREAM_ALARM to "alarm"
            else -> AudioManager.STREAM_MUSIC to "media"
        }
        val max = am.getStreamMaxVolume(stream).coerceAtLeast(1)
        when (a.optString("action", "get")) {
            "set" -> {
                val lvl = a.optInt("level", -1)
                if (lvl !in 0..100) {
                    done(id, false, "The volume level must be 0 to 100.")
                    return
                }
                am.setStreamVolume(stream, Math.round(lvl * max / 100f), AudioManager.FLAG_SHOW_UI)
            }
            "up", "down" -> {
                val dir = if (a.optString("action") == "up") AudioManager.ADJUST_RAISE else AudioManager.ADJUST_LOWER
                val steps = a.optInt("steps", 2).coerceIn(1, 15)
                repeat(steps - 1) { am.adjustStreamVolume(stream, dir, 0) }
                am.adjustStreamVolume(stream, dir, AudioManager.FLAG_SHOW_UI)
            }
            "mute" -> am.adjustStreamVolume(stream, AudioManager.ADJUST_MUTE, AudioManager.FLAG_SHOW_UI)
            "unmute" -> am.adjustStreamVolume(stream, AudioManager.ADJUST_UNMUTE, AudioManager.FLAG_SHOW_UI)
            "get" -> {}
            else -> {
                done(id, false, "Unknown volume action.")
                return
            }
        }
        val pct = Math.round(am.getStreamVolume(stream) * 100f / max)
        done(id, true, "The $label volume is now $pct%.")
    }

    // ------------------------------------------------------------------ builder: projects, preview, zip, APK

    private fun safeProj(path: String): File? {
        return try {
            val root = projRoot.canonicalFile
            val f = File(root, path).canonicalFile
            if (f.path == root.path || f.path.startsWith(root.path + File.separator)) f else null
        } catch (e: Exception) {
            null
        }
    }

    // ---- SAF: user-authorized phone folders (Storage Access Framework) ----
    // Only folders the user explicitly picked are stored, and Android's persisted URI
    // permission is checked before every operation. Nothing here bypasses scoped storage.

    private fun safPrefs() = getSharedPreferences("stonicx_saf", MODE_PRIVATE)

    private fun safSaved(): org.json.JSONArray {
        return try { org.json.JSONArray(safPrefs().getString("roots", "[]") ?: "[]") }
        catch (e: Exception) { org.json.JSONArray() }
    }

    private fun safSaveRoot(uri: Uri) {
        val arr = safSaved()
        var exists = false
        for (i in 0 until arr.length()) {
            if (arr.optJSONObject(i)?.optString("uri") == uri.toString()) exists = true
        }
        if (!exists) {
            arr.put(JSONObject().put("uri", uri.toString()).put("name", safDisplayName(uri)).put("added", System.currentTimeMillis()))
            safPrefs().edit().putString("roots", arr.toString()).apply()
        }
    }

    private fun safForgetRoot(uriStr: String) {
        val arr = safSaved()
        val out = org.json.JSONArray()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            if (o.optString("uri") != uriStr) out.put(o)
        }
        safPrefs().edit().putString("roots", out.toString()).apply()
        try {
            val u = Uri.parse(uriStr)
            contentResolver.releasePersistableUriPermission(u, Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)
        } catch (e: Exception) {
        }
    }

    private fun safDisplayName(tree: Uri): String {
        return try {
            val doc = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
            contentResolver.query(doc, arrayOf(Document.COLUMN_DISPLAY_NAME), null, null, null)?.use { c ->
                if (c.moveToFirst()) c.getString(0) ?: "Phone folder" else "Phone folder"
            } ?: "Phone folder"
        } catch (e: Exception) { "Phone folder" }
    }

    private fun safHasPermission(uri: Uri, write: Boolean = false): Boolean {
        return try {
            contentResolver.persistedUriPermissions.any {
                it.uri == uri && it.isReadPermission && (!write || it.isWritePermission)
            }
        } catch (e: Exception) { false }
    }

    private fun safTree(uriStr: String): Uri? {
        val u = try { Uri.parse(uriStr) } catch (e: Exception) { return null }
        if (u.scheme != "content") return null
        return if (safHasPermission(u)) u else null
    }

    private fun safDocAt(tree: Uri, path: String): Uri? {
        var cur = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
        val clean = path.replace('\\', '/').split('/').filter { it.isNotBlank() && it != "." }
        for (seg in clean) {
            cur = safChild(tree, cur, seg) ?: return null
        }
        return cur
    }

    private fun safChild(tree: Uri, parent: Uri, name: String): Uri? {
        return try {
            val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, DocumentsContract.getDocumentId(parent))
            contentResolver.query(children, arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME), null, null, null)?.use { c ->
                while (c.moveToNext()) {
                    if (c.getString(1) == name) return DocumentsContract.buildDocumentUriUsingTree(tree, c.getString(0))
                }
            }
            null
        } catch (e: Exception) { null }
    }

    private fun safEnsureDir(tree: Uri, path: String): Uri? {
        var cur = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
        val clean = path.replace('\\', '/').split('/').filter { it.isNotBlank() && it != "." }
        for (seg in clean) {
            cur = safChild(tree, cur, seg) ?: DocumentsContract.createDocument(contentResolver, cur, Document.MIME_TYPE_DIR, seg) ?: return null
        }
        return cur
    }

    private fun safEntries(tree: Uri, basePath: String, parent: Uri): org.json.JSONArray {
        val out = org.json.JSONArray()
        try {
            val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, DocumentsContract.getDocumentId(parent))
            val cols = arrayOf(Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE, Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED)
            contentResolver.query(children, cols, null, null, null)?.use { c ->
                while (c.moveToNext()) {
                    val name = c.getString(0) ?: continue
                    val mime = c.getString(1) ?: ""
                    val rel = if (basePath.isBlank()) name else "$basePath/$name"
                    out.put(JSONObject().put("name", name).put("path", rel)
                        .put("dir", mime == Document.MIME_TYPE_DIR).put("mime", mime)
                        .put("size", if (c.isNull(2)) -1L else c.getLong(2))
                        .put("updated", if (c.isNull(3)) 0L else c.getLong(3)))
                }
            }
        } catch (e: Exception) {
        }
        return out
    }

    private fun safMime(name: String): String {
        return when (name.substringAfterLast('.', "").lowercase(Locale.ROOT)) {
            "json" -> "application/json"
            "js", "mjs" -> "application/javascript"
            "html", "htm" -> "text/html"
            "css" -> "text/css"
            "xml" -> "text/xml"
            "md" -> "text/markdown"
            "csv" -> "text/csv"
            "kt", "kts" -> "text/x-kotlin"
            "java" -> "text/x-java"
            "py" -> "text/x-python"
            "sh" -> "application/x-sh"
            "svg" -> "image/svg+xml"
            "jpg", "jpeg" -> "image/jpeg"
            "png" -> "image/png"
            "webp" -> "image/webp"
            else -> "text/plain"
        }
    }

    private fun safListJson(uriStr: String, path: String): JSONObject {
        val tree = safTree(uriStr) ?: return JSONObject().put("ok", false).put("error", "Folder access expired. Connect the folder again in Settings → Memory.")
        val parent = safDocAt(tree, path) ?: return JSONObject().put("ok", false).put("error", "No such folder: $path")
        return JSONObject().put("ok", true).put("uri", uriStr).put("path", path)
            .put("entries", safEntries(tree, path, parent))
    }

    private fun safReadJson(uriStr: String, path: String): JSONObject {
        val tree = safTree(uriStr) ?: return JSONObject().put("ok", false).put("error", "Folder access expired. Connect the folder again.")
        val doc = safDocAt(tree, path) ?: return JSONObject().put("ok", false).put("error", "No such file: $path")
        return try {
            val bytes = contentResolver.openInputStream(doc)?.use { it.readBytes() } ?: return JSONObject().put("ok", false).put("error", "Could not open the file.")
            if (bytes.size > 4 * 1024 * 1024) return JSONObject().put("ok", false).put("error", "File is too large to read here (over 4 MB).")
            if (bytes.copyOf(Math.min(bytes.size, 4096)).any { it.toInt() == 0 }) return JSONObject().put("ok", false).put("error", "This is a binary file; use a text or source file.")
            var text = String(bytes, Charsets.UTF_8)
            if (text.startsWith("\uFEFF")) text = text.substring(1)
            JSONObject().put("ok", true).put("path", path).put("name", safDocName(doc)).put("text", text).put("size", bytes.size)
        } catch (e: Exception) {
            JSONObject().put("ok", false).put("error", e.message ?: e.javaClass.simpleName)
        }
    }

    private fun safDocName(doc: Uri): String {
        return try {
            contentResolver.query(doc, arrayOf(Document.COLUMN_DISPLAY_NAME), null, null, null)?.use { c ->
                if (c.moveToFirst()) c.getString(0) ?: "" else ""
            } ?: ""
        } catch (e: Exception) { "" }
    }

    private fun safWriteJson(uriStr: String, path: String, content: String): JSONObject {
        val tree = safTree(uriStr) ?: return JSONObject().put("ok", false).put("error", "Folder access expired. Connect the folder again.")
        val clean = path.replace('\\', '/').trim('/')
        if (clean.isBlank()) return JSONObject().put("ok", false).put("error", "Give a file path.")
        val parentPath = clean.substringBeforeLast('/', "")
        val name = clean.substringAfterLast('/')
        return try {
            val parent = safEnsureDir(tree, parentPath) ?: return JSONObject().put("ok", false).put("error", "Could not create the folder.")
            val target = safChild(tree, parent, name) ?: DocumentsContract.createDocument(contentResolver, parent, safMime(name), name)
            if (target == null) return JSONObject().put("ok", false).put("error", "Could not create the file.")
            val bytes = content.toByteArray(Charsets.UTF_8)
            contentResolver.openOutputStream(target, "wt")?.use { it.write(bytes) }
                ?: return JSONObject().put("ok", false).put("error", "Could not write the file.")
            JSONObject().put("ok", true).put("path", clean).put("bytes", bytes.size)
        } catch (e: Exception) {
            JSONObject().put("ok", false).put("error", e.message ?: e.javaClass.simpleName)
        }
    }

    private fun safDeleteJson(uriStr: String, path: String): JSONObject {
        val tree = safTree(uriStr) ?: return JSONObject().put("ok", false).put("error", "Folder access expired.")
        val clean = path.replace('\\', '/').trim('/')
        if (clean.isBlank()) return JSONObject().put("ok", false).put("error", "Refusing to delete the whole folder root.")
        val doc = safDocAt(tree, clean) ?: return JSONObject().put("ok", false).put("error", "No such file: $path")
        return try {
            if (DocumentsContract.deleteDocument(contentResolver, doc)) JSONObject().put("ok", true).put("path", clean)
            else JSONObject().put("ok", false).put("error", "The system did not delete it.")
        } catch (e: Exception) { JSONObject().put("ok", false).put("error", e.message ?: e.javaClass.simpleName) }
    }

    private fun safRenameJson(uriStr: String, path: String, newName: String): JSONObject {
        val tree = safTree(uriStr) ?: return JSONObject().put("ok", false).put("error", "Folder access expired.")
        val clean = path.replace('\\', '/').trim('/')
        val name = newName.trim()
        if (name.isBlank() || name.contains('/')) return JSONObject().put("ok", false).put("error", "Give a valid new name.")
        val doc = safDocAt(tree, clean) ?: return JSONObject().put("ok", false).put("error", "No such file: $path")
        return try {
            val renamed = DocumentsContract.renameDocument(contentResolver, doc, name)
            if (renamed != null) JSONObject().put("ok", true).put("path", clean.substringBeforeLast('/', "").let { if (it.isBlank()) name else "$it/$name" })
            else JSONObject().put("ok", false).put("error", "The system did not rename it.")
        } catch (e: Exception) { JSONObject().put("ok", false).put("error", e.message ?: e.javaClass.simpleName) }
    }

    private fun safCopyJson(uriStr: String, fromPath: String, toPath: String, move: Boolean): JSONObject {
        val tree = safTree(uriStr) ?: return JSONObject().put("ok", false).put("error", "Folder access expired.")
        val from = fromPath.replace('\\', '/').trim('/')
        val to = toPath.replace('\\', '/').trim('/')
        if (from.isBlank() || to.isBlank()) return JSONObject().put("ok", false).put("error", "Give source and destination paths.")
        if (from == to) return JSONObject().put("ok", false).put("error", "Source and destination are the same.")
        val src = safDocAt(tree, from) ?: return JSONObject().put("ok", false).put("error", "No such file: $fromPath")
        val srcMime = contentResolver.getType(src) ?: ""
        if (srcMime == Document.MIME_TYPE_DIR) return JSONObject().put("ok", false).put("error", "Copying whole folders is not supported; copy files one by one.")
        val parent = safEnsureDir(tree, to.substringBeforeLast('/', ""))
            ?: return JSONObject().put("ok", false).put("error", "Could not create the destination folder.")
        val name = to.substringAfterLast('/')
        return try {
            var target = safChild(tree, parent, name)
            if (target != null && (contentResolver.getType(target) ?: "") == Document.MIME_TYPE_DIR)
                return JSONObject().put("ok", false).put("error", "The destination is a folder.")
            if (target == null) target = DocumentsContract.createDocument(contentResolver, parent, srcMime.ifBlank { safMime(name) }, name)
            if (target == null) return JSONObject().put("ok", false).put("error", "Could not create the destination file.")
            var bytes = 0L
            contentResolver.openInputStream(src)?.use { ins ->
                contentResolver.openOutputStream(target, "wt")?.use { out -> bytes = ins.copyTo(out) }
            } ?: return JSONObject().put("ok", false).put("error", "Could not open the source file.")
            if (move && !DocumentsContract.deleteDocument(contentResolver, src))
                return JSONObject().put("ok", false).put("error", "Copied, but the original could not be removed.")
            JSONObject().put("ok", true).put("from", from).put("to", to).put("bytes", bytes).put("moved", move)
        } catch (e: Exception) { JSONObject().put("ok", false).put("error", e.message ?: e.javaClass.simpleName) }
    }

    private fun safMkdirJson(uriStr: String, path: String): JSONObject {
        val tree = safTree(uriStr) ?: return JSONObject().put("ok", false).put("error", "Folder access expired.")
        val clean = path.replace('\\', '/').trim('/')
        if (clean.isBlank()) return JSONObject().put("ok", false).put("error", "Give a folder path.")
        return try {
            val d = safEnsureDir(tree, clean) ?: return JSONObject().put("ok", false).put("error", "Could not create the folder.")
            JSONObject().put("ok", true).put("path", clean).put("name", safDocName(d))
        } catch (e: Exception) { JSONObject().put("ok", false).put("error", e.message ?: e.javaClass.simpleName) }
    }

    private fun safRootsJson(): JSONObject {
        val arr = safSaved()
        val out = org.json.JSONArray()
        for (i in 0 until arr.length()) {
            val o = arr.optJSONObject(i) ?: continue
            val u = try { Uri.parse(o.optString("uri")) } catch (e: Exception) { null } ?: continue
            out.put(JSONObject().put("uri", u.toString()).put("name", o.optString("name", safDisplayName(u)))
                .put("active", safHasPermission(u))
                .put("writable", safHasPermission(u, true))
                .put("added", o.optLong("added", 0L)))
        }
        return JSONObject().put("ok", true).put("roots", out)
    }

    private fun screenDone(id: String, o: JSONObject) {
        js("onScreenResult(${q(id)}, ${q(o.toString())})")
    }

    private fun builderDone(id: String, o: JSONObject) {
        js("onBuilderResult(${q(id)}, ${q(o.toString())})")
    }

    /** Previews run on their own web address and in their own WebView WITHOUT the Jarvis bridge, so a generated site can never touch keys or the phone. */
    private fun previewLoader(): WebViewAssetLoader =
        WebViewAssetLoader.Builder()
            .setDomain("preview.jarvis.local")
            .addPathHandler("/p/", WebViewAssetLoader.InternalStoragePathHandler(this, projRoot))
            .build()

    private fun previewUrl(slug: String, file: String): String {
        val enc = (slug + "/" + file).split("/").joinToString("/") { Uri.encode(it) }
        return "https://preview.jarvis.local/p/$enc"
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun showPreview(slug: String, file: String) {
        val loader = previewLoader()
        val wv = WebView(this)
        wv.setBackgroundColor(Color.WHITE)
        val st = wv.settings
        st.javaScriptEnabled = true
        st.domStorageEnabled = true
        st.allowFileAccess = false
        st.allowContentAccess = false
        st.mediaPlaybackRequiresUserGesture = false
        wv.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest?
            ): WebResourceResponse? {
                val u = request?.url ?: return null
                return loader.shouldInterceptRequest(u)
            }
        }
        val root = android.widget.FrameLayout(this)
        root.addView(wv, android.widget.FrameLayout.LayoutParams(-1, -1))
        val close = android.widget.TextView(this)
        close.text = "\u2715"
        close.textSize = 18f
        close.setTextColor(Color.WHITE)
        close.gravity = android.view.Gravity.CENTER
        val bg = android.graphics.drawable.GradientDrawable()
        bg.shape = android.graphics.drawable.GradientDrawable.OVAL
        bg.setColor(Color.argb(190, 0, 0, 0))
        close.background = bg
        val density = resources.displayMetrics.density
        val size = (44 * density).toInt()
        val lp = android.widget.FrameLayout.LayoutParams(size, size)
        lp.gravity = android.view.Gravity.TOP or android.view.Gravity.END
        val m = (10 * density).toInt()
        lp.setMargins(m, m, m, m)
        root.addView(close, lp)
        val dlg = android.app.Dialog(this, android.R.style.Theme_Black_NoTitleBar_Fullscreen)
        dlg.setContentView(root)
        close.setOnClickListener { dlg.dismiss() }
        dlg.setOnKeyListener { _, keyCode, ev ->
            if (keyCode == android.view.KeyEvent.KEYCODE_BACK &&
                ev.action == android.view.KeyEvent.ACTION_UP && wv.canGoBack()
            ) {
                wv.goBack()
                true
            } else {
                false
            }
        }
        dlg.setOnDismissListener {
            wv.stopLoading()
            wv.destroy()
        }
        dlg.show()
        wv.loadUrl(previewUrl(slug, file))
    }

    /** Opens the system print dialog for a page; the user picks "Save as PDF". */
    @SuppressLint("SetJavaScriptEnabled")
    private fun printPage(slug: String, file: String, title: String) {
        val loader = previewLoader()
        val wv = WebView(this)
        wv.settings.javaScriptEnabled = true
        var started = false
        wv.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest?
            ): WebResourceResponse? {
                val u = request?.url ?: return null
                return loader.shouldInterceptRequest(u)
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                if (started || view == null) return
                started = true
                val pm = getSystemService(Context.PRINT_SERVICE) as android.print.PrintManager
                pm.print(title, view.createPrintDocumentAdapter(title), android.print.PrintAttributes.Builder().build())
            }
        }
        printWeb = wv
        wv.loadUrl(previewUrl(slug, file))
    }

    /** Draws a project page in a hidden, phone-sized WebView and answers with a JPEG (base64) so the coding engine can LOOK at what it built. */
    @SuppressLint("SetJavaScriptEnabled")
    private fun shotPage(id: String, slug: String, file: String) {
        val loader = previewLoader()
        val dm = resources.displayMetrics
        val w = (412 * dm.density).toInt()          // a typical phone width (412 dp), shown as portrait
        val h = Math.min(w * 2, 2600)
        val wv = WebView(this)
        wv.setBackgroundColor(Color.WHITE)
        val st = wv.settings
        st.javaScriptEnabled = true
        st.domStorageEnabled = true
        st.allowFileAccess = false
        st.allowContentAccess = false
        st.useWideViewPort = true
        st.loadWithOverviewMode = false
        val dlg = android.app.Dialog(this, android.R.style.Theme_Translucent_NoTitleBar)
        var answered = false
        fun answer(o: JSONObject) {
            if (answered) return
            answered = true
            try { dlg.dismiss() } catch (e: Exception) { }
            try { wv.stopLoading(); wv.destroy() } catch (e: Exception) { }
            builderDone(id, o)
        }
        fun capture() {
            try {
                val bmp = android.graphics.Bitmap.createBitmap(w, h, android.graphics.Bitmap.Config.ARGB_8888)
                wv.draw(android.graphics.Canvas(bmp))
                // a blank picture (nothing was drawn) is no use: report it instead of sending white
                var first = 0
                var varied = false
                for (gy in 1..8) for (gx in 1..6) {
                    val px = bmp.getPixel(gx * w / 7, gy * h / 9)
                    if (gx == 1 && gy == 1) first = px else if (px != first) varied = true
                }
                if (!varied) { answer(JSONObject().put("ok", false).put("message", "blank")); return }
                val sw = 540
                val small = android.graphics.Bitmap.createScaledBitmap(bmp, sw, sw * h / w, true)
                val out = java.io.ByteArrayOutputStream()
                small.compress(android.graphics.Bitmap.CompressFormat.JPEG, 72, out)
                answer(JSONObject().put("ok", true).put("jpeg", android.util.Base64.encodeToString(out.toByteArray(), android.util.Base64.NO_WRAP)))
            } catch (e: Exception) {
                answer(JSONObject().put("ok", false).put("message", e.message ?: "capture failed"))
            }
        }
        wv.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest?
            ): WebResourceResponse? {
                val u = request?.url ?: return null
                return loader.shouldInterceptRequest(u)
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                wv.postDelayed({ capture() }, 1800)
            }
        }
        dlg.setContentView(wv, android.view.ViewGroup.LayoutParams(w, h))
        dlg.window?.let { win ->
            win.setFlags(
                WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
                WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
            )
            win.addFlags(WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS)
            win.setDimAmount(0f)
            win.setLayout(w, h)
            val lp = win.attributes
            lp.alpha = 0.02f
            win.attributes = lp
        }
        dlg.show()
        wv.postDelayed({ answer(JSONObject().put("ok", false).put("message", "timeout")) }, 15000)
        wv.loadUrl(previewUrl(slug, file))
    }

    private fun zipProject(slug: String): File? {
        val dir = safeProj(slug) ?: return null
        if (!dir.isDirectory) return null
        val outDir = File(cacheDir, "share")
        outDir.mkdirs()
        val zip = File(outDir, File(slug).name + ".zip")
        java.util.zip.ZipOutputStream(zip.outputStream().buffered()).use { z ->
            dir.walkTopDown().filter { it.isFile }.forEach { f ->
                val rel = f.relativeTo(dir).path.replace(File.separatorChar, '/')
                if (rel.startsWith(".jarvis/") || rel.startsWith(".git/")) return@forEach
                z.putNextEntry(java.util.zip.ZipEntry(rel))
                f.inputStream().use { it.copyTo(z) }
                z.closeEntry()
            }
        }
        return zip
    }

    /** Unpack a picked zip into projects/<slug>, dropping a single top-level folder; returns the number of files. */
    private fun importZip(uri: Uri, slug: String): Int {
        val dest = safeProj(slug) ?: throw java.io.IOException("bad project name")
        dest.mkdirs()
        val destCanon = dest.canonicalFile
        val names = ArrayList<String>()
        contentResolver.openInputStream(uri)?.use { ins ->
            java.util.zip.ZipInputStream(ins.buffered()).use { z ->
                var e = z.nextEntry
                while (e != null) {
                    if (!e.isDirectory) names.add(e.name.replace('\\', '/'))
                    e = z.nextEntry
                }
            }
        }
        if (names.isEmpty()) throw java.io.IOException("the file is empty or not a zip")
        if (names.size > 20000) throw java.io.IOException("too many files")
        val firsts = names.map { it.substringBefore('/', "") }.toSet()
        val strip = if (firsts.size == 1 && firsts.first().isNotEmpty() && names.all { it.contains('/') }) firsts.first() + "/" else ""
        var count = 0
        var total = 0L
        contentResolver.openInputStream(uri)?.use { ins ->
            java.util.zip.ZipInputStream(ins.buffered()).use { z ->
                var e = z.nextEntry
                while (e != null) {
                    if (!e.isDirectory) {
                        var rel = e.name.replace('\\', '/')
                        if (strip.isNotEmpty() && rel.startsWith(strip)) rel = rel.substring(strip.length)
                        val skip = rel.isEmpty() || rel.startsWith(".git/") || rel.startsWith(".jarvis/")
                        val out = File(destCanon, rel).canonicalFile
                        if (!skip && out.path.startsWith(destCanon.path + File.separator)) {
                            out.parentFile?.mkdirs()
                            out.outputStream().use { o -> total += z.copyTo(o) }
                            count++
                            if (total > 200L * 1024 * 1024) throw java.io.IOException("the zip is too large")
                        }
                    }
                    e = z.nextEntry
                }
            }
        }
        return count
    }

    // ---- attachments (+ button): camera photo, picture or file for the model to read ----
    @Suppress("DEPRECATION")
    private fun startAttach(id: String, kind: String) {
        attachId = id
        try {
            if (kind == "camera") {
                val dir = File(cacheDir, "attach")
                dir.mkdirs()
                val f = File(dir, "cam_" + System.currentTimeMillis() + ".jpg")
                camFile = f
                val uri = androidx.core.content.FileProvider.getUriForFile(this, "$packageName.files", f)
                val i = Intent(android.provider.MediaStore.ACTION_IMAGE_CAPTURE)
                i.putExtra(android.provider.MediaStore.EXTRA_OUTPUT, uri)
                i.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
                startActivityForResult(i, REQ_CAMERA)
            } else {
                val i = Intent(Intent.ACTION_OPEN_DOCUMENT)
                i.addCategory(Intent.CATEGORY_OPENABLE)
                i.type = if (kind == "image") "image/*" else "*/*"
                startActivityForResult(i, REQ_ATTACH)
            }
        } catch (e: Exception) {
            attachId = null
            builderDone(id, JSONObject().put("ok", false).put("message", "Could not open it: ${e.message ?: e.javaClass.simpleName}"))
        }
    }

    /** Saves a captured photo where the user can find it: public Pictures/StonicX on Android 9,
     *  MediaStore on Android 10+, and app-specific storage as the safe fallback. */
    private fun saveCameraPhoto(src: File): JSONObject {
        val name = "StonicX_" + System.currentTimeMillis() + ".jpg"
        return try {
            if (Build.VERSION.SDK_INT >= 29) {
                val values = ContentValues().apply {
                    put(MediaStore.Images.Media.DISPLAY_NAME, name)
                    put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
                    put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/StonicX")
                    put(MediaStore.Images.Media.IS_PENDING, 1)
                }
                val uri = contentResolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
                    ?: throw java.io.IOException("MediaStore refused the photo")
                contentResolver.openOutputStream(uri)?.use { out -> src.inputStream().use { it.copyTo(out) } }
                    ?: throw java.io.IOException("cannot write the photo")
                val done = ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }
                contentResolver.update(uri, done, null, null)
                JSONObject().put("ok", true).put("path", "Pictures/StonicX/$name").put("uri", uri.toString()).put("public", true)
            } else {
                val publicDir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "StonicX")
                val dir = if (has(Manifest.permission.WRITE_EXTERNAL_STORAGE) || Build.VERSION.SDK_INT < 23) publicDir
                    else (getExternalFilesDir(Environment.DIRECTORY_PICTURES) ?: filesDir)
                dir.mkdirs()
                val out = File(dir, name)
                src.inputStream().use { ins -> out.outputStream().use { o -> ins.copyTo(o) } }
                JSONObject().put("ok", true).put("path", out.absolutePath).put("uri", Uri.fromFile(out).toString())
                    .put("public", dir == publicDir)
            }
        } catch (e: Exception) {
            JSONObject().put("ok", false).put("error", e.message ?: e.javaClass.simpleName)
        }
    }

    private fun finishAttach(requestCode: Int, resultCode: Int, data: Intent?) {
        val id = attachId ?: return
        attachId = null
        val cam = camFile
        camFile = null
        if (resultCode != RESULT_OK) {
            builderDone(id, JSONObject().put("ok", false).put("message", "cancelled"))
            return
        }
        val uri: Uri? = if (requestCode == REQ_CAMERA) cam?.let { Uri.fromFile(it) } else data?.data
        if (uri == null) {
            builderDone(id, JSONObject().put("ok", false).put("message", "Nothing was picked."))
            return
        }
        Thread {
            try {
                val out = readAttachment(uri, if (cam != null) "photo.jpg" else null)
                if (cam != null) {
                    val saved = saveCameraPhoto(cam)
                    if (saved.optBoolean("ok")) out.put("savedPath", saved.optString("path")).put("savedUri", saved.optString("uri")).put("savedPublic", saved.optBoolean("public"))
                    else out.put("saveError", saved.optString("error"))
                }
                builderDone(id, out)
            } catch (e: Throwable) {
                builderDone(id, JSONObject().put("ok", false).put("message", "Could not read it: ${e.message ?: e.javaClass.simpleName}"))
            } finally {
                try { cam?.delete() } catch (e: Exception) { }
            }
        }.start()
    }

    private fun attachName(uri: Uri): String {
        var name = "file"
        try {
            contentResolver.query(uri, null, null, null, null)?.use { c ->
                val i = c.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME)
                if (i >= 0 && c.moveToFirst()) name = c.getString(i) ?: name
            }
        } catch (e: Exception) { }
        return name
    }

    private fun readLimited(uri: Uri, max: Int): ByteArray {
        val input = contentResolver.openInputStream(uri) ?: throw java.io.IOException("cannot open the file")
        return input.use { ins ->
            val out = java.io.ByteArrayOutputStream()
            val buf = ByteArray(16384)
            while (true) {
                val n = ins.read(buf)
                if (n < 0) break
                out.write(buf, 0, n)
                if (out.size() > max) throw java.io.IOException("the file is too large")
            }
            out.toByteArray()
        }
    }

    private fun jpegB64(src: android.graphics.Bitmap, maxSide: Int): String {
        var bmp = src
        val m = Math.max(bmp.width, bmp.height)
        if (m > maxSide) {
            val k = maxSide.toFloat() / m
            bmp = android.graphics.Bitmap.createScaledBitmap(
                bmp, Math.max(1, (bmp.width * k).toInt()), Math.max(1, (bmp.height * k).toInt()), true
            )
        }
        val out = java.io.ByteArrayOutputStream()
        bmp.compress(android.graphics.Bitmap.CompressFormat.JPEG, 80, out)
        return android.util.Base64.encodeToString(out.toByteArray(), android.util.Base64.NO_WRAP)
    }

    /** Decodes a picture, keeps it upright (EXIF) and not bigger than needed. */
    private fun decodeUpright(bytes: ByteArray): android.graphics.Bitmap {
        val bounds = android.graphics.BitmapFactory.Options()
        bounds.inJustDecodeBounds = true
        android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        var sample = 1
        while (Math.max(bounds.outWidth, bounds.outHeight) / sample > 2400) sample *= 2
        val o = android.graphics.BitmapFactory.Options()
        o.inSampleSize = sample
        val bmp = android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size, o)
            ?: throw java.io.IOException("this is not a picture the phone can open")
        var deg = 0
        try {
            val ex = android.media.ExifInterface(java.io.ByteArrayInputStream(bytes))
            deg = when (ex.getAttributeInt(android.media.ExifInterface.TAG_ORIENTATION, 1)) {
                android.media.ExifInterface.ORIENTATION_ROTATE_90 -> 90
                android.media.ExifInterface.ORIENTATION_ROTATE_180 -> 180
                android.media.ExifInterface.ORIENTATION_ROTATE_270 -> 270
                else -> 0
            }
        } catch (e: Exception) { }
        if (deg == 0) return bmp
        val mx = android.graphics.Matrix()
        mx.postRotate(deg.toFloat())
        return android.graphics.Bitmap.createBitmap(bmp, 0, 0, bmp.width, bmp.height, mx, true)
    }

    private fun docxText(bytes: ByteArray): String {
        java.util.zip.ZipInputStream(java.io.ByteArrayInputStream(bytes)).use { z ->
            var e = z.nextEntry
            while (e != null) {
                if (e.name == "word/document.xml") {
                    val xml = String(z.readBytes(), Charsets.UTF_8)
                    return xml.replace("</w:p>", "\n").replace("<w:tab/>", "\t").replace("<w:br/>", "\n")
                        .replace(Regex("<[^>]+>"), "")
                        .replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&")
                }
                e = z.nextEntry
            }
        }
        throw java.io.IOException("no text found in this Word file")
    }

    private fun readAttachment(uri: Uri, nameHint: String?): JSONObject {
        val name = nameHint ?: attachName(uri)
        val mime = contentResolver.getType(uri) ?: ""
        val low = name.lowercase()
        val o = JSONObject().put("ok", true).put("name", name)
        if (mime.startsWith("image/") || Regex(".*\\.(jpe?g|png|webp|gif|bmp|heic|heif)$").matches(low)) {
            val bmp = decodeUpright(readLimited(uri, 30 * 1024 * 1024))
            return o.put("kind", "image").put("images", JSONArray().put(jpegB64(bmp, 1280)))
        }
        if (mime == "application/pdf" || low.endsWith(".pdf")) {
            val pfd = contentResolver.openFileDescriptor(uri, "r") ?: throw java.io.IOException("cannot open the PDF")
            val images = JSONArray()
            var total = 0
            pfd.use { fd ->
                val r = android.graphics.pdf.PdfRenderer(fd)
                total = r.pageCount
                for (i in 0 until Math.min(total, 5)) {
                    val page = r.openPage(i)
                    val w = 1000
                    val h = Math.max(1, (w * page.height.toFloat() / page.width).toInt())
                    val bmp = android.graphics.Bitmap.createBitmap(w, h, android.graphics.Bitmap.Config.ARGB_8888)
                    bmp.eraseColor(Color.WHITE)
                    page.render(bmp, null, null, android.graphics.pdf.PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                    page.close()
                    images.put(jpegB64(bmp, 1100))
                }
                r.close()
            }
            o.put("kind", "image").put("images", images).put("pages", total)
            if (total > 5) o.put("note", "PDF: the first 5 of $total pages were sent.")
            return o
        }
        val bytes = readLimited(uri, 25 * 1024 * 1024)
        if (low.endsWith(".docx")) {
            val t = docxText(bytes)
            return o.put("kind", "text").put("text", t.take(400000)).put("truncated", t.length > 400000)
        }
        val head = bytes.copyOf(Math.min(bytes.size, 4096))
        if (head.any { it.toInt() == 0 }) throw java.io.IOException("this file type cannot be read (pictures, PDF, Word and text files work)")
        val text = String(bytes, Charsets.UTF_8)
        return o.put("kind", "text").put("text", text.take(400000)).put("truncated", text.length > 400000)
    }

    @Suppress("DEPRECATION")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQ_PROJECTION) {
            if (resultCode == RESULT_OK && data != null) ScreenShareService.start(this, resultCode, data)
            else ShareBus.fire("screen", false)
            return
        }
        if (requestCode == REQ_ATTACH || requestCode == REQ_CAMERA) {
            finishAttach(requestCode, resultCode, data)
            return
        }
        if (requestCode == REQ_FILE) {
            val cb = fileChooserCb
            fileChooserCb = null
            val uri = if (resultCode == RESULT_OK) data?.data else null
            cb?.onReceiveValue(if (uri != null) arrayOf(uri) else null)
            return
        }
        if (requestCode == REQ_SAF) {
            val id = safPickId
            safPickId = null
            val uri = data?.data
            if (resultCode != RESULT_OK || uri == null) {
                if (id != null) builderDone(id, JSONObject().put("ok", false).put("message", "No folder was picked."))
                return
            }
            try {
                val take = (data.flags and (Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION))
                    .let { if (it == 0) Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION else it }
                contentResolver.takePersistableUriPermission(uri, take)
                safSaveRoot(uri)
                if (id != null) builderDone(id, JSONObject().put("ok", true)
                    .put("uri", uri.toString()).put("name", safDisplayName(uri))
                    .put("writable", safHasPermission(uri, true)))
            } catch (e: Exception) {
                if (id != null) builderDone(id, JSONObject().put("ok", false)
                    .put("message", "Android did not keep access to this folder: ${e.message ?: e.javaClass.simpleName}"))
            }
            return
        }
        if (requestCode != REQ_ZIP) return
        val id = pickId ?: return
        val slug = pickSlug
        pickId = null
        val uri = data?.data
        if (resultCode != RESULT_OK || uri == null) {
            builderDone(id, JSONObject().put("ok", false).put("message", "No file was picked."))
            return
        }
        Thread {
            try {
                val n = importZip(uri, slug)
                builderDone(id, JSONObject().put("ok", true).put("count", n))
            } catch (e: Exception) {
                safeProj(slug)?.deleteRecursively()
                builderDone(id, JSONObject().put("ok", false).put("message", "Import failed: ${e.message ?: e.javaClass.simpleName}"))
            }
        }.start()
    }

    /** GET that follows redirects by hand and drops the GitHub token when the redirect leaves the host (artifact and log downloads). */
    private fun httpGet(urlStr: String, token: String): java.net.HttpURLConnection {
        var url = java.net.URL(urlStr)
        var auth = true
        for (hop in 0 until 6) {
            val c = url.openConnection() as java.net.HttpURLConnection
            c.instanceFollowRedirects = false
            c.connectTimeout = 20000
            c.readTimeout = 120000
            c.setRequestProperty("User-Agent", "StonicX-App")
            c.setRequestProperty("Accept", "application/vnd.github+json")
            if (auth && token.isNotEmpty()) c.setRequestProperty("Authorization", "Bearer $token")
            val code = c.responseCode
            if (code in 300..399) {
                val loc = c.getHeaderField("Location") ?: return c
                val next = java.net.URL(url, loc)
                if (next.host != url.host) auth = false
                c.disconnect()
                url = next
                continue
            }
            return c
        }
        throw java.io.IOException("too many redirects")
    }

    // ------------------------------------------------------------------ the JavaScript bridge

    inner class Bridge {
        // ---- Gemini Live voice. Events come back through window.__native.onLive* ----
        /** cfg JSON: {key, models:[...], voice, prompt, tools:[...Gemini function declarations]} */
        @JavascriptInterface
        fun liveStart(cfgJson: String) {
            runOnUiThread {
                try {
                    val o = JSONObject(cfgJson)
                    val key = LiveConst.cleanKey(o.optString("key"))
                    if (key.isEmpty()) { js("onLiveError('KEY_MISSING','',true)"); return@runOnUiThread }
                    val models = ArrayList<String>()
                    o.optJSONArray("models")?.let { for (i in 0 until it.length()) models.add(it.optString(i)) }
                    val cfg = LiveConfig(key, models, o.optString("voice", "Charon").ifBlank { "Charon" },
                        o.optString("prompt"), (o.optJSONArray("tools") ?: JSONArray()).toString())
                    if (LiveService.isRunning()) LiveService.stop(this@MainActivity)
                    if (hasMic()) { LiveService.start(this@MainActivity, cfg); return@runOnUiThread }
                    pendingLiveCfg = cfg
                    val need = ArrayList<String>()
                    need.add(Manifest.permission.RECORD_AUDIO)
                    if (Build.VERSION.SDK_INT >= 33) need.add("android.permission.POST_NOTIFICATIONS")
                    requestPermissions(need.toTypedArray(), REQ_LIVE)
                } catch (e: Exception) {
                    js("onLiveError('CONNECT_FAILED',${q(e.message ?: "")},true)")
                }
            }
        }

        @JavascriptInterface
        fun liveStop() { runOnUiThread { LiveService.stop(this@MainActivity) } }

        // ---- share the screen / the camera with the live conversation
        @JavascriptInterface
        fun shareStart() {
            runOnUiThread {
                try {
                    if (!LiveService.isRunning()) { ShareBus.fire("screen", false); return@runOnUiThread }
                    if (CameraShareService.running) CameraShareService.stop(this@MainActivity)
                    val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as android.media.projection.MediaProjectionManager
                    @Suppress("DEPRECATION")
                    startActivityForResult(mpm.createScreenCaptureIntent(), REQ_PROJECTION)
                } catch (e: Exception) { ShareBus.fire("screen", false) }
            }
        }

        @JavascriptInterface
        fun shareStop() { runOnUiThread { ScreenShareService.stop(this@MainActivity) } }

        @JavascriptInterface
        fun camStart(front: Boolean) {
            runOnUiThread {
                try {
                    if (!LiveService.isRunning()) { ShareBus.fire("cam", false); return@runOnUiThread }
                    if (ScreenShareService.running) ScreenShareService.stop(this@MainActivity)
                    if (CameraShareService.running) CameraShareService.stop(this@MainActivity)
                    pendingCamFront = front
                    if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                        CameraShareService.start(this@MainActivity, front)
                    } else {
                        requestPermissions(arrayOf(Manifest.permission.CAMERA), REQ_CAM_SHARE)
                    }
                } catch (e: Exception) { ShareBus.fire("cam", false) }
            }
        }

        @JavascriptInterface
        fun camStop() { runOnUiThread { CameraShareService.stop(this@MainActivity) } }

        @JavascriptInterface
        fun shareStatus(): String = JSONObject()
            .put("screen", ScreenShareService.running)
            .put("cam", CameraShareService.running)
            .toString()

        @JavascriptInterface
        fun liveInterrupt() { LiveService.interrupt() }

        @JavascriptInterface
        fun liveToolResult(id: String, name: String, resultJson: String) { LiveService.toolResult(id, name, resultJson) }

        @JavascriptInterface
        fun liveSendText(text: String) { LiveService.sendText(text) }

        @JavascriptInterface
        fun liveStatus(): String = JSONObject().put("running", LiveService.isRunning())
            .put("state", LiveService.currentState()).toString()

        @JavascriptInterface
        fun speak(text: String, lang: String, id: String) {
            runOnUiThread { doSpeak(text, lang, id) }
        }

        /** Launcher apps with small icons, for the first-run intro animation. */
        @JavascriptInterface
        fun introApps(): String {
            val pm = packageManager
            val list = pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)
                .distinctBy { it.activityInfo.packageName }
            val out = org.json.JSONArray()
            for (ri in list.take(24)) {
                try {
                    val bmp = android.graphics.Bitmap.createBitmap(96, 96, android.graphics.Bitmap.Config.ARGB_8888)
                    val d = ri.loadIcon(pm)
                    d.setBounds(0, 0, 96, 96)
                    d.draw(android.graphics.Canvas(bmp))
                    val bytes = java.io.ByteArrayOutputStream()
                    bmp.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, bytes)
                    out.put(JSONObject().put("n", ri.loadLabel(pm).toString())
                        .put("i", android.util.Base64.encodeToString(bytes.toByteArray(), android.util.Base64.NO_WRAP)))
                } catch (e: Exception) { }
            }
            return JSONObject().put("total", list.size).put("apps", out).toString()
        }

        /** Hide StonicX like the Roamies hide shortcut; the orb or the app icon brings it back. */
        @JavascriptInterface
        fun hideApp() {
            runOnUiThread { try { moveTaskToBack(true) } catch (e: Exception) { } }
        }

        /** Open the live pen/circle/arrow overlay over whatever app is on screen. */
        @JavascriptInterface
        fun startDraw() {
            runOnUiThread {
                val a = JarvisAccessibilityService.instance
                if (a == null) {
                    Toast.makeText(this@MainActivity, "Turn on StonicX screen access first.", Toast.LENGTH_LONG).show()
                    try {
                        startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
                    } catch (e: Exception) { }
                    return@runOnUiThread
                }
                a.openDrawOverlay()
            }
        }

        /** The JARVIS cursor that glides to whatever StonicX taps, swipes or types into. On by default. */
        @JavascriptInterface
        fun setAiCursor(on: Boolean) {
            getSharedPreferences("jarvis", MODE_PRIVATE).edit().putBoolean("ai_cursor", on).apply()
            if (!on) runOnUiThread { try { JarvisAccessibilityService.instance?.releaseCursor() } catch (e: Exception) { } }
        }

        @JavascriptInterface
        fun getAiCursor(): Boolean = getSharedPreferences("jarvis", MODE_PRIVATE).getBoolean("ai_cursor", true)

        /** True while StonicX itself is the app on screen. */
        @JavascriptInterface
        fun isForeground(): Boolean = inForeground

        /**
         * "Explains anything": show the draw board as a bottom sheet over whatever app is open.
         * [json] is {"mode":"draw","payload":{...}}. Returns false when screen access is off or the window could not open.
         */
        @JavascriptInterface
        fun showBoardOverApps(json: String): Boolean {
            val a = JarvisAccessibilityService.await(this@MainActivity) ?: return false
            if (android.os.Looper.myLooper() == android.os.Looper.getMainLooper()) {
                return try { a.showExplain(json) } catch (e: Exception) { false }
            }
            val result = java.util.concurrent.atomic.AtomicBoolean(false)
            val latch = java.util.concurrent.CountDownLatch(1)
            runOnUiThread {
                try { result.set(a.showExplain(json)) } catch (e: Exception) { } finally { latch.countDown() }
            }
            try { latch.await(1500, java.util.concurrent.TimeUnit.MILLISECONDS) } catch (e: Exception) { }
            return result.get()
        }

        @JavascriptInterface
        fun hideBoardOverApps() {
            runOnUiThread { try { JarvisAccessibilityService.instance?.hideExplain() } catch (e: Exception) { } }
        }

        /** JARVIS ink layer: one command, e.g. {"op":"explain","question":"…","title":"…","lines":["…"]}. False when screen access is off. */
        @JavascriptInterface
        fun inkRun(json: String): Boolean {
            val a = JarvisAccessibilityService.await(this@MainActivity) ?: return false
            if (android.os.Looper.myLooper() == android.os.Looper.getMainLooper()) {
                return try { a.runInk(json) } catch (e: Exception) { false }
            }
            val result = java.util.concurrent.atomic.AtomicBoolean(false)
            val latch = java.util.concurrent.CountDownLatch(1)
            runOnUiThread {
                try { result.set(a.runInk(json)) } catch (e: Exception) { } finally { latch.countDown() }
            }
            try { latch.await(1500, java.util.concurrent.TimeUnit.MILLISECONDS) } catch (e: Exception) { }
            return result.get()
        }

        /** Why the last ink command left something out (e.g. text to mark was not on screen); empty when all went fine. */
        @JavascriptInterface
        fun inkNote(): String = JarvisAccessibilityService.instance?.inkNote ?: ""

        @JavascriptInterface
        fun inkHide() {
            runOnUiThread { try { JarvisAccessibilityService.instance?.hideInk() } catch (e: Exception) { } }
        }

        /** Show the explained answer as a bubble over the app the user came from. */
        @JavascriptInterface
        fun showAnswerBubble(text: String) {
            runOnUiThread { JarvisAccessibilityService.instance?.showAnswerBubble(text) }
        }

        /** Base64 JPEG for a screenshot file the accessibility service saved in our cache. */
        @JavascriptInterface
        fun readImageBase64(path: String): String {
            return try {
                val f = File(path)
                val base = cacheDir.canonicalFile
                val can = f.canonicalFile
                if (!can.path.startsWith(base.path + File.separator)) return ""
                if (!can.exists() || can.length() <= 0L || can.length() > 8L * 1024L * 1024L) return ""
                Base64.encodeToString(can.readBytes(), Base64.NO_WRAP)
            } catch (e: Exception) {
                ""
            }
        }

        /** Android's own text-to-speech settings (engine, language, voice). */
        @JavascriptInterface
        fun openTtsSettings() {
            runOnUiThread {
                try {
                    startActivity(Intent("com.android.settings.TTS_SETTINGS"))
                } catch (e: Exception) {
                    try { startActivity(Intent(Settings.ACTION_SETTINGS)) } catch (e2: Exception) { }
                }
            }
        }

        /** Android's "install voice data" screen for offline voices. */
        @JavascriptInterface
        fun installTtsData() {
            runOnUiThread {
                try {
                    startActivity(Intent(TextToSpeech.Engine.ACTION_INSTALL_TTS_DATA))
                } catch (e: Exception) {
                    try { startActivity(Intent("com.android.settings.TTS_SETTINGS")) } catch (e2: Exception) { }
                }
            }
        }

        /** true = lower other audio while Jarvis speaks; false = give it back */
        @JavascriptInterface
        fun duck(on: Boolean) {
            runOnUiThread { duckAudio(on) }
        }

        @JavascriptInterface
        fun stopSpeaking() {
            runOnUiThread {
                ttsBacklog.clear()
                tts?.stop()
            }
        }

        @JavascriptInterface
        fun startListening(lang: String) {
            runOnUiThread { beginListening(lang) }
        }

        @JavascriptInterface
        fun stopListening() {
            runOnUiThread { recognizer?.stopListening() }
        }

        @JavascriptInterface
        fun vaultRead(path: String): String? {
            val f = safe(path) ?: return null
            return try {
                if (f.isFile) f.readText(Charsets.UTF_8) else null
            } catch (e: Exception) {
                null
            }
        }

        @JavascriptInterface
        fun vaultWrite(path: String, content: String): Boolean {
            val f = safe(path) ?: return false
            if (f.path == vaultRoot.canonicalFile.path) return false
            return try {
                f.parentFile?.mkdirs()
                f.writeText(content, Charsets.UTF_8)
                true
            } catch (e: Exception) {
                false
            }
        }

        @JavascriptInterface
        fun vaultDelete(path: String): Boolean {
            val f = safe(path) ?: return false
            if (f.path == vaultRoot.canonicalFile.path) return false
            return try {
                if (f.isFile) f.delete() else false
            } catch (e: Exception) {
                false
            }
        }

        @JavascriptInterface
        fun vaultList(dir: String): String {
            val arr = JSONArray()
            try {
                val root = vaultRoot.canonicalFile
                root.walkTopDown().filter { it.isFile }.forEach {
                    arr.put(it.relativeTo(root).path.replace(File.separatorChar, '/'))
                }
            } catch (e: Exception) {
                // return what we have
            }
            return arr.toString()
        }

        // ---- builder: project files (separate folder from the notes vault)
        @JavascriptInterface
        fun projRead(path: String): String? {
            val f = safeProj(path) ?: return null
            return try {
                if (f.isFile) f.readText(Charsets.UTF_8) else null
            } catch (e: Exception) {
                null
            }
        }

        @JavascriptInterface
        fun projWrite(path: String, content: String): Boolean {
            val f = safeProj(path) ?: return false
            return try {
                f.parentFile?.mkdirs()
                f.writeText(content, Charsets.UTF_8)
                true
            } catch (e: Exception) {
                false
            }
        }

        @JavascriptInterface
        fun projReadB64(path: String): String? {
            val f = safeProj(path) ?: return null
            return try {
                if (f.isFile) android.util.Base64.encodeToString(f.readBytes(), android.util.Base64.NO_WRAP) else null
            } catch (e: Exception) {
                null
            }
        }

        @JavascriptInterface
        fun projList(dir: String): String {
            val arr = JSONArray()
            try {
                val root = projRoot.canonicalFile
                val start = if (dir.isEmpty()) root else (safeProj(dir) ?: return arr.toString())
                if (start.isDirectory) {
                    start.walkTopDown().filter { it.isFile }.forEach {
                        arr.put(it.relativeTo(root).path.replace(File.separatorChar, '/'))
                    }
                }
            } catch (e: Exception) {
                // return what we have
            }
            return arr.toString()
        }

        @JavascriptInterface
        fun projDelete(path: String): Boolean {
            val f = safeProj(path) ?: return false
            return try {
                if (f.isDirectory) f.deleteRecursively() else f.delete()
            } catch (e: Exception) {
                false
            }
        }

        @JavascriptInterface
        fun openPreview(slug: String, file: String) {
            runOnUiThread { showPreview(slug, file) }
        }

        @JavascriptInterface
        fun openExternal(url: String) {
            val u = try { Uri.parse(url) } catch (e: Exception) { return }
            if (u.scheme != "https" && u.scheme != "http") return
            runOnUiThread {
                try { startActivity(Intent(Intent.ACTION_VIEW, u)) }
                catch (e: Exception) { Toast.makeText(this@MainActivity, "No browser available", Toast.LENGTH_SHORT).show() }
            }
        }

        @JavascriptInterface
        fun printPdf(slug: String, file: String, title: String) {
            runOnUiThread { printPage(slug, file, title) }
        }

        @JavascriptInterface
        fun pickAttach(id: String, kind: String) {
            runOnUiThread { startAttach(id, kind) }
        }

        @JavascriptInterface
        fun shotProject(id: String, slug: String, file: String) {
            runOnUiThread { shotPage(id, slug, file) }
        }

        @JavascriptInterface
        fun shareProject(slug: String): Boolean {
            val zip = (try { zipProject(slug) } catch (e: Exception) { null }) ?: return false
            runOnUiThread {
                try {
                    val uri = androidx.core.content.FileProvider.getUriForFile(this@MainActivity, "$packageName.files", zip)
                    val i = Intent(Intent.ACTION_SEND)
                    i.type = "application/zip"
                    i.putExtra(Intent.EXTRA_STREAM, uri)
                    i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    startActivity(Intent.createChooser(i, zip.name))
                } catch (e: Exception) {
                    Toast.makeText(this@MainActivity, "Share failed: ${e.message}", Toast.LENGTH_LONG).show()
                }
            }
            return true
        }

        @JavascriptInterface
        fun pickZip(id: String, slug: String) {
            runOnUiThread {
                pickId = id
                pickSlug = slug
                val i = Intent(Intent.ACTION_OPEN_DOCUMENT)
                i.addCategory(Intent.CATEGORY_OPENABLE)
                i.type = "*/*"
                i.putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("application/zip", "application/x-zip-compressed", "application/octet-stream"))
                startActivityForResult(i, REQ_ZIP)
            }
        }

        // ---- SAF: user-authorized phone folders ----
        @JavascriptInterface
        fun pickSafFolder(id: String) {
            runOnUiThread {
                safPickId = id
                try {
                    val i = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
                    i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION or
                        Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or Intent.FLAG_GRANT_PREFIX_URI_PERMISSION)
                    startActivityForResult(i, REQ_SAF)
                } catch (e: Exception) {
                    safPickId = null
                    builderDone(id, JSONObject().put("ok", false).put("message", e.message ?: "No folder picker available."))
                }
            }
        }

        @JavascriptInterface
        fun safRoots(): String = safRootsJson().toString()

        @JavascriptInterface
        fun safList(uri: String, path: String): String = safListJson(uri, path).toString()

        @JavascriptInterface
        fun safRead(uri: String, path: String): String = safReadJson(uri, path).toString()

        @JavascriptInterface
        fun safWrite(uri: String, path: String, content: String): String = safWriteJson(uri, path, content).toString()

        @JavascriptInterface
        fun safMkdir(uri: String, path: String): String = safMkdirJson(uri, path).toString()

        @JavascriptInterface
        fun safCopy(uri: String, from: String, to: String, move: Boolean): String = safCopyJson(uri, from, to, move).toString()

        @JavascriptInterface
        fun safDelete(uri: String, path: String): String = safDeleteJson(uri, path).toString()

        @JavascriptInterface
        fun safRename(uri: String, path: String, newName: String): String = safRenameJson(uri, path, newName).toString()

        @JavascriptInterface
        fun safForget(uri: String): String {
            safForgetRoot(uri)
            return JSONObject().put("ok", true).toString()
        }

        /** mode "text": answer {ok, text} (tail of a log). mode "file": download an artifact zip and keep its first .apk at projects/<destRel>. */
        @JavascriptInterface
        fun ghFetch(id: String, token: String, url: String, mode: String, destRel: String) {
            Thread {
                try {
                    val c = httpGet(url, token)
                    val code = c.responseCode
                    if (code !in 200..299) {
                        val err = try { c.errorStream?.bufferedReader()?.readText()?.take(200) } catch (e: Exception) { null }
                        builderDone(id, JSONObject().put("ok", false).put("message", "HTTP $code ${err ?: ""}"))
                        return@Thread
                    }
                    if (mode == "text") {
                        val txt = c.inputStream.bufferedReader().readText()
                        builderDone(id, JSONObject().put("ok", true).put("text", txt.takeLast(60000)))
                        return@Thread
                    }
                    val dest = safeProj(destRel)
                    if (dest == null) {
                        builderDone(id, JSONObject().put("ok", false).put("message", "bad destination"))
                        return@Thread
                    }
                    val tmp = File(cacheDir, "artifact.zip")
                    c.inputStream.use { i -> tmp.outputStream().use { o -> i.copyTo(o) } }
                    var found = false
                    java.util.zip.ZipInputStream(tmp.inputStream().buffered()).use { z ->
                        var e = z.nextEntry
                        while (e != null) {
                            if (!e.isDirectory && e.name.endsWith(".apk", true) && !e.name.contains("androidTest")) {
                                dest.parentFile?.mkdirs()
                                dest.outputStream().use { o -> z.copyTo(o) }
                                found = true
                                break
                            }
                            e = z.nextEntry
                        }
                    }
                    tmp.delete()
                    if (found) builderDone(id, JSONObject().put("ok", true).put("size", dest.length()))
                    else builderDone(id, JSONObject().put("ok", false).put("message", "no APK inside the build download"))
                } catch (e: Exception) {
                    builderDone(id, JSONObject().put("ok", false).put("message", e.message ?: e.javaClass.simpleName))
                }
            }.start()
        }

        /** Returns OK, NEEDS_PERMISSION (the 'install unknown apps' screen is opened) or an error text. */
        @JavascriptInterface
        fun installApk(rel: String): String {
            val f = safeProj(rel) ?: return "bad path"
            if (!f.isFile) return "the APK file is missing"
            if (Build.VERSION.SDK_INT >= 26 && !packageManager.canRequestPackageInstalls()) {
                runOnUiThread {
                    try {
                        startActivity(Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName")))
                    } catch (e: Exception) {
                        // nothing else to do
                    }
                }
                return "NEEDS_PERMISSION"
            }
            return try {
                val uri = androidx.core.content.FileProvider.getUriForFile(this@MainActivity, "$packageName.files", f)
                runOnUiThread {
                    try {
                        val i = Intent(Intent.ACTION_VIEW)
                        i.setDataAndType(uri, "application/vnd.android.package-archive")
                        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
                        startActivity(i)
                    } catch (e: Exception) {
                        Toast.makeText(this@MainActivity, "Install failed: ${e.message}", Toast.LENGTH_LONG).show()
                    }
                }
                "OK"
            } catch (e: Exception) {
                e.message ?: "failed"
            }
        }

        // ---- Termux: the coding engine runs in Termux and is driven over its RUN_COMMAND service
        @JavascriptInterface
        fun termuxStatus(): String {
            val installed = try { packageManager.getPackageInfo("com.termux", 0); true } catch (e: Exception) { false }
            val ver = try { packageManager.getPackageInfo("com.termux", 0).versionName } catch (e: Exception) { "" }
            val allowed = checkSelfPermission("com.termux.permission.RUN_COMMAND") == PackageManager.PERMISSION_GRANTED
            return JSONObject().put("installed", installed).put("version", ver ?: "")
                .put("permission", allowed).put("sdk", Build.VERSION.SDK_INT).toString()
        }

        @JavascriptInterface
        fun termuxRequestPermission() {
            runOnUiThread {
                if (Build.VERSION.SDK_INT < 23 || checkSelfPermission("com.termux.permission.RUN_COMMAND") == PackageManager.PERMISSION_GRANTED) {
                    js("onTermuxPermission(true)")
                } else {
                    try { requestPermissions(arrayOf("com.termux.permission.RUN_COMMAND"), REQ_TERMUX) }
                    catch (e: Exception) { js("onTermuxPermission(false)") }
                }
            }
        }

        @JavascriptInterface
        fun termuxOpen() {
            runOnUiThread {
                try {
                    startActivity(packageManager.getLaunchIntentForPackage("com.termux")
                        ?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                } catch (e: Exception) { }
            }
        }

        @JavascriptInterface
        fun termuxDeployServer(base64: String, callbackId: String) {
            if (checkSelfPermission("com.termux.permission.RUN_COMMAND") != PackageManager.PERMISSION_GRANTED) {
                js("onTermuxResult(${q(callbackId)},${q(JSONObject().put("err", true).put("errmsg", "TERMUX_PERMISSION").toString())})")
                return
            }
            val bash = "/data/data/com.termux/files/usr/bin/bash"
            val cmd = "mkdir -p \"\$HOME/.stonicx-code\" \"\$HOME/stonicx-code\" && " +
                "base64 -d > \"\$HOME/.stonicx-code/code_server.py\" && " +
                "chmod 700 \"\$HOME/.stonicx-code/code_server.py\" && " +
                "(pkill -f '^python3 .*code_server[.]py$' || true) && " +
                "nohup python3 \"\$HOME/.stonicx-code/code_server.py\" > \"\$HOME/.stonicx-code/server.log\" 2>&1 & echo STONICX_SERVER_STARTED"
            termuxRunInternal(bash, arrayOf("-lc", cmd), "/data/data/com.termux/files/home", base64, false, "StonicX Code server", callbackId)
        }

        /** Generic command for the Code tab. json: {path,args,cwd,stdin,background,label,callback} */
        @JavascriptInterface
        fun termuxRun(json: String) {
            try {
                val o = JSONObject(json)
                val path = o.optString("path", "/data/data/com.termux/files/usr/bin/bash")
                val arr = o.optJSONArray("args") ?: JSONArray()
                val args = Array(arr.length()) { arr.optString(it) }
                termuxRunInternal(path, args, o.optString("cwd", ""), o.optString("stdin", ""),
                    o.optBoolean("background", false), o.optString("label", "Termux"),
                    o.optString("callback", ""))
            } catch (e: Exception) {
                js("onTermuxResult('',${q(JSONObject().put("err", true).put("errmsg", e.message ?: "bad request").toString())})")
            }
        }

        // ---- files, permission and screen orientation (new)
        @JavascriptInterface
        fun fsOp(json: String): String {
            return try {
                fsBridge.op(json)
            } catch (e: Throwable) {
                JSONObject().put("ok", false).put("error", e.message ?: "file error").toString()
            }
        }

        @JavascriptInterface
        fun allFilesStatus(): String =
            JSONObject().put("granted", allFilesGranted()).put("sdk", Build.VERSION.SDK_INT)
                .put("home", fsHome.absolutePath).toString()

        @JavascriptInterface
        fun allFilesRequest() {
            runOnUiThread { openAllFilesSettings() }
        }

        /** "portrait" = phone layout, anything else = the wide TV-style layout (sensor landscape). */
        @JavascriptInterface
        fun setOrientation(mode: String) {
            runOnUiThread {
                requestedOrientation = if (mode == "portrait")
                    android.content.pm.ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
                else android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            }
        }

        /** Native shell fallback: works without Termux, inside the app sandbox.
         *  json: {cmd, cwd, callback}. Output returns through onNativeShellResult. */
        @JavascriptInterface
        fun nativeShell(json: String) {
            try {
                val o = JSONObject(json)
                val cmd = o.optString("cmd", "")
                val cb = o.optString("callback", "")
                val cwdIn = o.optString("cwd", "")
                val start = if (cwdIn.isBlank()) (if (allFilesGranted()) fsHome else filesDir) else File(cwdIn)
                val dir = if (start.isDirectory) start else filesDir
                val tmoMs = o.optLong("timeout", 120L).coerceIn(5L, 900L) * 1000L
                if (cmd.isBlank()) {
                    js("onNativeShellResult(${q(cb)},${q(JSONObject().put("stdout", "").put("code", -1).put("cwd", dir.absolutePath).toString())})")
                    return
                }
                Thread {
                    val out = StringBuilder()
                    var code = -1
                    try {
                        val pb = ProcessBuilder("/system/bin/sh", "-lc", cmd)
                        pb.directory(dir)
                        pb.environment()["HOME"] = fsHome.absolutePath
                        pb.environment()["TMPDIR"] = cacheDir.absolutePath
                        pb.redirectErrorStream(true)
                        val p = pb.start()
                        p.outputStream.close()
                        val killer = Thread {
                            try { Thread.sleep(tmoMs); p.destroyForcibly() } catch (e: Exception) { }
                        }
                        killer.isDaemon = true
                        killer.start()
                        val r = p.inputStream.bufferedReader()
                        val buf = CharArray(4096)
                        while (true) {
                            val n = r.read(buf)
                            if (n < 0) break
                            out.append(buf, 0, n)
                            if (out.length > 180_000) break
                        }
                        code = p.waitFor()
                        killer.interrupt()
                    } catch (e: Exception) {
                        out.append("\n").append(e.message ?: e.javaClass.simpleName)
                    }
                    val res = JSONObject().put("stdout", out.toString())
                        .put("code", code).put("cwd", dir.absolutePath)
                    js("onNativeShellResult(${q(cb)},${q(res.toString())})")
                }.start()
            } catch (e: Exception) {
                js("onNativeShellResult('',${q(JSONObject().put("stdout", e.message ?: "bad request").put("code", -1).toString())})")
            }
        }

        // ---- screen control (accessibility service) and the web
        @JavascriptInterface
        fun overlayStatus(): String = this@MainActivity.overlayStatus().toString()

        @JavascriptInterface
        fun overlayOpenSettings() {
            runOnUiThread { openOverlaySettings() }
        }

        @JavascriptInterface
        fun overlayStart(): String {
            runOnUiThread {
                if (!Settings.canDrawOverlays(this@MainActivity)) openOverlaySettings()
                else OverlayOrbService.start(this@MainActivity)
            }
            return this@MainActivity.overlayStatus().toString()
        }

        /** Whether the orb comes up by itself when the user leaves the app (default on). */
        @JavascriptInterface
        fun setAutoOrb(on: Boolean) {
            getSharedPreferences("jarvis", MODE_PRIVATE).edit().putBoolean("auto_orb", on).apply()
        }

        @JavascriptInterface
        fun getAutoOrb(): Boolean = getSharedPreferences("jarvis", MODE_PRIVATE).getBoolean("auto_orb", true)

        @JavascriptInterface
        fun overlayStop() {
            OverlayOrbService.stop(this@MainActivity)
        }

        @JavascriptInterface
        fun screenStatus(): String = JSONObject()
            .put("enabled", JarvisAccessibilityService.await(this@MainActivity) != null)
            .put("listed", JarvisAccessibilityService.listedEnabled(this@MainActivity))
            .put("sdk", Build.VERSION.SDK_INT)
            .toString()

        // ---- hands touch (floating camera + cursor over any app)
        @JavascriptInterface
        fun handsControlStatus(): String = JSONObject()
            .put("accessibility", JarvisAccessibilityService.await(this@MainActivity) != null)
            .put("running", HandsControlService.running)
            .put("camera", has(Manifest.permission.CAMERA))
            .toString()

        @JavascriptInterface
        fun handsControlStart() {
            runOnUiThread { try { HandsControlService.start(this@MainActivity) } catch (e: Exception) {} }
        }

        @JavascriptInterface
        fun handsControlStop() {
            runOnUiThread { try { HandsControlService.stop(this@MainActivity) } catch (e: Exception) {} }
        }

        @JavascriptInterface
        fun screenAction(id: String, name: String, argsJson: String) {
            runOnUiThread {
                val svc = JarvisAccessibilityService.instance
                if (svc == null) {
                    screenDone(id, JSONObject().put("ok", false).put("message",
                        "Screen control is off. The user must switch on StonicX under Settings > Accessibility."))
                } else {
                    val args = try { JSONObject(argsJson) } catch (e: Exception) { JSONObject() }
                    svc.run(name, args) { r -> screenDone(id, r) }
                }
            }
        }

        @JavascriptInterface
        fun openAccessibilitySettings() {
            runOnUiThread {
                try {
                    startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                } catch (e: Exception) {
                    // nothing else to do
                }
            }
        }

        /** Generic web request done natively (no CORS limits). Answers {ok, status, url, type, text}. */
        @JavascriptInterface
        fun httpFetch(id: String, url: String, method: String, headersJson: String, body: String, maxBytes: Int) {
            Thread {
                try {
                    var u = java.net.URL(url)
                    var m = if (method.isBlank()) "GET" else method.uppercase()
                    var data: ByteArray? = if (body.isNotEmpty()) body.toByteArray(Charsets.UTF_8) else null
                    val hdr = try { JSONObject(headersJson) } catch (e: Exception) { JSONObject() }
                    var conn: java.net.HttpURLConnection? = null
                    for (hop in 0 until 6) {
                        val cc = u.openConnection() as java.net.HttpURLConnection
                        cc.instanceFollowRedirects = false
                        cc.connectTimeout = 15000
                        cc.readTimeout = 30000
                        cc.requestMethod = m
                        cc.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36")
                        cc.setRequestProperty("Accept-Language", "en-US,en;q=0.9,hi;q=0.8")
                        val keys = hdr.keys()
                        while (keys.hasNext()) {
                            val k = keys.next()
                            cc.setRequestProperty(k, hdr.optString(k))
                        }
                        val d = data
                        if (d != null && (m == "POST" || m == "PUT" || m == "PATCH")) {
                            cc.doOutput = true
                            cc.outputStream.use { it.write(d) }
                        }
                        val code = cc.responseCode
                        if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                            val loc = cc.getHeaderField("Location")
                            if (loc != null) {
                                u = java.net.URL(u, loc)
                                cc.disconnect()
                                if (code != 307 && code != 308) {
                                    m = "GET"
                                    data = null
                                }
                                continue
                            }
                        }
                        conn = cc
                        break
                    }
                    val c = conn ?: throw java.io.IOException("too many redirects")
                    val code = c.responseCode
                    val stream = if (code in 200..399) c.inputStream else (c.errorStream ?: c.inputStream)
                    val limit = if (maxBytes > 0) maxBytes else 1500000
                    val buf = java.io.ByteArrayOutputStream()
                    stream.use { st ->
                        val tmp = ByteArray(8192)
                        var total = 0
                        while (total < limit) {
                            val n = st.read(tmp, 0, minOf(tmp.size, limit - total))
                            if (n < 0) break
                            buf.write(tmp, 0, n)
                            total += n
                        }
                    }
                    val type = c.contentType ?: ""
                    val cs = Regex("charset=([A-Za-z0-9_-]+)", RegexOption.IGNORE_CASE).find(type)?.groupValues?.get(1) ?: "UTF-8"
                    val text = try { String(buf.toByteArray(), charset(cs)) } catch (e: Exception) { String(buf.toByteArray(), Charsets.UTF_8) }
                    builderDone(id, JSONObject().put("ok", code in 200..299).put("status", code)
                        .put("url", u.toString()).put("type", type).put("text", text))
                } catch (e: Exception) {
                    builderDone(id, JSONObject().put("ok", false).put("status", 0)
                        .put("message", e.message ?: e.javaClass.simpleName))
                }
            }.start()
        }

        // ---- phone actions: answers come back through window.__native.onPhoneResult
        @JavascriptInterface
        fun phoneAction(id: String, name: String, argsJson: String) {
            runOnUiThread { handlePhone(id, name, argsJson) }
        }

        @JavascriptInterface
        fun phoneCommit(id: String) {
            runOnUiThread { pendingLaunch.remove(id)?.invoke() }
        }

        @JavascriptInterface
        fun phoneCancel() {
            runOnUiThread { pendingLaunch.clear() }
        }

        @JavascriptInterface
        fun phoneStatus(): String = JSONObject()
            .put("call", has(Manifest.permission.CALL_PHONE))
            .put("sms", has(Manifest.permission.SEND_SMS))
            .put("smsRead", has(Manifest.permission.READ_SMS))
            .put("contacts", has(Manifest.permission.READ_CONTACTS))
            .put("mic", has(Manifest.permission.RECORD_AUDIO))
            .put("camera", has(Manifest.permission.CAMERA))
            .put("calendar", has(Manifest.permission.READ_CALENDAR))
            .put("location", has(Manifest.permission.ACCESS_FINE_LOCATION) || has(Manifest.permission.ACCESS_COARSE_LOCATION))
            .put("calllog", has(Manifest.permission.READ_CALL_LOG))
            .put("answer", has(Manifest.permission.ANSWER_PHONE_CALLS))
            .put("notifications", JarvisNotificationListener.isEnabled(this@MainActivity))
            .put("settings", Settings.System.canWrite(this@MainActivity))
            .toString()

        @JavascriptInterface
        fun phoneRequestPermissions(id: String) {
            runOnUiThread {
                ensure(allPermissions()) { done(id, true, "ok") }
            }
        }

        @JavascriptInterface
        fun requestAllPermissions(): String {
            val missing = missingPermissions()
            if (missing.isEmpty()) return "OK: all granted"
            runOnUiThread { try { requestPermissions(missing, REQ_ALL) } catch (e: Exception) { } }
            return "Asked for ${missing.size} permissions"
        }

        @JavascriptInterface
        fun permStatus(): String = phoneStatus()

        // ---- notifications (needs the notification-access switch)
        @JavascriptInterface
        fun notifications(limit: Int): String = JarvisNotificationListener.recentJson(limit)

        @JavascriptInterface
        fun notificationsEnabled(): Boolean = JarvisNotificationListener.isEnabled(this@MainActivity)

        @JavascriptInterface
        fun clearNotifications(): Boolean {
            JarvisNotificationListener.clear()
            return true
        }

        @JavascriptInterface
        fun openNotificationSettings() {
            runOnUiThread {
                try {
                    startActivity(Intent("android.settings.ACTION_NOTIFICATION_LISTENER_SETTINGS")
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                } catch (e: Exception) {
                    try {
                        startActivity(Intent(Settings.ACTION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    } catch (e2: Exception) { }
                }
            }
        }

        // ---- small native extras the page uses directly
        @JavascriptInterface
        fun shareText(text: String): Boolean {
            return try {
                val i = Intent(Intent.ACTION_SEND)
                i.type = "text/plain"
                i.putExtra(Intent.EXTRA_TEXT, text)
                runOnUiThread { startActivity(Intent.createChooser(i, "Share from StonicX")) }
                true
            } catch (e: Exception) { false }
        }

        @JavascriptInterface
        fun vibrate(ms: Int) {
            try {
                val v = getSystemService(Context.VIBRATOR_SERVICE) as android.os.Vibrator
                if (Build.VERSION.SDK_INT >= 26) {
                    v.vibrate(android.os.VibrationEffect.createOneShot(
                        ms.coerceIn(10, 2000).toLong(), android.os.VibrationEffect.DEFAULT_AMPLITUDE))
                } else @Suppress("DEPRECATION") v.vibrate(ms.coerceIn(10, 2000).toLong())
            } catch (e: Exception) { }
        }

        @JavascriptInterface
        fun deviceInfo(): String {
            val am = getSystemService(Context.ACTIVITY_SERVICE) as android.app.ActivityManager
            val mi = android.app.ActivityManager.MemoryInfo()
            am.getMemoryInfo(mi)
            val dm = android.util.DisplayMetrics()
            @Suppress("DEPRECATION")
            windowManager.defaultDisplay.getMetrics(dm)
            return JSONObject()
                .put("model", Build.MANUFACTURER + " " + Build.MODEL)
                .put("android", Build.VERSION.RELEASE)
                .put("sdk", Build.VERSION.SDK_INT)
                .put("screen", dm.widthPixels.toString() + "x" + dm.heightPixels)
                .put("ramTotalMB", (mi.totalMem / 1048576L).toString())
                .put("ramFreeMB", (mi.availMem / 1048576L).toString())
                .toString()
        }
    }

    // ------------------------------------------------------------------ lifecycle

    // The floating orb comes up by itself when the user leaves the app (if "draw over other apps" is allowed) and goes away again
    // when they come back, but only if it was started by this rule; an orb the user switched on by hand stays.
    private var autoOrbStarted = false

    override fun onResume() {
        super.onResume()
        inForeground = true
        if (autoOrbStarted) { autoOrbStarted = false; OverlayOrbService.stop(this) }
    }

    override fun onPause() {
        inForeground = false
        super.onPause()
        try {
            val on = getSharedPreferences("jarvis", MODE_PRIVATE).getBoolean("auto_orb", true)
            if (on && !isFinishing && !OverlayOrbService.running && Settings.canDrawOverlays(this)) {
                OverlayOrbService.start(this)
                autoOrbStarted = true
            }
        } catch (e: Exception) { }
    }

    override fun onDestroy() {
        JarvisAccessibilityService.boardEventSink = null
        ShareBus.listener = null
        TermuxResultReceiver.onResult = null
        if (LiveService.sink === liveSink) LiveService.sink = null
        try {
            torchCb?.let { (getSystemService(Context.CAMERA_SERVICE) as CameraManager).unregisterTorchCallback(it) }
        } catch (e: Exception) {
        }
        recognizer?.destroy()
        tts?.stop()
        tts?.shutdown()
        duckAudio(false)
        printWeb?.destroy()
        web.destroy()
        super.onDestroy()
    }

    companion object {
        private const val REQ_MIC = 7
        private const val REQ_ZIP = 8
        private const val REQ_LIVE = 9
        private const val REQ_ATTACH = 10
        private const val REQ_CAMERA = 11
        private const val REQ_ALL = 12
        private const val REQ_TERMUX = 13
        private const val REQ_SAF = 14
        private const val REQ_FILE = 15
        private const val REQ_PROJECTION = 16
        private const val REQ_CAM_SHARE = 17
    }
}
