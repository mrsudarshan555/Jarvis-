package com.mrsudarshan.jarvis

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Shader
import android.view.View
import android.view.animation.LinearInterpolator
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.sin

/**
 * A soft light-green glow along all four edges of the screen. It sits in a full-screen,
 * touch-transparent overlay window and follows the assistant:
 *   idle      slow, faint breathing
 *   listening gentle pulse
 *   thinking  a light that runs around the edges
 *   speaking  beats with the voice
 */
class EdgeGlowView(ctx: Context) : View(ctx) {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private var top: Shader? = null
    private var bottom: Shader? = null
    private var left: Shader? = null
    private var right: Shader? = null
    private var thickness = 0f
    private var phase = 0f
    private var state = "idle"
    private var strength = 0.3f      // smoothed overall strength, so state changes fade instead of jump
    private val twoPi = (2 * PI).toFloat()

    private val anim = ValueAnimator.ofFloat(0f, 1f).apply {
        duration = 3600
        repeatCount = ValueAnimator.INFINITE
        interpolator = LinearInterpolator()
        addUpdateListener { phase = it.animatedFraction; invalidate() }
    }

    fun setOrbState(s: String) {
        state = when (s) { "listening", "thinking", "speaking" -> s; else -> "idle" }
    }

    override fun onAttachedToWindow() { super.onAttachedToWindow(); anim.start() }
    override fun onDetachedFromWindow() { anim.cancel(); super.onDetachedFromWindow() }

    override fun onSizeChanged(w: Int, h: Int, ow: Int, oh: Int) {
        super.onSizeChanged(w, h, ow, oh)
        thickness = resources.displayMetrics.density * 46f
        val c = 0xFF7CFFB2.toInt()
        val z = 0x007CFFB2
        top = LinearGradient(0f, 0f, 0f, thickness, c, z, Shader.TileMode.CLAMP)
        bottom = LinearGradient(0f, h.toFloat(), 0f, h - thickness, c, z, Shader.TileMode.CLAMP)
        left = LinearGradient(0f, 0f, thickness, 0f, c, z, Shader.TileMode.CLAMP)
        right = LinearGradient(w.toFloat(), 0f, w - thickness, 0f, c, z, Shader.TileMode.CLAMP)
    }

    /** brightness of one edge (0..1) for the current state; edge 0..3 = top, right, bottom, left */
    private fun level(edge: Int): Float {
        val p = phase * twoPi
        return when (state) {
            "listening" -> 0.55f + 0.2f * sin(p * 1f)
            "thinking" -> 0.45f + 0.4f * max(0f, sin(p * 1f - edge * (twoPi / 4f)))     // runs around the screen
            "speaking" -> 0.5f + 0.4f * abs(sin(p * 3.3f)) * abs(sin(p * 1.1f + 1f + edge * 0.35f))
            else -> 0.22f + 0.08f * sin(p * 0.5f + edge)
        }
    }

    override fun onDraw(canvas: Canvas) {
        val w = width.toFloat(); val h = height.toFloat()
        if (w <= 0f || h <= 0f) return
        val target = when (state) { "idle" -> 0.55f; else -> 1f }
        strength += (target - strength) * 0.08f
        fun edge(i: Int, s: Shader?, l: Float, t: Float, r: Float, b: Float) {
            paint.shader = s
            paint.alpha = (255f * (level(i) * strength).coerceIn(0f, 1f)).toInt()
            canvas.drawRect(l, t, r, b, paint)
        }
        edge(0, top, 0f, 0f, w, thickness)
        edge(1, right, w - thickness, 0f, w, h)
        edge(2, bottom, 0f, h - thickness, w, h)
        edge(3, left, 0f, 0f, thickness, h)
    }
}
