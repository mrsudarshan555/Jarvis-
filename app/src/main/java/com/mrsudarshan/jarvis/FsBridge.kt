package com.mrsudarshan.jarvis

import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/**
 * Whole-phone file access for the agent, the way Termux sees it: any folder the app is allowed to open.
 * With "All files access" switched on (Android 11+) that is all of shared storage (/storage/emulated/0 and SD cards);
 * without it, only the app's own folders. Other apps' private folders (/data/data/...) are never reachable
 * without root, for any app. Plain java.io, no Android classes, so it can be tested on its own.
 *
 * One entry point: op(json) -> json. Ops: list, stat, read, write, edit, mkdir, delete, move, copy, search.
 */
class FsBridge(private val home: File) {

    private val protectedPaths = setOf(
        "/", "/system", "/data", "/storage", "/storage/emulated", "/storage/emulated/0", "/sdcard", "/vendor", "/proc", "/dev"
    )

    fun op(json: String): String {
        return try {
            val b = JSONObject(json)
            run(b).toString()
        } catch (e: Exception) {
            fail(e.message ?: e.javaClass.simpleName).toString()
        }
    }

    private fun fail(msg: String): JSONObject = JSONObject().put("ok", false).put("error", msg)

    private fun resolve(p: String, cwd: File): File {
        val s = p.trim()
        val f = when {
            s.isEmpty() || s == "~" -> cwd
            s.startsWith("~/") -> File(home, s.substring(2))
            s.startsWith("/") -> File(s)
            else -> File(cwd, s)
        }
        return try { f.canonicalFile } catch (e: Exception) { f.absoluteFile }
    }

    private fun entry(f: File): JSONObject {
        return JSONObject()
            .put("name", f.name)
            .put("dir", f.isDirectory)
            .put("size", if (f.isDirectory) 0L else f.length())
            .put("modified", f.lastModified())
    }

    private fun looksBinary(bytes: ByteArray, n: Int): Boolean {
        val m = if (n < 4096) n else 4096
        for (i in 0 until m) if (bytes[i].toInt() == 0) return true
        return false
    }

