package com.mrsudarshan.jarvis

import android.graphics.Rect
import android.graphics.RectF
import android.os.Build
import android.os.Bundle
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray

/**
 * What the ink layer needs to know about the real screen, read from the accessibility tree: where text sits (so
 * windows go to calm space) and where a piece of text is (so a line can be drawn under it). Everything is returned in dp,
 * the same space the overlay page draws in.
 */
object InkScreen {
    private const val MAX_NODES = 700

    private fun box(x: Float, y: Float, w: Float, h: Float, d: Float): JSONArray =
        JSONArray().put((x / d).toDouble()).put((y / d).toDouble()).put((w / d).toDouble()).put((h / d).toDouble())

    /** Boxes of the text currently on screen, as [x, y, w, h] dp. */
    fun busyRects(root: AccessibilityNodeInfo?, d: Float, screenW: Int, screenH: Int): JSONArray {
        val out = JSONArray()
        if (root == null) return out
        var count = 0
        fun walk(n: AccessibilityNodeInfo?, depth: Int) {
            if (n == null || count > MAX_NODES || depth > 40) return
            count++
            if (n.isVisibleToUser) {
                val t = n.text?.toString() ?: n.contentDescription?.toString()
                if (!t.isNullOrBlank()) {
                    val r = Rect()
                    n.getBoundsInScreen(r)
                    val big = r.width() > screenW * 0.97f && r.height() > screenH * 0.6f
                    if (r.width() > 0 && r.height() > 0 && !big) out.put(box(r.left.toFloat(), r.top.toFloat(), r.width().toFloat(), r.height().toFloat(), d))
                }
            }
            for (i in 0 until n.childCount) walk(n.getChild(i), depth + 1)
        }
        try { walk(root, 0) } catch (e: Exception) {}
        return out
    }

    /** One box per line of [needle] on screen, [x, y, w, h] dp. Empty when the text is not there. */
    fun textRects(root: AccessibilityNodeInfo?, needle: String, d: Float): JSONArray {
        val out = JSONArray()
        if (root == null) return out
        val q = needle.trim()
        if (q.length < 2) return out
        // The whole phrase first, then its first few words (a long phrase can run across two views).
        val tries = LinkedHashSet<String>()
        tries.add(q)
        val words = q.split(Regex("\\s+"))
        if (words.size > 4) tries.add(words.take(4).joinToString(" "))
        for (s in tries) {
            val found = try { root.findAccessibilityNodeInfosByText(s) } catch (e: Exception) { null }
            if (found.isNullOrEmpty()) continue
            // the most specific view: the smallest one that is on screen
            val node = found.filter { it.isVisibleToUser }.minByOrNull { val r = Rect(); it.getBoundsInScreen(r); r.width().toLong() * r.height() } ?: continue
            val text = node.text?.toString() ?: ""
            val at = text.indexOf(s, ignoreCase = true)
            if (at >= 0 && Build.VERSION.SDK_INT >= 26) {
                val lines = lineRects(node, at, s.length)
                if (lines.isNotEmpty()) {
                    for (r in lines.take(6)) out.put(box(r.left, r.top, r.width(), r.height(), d))
                    return out
                }
            }
            val r = Rect()
            node.getBoundsInScreen(r)
            if (r.width() > 0 && r.height() > 0) {
                out.put(box(r.left.toFloat(), r.top.toFloat(), r.width().toFloat(), r.height().toFloat(), d))
                return out
            }
        }
        return out
    }

    /** The on-screen boxes of characters [start, start+len) of a text view, merged into one box per line. */
    @Suppress("DEPRECATION")
    private fun lineRects(node: AccessibilityNodeInfo, start: Int, len: Int): List<RectF> {
        if (Build.VERSION.SDK_INT < 26) return emptyList()
        val args = Bundle()
        args.putInt(AccessibilityNodeInfo.EXTRA_DATA_TEXT_CHARACTER_LOCATION_ARG_START_INDEX, start)
        args.putInt(AccessibilityNodeInfo.EXTRA_DATA_TEXT_CHARACTER_LOCATION_ARG_LENGTH, len)
        val ok = try { node.refreshWithExtraData(AccessibilityNodeInfo.EXTRA_DATA_TEXT_CHARACTER_LOCATION_KEY, args) } catch (e: Exception) { false }
        if (!ok) return emptyList()
        val arr = node.extras.getParcelableArray(AccessibilityNodeInfo.EXTRA_DATA_TEXT_CHARACTER_LOCATION_KEY) ?: return emptyList()
        val lines = ArrayList<RectF>()
        for (p in arr) {
            val c = p as? RectF ?: continue
            if (c.isEmpty) continue
            val last = lines.lastOrNull()
            // same line when the vertical middle falls inside the previous box
            if (last != null && c.centerY() > last.top && c.centerY() < last.bottom) last.union(c) else lines.add(RectF(c))
        }
        return lines
    }
}
