package com.mrsudarshan.jarvis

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
import android.graphics.BitmapFactory
import android.graphics.ImageFormat
import android.graphics.Matrix
import android.graphics.Rect
import android.graphics.YuvImage
import android.hardware.camera2.CameraCaptureSession
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraDevice
import android.hardware.camera2.CameraManager
import android.hardware.camera2.CaptureRequest
import android.media.Image
import android.media.ImageReader
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.util.Log
import android.view.WindowManager
import com.mrsudarshan.jarvis.live.LiveService
import java.io.ByteArrayOutputStream

/**
 * Live camera: opens the front or back camera and sends about one JPEG frame per second into the running
 * Gemini Live session, so StonicX can see through the camera while you talk.
 */
class CameraShareService : Service() {
    private var thread: HandlerThread? = null
    private var camera: CameraDevice? = null
    private var session: CameraCaptureSession? = null
    private var reader: ImageReader? = null
    private var lastFrame = 0L
    private var rotation = 0

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) { stopSelf(); return START_NOT_STICKY }
        val front = intent?.getBooleanExtra("front", true) ?: true
        val n = notification()
        try {
            if (Build.VERSION.SDK_INT >= 30) startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA)
            else startForeground(NOTIF_ID, n)
        } catch (e: Exception) {
            Log.e(TAG, "startForeground failed: ${e.message}")
            ShareBus.fire("cam", false); stopSelf(); return START_NOT_STICKY
        }
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            ShareBus.fire("cam", false); stopSelf(); return START_NOT_STICKY
        }
        try { open(front) } catch (e: Exception) {
            Log.e(TAG, "open failed: ${e.message}", e)
            ShareBus.fire("cam", false); stopSelf()
        }
        return START_NOT_STICKY
    }

    @Suppress("MissingPermission", "DEPRECATION")
    private fun open(front: Boolean) {
        val mgr = getSystemService(Context.CAMERA_SERVICE) as CameraManager
        val want = if (front) CameraCharacteristics.LENS_FACING_FRONT else CameraCharacteristics.LENS_FACING_BACK
        val id = mgr.cameraIdList.firstOrNull { mgr.getCameraCharacteristics(it).get(CameraCharacteristics.LENS_FACING) == want }
            ?: mgr.cameraIdList.firstOrNull() ?: throw IllegalStateException("no camera")
        val ch = mgr.getCameraCharacteristics(id)
        val sensor = ch.get(CameraCharacteristics.SENSOR_ORIENTATION) ?: 90
        val disp = when ((getSystemService(Context.WINDOW_SERVICE) as WindowManager).defaultDisplay.rotation) {
            android.view.Surface.ROTATION_90 -> 90
            android.view.Surface.ROTATION_180 -> 180
            android.view.Surface.ROTATION_270 -> 270
            else -> 0
        }
        rotation = if (front) (sensor + disp) % 360 else (sensor - disp + 360) % 360

        val sizes = ch.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)?.getOutputSizes(ImageFormat.YUV_420_888)
            ?: throw IllegalStateException("no sizes")
        val size = sizes.filter { it.width <= 800 }.maxByOrNull { it.width * it.height } ?: sizes.minByOrNull { it.width * it.height }!!

        val t = HandlerThread("stonicx-cam").also { it.start() }
        thread = t
        val h = Handler(t.looper)
        val r = ImageReader.newInstance(size.width, size.height, ImageFormat.YUV_420_888, 2)
        reader = r
        r.setOnImageAvailableListener({ rd -> onFrame(rd) }, h)

        mgr.openCamera(id, object : CameraDevice.StateCallback() {
            override fun onOpened(cam: CameraDevice) {
                camera = cam
                try {
                    @Suppress("DEPRECATION")
                    cam.createCaptureSession(listOf(r.surface), object : CameraCaptureSession.StateCallback() {
                        override fun onConfigured(s: CameraCaptureSession) {
                            session = s
                            try {
                                val req = cam.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW)
                                req.addTarget(r.surface)
                                req.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_VIDEO)
                                s.setRepeatingRequest(req.build(), null, h)
                                running = true
                                ShareBus.fire("cam", true)
                            } catch (e: Exception) { Log.e(TAG, "request failed: ${e.message}"); stopSelf() }
                        }
                        override fun onConfigureFailed(s: CameraCaptureSession) { stopSelf() }
                    }, h)
                } catch (e: Exception) { Log.e(TAG, "session failed: ${e.message}"); stopSelf() }
            }
            override fun onDisconnected(cam: CameraDevice) { stopSelf() }
            override fun onError(cam: CameraDevice, error: Int) { Log.e(TAG, "camera error $error"); stopSelf() }
        }, h)
    }

    private fun onFrame(rd: ImageReader) {
        val img = try { rd.acquireLatestImage() } catch (_: Exception) { null } ?: return
        try {
            val now = System.currentTimeMillis()
            if (now - lastFrame < FRAME_MS) return
            lastFrame = now
            val w = img.width; val h = img.height
            val yuv = YuvImage(nv21(img), ImageFormat.NV21, w, h, null)
            val out = ByteArrayOutputStream()
            yuv.compressToJpeg(Rect(0, 0, w, h), 60, out)
            var jpeg = out.toByteArray()
            if (rotation != 0) {
                val bmp = BitmapFactory.decodeByteArray(jpeg, 0, jpeg.size)
                if (bmp != null) {
                    val rot = android.graphics.Bitmap.createBitmap(bmp, 0, 0, bmp.width, bmp.height, Matrix().apply { postRotate(rotation.toFloat()) }, true)
                    val o2 = ByteArrayOutputStream()
                    rot.compress(android.graphics.Bitmap.CompressFormat.JPEG, 60, o2)
                    jpeg = o2.toByteArray()
                    bmp.recycle(); rot.recycle()
                }
            }
            LiveService.sendFrame(jpeg)
        } catch (e: Exception) {
            Log.w(TAG, "frame failed: ${e.message}")
        } finally {
            try { img.close() } catch (_: Exception) {}
        }
    }

    private fun nv21(img: Image): ByteArray {
        val w = img.width; val h = img.height
        val y = img.planes[0]; val u = img.planes[1]; val v = img.planes[2]
        val out = ByteArray(w * h * 3 / 2)
        var pos = 0
        val yb = y.buffer
        for (r in 0 until h) { yb.position(r * y.rowStride); yb.get(out, pos, w); pos += w }
        val ub = u.buffer; val vb = v.buffer
        for (r in 0 until h / 2) for (c in 0 until w / 2) {
            out[pos++] = vb.get(r * v.rowStride + c * v.pixelStride)
            out[pos++] = ub.get(r * u.rowStride + c * u.pixelStride)
        }
        return out
    }

    private fun notification(): Notification {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL) == null)
            nm.createNotificationChannel(NotificationChannel(CHANNEL, "StonicX live camera", NotificationManager.IMPORTANCE_LOW))
        val fl = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val stop = PendingIntent.getService(this, 22, Intent(this, CameraShareService::class.java).setAction(ACTION_STOP), fl)
        val b = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL) else Notification.Builder(this)
        return b.setContentTitle("StonicX is using the camera")
            .setContentText("Live camera is on")
            .setSmallIcon(android.R.drawable.ic_menu_camera)
            .setOngoing(true)
            .addAction(Notification.Action.Builder(null, "Stop", stop).build())
            .build()
    }

    override fun onDestroy() {
        running = false
        try { session?.close() } catch (_: Exception) {}
        try { camera?.close() } catch (_: Exception) {}
        try { reader?.close() } catch (_: Exception) {}
        try { thread?.quitSafely() } catch (_: Exception) {}
        session = null; camera = null; reader = null; thread = null
        ShareBus.fire("cam", false)
        super.onDestroy()
    }

    companion object {
        private const val TAG = "CameraShare"
        private const val CHANNEL = "stonicx_cam"
        private const val NOTIF_ID = 4722
        private const val FRAME_MS = 1000L
        const val ACTION_STOP = "com.mrsudarshan.jarvis.CAM_STOP"
        @Volatile var running = false

        fun start(ctx: Context, front: Boolean) {
            val i = Intent(ctx, CameraShareService::class.java).putExtra("front", front)
            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i) else ctx.startService(i)
        }

        fun stop(ctx: Context) { ctx.stopService(Intent(ctx, CameraShareService::class.java)) }
    }
}