    private fun run(b: JSONObject): JSONObject {
        val op = b.optString("op")
        val cwdIn = b.optString("cwd", "")
        val cwd = if (cwdIn.isEmpty()) home else resolve(cwdIn, home)
        val path = resolve(b.optString("path", ""), cwd)

        when (op) {
            "list" -> {
                if (!path.isDirectory) return fail("not a folder, or no permission: " + path.path)
                val names = path.listFiles() ?: return fail("cannot read this folder (no permission?): " + path.path)
                val hidden = b.optBoolean("hidden", false)
                val sorted = names.filter { hidden || !it.name.startsWith(".") }
                    .sortedWith(compareBy({ !it.isDirectory }, { it.name.lowercase() }))
                val arr = JSONArray()
                var count = 0
                for (f in sorted) {
                    if (count >= 1000) break
                    arr.put(entry(f))
                    count++
                }
                return JSONObject().put("ok", true).put("path", path.path).put("items", arr).put("truncated", sorted.size > 1000)
            }
            "stat" -> {
                if (!path.exists()) return fail("not found: " + path.path)
                return entry(path).put("ok", true).put("path", path.path)
            }
            "read" -> {
                if (!path.isFile) return fail("not a file, or no permission: " + path.path)
                val size = path.length()
                val offset = b.optLong("offset", 0L).coerceAtLeast(0L)
                val limit = b.optInt("limit", 200000).coerceIn(1, 1000000)
                val buf = ByteArray(limit)
                var got = 0
                path.inputStream().use { ins ->
                    ins.skip(offset)
                    while (got < limit) {
                        val r = ins.read(buf, got, limit - got)
                        if (r < 0) break
                        got += r
                    }
                }
                if (looksBinary(buf, got)) {
                    return fail("binary file ($size bytes); use run_command to inspect it").put("size", size)
                }
                var text = String(buf, 0, got, Charsets.UTF_8)
                val out = JSONObject().put("ok", true).put("path", path.path).put("size", size).put("offset", offset)
                val lines = b.optInt("lines", 0)
                if (lines > 0) {
                    val from = b.optInt("from", 1).coerceAtLeast(1)
                    val all = text.lines()
                    val sb = StringBuilder()
                    var i = from - 1
                    var shown = 0
                    while (i < all.size && shown < lines.coerceAtMost(2000)) {
                        if (shown > 0) sb.append('\n')
                        sb.append(i + 1).append('\t').append(all[i])
                        i++
                        shown++
                    }
                    text = sb.toString()
                    out.put("from", from)
                }
                return out.put("text", text).put("more", offset + got < size)
            }
            "write" -> {
                if (!b.has("content")) return fail("content is required")
                val content = b.optString("content", "")
                val parent = path.parentFile
                if (parent != null && !parent.isDirectory) parent.mkdirs()
                if (b.optBoolean("append", false)) path.appendText(content, Charsets.UTF_8)
                else path.writeText(content, Charsets.UTF_8)
                return JSONObject().put("ok", true).put("path", path.path).put("chars", content.length)
                    .put("appended", b.optBoolean("append", false))
            }
            "edit" -> {
                val old = b.optString("old", "")
                val new = b.optString("new", "")
                if (old.isEmpty()) return fail("old and new text are required (old must not be empty)")
                if (!path.isFile) return fail("not a file: " + path.path)
                val text = path.readText(Charsets.UTF_8)
                var n = 0
                var idx = text.indexOf(old)
                while (idx >= 0) {
                    n++
                    idx = text.indexOf(old, idx + old.length)
                }
                if (n == 0) return fail("the old text was not found; read the file again and copy it exactly")
                val all = b.optBoolean("all", false)
                if (n > 1 && !all) return fail("the old text appears $n times; add more surrounding lines or set all=true")
                val result = if (all) text.replace(old, new) else text.replaceFirst(old, new)
                path.writeText(result, Charsets.UTF_8)
                return JSONObject().put("ok", true).put("path", path.path).put("replaced", if (all) n else 1)
            }
            "mkdir" -> {
                if (!path.isDirectory && !path.mkdirs()) return fail("could not create the folder: " + path.path)
                return JSONObject().put("ok", true).put("path", path.path)
            }
            "delete" -> {
                if (protectedPaths.contains(path.path) || path.path == home.path || path.parent == "/") {
                    return fail("refusing to delete a protected folder: " + path.path)
                }
                if (!path.exists()) return fail("not found: " + path.path)
                if (path.isDirectory) {
                    val kids = path.list()
                    if (!b.optBoolean("recursive", false) && kids != null && kids.isNotEmpty()) {
                        return fail("folder is not empty; set recursive=true to delete it with everything inside")
                    }
                    if (!path.deleteRecursively()) return fail("could not delete everything in " + path.path)
                } else if (!path.delete()) return fail("could not delete " + path.path)
                return JSONObject().put("ok", true).put("path", path.path)
            }
            "move", "copy" -> {
                val toS = b.optString("to", "")
                if (toS.isEmpty()) return fail("to is required")
                if (!path.exists()) return fail("not found: " + path.path)
                var dst = resolve(toS, cwd)
                if (dst.isDirectory) dst = File(dst, path.name)
                val overwrite = b.optBoolean("overwrite", false)
                if (dst.exists() && !overwrite) return fail("target exists: " + dst.path + " (set overwrite=true)")
                val dp = dst.parentFile
                if (dp != null && !dp.isDirectory) dp.mkdirs()
                if (op == "move") {
                    if (!path.renameTo(dst)) {
                        path.copyRecursively(dst, overwrite)
                        path.deleteRecursively()
                    }
                } else {
                    path.copyRecursively(dst, overwrite)
                }
                return JSONObject().put("ok", true).put("from", path.path).put("to", dst.path)
            }
            "search" -> {
                if (!path.isDirectory) return fail("not a folder: " + path.path)
                val name = b.optString("name", "").lowercase()
                val text = b.optString("text", "")
                if (name.isEmpty() && text.isEmpty()) return fail("give name and/or text to search for")
                val limit = b.optInt("max", 60).coerceIn(1, 300)
                val skip = setOf(".git", "node_modules", "__pycache__", ".cache", "Android")
                val hits = JSONArray()
                var found = 0
                val stack = ArrayDeque<File>()
                stack.addLast(path)
                while (stack.isNotEmpty() && found < limit) {
                    val d = stack.removeLast()
                    val kids = d.listFiles() ?: continue
                    for (f in kids) {
                        if (found >= limit) break
                        if (f.isDirectory) {
                            if (!skip.contains(f.name)) stack.addLast(f)
                            continue
                        }
                        if (name.isNotEmpty() && !f.name.lowercase().contains(name)) continue
                        if (text.isEmpty()) {
                            hits.put(JSONObject().put("path", f.path))
                            found++
                            continue
                        }
                        if (f.length() > 2000000L) continue
                        try {
                            val bytes = f.readBytes()
                            if (looksBinary(bytes, bytes.size)) continue
                            val lines = String(bytes, Charsets.UTF_8).lines()
                            for (i in lines.indices) {
                                if (lines[i].contains(text)) {
                                    hits.put(JSONObject().put("path", f.path).put("line", i + 1).put("text", lines[i].trim().take(200)))
                                    found++
                                    if (found >= limit) break
                                }
                            }
                        } catch (e: Exception) {
                            // unreadable file: skip it
                        }
                    }
                }
                return JSONObject().put("ok", true).put("path", path.path).put("hits", hits).put("partial", found >= limit)
            }
            else -> return fail("unknown op '$op'")
        }
    }
}
