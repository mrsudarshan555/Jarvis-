package com.mrsudarshan.jarvis

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.util.Log
import com.mrsudarshan.jarvis.live.LiveService
import java.io.ByteArrayOutputStream
import kotlin.math.max

/** Tells the web page when screen share / camera share switches on or off (window.__native.onShareState). */
object ShareBus {
    @Volatile var listener: ((String, Boolean) -> Unit)? = null
    fun fire(kind: String, on: Boolean) { try { listener?.invoke(kind, on) } catch (_: Exception) {} }
}

/**
 * Screen share: captures the phone screen (MediaProjection) about once a second, shrinks it and sends
 * it as a JPEG frame into the running Gemini Live session, so StonicX can see what you see.
 */
class ScreenShareService : Service() {
    private var projection: MediaProjection? = null
    private var display: VirtualDisplay? = null
    private var reader: ImageReader? = null
    private var thread: HandlerThread? = null
    private var lastFrame = 0L

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) { stopSelf(); return START_NOT_STICKY }
        val data = resultData
        if (data == null || resultCode == 0) { stopSelf(); return START_NOT_STICKY }
        val n = notification()
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
            else startForeground(NOTIF_ID, n)
        } catch (e: Exception) {
            Log.e(TAG, "startForeground failed: ${e.message}")
            ShareBus.fire("screen", false); stopSelf(); return START_NOT_STICKY
        }
        try {
            val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            val mp = mpm.getMediaProjection(resultCode, data)
            resultData = null
            projection = mp
            val t = HandlerThread("stonicx-share").also { it.start() }
            thread = t
            val h = Handler(t.looper)
            mp.registerCallback(object : MediaProjection.Callback() {
                override fun onStop() { stopSelf() }
            }, h)

            val m = resources.displayMetrics
            val scale = 768f / max(m.widthPixels, m.heightPixels).coerceAtLeast(1)
            val w = max(2, (m.widthPixels * scale).toInt() and 1.inv())
            val hgt = max(2, (m.heightPixels * scale).toInt() and 1.inv())
            val r = ImageReader.newInstance(w, hgt, PixelFormat.RGBA_8888, 2)
            reader = r
            r.setOnImageAvailableListener({ rd -> onFrame(rd, w, hgt) }, h)
            display = mp.createVirtualDisplay("stonicx-share", w, hgt, m.densityDpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, r.surface, null, h)
            running = true
            ShareBus.fire("screen", true)
        } catch (e: Exception) {
            Log.e(TAG, "projection failed: ${e.message}", e)
            ShareBus.fire("screen", false)
            stopSelf()
        }
        return START_NOT_STICKY
    }

    private fun onFrame(rd: ImageReader, w: Int, h: Int) {
        val img = try { rd.acquireLatestImage() } catch (_: Exception) { null } ?: return
        try {
            val now = System.currentTimeMillis()
            if (now - lastFrame < FRAME_MS) return
            lastFrame = now
            val p = img.planes[0]
            val pixelStride = p.pixelStride
            val rowPad = p.rowStride - pixelStride * w
            val wide = Bitmap.createBitmap(w + rowPad / pixelStride, h, Bitmap.Config.ARGB_8888)
            wide.copyPixelsFromBuffer(p.buffer)
            val bmp = if (wide.width != w) Bitmap.createBitmap(wide, 0, 0, w, h) else wide
            val out = ByteArrayOutputStream()
            bmp.compress(Bitmap.CompressFormat.JPEG, 55, out)
            if (bmp !== wide) wide.recycle()
            bmp.recycle()
            LiveService.sendFrame(out.toByteArray())
        } catch (e: Exception) {
            Log.w(TAG, "frame failed: ${e.message}")
        } finally {
            try { img.close() } catch (_: Exception) {}
        }
    }

    private fun notification(): Notification {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null)
            nm.createNotificationChannel(NotificationChannel(CHANNEL, "StonicX screen share", NotificationManager.IMPORTANCE_LOW))
        val fl = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val stop = PendingIntent.getService(this, 21, Intent(this, ScreenShareService::class.java).setAction(ACTION_STOP), fl)
        val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL) else Notification.Builder(this)
        return b.setContentTitle("StonicX is seeing your screen")
            .setContentText("Screen share is on")
            .setSmallIcon(android.R.drawable.ic_menu_view)
            .setOngoing(true)
            .addAction(Notification.Action.Builder(null, "Stop", stop).build())
            .build()
    }

    override fun onDestroy() {
        running = false
        try { display?.release() } catch (_: Exception) {}
        try { reader?.close() } catch (_: Exception) {}
        try { projection?.stop() } catch (_: Exception) {}
        try { thread?.quitSafely() } catch (_: Exception) {}
        display = null; reader = null; projection = null; thread = null
        ShareBus.fire("screen", false)
        super.onDestroy()
    }

    companion object {
        private const val TAG = "ScreenShare"
        private const val CHANNEL = "stonicx_share"
        private const val NOTIF_ID = 4721
        private const val FRAME_MS = 1000L
        const val ACTION_STOP = "com.mrsudarshan.jarvis.SHARE_STOP"
        @Volatile var running = false
        @Volatile var resultCode = 0
        @Volatile var resultData: Intent? = null

        fun start(ctx: Context, code: Int, data: Intent) {
            resultCode = code; resultData = data
            val i = Intent(ctx, ScreenShareService::class.java)
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i) else ctx.startService(i)
        }

        fun stop(ctx: Context) { ctx.stopService(Intent(ctx, ScreenShareService::class.java)) }
    }
}
