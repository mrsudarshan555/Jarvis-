package com.mrsudarshan.jarvis

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.Build
import android.os.Bundle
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
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.Locale

/**
 * Thin native shell. The whole app (original ai-visualizer faces, brain, memory logic) is
 * JavaScript in assets/www. This class only provides what a WebView cannot:
 * text-to-speech, speech recognition, the microphone permission and the notes folder.
 */
class MainActivity : Activity() {

    private lateinit var web: WebView
    private lateinit var vaultRoot: File

    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private val ttsBacklog = ArrayList<Triple<String, String, String>>()

    private var recognizer: SpeechRecognizer? = null
    private var pendingListenLang: String? = null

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

        initTts()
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
        }
        r.startListening(i)
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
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

    // ------------------------------------------------------------------ the JavaScript bridge

    inner class Bridge {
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
    }

    // ------------------------------------------------------------------ lifecycle

    override fun onDestroy() {
        recognizer?.destroy()
        tts?.stop()
        tts?.shutdown()
        web.destroy()
        super.onDestroy()
    }

    companion object {
        private const val REQ_MIC = 7
    }
}
