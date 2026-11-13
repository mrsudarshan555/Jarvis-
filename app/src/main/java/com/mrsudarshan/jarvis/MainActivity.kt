package com.mrsudarshan.jarvis

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.media.AudioManager
import android.net.Uri
import android.provider.Settings
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.AlarmClock
import android.provider.ContactsContract
import android.provider.ContactsContract.CommonDataKinds.Phone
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

    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private val ttsBacklog = ArrayList<Triple<String, String, String>>()

    private var recognizer: SpeechRecognizer? = null
    private var pendingListenLang: String? = null

    // Gemini Live voice (service owns the session; this sink forwards its events to the page)
    private var pendingLiveCfg: LiveConfig? = null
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

        val s = web.settings
        s.javaScriptEnabled = true
        s.domStorageEnabled = true
        s.mediaPlaybackRequiresUserGesture = false
        s.allowFileAccess = false
        s.allowContentAccess = false

        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest?
            ): WebResourceResponse? {
                val u = request?.url ?: return null
                return loader.shouldInterceptRequest(u)
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest?) {
                val r = request ?: return
                runOnUiThread {
                    if (hasMic()) r.grant(r.resources) else r.deny()
                }
            }
        }
        WebView.setWebContentsDebuggingEnabled(true)
        web.addJavascriptInterface(Bridge(), "AndroidBridge")
        LiveService.sink = liveSink

        initTts()
        initTorchWatcher()
        if (!hasMic() && Build.VERSION.SDK_INT >= 23) {
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQ_MIC)
        }

        web.loadUrl("https://appassets.androidplatform.net/assets/www/index.html")
        hideSystemUi()
    }

    // ------------------------------------------------------------------ helpers

    private fun hasMic(): Boolean =
        Build.VERSION.SDK_INT < 23 ||
            checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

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

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        permCallbacks.remove(requestCode)?.let { it(); return }
        if (requestCode == REQ_LIVE) {
            val cfg = pendingLiveCfg
            pendingLiveCfg = null
            if (cfg == null) return
            // notifications may be denied: the session still runs, only the notification is hidden
            if (hasMic()) LiveService.start(this, cfg) else js("onLiveError('MIC_PERMISSION','',true)")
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

    @Suppress("DEPRECATION")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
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
            c.setRequestProperty("User-Agent", "Jarvis-App")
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
        fun printPdf(slug: String, file: String, title: String) {
            runOnUiThread { printPage(slug, file, title) }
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

        // ---- screen control (accessibility service) and the web
        @JavascriptInterface
        fun screenStatus(): String = JSONObject()
            .put("enabled", JarvisAccessibilityService.instance != null)
            .put("sdk", Build.VERSION.SDK_INT)
            .toString()

        @JavascriptInterface
        fun screenAction(id: String, name: String, argsJson: String) {
            runOnUiThread {
                val svc = JarvisAccessibilityService.instance
                if (svc == null) {
                    screenDone(id, JSONObject().put("ok", false).put("message",
                        "Screen control is off. The user must switch on Jarvis under Settings > Accessibility."))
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
            .put("contacts", has(Manifest.permission.READ_CONTACTS))
            .put("mic", has(Manifest.permission.RECORD_AUDIO))
            .put("location", has(Manifest.permission.ACCESS_FINE_LOCATION) || has(Manifest.permission.ACCESS_COARSE_LOCATION))
            .put("calllog", has(Manifest.permission.READ_CALL_LOG))
            .put("answer", has(Manifest.permission.ANSWER_PHONE_CALLS))
            .put("settings", Settings.System.canWrite(this@MainActivity))
            .toString()

        @JavascriptInterface
        fun phoneRequestPermissions(id: String) {
            runOnUiThread {
                ensure(
                    arrayOf(
                        Manifest.permission.CALL_PHONE,
                        Manifest.permission.SEND_SMS,
                        Manifest.permission.READ_CONTACTS,
                        Manifest.permission.ACCESS_FINE_LOCATION,
                        Manifest.permission.ACCESS_COARSE_LOCATION,
                        Manifest.permission.READ_CALL_LOG,
                        Manifest.permission.ANSWER_PHONE_CALLS
                    )
                ) { done(id, true, "ok") }
            }
        }
    }

    // ------------------------------------------------------------------ lifecycle

    override fun onDestroy() {
        if (LiveService.sink === liveSink) LiveService.sink = null
        try {
            torchCb?.let { (getSystemService(Context.CAMERA_SERVICE) as CameraManager).unregisterTorchCallback(it) }
        } catch (e: Exception) {
        }
        recognizer?.destroy()
        tts?.stop()
        tts?.shutdown()
        printWeb?.destroy()
        web.destroy()
        super.onDestroy()
    }

    companion object {
        private const val REQ_MIC = 7
        private const val REQ_ZIP = 8
        private const val REQ_LIVE = 9
    }
}
