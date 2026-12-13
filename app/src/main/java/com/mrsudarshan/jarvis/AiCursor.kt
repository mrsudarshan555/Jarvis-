package com.mrsudarshan.jarvis

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PathMeasure
import android.graphics.PixelFormat
import android.graphics.RectF
import android.graphics.Typeface
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.view.View
import android.view.WindowManager
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * JARVIS's own cursor on the phone, drawn the way the Roamies desktop app draws it:
 *  - the LED-dot globe turns into a HUD reticle (four ring arcs, corner ticks, a lit heart, a tick at the tip)
 *  - it glides to the thing it is about to touch, presses (ripple + LED burst) and only then does the real tap
 *  - "shows you how": the globe flies to the button, a hand-drawn ring is pencilled round it, a small tag names it,
 *    a caption pill reads the step, and the cursor keeps clicking the spot until the user really taps it
 * The overlay never takes touches (FLAG_NOT_TOUCHABLE), so real taps and the gestures StonicX sends go straight through.
 */
class AiCursor(private val svc: JarvisAccessibilityService) {
    private val main = Handler(Looper.getMainLooper())
    private var view: CursorView? = null
    private val idleRun = Runnable { idleOut() }

    val isShowing: Boolean get() = view != null

    private fun ensure(): CursorView? {
        view?.let { return it }
        val v = CursorView(svc)
        val lp = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT
        )
        if (Build.VERSION.SDK_INT >= 28) {
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }
        if (!svc.addOverlayWindow(v, lp)) return null
        view = v
        return v
    }

    /** Glide to (x, y), press, then run [perform] (the real tap). Returns false if the overlay could not open; then do the action yourself. */
    fun tap(x: Float, y: Float, perform: () -> Unit): Boolean {
        val v = ensure() ?: return false
        cancelIdle()
        val once = AtomicBoolean(false)
        val fire = Runnable {
            if (once.compareAndSet(false, true)) {
                v.press()
                try { perform() } catch (e: Exception) { }
                scheduleIdle()
            }
        }
        val dur = v.flyTo(x, y)
        main.postDelayed(fire, dur + 20L)
        return true
    }

    /** Glide to the start, press, drag to the end while [perform] sends the real swipe, then release. */
    fun drag(x1: Float, y1: Float, x2: Float, y2: Float, ms: Long, perform: () -> Unit): Boolean {
        val v = ensure() ?: return false
        cancelIdle()
        val once = AtomicBoolean(false)
        val fire = Runnable {
            if (once.compareAndSet(false, true)) {
                v.beginDrag(x2, y2, ms)
                try { perform() } catch (e: Exception) { }
                scheduleIdle(ms)
            }
        }
        val dur = v.flyTo(x1, y1)
        main.postDelayed(fire, dur + 20L)
        return true
    }

    /** "Shows you how": fly to [r], draw the ring, tag and caption, and keep clicking the spot until [clearGuide]. */
    fun point(r: RectF, label: String, caption: String): Boolean {
        val v = ensure() ?: return false
        cancelIdle()
        v.startGuide(r, label, caption)
        return true
    }

    fun clearGuide() {
        view?.endGuide()
        scheduleIdle(400L)
    }

    /** Hides the cursor for a moment so it is not in a screenshot. */
    fun veil(on: Boolean) {
        view?.visibility = if (on) View.INVISIBLE else View.VISIBLE
    }

    fun release() {
        cancelIdle()
        val v = view ?: return
        view = null
        v.stop()
        try { svc.removeOverlayWindow(v) } catch (e: Exception) { }
    }

    private fun cancelIdle() { main.removeCallbacks(idleRun) }

    private fun scheduleIdle(extra: Long = 0L) {
        main.removeCallbacks(idleRun)
        main.postDelayed(idleRun, 2600L + extra)
    }

    private fun idleOut() {
        val v = view ?: return
        if (v.guideOn) return
        v.fadeOut()
        main.postDelayed({
            val w = view
            if (w != null && w === v && !v.guideOn && v.isFadedOut()) release()
        }, 650L)
    }

    // ------------------------------------------------------------------------------------------------------

    private class CursorView(ctx: Context) : View(ctx) {
        private val d = resources.displayMetrics.density
        private val cell = 2.3f * d
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeCap = Paint.Cap.ROUND
            strokeJoin = Paint.Join.ROUND
        }
        private val tp = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            typeface = Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
        }
        private val loc = IntArray(2)
        private val t0 = SystemClock.uptimeMillis()
        private var lastFrame = t0
        private var alive = true
        private var spin = 0f
        private val seen = HashSet<Int>()
        private val sphere = Array(340) { i ->
            val y = 1f - 2f * (i + 0.5f) / 340f
            val r = sqrt(1f - y * y)
            val a = i * 2.39996f
            floatArrayOf(cos(a) * r, y, sin(a) * r)
        }

        // hotspot (the tip of the pointer) in screen pixels
        var cx = -1f
        var cy = -1f
        private var moving = false
        private var mvFx = 0f; private var mvFy = 0f; private var mvTx = 0f; private var mvTy = 0f
        private var mvCx = 0f; private var mvCy = 0f
        private var mvT0 = 0L; private var mvDur = 1L
        private var morphing = false
        private var morphT0 = 0L; private var morphDur = 1L
        private var globeMix = 0f
        private var a = 0f
        private var wantA = 1f
        private var pressT0 = -100000L
        private var dragging = false
        private var dgFx = 0f; private var dgFy = 0f; private var dgTx = 0f; private var dgTy = 0f
        private var dgT0 = 0L; private var dgDur = 1L
        private val trail = ArrayList<FloatArray>()

        // "shows you how"
        var guideOn = false
        private var gEnding = false
        private var gEndT0 = 0L
        private var gLabel = ""
        private var gCaption = ""
        private var gT0 = 0L
        private var ringRect: RectF? = null
        private var ring: Path? = null
        private var ringStart = 0L
        private var ringDur = 560L
        private var nextDemo = 0L

        fun stop() { alive = false }

        fun isFadedOut(): Boolean = wantA == 0f && a < 0.06f

        fun fadeOut() {
            wantA = 0f
            invalidate()
        }

        private fun sw(): Float = max(width, resources.displayMetrics.widthPixels).toFloat()
        private fun sh(): Float = max(height, resources.displayMetrics.heightPixels).toFloat()

        // ------------------------------------------------------------ commands

        /** Starts gliding to (x, y). Returns how long it takes in ms. */
        fun flyTo(x: Float, y: Float): Long {
            val now = SystemClock.uptimeMillis()
            wantA = 1f
            val first = cx < 0f || a < 0.05f
            if (first) {
                // appears at its home corner as the LED globe and turns into the reticle on the way
                cx = sw() - 58f * d
                cy = sh() - 170f * d
                a = 0f
                morphing = true
                morphT0 = now
                globeMix = 1f
            }
            val dist = hypot(x - cx, y - cy)
            val dur = (320f + dist / d * 0.95f).toLong().coerceIn(360L, 820L)
            mvFx = cx; mvFy = cy; mvTx = x; mvTy = y
            val nx = -(y - cy); val ny = (x - cx)
            val nl = max(1f, hypot(nx, ny))
            val bow = min(dist * 0.16f, 58f * d)
            mvCx = (cx + x) / 2f + nx / nl * bow
            mvCy = (cy + y) / 2f + ny / nl * bow
            mvT0 = now
            mvDur = dur
            moving = true
            if (morphing) morphDur = dur
            invalidate()
            return dur
        }

        fun press() {
            pressT0 = SystemClock.uptimeMillis()
            invalidate()
        }

        fun beginDrag(x2: Float, y2: Float, ms: Long) {
            val now = SystemClock.uptimeMillis()
            dgFx = cx; dgFy = cy; dgTx = x2; dgTy = y2
            dgT0 = now
            dgDur = max(80L, ms)
            dragging = true
            moving = false
            pressT0 = now
            invalidate()
        }

        fun startGuide(r: RectF, label: String, caption: String) {
            val now = SystemClock.uptimeMillis()
            val rr = RectF(r)
            rr.inset(-7f * d, -7f * d)
            val minW = 46f * d
            val minH = 40f * d
            if (rr.width() < minW) rr.inset(-(minW - rr.width()) / 2f, 0f)
            if (rr.height() < minH) rr.inset(0f, -(minH - rr.height()) / 2f)
            ringRect = rr
            ring = buildRing(rr)
            gLabel = label
            gCaption = caption
            gEnding = false
            guideOn = true
            gT0 = now
            val dur = flyTo(r.centerX(), r.centerY())
            ringStart = now + (dur * 0.6f).toLong()
            nextDemo = ringStart + ringDur + 450L
            invalidate()
        }

        fun endGuide() {
            if (!guideOn || gEnding) return
            gEnding = true
            gEndT0 = SystemClock.uptimeMillis()
            invalidate()
        }

        // ------------------------------------------------------------ drawing helpers

        private fun ease(k: Float): Float = k * k * (3f - 2f * k)
        private fun easeOut(k: Float): Float { val u = 1f - k; return 1f - u * u * u }

        private val levelAlpha = floatArrayOf(0f, 0.26f, 0.46f, 0.70f, 0.90f, 1f)
        private val ACC = 0xFF78FFE2.toInt()
        private val HOT = 0xFFD2FFF4.toInt()

        private fun put(c: Canvas, px: Float, py: Float, level: Int, size: Float, am: Float) {
            val lv = level.coerceIn(0, 5)
            val al = levelAlpha[lv] * am
            if (al <= 0.01f) return
            paint.style = Paint.Style.FILL
            paint.color = if (lv >= 4) HOT else ACC
            paint.alpha = (255f * al).toInt().coerceIn(0, 255)
            val h = size * 0.43f
            c.drawRect(px - h, py - h, px + h, py + h, paint)
        }

        /** A cell on the reticle's grid, measured in cells from the pointer tip. */
        private fun cellPut(c: Canvas, gx: Float, gy: Float, level: Int, cs: Float, am: Float) {
            val ix = gx.roundToInt()
            val iy = gy.roundToInt()
            val key = (ix + 64) * 256 + (iy + 64)
            if (!seen.add(key)) return
            put(c, cx + ix * cs, cy + iy * cs, level, cs, am)
        }

        /** The HUD reticle from roamies/jarvis.js (cursor form), body centre 6 cells down-right of the tip. */
        private fun drawReticle(c: Canvas, scale: Float, am: Float, busy: Boolean) {
            val cs = cell * scale
            seen.clear()
            val bx = 6f
            val by = 6f
            val r = 4.6f + (if (busy) 0.5f * abs(sin(spin * 2.2f)) else 0f)
            val tau = (2.0 * PI).toFloat()
            for (i in 0 until 64) {
                if (((i + 4) % 16) < 3) continue
                val ang = i / 64f * tau + spin
                cellPut(c, bx + cos(ang) * r, by + sin(ang) * r, 3, cs, am)
            }
            for (q in 0 until 4) {
                val ang = q * (tau / 4f) + tau / 8f - spin * 0.3f
                var dd = 6.4f
                while (dd <= 7.4f) {
                    cellPut(c, bx + cos(ang) * dd, by + sin(ang) * dd, 2, cs, am)
                    dd += 0.5f
                }
            }
            // the lit heart
            cellPut(c, bx, by, 5, cs, am)
            cellPut(c, bx + 1f, by, 4, cs, am)
            cellPut(c, bx - 1f, by, 4, cs, am)
            cellPut(c, bx, by + 1f, 4, cs, am)
            cellPut(c, bx, by - 1f, 4, cs, am)
            // the hotspot tick from the tip toward the ring
            val n = hypot(bx, by)
            for (i in 0..2) cellPut(c, bx / n * i, by / n * i, if (i == 0) 5 else 4, cs, am)
        }

        /** The LED-dot globe with a lit heart (roamies/jarvis.js, default form). */
        private fun drawGlobe(c: Canvas, gx: Float, gy: Float, rad: Float, am: Float, t: Float) {
            val size = max(cell * 1.1f, rad / 8.5f)
            val yaw = t * 0.9f
            val cyw = cos(yaw); val syw = sin(yaw)
            val cp = cos(0.35f); val sp = sin(0.35f)
            for (i in sphere.indices) {
                val p = sphere[i]
                val x = p[0] * cyw + p[2] * syw
                var z = -p[0] * syw + p[2] * cyw
                val y = p[1] * cp - z * sp
                z = p[1] * sp + z * cp
                val px = gx + x * rad
                val py = gy + y * rad
                if (z < -0.15f) {
                    if (i % 3 == 0) put(c, px, py, 1, size, am)
                    continue
                }
                val lam = (-x * 0.45f - y * 0.6f + z * 0.66f).coerceIn(0f, 1f)
                val lv = 1f + lam * 1.6f + (if (z > 0.7f) 0.4f else 0f)
                put(c, px, py, lv.roundToInt().coerceIn(1, 4), size, am)
            }
            val hr = max(1, (rad / size * 0.17f).roundToInt())
            for (yy in -hr..hr) for (xx in -hr..hr) {
                val dd = hypot(xx.toFloat(), yy.toFloat()) / (hr + 0.5f)
                if (dd > 1.35f) continue
                put(c, gx + xx * size, gy + yy * size, if (dd < 0.55f) 5 else if (dd < 1f) 4 else 2, size, am)
            }
        }

        /** A pencil ring round [r]: wobbly, a little overshoot where the line closes, like the one in the GIF. */
        private fun buildRing(r: RectF): Path {
            val base = Path()
            val rad = min(r.height() / 2f, 16f * d)
            base.addRoundRect(r, rad, rad, Path.Direction.CW)
            val pm = PathMeasure(base, false)
            val len = max(1f, pm.length)
            val total = len * 1.10f
            val n = 80
            val pos = FloatArray(2)
            val tan = FloatArray(2)
            val pts = ArrayList<FloatArray>()
            for (i in 0..n) {
                val u = i.toFloat() / n
                val dist = u * total
                pm.getPosTan(dist % len, pos, tan)
                val over = max(0f, dist - len) / max(1f, total - len)
                val start = max(0f, 1f - u / 0.06f)
                val wob = sin(u * 19f) * 1.0f * d + sin(u * 6f + 1f) * 1.5f * d + over * 4.2f * d - start * 2.2f * d
                pts.add(floatArrayOf(pos[0] + tan[1] * wob, pos[1] - tan[0] * wob))
            }
            val p = Path()
            p.moveTo(pts[0][0], pts[0][1])
            for (i in 1 until pts.size - 1) {
                p.quadTo(pts[i][0], pts[i][1], (pts[i][0] + pts[i + 1][0]) / 2f, (pts[i][1] + pts[i + 1][1]) / 2f)
            }
            p.lineTo(pts[pts.size - 1][0], pts[pts.size - 1][1])
            return p
        }

        private fun strokeRing(c: Canvas, p: Path, fade: Float) {
            line.style = Paint.Style.STROKE
            line.color = 0xFF032722.toInt(); line.alpha = (150f * fade).toInt(); line.strokeWidth = 6.6f * d
            c.drawPath(p, line)
            line.color = ACC; line.alpha = (42f * fade).toInt(); line.strokeWidth = 11f * d
            c.drawPath(p, line)
            line.color = ACC; line.alpha = (80f * fade).toInt(); line.strokeWidth = 7.4f * d
            c.drawPath(p, line)
            line.color = ACC; line.alpha = (255f * fade).toInt(); line.strokeWidth = 3.4f * d
            c.drawPath(p, line)
            line.color = 0xFFEFFFFA.toInt(); line.alpha = (210f * fade).toInt(); line.strokeWidth = 1.1f * d
            c.drawPath(p, line)
        }

        private fun drawGuide(c: Canvas, now: Long) {
            val rr = ringRect ?: return
            var fade = 1f
            if (gEnding) {
                fade = 1f - (now - gEndT0) / 260f
                if (fade <= 0f) {
                    guideOn = false
                    gEnding = false
                    ringRect = null
                    ring = null
                    return
                }
            }
            val kk = ((now - ringStart).toFloat() / ringDur).coerceIn(0f, 1f)
            val rp = ring
            if (rp != null && kk > 0f) {
                val seg = Path()
                val pm = PathMeasure(rp, false)
                pm.getSegment(0f, pm.length * easeOut(kk), seg, true)
                strokeRing(c, seg, fade)
            }

            // the tag that names the thing, with a stepped pixel shadow
            if (gLabel.isNotBlank() && kk > 0.3f) {
                val pk = ((kk - 0.3f) / 0.35f).coerceIn(0f, 1f)
                tp.textSize = 12f * d
                val tw = tp.measureText(gLabel)
                val fm = tp.fontMetrics
                val bw = tw + 14f * d
                val bh = (fm.descent - fm.ascent) + 8f * d
                val left = (rr.left - 2f * d).coerceIn(4f * d, max(4f * d, sw() - bw - 4f * d))
                var top = rr.top - bh * 0.62f
                if (top < 6f * d) top = rr.bottom - bh * 0.38f
                val sc = 0.7f + 0.3f * pk
                c.save()
                c.scale(sc, sc, left, top + bh / 2f)
                paint.style = Paint.Style.FILL
                paint.color = 0xFF021512.toInt(); paint.alpha = (200f * fade * pk).toInt()
                c.drawRoundRect(left + 2f * d, top + 2f * d, left + bw + 2f * d, top + bh + 2f * d, 3f * d, 3f * d, paint)
                paint.color = ACC; paint.alpha = (255f * fade * pk).toInt()
                c.drawRoundRect(left, top, left + bw, top + bh, 3f * d, 3f * d, paint)
                tp.color = 0xFF03241E.toInt(); tp.alpha = (255f * fade * pk).toInt()
                c.drawText(gLabel, left + 7f * d, top + 4f * d - fm.ascent, tp)
                c.restore()
            }

            // the caption pill, one step at a time
            if (gCaption.isNotBlank()) {
                val ca = (((now - gT0) / 260f).coerceIn(0f, 1f)) * fade
                tp.textSize = 13.5f * d
                val maxW = min(sw() - 32f * d, 420f * d).toInt().coerceAtLeast(160)
                val inner = maxW - (28f * d).toInt()
                val lay = StaticLayout.Builder.obtain(gCaption, 0, gCaption.length, tp, inner)
                    .setAlignment(Layout.Alignment.ALIGN_NORMAL).setLineSpacing(0f, 1.1f).build()
                val bw = lay.width + 28f * d
                val bh = lay.height + 20f * d
                val left = (sw() - bw) / 2f
                val bottomZone = sh() - 170f * d
                var top = sh() - 92f * d - bh
                if (rr.bottom > bottomZone - 10f * d) top = 54f * d
                val slide = (1f - ca) * 10f * d
                top += slide
                paint.style = Paint.Style.FILL
                paint.color = 0xFF000000.toInt(); paint.alpha = (110f * ca).toInt()
                c.drawRoundRect(left + 3f * d, top + 3f * d, left + bw + 3f * d, top + bh + 3f * d, 8f * d, 8f * d, paint)
                paint.color = 0xFF051A16.toInt(); paint.alpha = (245f * ca).toInt()
                c.drawRoundRect(left, top, left + bw, top + bh, 8f * d, 8f * d, paint)
                line.style = Paint.Style.STROKE
                line.color = ACC; line.alpha = (255f * ca).toInt(); line.strokeWidth = 1.5f * d
                c.drawRoundRect(left, top, left + bw, top + bh, 8f * d, 8f * d, line)
                tp.color = 0xFFD6FFF3.toInt(); tp.alpha = (255f * ca).toInt()
                c.save()
                c.translate(left + 14f * d, top + 10f * d)
                lay.draw(c)
                c.restore()
            }

            // keep clicking the spot until the real tap comes
            if (!gEnding && now >= nextDemo && kk >= 1f) {
                pressT0 = now
                nextDemo = now + 2100L
            }
        }

        // ------------------------------------------------------------ the frame

        override fun onDraw(c: Canvas) {
            super.onDraw(c)
            if (!alive) return
            getLocationOnScreen(loc)
            c.translate(-loc[0].toFloat(), -loc[1].toFloat())
            val now = SystemClock.uptimeMillis()
            val dt = (now - lastFrame).coerceIn(0L, 100L) / 1000f
            lastFrame = now
            val t = (now - t0) / 1000f
            var busy = false

            if (abs(a - wantA) > 0.01f) {
                a += (wantA - a) * min(1f, dt * 9f)
                busy = true
            } else a = wantA

            if (moving) {
                val k = ((now - mvT0).toFloat() / mvDur).coerceIn(0f, 1f)
                val e = ease(k)
                val u = 1f - e
                cx = u * u * mvFx + 2f * u * e * mvCx + e * e * mvTx
                cy = u * u * mvFy + 2f * u * e * mvCy + e * e * mvTy
                if (k >= 1f) moving = false
                busy = true
            }
            if (dragging) {
                val k = ((now - dgT0).toFloat() / dgDur).coerceIn(0f, 1f)
                cx = dgFx + (dgTx - dgFx) * k
                cy = dgFy + (dgTy - dgFy) * k
                if (k >= 1f) {
                    dragging = false
                    pressT0 = now
                }
                busy = true
            }
            if (morphing) {
                val k = ((now - morphT0).toFloat() / max(1L, morphDur)).coerceIn(0f, 1f)
                globeMix = 1f - ease(min(1f, k * 1.25f))
                if (k >= 1f) { morphing = false; globeMix = 0f }
                busy = true
            }
            val active = moving || dragging
            spin += dt * (if (active) 2.4f else 0.9f)

            if (active && cx >= 0f) trail.add(floatArrayOf(cx, cy, (now - t0).toFloat()))
            val nowRel = (now - t0).toFloat()
            var i = 0
            while (i < trail.size) {
                val p = trail[i]
                val age = nowRel - p[2]
                if (age > 380f) { trail.removeAt(i); continue }
                val k = 1f - age / 380f
                val gx = (p[0] / cell).roundToInt() * cell
                val gy = (p[1] / cell).roundToInt() * cell
                put(c, gx, gy, if (k > 0.66f) 3 else if (k > 0.33f) 2 else 1, cell * 0.95f, a)
                i++
            }
            if (trail.isNotEmpty()) busy = true

            if (guideOn) { drawGuide(c, now); busy = true }

            // press: ripple + LED burst
            val pe = (now - pressT0).toFloat()
            var pressScale = 1f
            if (pe in 0f..460f && cx >= 0f) {
                val k = pe / 460f
                val rad = (6f + 28f * easeOut(k)) * d
                line.style = Paint.Style.STROKE
                line.color = ACC; line.alpha = (230f * (1f - k) * a).toInt(); line.strokeWidth = (2.4f * (1f - k) + 0.8f) * d
                c.drawCircle(cx, cy, rad, line)
                for (j in 0 until 8) {
                    val ang = j * (PI.toFloat() / 4f) + 0.4f
                    val dist = (4f + 24f * easeOut(k)) * d
                    put(c, cx + cos(ang) * dist, cy + sin(ang) * dist, if (k < 0.5f) 5 else 3, cell * (1.1f - k * 0.7f), a)
                }
                if (pe < 150f) pressScale = 1f - 0.24f * sin(PI.toFloat() * pe / 150f)
                busy = true
            }

            if (cx >= 0f && a > 0.02f) {
                val gm = globeMix
                if (gm < 0.98f) drawReticle(c, pressScale, a * (1f - gm), active || pe in 0f..460f)
                if (gm > 0.02f) {
                    val bodyX = cx + 6f * cell
                    val bodyY = cy + 6f * cell
                    val rad = (11f + 12f * gm) * d
                    drawGlobe(c, bodyX, bodyY, rad, a * gm, t)
                }
            }

            if (alive && busy) postInvalidateOnAnimation()
        }
    }
}
