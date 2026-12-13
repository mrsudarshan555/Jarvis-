package com.mrsudarshan.jarvis

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.PointF
import android.graphics.RectF
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import java.io.File
import java.io.FileOutputStream
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

class DrawOverlay(
    private val svc: JarvisAccessibilityService,
    private val shot: Bitmap,
    private val onClosed: () -> Unit
) {
    private val density = svc.resources.displayMetrics.density
    private val main = Handler(Looper.getMainLooper())
    private var root: FrameLayout? = null
    private var pad: DrawPad? = null

    private fun dp(v: Int): Int = (v * density + 0.5f).toInt()

    fun show(): Boolean {
        if (root != null) return true
        val frame = FrameLayout(svc)
        frame.setBackgroundColor(Color.TRANSPARENT)

        val view = DrawPad(svc)
        frame.addView(view, FrameLayout.LayoutParams(-1, -1))
        pad = view

        val hint = TextView(svc).apply {
            text = "Arrow / Circle se area mark karo, phir Explain"
            setTextColor(Color.WHITE)
            textSize = 12.5f
            gravity = Gravity.CENTER
            setPadding(dp(14), dp(8), dp(14), dp(8))
            background = rounded(0xE61B241E.toInt(), 0xFF3E6F52.toInt(), dp(14))
        }
        frame.addView(hint, FrameLayout.LayoutParams(-2, -2, Gravity.TOP or Gravity.CENTER_HORIZONTAL).apply {
            topMargin = dp(34)
        })
        main.postDelayed({
            if (hint.parent != null) {
                hint.animate().alpha(0f).setDuration(300).withEndAction {
                    if (hint.parent != null) hint.visibility = View.GONE
                }.start()
            }
        }, 6500)

        val bar = LinearLayout(svc).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(dp(7), dp(6), dp(7), dp(6))
            background = rounded(0xF20B120E.toInt(), 0xFF315A43.toInt(), dp(18))
        }

        val colors = LinearLayout(svc).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER }
        val palette = intArrayOf(0xFFFF453A.toInt(), 0xFFFFD60A.toInt(), 0xFF32D74B.toInt(), 0xFF64D2FF.toInt())
        val dots = ArrayList<TextView>()
        fun paintDots(active: Int) {
            dots.forEachIndexed { i, d ->
                d.background = dot(palette[i], i == active)
            }
        }
        palette.forEachIndexed { i, c ->
            val d = TextView(svc).apply {
                text = ""
                background = dot(c, i == 0)
                isClickable = true
                layoutParams = LinearLayout.LayoutParams(dp(24), dp(24)).apply { marginEnd = dp(8) }
                setOnClickListener {
                    view.color = c
                    paintDots(i)
                }
            }
            dots.add(d)
            colors.addView(d)
        }
        colors.addView(button("Undo") { view.undo() })
        colors.addView(button("Clear") { view.clear() })
        bar.addView(colors)

        val tools = LinearLayout(svc).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            setPadding(0, dp(6), 0, 0)
        }
        val pen = button("Pen") { view.tool = DrawPad.Tool.PEN; view.invalidate() }
        val circle = button("Circle") { view.tool = DrawPad.Tool.CIRCLE; view.invalidate() }
        val arrow = button("Arrow") { view.tool = DrawPad.Tool.ARROW; view.invalidate() }
        val explainBtn = button("Explain") { explain() }.apply {
            setTextColor(0xFF07130B.toInt())
            background = rounded(0xFF5BE38E.toInt(), 0x00000000, dp(12))
        }
        val close = button("×") { hide() }
        tools.addView(pen)
        tools.addView(circle)
        tools.addView(arrow)
        tools.addView(explainBtn)
        tools.addView(close)
        bar.addView(tools)

        view.tool = DrawPad.Tool.ARROW
        frame.addView(bar, FrameLayout.LayoutParams(-2, -2, Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL).apply {
            bottomMargin = dp(30)
        })

        root = frame
        val lp = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            if (Build.VERSION.SDK_INT >= 28) {
                layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }
        val added = svc.addOverlayWindow(frame, lp)
        if (!added) {
            root = null
            pad = null
            try { shot.recycle() } catch (e: Exception) {}
            Toast.makeText(svc, "Draw overlay could not open. Turn StonicX screen access off and on.", Toast.LENGTH_LONG).show()
            onClosed()
            return false
        }
        return true
    }

    fun hide() {
        val frame = root ?: return
        root = null
        pad = null
        try { svc.removeOverlayWindow(frame) } catch (e: Exception) {}
        try { if (!shot.isRecycled) shot.recycle() } catch (e: Exception) {}
        onClosed()
    }

    private fun explain() {
        val view = pad ?: return
        val r = view.focusRect()
        if (r == null) {
            Toast.makeText(svc, "Pehle Arrow ya Circle se area mark karo.", Toast.LENGTH_SHORT).show()
            return
        }
        val sw = shot.width.toFloat()
        val sh = shot.height.toFloat()
        val vw = max(1, view.width).toFloat()
        val vh = max(1, view.height).toFloat()
        val left = (r.left * sw / vw).toInt().coerceIn(0, shot.width - 1)
        val top = (r.top * sh / vh).toInt().coerceIn(0, shot.height - 1)
        val right = (r.right * sw / vw).toInt().coerceIn(left + 1, shot.width)
        val bottom = (r.bottom * sh / vh).toInt().coerceIn(top + 1, shot.height)
        val crop = try {
            Bitmap.createBitmap(shot, left, top, right - left, bottom - top)
        } catch (e: Exception) {
            Toast.makeText(svc, "Crop failed: " + (e.message ?: "unknown"), Toast.LENGTH_SHORT).show()
            return
        }
        val maxSide = 1280f
        val scale = min(1f, maxSide / max(crop.width, crop.height).toFloat())
        val out = if (scale < 1f) {
            Bitmap.createScaledBitmap(crop, (crop.width * scale).toInt().coerceAtLeast(1), (crop.height * scale).toInt().coerceAtLeast(1), true)
        } else crop
        val dir = File(svc.cacheDir, "draw").apply { mkdirs() }
        try {
            dir.listFiles()?.forEach { f ->
                if (System.currentTimeMillis() - f.lastModified() > 3600_000L) f.delete()
            }
        } catch (e: Exception) {}
        val file = File(dir, "draw_" + System.currentTimeMillis() + ".jpg")
        try {
            FileOutputStream(file).use { out.compress(Bitmap.CompressFormat.JPEG, 86, it) }
        } catch (e: Exception) {
            Toast.makeText(svc, "Could not save the drawing: " + (e.message ?: "unknown"), Toast.LENGTH_SHORT).show()
            return
        } finally {
            if (out !== crop) out.recycle()
            crop.recycle()
        }
        hide()
        svc.startDrawExplain(file.absolutePath)
    }

    private fun button(label: String, tap: () -> Unit): TextView = TextView(svc).apply {
        text = label
        setTextColor(Color.WHITE)
        textSize = 13f
        gravity = Gravity.CENTER
        setPadding(dp(11), dp(8), dp(11), dp(8))
        background = rounded(0x33FFFFFF, 0x00000000, dp(12))
        layoutParams = LinearLayout.LayoutParams(-2, -2).apply { marginEnd = dp(4) }
        setOnClickListener { tap() }
    }

    private fun rounded(fill: Int, stroke: Int, radius: Int): GradientDrawable =
        GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            setColor(fill)
            cornerRadius = radius.toFloat()
            if (stroke != 0) setStroke(dp(1), stroke)
        }

    private fun dot(color: Int, active: Boolean): GradientDrawable =
        GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(color)
            if (active) setStroke(dp(2), Color.WHITE) else setStroke(dp(1), 0x55FFFFFF)
        }

    private class DrawPad(context: Context) : View(context) {
        enum class Tool { PEN, CIRCLE, ARROW }

        private class Stroke(val tool: Tool, val color: Int) {
            val pts = ArrayList<PointF>()
        }

        var tool = Tool.ARROW
        var color = 0xFFFF453A.toInt()

        private val strokes = ArrayList<Stroke>()
        private var current: Stroke? = null
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
        }
        private val density = context.resources.displayMetrics.density
        private fun dp(v: Int): Int = (v * density + 0.5f).toInt()

        override fun onDraw(canvas: Canvas) {
            super.onDraw(canvas)
            paint.strokeWidth = dp(5).toFloat()
            for (s in strokes) {
                paint.color = s.color
                when (s.tool) {
                    Tool.PEN -> {
                        if (s.pts.size == 1) canvas.drawCircle(s.pts[0].x, s.pts[0].y, dp(3).toFloat(), paint)
                        else {
                            val p = Path()
                            p.moveTo(s.pts[0].x, s.pts[0].y)
                            for (i in 1 until s.pts.size) p.lineTo(s.pts[i].x, s.pts[i].y)
                            canvas.drawPath(p, paint)
                        }
                    }
                    Tool.ARROW -> {
                        if (s.pts.size >= 2) {
                            val a = s.pts[0]
                            val b = s.pts[s.pts.size - 1]
                            canvas.drawLine(a.x, a.y, b.x, b.y, paint)
                            val ang = atan2((b.y - a.y).toDouble(), (b.x - a.x).toDouble())
                            val len = dp(18).toDouble()
                            val spread = 0.52
                            val p1 = PointF((b.x - len * cos(ang - spread)).toFloat(), (b.y - len * sin(ang - spread)).toFloat())
                            val p2 = PointF((b.x - len * cos(ang + spread)).toFloat(), (b.y - len * sin(ang + spread)).toFloat())
                            canvas.drawLine(b.x, b.y, p1.x, p1.y, paint)
                            canvas.drawLine(b.x, b.y, p2.x, p2.y, paint)
                        }
                    }
                    Tool.CIRCLE -> {
                        if (s.pts.size >= 2) {
                            val a = s.pts[0]
                            val b = s.pts[s.pts.size - 1]
                            canvas.drawOval(RectF(min(a.x, b.x), min(a.y, b.y), max(a.x, b.x), max(a.y, b.y)), paint)
                        }
                    }
                }
            }
        }

        override fun onTouchEvent(e: MotionEvent): Boolean {
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    val s = Stroke(tool, color)
                    s.pts.add(PointF(e.x, e.y))
                    if (tool == Tool.ARROW || tool == Tool.CIRCLE) s.pts.add(PointF(e.x, e.y))
                    strokes.add(s)
                    current = s
                    invalidate()
                    return true
                }
                MotionEvent.ACTION_MOVE -> {
                    val s = current ?: return true
                    if (s.tool == Tool.PEN) {
                        val last = s.pts[s.pts.size - 1]
                        if (hypot((e.x - last.x).toDouble(), (e.y - last.y).toDouble()) > dp(2).toDouble()) {
                            s.pts.add(PointF(e.x, e.y))
                        }
                    } else if (s.pts.size >= 2) {
                        s.pts[s.pts.size - 1].set(e.x, e.y)
                    }
                    invalidate()
                    return true
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    current = null
                    invalidate()
                    return true
                }
            }
            return true
        }

        fun undo() {
            if (strokes.isNotEmpty()) strokes.removeAt(strokes.size - 1)
            invalidate()
        }

        fun clear() {
            strokes.clear()
            current = null
            invalidate()
        }

        fun focusRect(): RectF? {
            if (strokes.isEmpty()) return null
            var union: RectF? = null
            fun add(r: RectF) {
                val u = union
                if (u == null) union = RectF(r) else u.union(r)
            }
            for (s in strokes) {
                when (s.tool) {
                    Tool.ARROW -> {
                        val tip = s.pts[s.pts.size - 1]
                        val half = dp(112).toFloat()
                        add(RectF(tip.x - half, tip.y - half, tip.x + half, tip.y + half))
                    }
                    Tool.CIRCLE -> {
                        val a = s.pts[0]
                        val b = s.pts[s.pts.size - 1]
                        add(RectF(min(a.x, b.x), min(a.y, b.y), max(a.x, b.x), max(a.y, b.y)))
                    }
                    Tool.PEN -> {
                        for (p in s.pts) add(RectF(p.x, p.y, p.x, p.y))
                    }
                }
            }
            val r = union ?: return null
            val padding = dp(24).toFloat()
            r.inset(-padding, -padding)
            val minSide = dp(96).toFloat()
            if (r.width() < minSide) {
                val cx = r.centerX()
                r.left = cx - minSide / 2f
                r.right = cx + minSide / 2f
            }
            if (r.height() < minSide) {
                val cy = r.centerY()
                r.top = cy - minSide / 2f
                r.bottom = cy + minSide / 2f
            }
            val w = width.toFloat()
            val h = height.toFloat()
            r.left = r.left.coerceIn(0f, max(0f, w - 1f))
            r.right = r.right.coerceIn(0f, w)
            r.top = r.top.coerceIn(0f, max(0f, h - 1f))
            r.bottom = r.bottom.coerceIn(0f, h)
            if (r.width() < 1f || r.height() < 1f) return null
            return r
        }
    }
}
