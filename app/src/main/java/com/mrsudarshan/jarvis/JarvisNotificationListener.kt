package com.mrsudarshan.jarvis

import android.app.Notification
import android.content.Context
import android.provider.Settings
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONArray
import org.json.JSONObject

/**
 * Keeps the latest notifications Jarvis is allowed to see, so the model can read them with
 * the phone_read_notifications tool. Nothing leaves the phone except what the model asks for.
 */
class JarvisNotificationListener : NotificationListenerService() {

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        val s = sbn ?: return
        try {
            val n = s.notification ?: return
            val extras = n.extras ?: return
            val title = (extras.getCharSequence(Notification.EXTRA_TITLE) ?: "").toString().trim()
            val text = (extras.getCharSequence(Notification.EXTRA_TEXT)
                ?: extras.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: "").toString().trim()
            if (title.isEmpty() && text.isEmpty()) return
            if (s.packageName == packageName) return
            val app = try {
                packageManager.getApplicationLabel(
                    packageManager.getApplicationInfo(s.packageName, 0)
                ).toString()
            } catch (e: Exception) {
                s.packageName
            }
            val o = JSONObject()
                .put("app", app)
                .put("pkg", s.packageName)
                .put("title", title)
                .put("text", text.take(500))
                .put("time", s.postTime)
            synchronized(lock) {
                recent.removeAll { it.optString("pkg") == s.packageName && it.optString("title") == title && it.optString("text") == text }
                recent.add(0, o)
                while (recent.size > 150) recent.removeAt(recent.size - 1)
            }
        } catch (e: Exception) {
            // ignore unreadable notifications
        }
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification?) {
        // keep history: a notification the user dismissed is often still useful as context
    }

    companion object {
        private val lock = Any()
        private val recent = ArrayList<JSONObject>()

        /** true when the user switched on notification access for this app. */
        fun isEnabled(ctx: Context): Boolean {
            val flat = Settings.Secure.getString(
                ctx.contentResolver, "enabled_notification_listeners"
            ) ?: return false
            return flat.split(":").any { it.startsWith(ctx.packageName) || it.contains("/${ctx.packageName}.") }
        }

        fun recentJson(limit: Int = 30): String = synchronized(lock) {
            val a = JSONArray()
            val n = minOf(limit.coerceAtLeast(1), recent.size)
            for (i in 0 until n) a.put(recent[i])
            a.toString()
        }

        fun clear() = synchronized(lock) { recent.clear() }
    }
}
