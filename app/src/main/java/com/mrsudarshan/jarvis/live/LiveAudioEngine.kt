package com.mrsudarshan.jarvis.live

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.AutomaticGainControl
import android.media.audiofx.NoiseSuppressor
import android.os.Build
import android.util.Log
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.sqrt

/**
 * Microphone (AudioRecord, 16 kHz mono PCM16, VOICE_COMMUNICATION + AEC/NS/AGC, 20 ms chunks) and
 * speaker (AudioTrack, 24 kHz mono PCM16, queue + flush). Ported from Mayra's AudioRecorder.kt and
 * AudioPlayer.kt, including its echo rules: 150 ms mic mute after playback, and while the assistant
 * speaks over the loudspeaker the mic is not streamed (only headset users get voice barge-in).
 */
class LiveAudioEngine(
    private val context: Context,
    private val onMicChunk: (ByteArray) -> Unit,        // a chunk that should go to Gemini
    private val onLevel: (mic: Float, out: Float) -> Unit,
    private val onSpeaking: (Boolean) -> Unit,
    private val onBargeIn: () -> Unit
) {
    companion object {
        private const val TAG = "LiveAudioEngine"
        const val IN_RATE = 16000
        const val OUT_RATE = 24000
        const val CHUNK_BYTES = 640            // 20 ms of 16 kHz PCM16
        private const val ECHO_TAIL_MS = 150L
        private const val BARGE_AMP = 0.25f
        private const val BARGE_FRAMES = 4

        /** Same amplitude formula as Mayra's AudioUtils.calculateRmsNormalized. */
        fun rms(b: ByteArray, len: Int): Float {
            if (len <= 1) return 0f
            var sum = 0.0
            var i = 0
            while (i < len - 1) {
                val s = ((b[i + 1].toInt() shl 8) or (b[i].toInt() and 0xFF))
                sum += (s * s).toDouble(); i += 2
            }
            return (sqrt(sum / (len / 2)) / 3500.0).toFloat().coerceIn(0f, 1f)
        }
    }

    // ---------------- microphone ----------------
    private var record: AudioRecord? = null
    private var aec: AcousticEchoCanceler? = null
    private var ns: NoiseSuppressor? = null
    private var agc: AutomaticGainControl? = null
    private var micThread: Thread? = null
    private val recording = AtomicBoolean(false)
    @Volatile var muted = false

    @Volatile private var lastPlaybackEnd = 0L
    private var voicedFrames = 0
    private var lastLevelAt = 0L

    @SuppressLint("MissingPermission")
    fun startMic(): Boolean {
        if (recording.get()) return true
        val min = AudioRecord.getMinBufferSize(IN_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        if (min == AudioRecord.ERROR || min == AudioRecord.ERROR_BAD_VALUE) return false
        val bufSize = maxOf(min * 4, 32000)
        return try {
            val r = newRecord(bufSize) ?: return false
            record = r
            r.startRecording()
            recording.set(true)
            micThread = Thread { micLoop(bufSize) }.apply { priority = Thread.MAX_PRIORITY; start() }
            true
        } catch (e: Exception) {
            Log.e(TAG, "startMic failed: ${e.message}", e); false
        }
    }

    @SuppressLint("MissingPermission")
    private fun newRecord(bufSize: Int): AudioRecord? {
        val r = AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, IN_RATE,
            AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, bufSize)
        if (r.state != AudioRecord.STATE_INITIALIZED) { r.release(); return null }
        val sid = r.audioSessionId
        try { if (AcousticEchoCanceler.isAvailable()) aec = AcousticEchoCanceler.create(sid)?.apply { enabled = true } } catch (_: Exception) {}
        try { if (NoiseSuppressor.isAvailable()) ns = NoiseSuppressor.create(sid)?.apply { enabled = true } } catch (_: Exception) {}
        try { if (AutomaticGainControl.isAvailable()) agc = AutomaticGainControl.create(sid)?.apply { enabled = true } } catch (_: Exception) {}
        return r
    }

    private fun micLoop(bufSize: Int) {
        try { android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_URGENT_AUDIO) } catch (_: Exception) {}
        val buf = ByteArray(CHUNK_BYTES)
        var errors = 0
        try {
            while (recording.get()) {
                val r = record
                if (r == null) { Thread.sleep(50); continue }
                val n = try { r.read(buf, 0, buf.size) } catch (_: Exception) { -1 }
                if (n > 0) {
                    errors = 0
                    handleChunk(buf.copyOf(n))
                } else if (n < 0) {
                    errors++
                    Thread.sleep(40)
                    if (errors > 10 && recording.get()) {      // auto-recovery like Mayra
                        Log.w(TAG, "AudioRecord errors, restarting")
                        try { r.release() } catch (_: Exception) {}
                        Thread.sleep(400)
                        record = try { newRecord(bufSize)?.also { it.startRecording() } } catch (_: Exception) { null }
                        errors = 0
                    }
                }
            }
        } catch (_: InterruptedException) {
            // stopMic() interrupts the thread
        } catch (e: Exception) {
            Log.e(TAG, "mic loop crashed: ${e.message}", e)
        }
    }

    private fun handleChunk(chunk: ByteArray) {
        val amp = rms(chunk, chunk.size)
        val now = System.currentTimeMillis()
        if (now - lastLevelAt > 80) { lastLevelAt = now; onLevel(if (muted) 0f else amp, outAmp) }
        if (muted) return
        // Acoustic Echo Decay Protection: drop mic audio for 150 ms after the speaker stops
        if (now - lastPlaybackEnd < ECHO_TAIL_MS) { voicedFrames = 0; return }
        if (isPlaying()) {
            if (headsetConnected()) {                    // voice barge-in only with a headset (as Mayra)
                if (amp > BARGE_AMP) {
                    if (++voicedFrames >= BARGE_FRAMES) { voicedFrames = 0; onBargeIn(); onMicChunk(chunk) }
                } else voicedFrames = 0
            } else voicedFrames = 0                      // loudspeaker: do not stream the mic (tap to interrupt)
            return
        }
        voicedFrames = 0
        onMicChunk(chunk)
    }

    fun stopMic() {
        recording.set(false)
        try { micThread?.interrupt() } catch (_: Exception) {}
        micThread = null
        try { aec?.release(); ns?.release(); agc?.release() } catch (_: Exception) {}
        aec = null; ns = null; agc = null
        try { record?.let { if (it.state == AudioRecord.STATE_INITIALIZED) it.stop(); it.release() } } catch (_: Exception) {}
        record = null
    }

    // ---------------- speaker ----------------
    private var track: AudioTrack? = null
    private val trackLock = Any()
    private val queue = LinkedBlockingQueue<ByteArray>()
    private val running = AtomicBoolean(false)
    private val playingState = AtomicBoolean(false)
    private val turnComplete = AtomicBoolean(false)
    private var playThread: Thread? = null
    @Volatile private var outAmp = 0f

    private fun initTrack() {
        val min = AudioTrack.getMinBufferSize(OUT_RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val size = maxOf(min * 8, 96000)                  // 2 s of headroom, like Mayra
        track = AudioTrack.Builder()
            .setAudioAttributes(AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)    // loudspeaker, not the earpiece
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            .setAudioFormat(AudioFormat.Builder().setSampleRate(OUT_RATE)
                .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
            .setBufferSizeInBytes(size)
            .setTransferMode(AudioTrack.MODE_STREAM)
            .build()
    }

    fun startPlayer() {
        if (running.getAndSet(true)) return
        synchronized(trackLock) { initTrack() }
        playThread = Thread {
            try { android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_URGENT_AUDIO) } catch (_: Exception) {}
            var silence = 0
            while (running.get()) {
                try {
                    if (!playingState.get()) {
                        val first = queue.poll(30, TimeUnit.MILLISECONDS)
                        if (first != null && first.isNotEmpty()) {
                            turnComplete.set(false)
                            playingState.set(true)
                            silence = 0
                            onSpeaking(true)
                            synchronized(trackLock) {
                                track?.let { if (it.state == AudioTrack.STATE_INITIALIZED && it.playState != AudioTrack.PLAYSTATE_PLAYING) try { it.play() } catch (_: Exception) {} }
                            }
                            write(first)
                        }
                        continue
                    }
                    val c = queue.poll(20, TimeUnit.MILLISECONDS)
                    if (c != null && c.isNotEmpty()) { silence = 0; write(c) }
                    else {
                        silence++
                        // same finish rule as Mayra: 8 idle cycles after turnComplete, or 40 without it
                        if (((turnComplete.get() && silence >= 8) || silence >= 40) && playingState.get()) {
                            playingState.set(false)
                            lastPlaybackEnd = System.currentTimeMillis()
                            outAmp = 0f
                            onSpeaking(false)
                        }
                    }
                } catch (_: InterruptedException) { break } catch (e: Exception) { Log.e(TAG, "play loop: ${e.message}") }
            }
        }.apply { priority = Thread.MAX_PRIORITY; start() }
    }

    private fun write(chunk: ByteArray) {
        outAmp = rms(chunk, chunk.size)
        synchronized(trackLock) {
            var t = track
            if (t == null || t.state != AudioTrack.STATE_INITIALIZED) { initTrack(); t = track }
            t?.let {
                if (it.playState != AudioTrack.PLAYSTATE_PLAYING) try { it.play() } catch (_: Exception) {}
                val w = it.write(chunk, 0, chunk.size)
                if (w < 0) {                                  // reinit on write failure (Mayra)
                    try { it.release() } catch (_: Exception) {}
                    initTrack()
                    track?.let { n -> try { n.play(); n.write(chunk, 0, chunk.size) } catch (_: Exception) {} }
                }
            }
        }
    }

    fun enqueue(pcm: ByteArray) { if (pcm.size >= 16) queue.offer(pcm) }
    fun notifyTurnComplete() { turnComplete.set(true) }
    fun isPlaying(): Boolean = playingState.get() || queue.isNotEmpty()

    /** Instant stop on interruption / barge-in. */
    fun flush() {
        queue.clear()
        turnComplete.set(true)
        synchronized(trackLock) {
            track?.let {
                if (it.state == AudioTrack.STATE_INITIALIZED) {
                    try { it.pause() } catch (_: Exception) {}
                    try { it.flush() } catch (_: Exception) {}
                    try { it.stop() } catch (_: Exception) {}
                }
            }
        }
        if (playingState.getAndSet(false)) {
            lastPlaybackEnd = System.currentTimeMillis()
            outAmp = 0f
            onSpeaking(false)
        }
    }

    fun releasePlayer() {
        running.set(false)
        try { playThread?.interrupt() } catch (_: Exception) {}
        playThread = null
        queue.clear()
        synchronized(trackLock) {
            try { track?.let { if (it.playState == AudioTrack.PLAYSTATE_PLAYING) it.stop(); it.release() } } catch (_: Exception) {}
            track = null
        }
        playingState.set(false)
    }

    fun release() { stopMic(); releasePlayer() }

    // ---------------- headset detection ----------------
    fun headsetConnected(): Boolean {
        return try {
            val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            am.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any {
                when (it.type) {
                    AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
                    AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, AudioDeviceInfo.TYPE_BLUETOOTH_SCO -> true
                    else -> (Build.VERSION.SDK_INT >= 26 && it.type == AudioDeviceInfo.TYPE_USB_HEADSET) ||
                        (Build.VERSION.SDK_INT >= 31 && it.type == AudioDeviceInfo.TYPE_BLE_HEADSET)
                }
            }
        } catch (_: Exception) { false }
    }
}
