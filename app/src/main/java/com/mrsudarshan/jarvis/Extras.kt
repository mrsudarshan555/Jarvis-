package com.mrsudarshan.jarvis

import android.Manifest
import android.annotation.SuppressLint
import android.app.NotificationManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.net.wifi.WifiManager
import android.os.BatteryManager
import android.os.Build
import android.os.Environment
import android.os.StatFs
import android.provider.AlarmClock
import android.provider.CalendarContract
import android.provider.CallLog
import android.provider.ContactsContract
import android.provider.MediaStore
import android.provider.Settings
import android.provider.Telephony
import android.telecom.TelecomManager
import android.view.KeyEvent
import android.widget.Toast
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * The phone actions that come after call / SMS / alarm / timer / torch / open app / volume.
 * Everything that opens another screen is "staged" like open_app: it starts once Jarvis has finished speaking
 * (or at once when the tool call says immediate). Answers go back through MainActivity.done().
 */
class Extras(private val a: MainActivity) {

    fun handle(id: String, name: String, o: JSONObject) {
        when (name) {
            "battery" -> battery(id)
            "brightness" -> brightness(id, o)
            "ringer" -> ringer(id, o)
            "open_settings" -> openSettings(id, o)
            "clipboard" -> clipboard(id, o)
            "open_url" -> openUrl(id, o)
            "web_search" -> stage(id, "Opening the search", Intent(Intent.ACTION_VIEW, Uri.parse("https://www.google.com/search?q=" + Uri.encode(o.optString("query")))))
            "compose_email" -> email(id, o)
            "share_text" -> shareText(id, o)
            "calendar_event" -> calendarEvent(id, o)
            "map" -> map(id, o)
            "location" -> location(id)
            "media" -> media(id, o)
            "youtube" -> youtube(id, o)
            "whatsapp" -> whatsapp(id, o)
            "find_contact" -> findContact(id, o)
            "save_contact" -> saveContact(id, o)
            "call_log" -> callLog(id, o)
            "call_control" -> callControl(id, o)
            "read_sms" -> readSms(id, o)
            "calendar_read" -> calendarRead(id, o)
            "device_info" -> deviceInfo(id)
            "network" -> network(id)
            "vibrate" -> vibrate(id, o)
            "app_info" -> appInfo(id, o)
            "battery_opt" -> batterySettings(id)
            "notification_settings" -> notifSettings(id)
            "list_apps" -> listApps(id, o)
            "uninstall_app" -> uninstall(id, o)
            "install_app" -> installApp(id, o)
            "storage" -> storage(id)
            "show_alarms" -> stage(id, "Opening the alarms", Intent(AlarmClock.ACTION_SHOW_ALARMS))
            "cancel_alarm" -> cancelAlarm(id, o)
            "camera" -> stage(id, "Opening the camera", Intent(MediaStore.INTENT_ACTION_STILL_IMAGE_CAMERA))
            else -> a.done(id, false, "Unknown phone action: $name")
        }
    }

    /** Start [intent] after Jarvis has spoken; [fallback] is tried when nothing can handle the first one. */
    private fun stage(id: String, what: String, intent: Intent, fallback: Intent? = null) {
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        fallback?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        a.pendingLaunch[id] = {
            try {
                a.startActivity(intent)
            } catch (e: Exception) {
                try {
                    if (fallback != null) a.startActivity(fallback) else throw e
                } catch (e2: Exception) {
                    Toast.makeText(a, "Couldn't open it: ${e2.message}", Toast.LENGTH_LONG).show()
                }
            }
        }
        a.done(id, true, "$what as soon as you finish speaking.", true)
    }

    private fun openNow(intent: Intent) {
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            a.startActivity(intent)
        } catch (e: Exception) {
            // the caller already told the user what to do
        }
    }

    // ---------------------------------------------------------------- device state

    private fun battery(id: String) {
        val st = a.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val level = st?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
        val scale = st?.getIntExtra(BatteryManager.EXTRA_SCALE, 100) ?: 100
        val pct = if (level >= 0 && scale > 0) level * 100 / scale else -1
        val status = st?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1
        val charging = status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL
        val temp = (st?.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0) ?: 0) / 10.0
        a.done(id, true, "Battery $pct%, ${if (charging) "charging" else "not charging"}, $temp degrees C.")
    }

    private fun storage(id: String) {
        val s = StatFs(Environment.getDataDirectory().path)
        val gb = 1024.0 * 1024.0 * 1024.0
        a.done(id, true, "Storage: %.1f GB free of %.1f GB.".format(Locale.US, s.availableBytes / gb, s.totalBytes / gb))
    }

    private fun brightness(id: String, o: JSONObject) {
        val cr = a.contentResolver
        val cur = try { Settings.System.getInt(cr, Settings.System.SCREEN_BRIGHTNESS) * 100 / 255 } catch (e: Exception) { -1 }
        val auto = try {
            Settings.System.getInt(cr, Settings.System.SCREEN_BRIGHTNESS_MODE) == Settings.System.SCREEN_BRIGHTNESS_MODE_AUTOMATIC
        } catch (e: Exception) { false }
        val level = o.optInt("level", -1)
        if (level < 0 && !o.has("auto")) {
            a.done(id, true, "Brightness $cur%${if (auto) " (auto mode)" else ""}.")
            return
        }
        if (!Settings.System.canWrite(a)) {
            openNow(Intent(Settings.ACTION_MANAGE_WRITE_SETTINGS, Uri.parse("package:${a.packageName}")))
            a.done(id, false, "StonicX needs the 'Modify system settings' permission first. That settings screen is open now; ask the user to allow it, then try again.")
            return
        }
        if (o.has("auto")) {
            Settings.System.putInt(cr, Settings.System.SCREEN_BRIGHTNESS_MODE,
                if (o.optBoolean("auto")) Settings.System.SCREEN_BRIGHTNESS_MODE_AUTOMATIC else Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL)
        }
        if (level >= 0) {
            Settings.System.putInt(cr, Settings.System.SCREEN_BRIGHTNESS_MODE, Settings.System.SCREEN_BRIGHTNESS_MODE_MANUAL)
            Settings.System.putInt(cr, Settings.System.SCREEN_BRIGHTNESS, level.coerceIn(0, 100) * 255 / 100)
        }
        a.done(id, true, if (level >= 0) "Brightness set to ${level.coerceIn(0, 100)}%." else "Auto brightness ${if (o.optBoolean("auto")) "on" else "off"}.")
    }

    private fun ringer(id: String, o: JSONObject) {
        val am = a.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val mode = o.optString("mode", "get")
        if (mode == "get") {
            val n = when (am.ringerMode) {
                AudioManager.RINGER_MODE_SILENT -> "silent"
                AudioManager.RINGER_MODE_VIBRATE -> "vibrate"
                else -> "normal"
            }
            a.done(id, true, "Ringer mode: $n.")
            return
        }
        val target = when (mode) {
            "normal" -> AudioManager.RINGER_MODE_NORMAL
            "vibrate" -> AudioManager.RINGER_MODE_VIBRATE
            "silent" -> AudioManager.RINGER_MODE_SILENT
            else -> {
                a.done(id, false, "mode must be normal, vibrate, silent or get.")
                return
            }
        }
        val nm = a.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        if (target != AudioManager.RINGER_MODE_NORMAL && !nm.isNotificationPolicyAccessGranted) {
            openNow(Intent(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS))
            a.done(id, false, "Android needs 'Do not disturb access' for StonicX before it can silence the phone. That screen is open now; ask the user to allow it, then try again.")
            return
        }
        am.ringerMode = target
        a.done(id, true, "Ringer set to $mode.")
    }

    private fun openSettings(id: String, o: JSONObject) {
        val page = o.optString("page", "settings")
        val i: Intent = when (page) {
            "wifi" -> Intent(Settings.ACTION_WIFI_SETTINGS)
            "bluetooth" -> Intent(Settings.ACTION_BLUETOOTH_SETTINGS)
            "hotspot" -> Intent("android.settings.TETHER_SETTINGS")
            "battery" -> Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
            "location" -> Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)
            "display" -> Intent(Settings.ACTION_DISPLAY_SETTINGS)
            "sound" -> Intent(Settings.ACTION_SOUND_SETTINGS)
            "accessibility" -> Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
            "apps" -> Intent(Settings.ACTION_APPLICATION_SETTINGS)
            "storage" -> Intent(Settings.ACTION_INTERNAL_STORAGE_SETTINGS)
            "airplane" -> Intent(Settings.ACTION_AIRPLANE_MODE_SETTINGS)
            "date" -> Intent(Settings.ACTION_DATE_SETTINGS)
            "nfc" -> Intent(Settings.ACTION_NFC_SETTINGS)
            "notifications" -> Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)
            "write_settings" -> Intent(Settings.ACTION_MANAGE_WRITE_SETTINGS, Uri.parse("package:${a.packageName}"))
            "dnd" -> Intent(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS)
            "this_app" -> Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${a.packageName}"))
            else -> Intent(Settings.ACTION_SETTINGS)
        }
        stage(id, "Opening the $page settings", i, Intent(Settings.ACTION_SETTINGS))
    }

    private fun clipboard(id: String, o: JSONObject) {
        val cm = a.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        if (o.optString("action") == "write") {
            cm.setPrimaryClip(ClipData.newPlainText("StonicX", o.optString("text")))
            a.done(id, true, "Copied to the clipboard.")
        } else {
            val clip = cm.primaryClip
            val t = if (clip != null && clip.itemCount > 0) clip.getItemAt(0).coerceToText(a).toString() else ""
            a.done(id, true, if (t.isEmpty()) "The clipboard is empty." else "Clipboard text: ${t.take(4000)}")
        }
    }

    // ---------------------------------------------------------------- links, mail, calendar, maps

    private fun openUrl(id: String, o: JSONObject) {
        var u = o.optString("url").trim()
        if (u.isEmpty()) {
            a.done(id, false, "No link was given.")
            return
        }
        if (!u.contains("://")) u = "https://$u"
        val uri = Uri.parse(u)
        if (uri.scheme != "http" && uri.scheme != "https") {
            a.done(id, false, "Only http and https links can be opened.")
            return
        }
        stage(id, "Opening the link", Intent(Intent.ACTION_VIEW, uri))
    }

    private fun email(id: String, o: JSONObject) {
        val i = Intent(Intent.ACTION_SENDTO, Uri.parse("mailto:"))
        val to = o.optString("to").trim()
        if (to.isNotEmpty()) i.putExtra(Intent.EXTRA_EMAIL, arrayOf(to))
        i.putExtra(Intent.EXTRA_SUBJECT, o.optString("subject"))
        i.putExtra(Intent.EXTRA_TEXT, o.optString("body"))
        stage(id, "Opening the email draft (the user presses send)", i)
    }

    private fun shareText(id: String, o: JSONObject) {
        val s = Intent(Intent.ACTION_SEND)
        s.type = "text/plain"
        s.putExtra(Intent.EXTRA_TEXT, o.optString("text"))
        stage(id, "Opening the share sheet", Intent.createChooser(s, null))
    }

    private fun calendarEvent(id: String, o: JSONObject) {
        val begin = o.optLong("begin", System.currentTimeMillis() + 3600000L)
        val end = o.optLong("end", begin + 3600000L)
        val i = Intent(Intent.ACTION_INSERT)
            .setData(CalendarContract.Events.CONTENT_URI)
            .putExtra(CalendarContract.Events.TITLE, o.optString("title"))
            .putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, begin)
            .putExtra(CalendarContract.EXTRA_EVENT_END_TIME, end)
            .putExtra(CalendarContract.Events.EVENT_LOCATION, o.optString("location"))
            .putExtra(CalendarContract.Events.DESCRIPTION, o.optString("description"))
        stage(id, "Opening the calendar event (the user presses save)", i)
    }

    private fun map(id: String, o: JSONObject) {
        val q = o.optString("query").trim()
        if (q.isEmpty()) {
            a.done(id, false, "No place was given.")
            return
        }
        val nav = o.optString("action", "show") == "navigate"
        val uri = if (nav) Uri.parse("google.navigation:q=" + Uri.encode(q)) else Uri.parse("geo:0,0?q=" + Uri.encode(q))
        val withMaps = Intent(Intent.ACTION_VIEW, uri).setPackage("com.google.android.apps.maps")
        val plain = Intent(Intent.ACTION_VIEW, Uri.parse("geo:0,0?q=" + Uri.encode(q)))
        stage(id, if (nav) "Starting navigation to $q" else "Opening the map for $q", withMaps, plain)
    }

    @SuppressLint("MissingPermission")
    private fun location(id: String) {
        a.ensure(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)) {
            if (!a.has(Manifest.permission.ACCESS_FINE_LOCATION) && !a.has(Manifest.permission.ACCESS_COARSE_LOCATION)) {
                a.done(id, false, "Location permission was denied.")
                return@ensure
            }
            Thread {
                try {
                    val lm = a.getSystemService(Context.LOCATION_SERVICE) as android.location.LocationManager
                    var best: android.location.Location? = null
                    for (p in lm.getProviders(true)) {
                        val l = lm.getLastKnownLocation(p) ?: continue
                        val b = best
                        if (b == null || l.time > b.time) best = l
                    }
                    val loc = best
                    if (loc == null) {
                        a.done(id, false, "There is no location fix yet. Ask the user to switch location on and open Maps once.")
                        return@Thread
                    }
                    var addr = ""
                    try {
                        if (android.location.Geocoder.isPresent()) {
                            @Suppress("DEPRECATION")
                            val l = android.location.Geocoder(a, Locale.getDefault()).getFromLocation(loc.latitude, loc.longitude, 1)
                            if (!l.isNullOrEmpty()) addr = l[0].getAddressLine(0) ?: ""
                        }
                    } catch (e: Exception) {
                        // no address, coordinates are enough
                    }
                    val age = (System.currentTimeMillis() - loc.time) / 60000
                    a.done(id, true, "Location %.5f,%.5f (accuracy %d m, %d min old)%s".format(
                        Locale.US, loc.latitude, loc.longitude, loc.accuracy.toInt(), age,
                        if (addr.isNotEmpty()) ", address: $addr" else ""))
                } catch (e: Exception) {
                    a.done(id, false, "Location failed: ${e.message}")
                }
            }.start()
        }
    }

    // ---------------------------------------------------------------- media, YouTube, WhatsApp

    private fun media(id: String, o: JSONObject) {
        val code = when (o.optString("action")) {
            "play_pause" -> KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE
            "play" -> KeyEvent.KEYCODE_MEDIA_PLAY
            "pause" -> KeyEvent.KEYCODE_MEDIA_PAUSE
            "next" -> KeyEvent.KEYCODE_MEDIA_NEXT
            "previous" -> KeyEvent.KEYCODE_MEDIA_PREVIOUS
            "stop" -> KeyEvent.KEYCODE_MEDIA_STOP
            else -> -1
        }
        if (code < 0) {
            a.done(id, false, "action must be play_pause, play, pause, next, previous or stop.")
            return
        }
        val am = a.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        am.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, code))
        am.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_UP, code))
        a.done(id, true, "Sent ${o.optString("action")} to the music player.")
    }

    private fun youtube(id: String, o: JSONObject) {
        val q = o.optString("query").trim()
        val uri = Uri.parse(if (q.isEmpty()) "https://www.youtube.com" else "https://www.youtube.com/results?search_query=" + Uri.encode(q))
        val yt = Intent(Intent.ACTION_VIEW, uri).setPackage("com.google.android.youtube")
        stage(id, if (q.isEmpty()) "Opening YouTube" else "Opening YouTube results for $q", yt, Intent(Intent.ACTION_VIEW, uri))
    }

    private fun whatsapp(id: String, o: JSONObject) {
        val msg = o.optString("message")
        a.resolveRecipient(id, o.optString("to")) { name, number ->
            var d = number.filter { it.isDigit() }
            val cc = o.optString("cc", "91").filter { it.isDigit() }
            d = when {
                number.trim().startsWith("+") -> d
                d.startsWith("00") -> d.drop(2)
                d.startsWith("0") -> cc + d.drop(1)
                d.length == 10 -> cc + d
                else -> d
            }
            val uri = Uri.parse("https://wa.me/$d" + if (msg.isNotBlank()) "?text=" + Uri.encode(msg) else "")
            val wa = Intent(Intent.ACTION_VIEW, uri).setPackage("com.whatsapp")
            stage(id, "Opening the WhatsApp chat with $name" +
                (if (msg.isNotBlank()) " with the message typed in but NOT sent; the user must press send, or use the screen tools to tap Send" else ""),
                wa, Intent(Intent.ACTION_VIEW, uri))
        }
    }

    // ---------------------------------------------------------------- contacts, calls

    private fun findContact(id: String, o: JSONObject) {
        val q = o.optString("name")
        a.ensure(arrayOf(Manifest.permission.READ_CONTACTS)) {
            if (!a.has(Manifest.permission.READ_CONTACTS)) {
                a.done(id, false, "Contacts permission was denied.")
                return@ensure
            }
            Thread {
                val hits = try { a.findContacts(q) } catch (e: Exception) { null }
                when {
                    hits == null -> a.done(id, false, "Couldn't read the contacts.")
                    hits.isEmpty() -> a.done(id, false, "No contact matches \"$q\". Try another spelling.")
                    else -> a.done(id, true, hits.take(5).joinToString("; ") { "${it.first}: ${it.second}" })
                }
            }.start()
        }
    }

    private fun saveContact(id: String, o: JSONObject) {
        val i = Intent(Intent.ACTION_INSERT, ContactsContract.Contacts.CONTENT_URI)
            .putExtra(ContactsContract.Intents.Insert.NAME, o.optString("name"))
            .putExtra(ContactsContract.Intents.Insert.PHONE, o.optString("number"))
        stage(id, "Opening the new contact (the user presses save)", i)
    }

    private fun callLog(id: String, o: JSONObject) {
        a.ensure(arrayOf(Manifest.permission.READ_CALL_LOG)) {
            if (!a.has(Manifest.permission.READ_CALL_LOG)) {
                a.done(id, false, "Call log permission was denied.")
                return@ensure
            }
            Thread {
                try {
                    val lim = o.optInt("limit", 8).coerceIn(1, 30)
                    val fmt = SimpleDateFormat("d MMM HH:mm", Locale.getDefault())
                    val lines = ArrayList<String>()
                    a.contentResolver.query(
                        CallLog.Calls.CONTENT_URI,
                        arrayOf(CallLog.Calls.NUMBER, CallLog.Calls.CACHED_NAME, CallLog.Calls.TYPE, CallLog.Calls.DATE, CallLog.Calls.DURATION),
                        null, null, CallLog.Calls.DATE + " DESC"
                    )?.use { c ->
                        while (c.moveToNext() && lines.size < lim) {
                            val kind = when (c.getInt(2)) {
                                CallLog.Calls.INCOMING_TYPE -> "incoming"
                                CallLog.Calls.OUTGOING_TYPE -> "outgoing"
                                CallLog.Calls.MISSED_TYPE -> "missed"
                                CallLog.Calls.REJECTED_TYPE -> "rejected"
                                else -> "other"
                            }
                            val who = c.getString(1)?.takeIf { it.isNotBlank() } ?: (c.getString(0) ?: "unknown")
                            lines.add("$kind, $who, ${fmt.format(Date(c.getLong(3)))}, ${c.getInt(4)}s")
                        }
                    }
                    a.done(id, true, if (lines.isEmpty()) "The call log is empty." else lines.joinToString("\n"))
                } catch (e: Exception) {
                    a.done(id, false, "Couldn't read the call log: ${e.message}")
                }
            }.start()
        }
    }

    @SuppressLint("MissingPermission")
    private fun callControl(id: String, o: JSONObject) {
        a.ensure(arrayOf(Manifest.permission.ANSWER_PHONE_CALLS)) {
            if (!a.has(Manifest.permission.ANSWER_PHONE_CALLS)) {
                a.done(id, false, "The permission to answer or end calls was denied.")
                return@ensure
            }
            val tm = a.getSystemService(Context.TELECOM_SERVICE) as TelecomManager
            when (o.optString("action")) {
                "answer" -> {
                    tm.acceptRingingCall()
                    a.done(id, true, "Answered the ringing call.")
                }
                "end" -> {
                    if (Build.VERSION.SDK_INT >= 28 && tm.endCall()) a.done(id, true, "Call ended.")
                    else a.done(id, false, "Couldn't end the call (needs Android 9 or newer and an active call).")
                }
                else -> a.done(id, false, "action must be answer or end.")
            }
        }
    }

    // ---------------------------------------------------------------- messages, calendar, device

    private fun readSms(id: String, o: JSONObject) {
        a.ensure(arrayOf(Manifest.permission.READ_SMS)) {
            if (!a.has(Manifest.permission.READ_SMS)) {
                a.done(id, false, "SMS permission was denied, so I can't read messages.")
                return@ensure
            }
            Thread {
                try {
                    val lim = o.optInt("limit", 8).coerceIn(1, 40)
                    val sent = o.optBoolean("sent", false)
                    val uri = if (sent) Telephony.Sms.Sent.CONTENT_URI else Telephony.Sms.Inbox.CONTENT_URI
                    val fmt = SimpleDateFormat("d MMM HH:mm", Locale.getDefault())
                    val lines = ArrayList<String>()
                    a.contentResolver.query(
                        uri,
                        arrayOf(Telephony.Sms.ADDRESS, Telephony.Sms.BODY, Telephony.Sms.DATE),
                        null, null, Telephony.Sms.DATE + " DESC"
                    )?.use { c ->
                        while (c.moveToNext() && lines.size < lim) {
                            val who = c.getString(0) ?: "unknown"
                            val body = (c.getString(1) ?: "").replace("\n", " ").take(240)
                            lines.add("${if (sent) "to" else "from"} $who: $body (${fmt.format(Date(c.getLong(2)))})")
                        }
                    }
                    a.done(id, true, if (lines.isEmpty()) "No messages found." else lines.joinToString("\n"))
                } catch (e: Exception) {
                    a.done(id, false, "Couldn't read messages: ${e.message}")
                }
            }.start()
        }
    }

    private fun calendarRead(id: String, o: JSONObject) {
        a.ensure(arrayOf(Manifest.permission.READ_CALENDAR)) {
            if (!a.has(Manifest.permission.READ_CALENDAR)) {
                a.done(id, false, "Calendar permission was denied.")
                return@ensure
            }
            Thread {
                try {
                    val days = o.optInt("days", 7).coerceIn(1, 60)
                    val begin = System.currentTimeMillis()
                    val end = begin + days * 86400000L
                    val builder = CalendarContract.Instances.CONTENT_URI.buildUpon()
                    android.content.ContentUris.appendId(builder, begin)
                    android.content.ContentUris.appendId(builder, end)
                    val fmt = SimpleDateFormat("EEE d MMM, HH:mm", Locale.getDefault())
                    val lines = ArrayList<String>()
                    a.contentResolver.query(
                        builder.build(),
                        arrayOf(CalendarContract.Instances.TITLE, CalendarContract.Instances.DTSTART,
                            CalendarContract.Instances.EVENT_LOCATION),
                        null, null, CalendarContract.Instances.DTSTART + " ASC"
                    )?.use { c ->
                        while (c.moveToNext() && lines.size < 40) {
                            val title = c.getString(0) ?: "(no title)"
                            val at = fmt.format(Date(c.getLong(1)))
                            val loc = c.getString(2)
                            lines.add("$at — $title" + (if (!loc.isNullOrBlank()) " at $loc" else ""))
                        }
                    }
                    a.done(id, true, if (lines.isEmpty()) "No events in the next $days days." else lines.joinToString("\n"))
                } catch (e: Exception) {
                    a.done(id, false, "Couldn't read the calendar: ${e.message}")
                }
            }.start()
        }
    }

    private fun deviceInfo(id: String) {
        try {
            val am = a.getSystemService(Context.ACTIVITY_SERVICE) as android.app.ActivityManager
            val mi = android.app.ActivityManager.MemoryInfo()
            am.getMemoryInfo(mi)
            val st = StatFs(Environment.getDataDirectory().path)
            val gb = 1024.0 * 1024.0 * 1024.0
            val pct = try {
                val b = a.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
                val lvl = b?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
                val sc = b?.getIntExtra(BatteryManager.EXTRA_SCALE, 100) ?: 100
                if (lvl >= 0) " · battery $lvl%" else ""
            } catch (e: Exception) { "" }
            a.done(id, true, "${Build.MANUFACTURER} ${Build.MODEL}, Android ${Build.VERSION.RELEASE} (SDK ${Build.VERSION.SDK_INT})" +
                " · RAM ${mi.availMem / 1048576L} MB free of ${mi.totalMem / 1048576L} MB" +
                " · storage %.1f GB free of %.1f GB".format(Locale.US, st.availableBytes / gb, st.totalBytes / gb) + pct +
                " · screen ${a.resources.displayMetrics.widthPixels}x${a.resources.displayMetrics.heightPixels}.")
        } catch (e: Exception) {
            a.done(id, false, "Couldn't read device info: ${e.message}")
        }
    }

    @SuppressLint("MissingPermission")
    private fun network(id: String) {
        try {
            val cm = a.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            val net = cm.activeNetwork
            val caps = cm.getNetworkCapabilities(net)
            val kind = when {
                caps == null -> "no connection"
                caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "WiFi"
                caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "mobile data"
                caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
                caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> "VPN"
                else -> "connected"
            }
            var wifi = ""
            try {
                val wm = a.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
                val info = wm.connectionInfo
                if (info != null && info.networkId != -1) wifi = " · WiFi network: " + (info.ssid ?: "").trim('"')
            } catch (e: Exception) { }
            val ips = ArrayList<String>()
            try {
                val nifs = java.net.NetworkInterface.getNetworkInterfaces()
                for (nif in java.util.Collections.list(nifs)) {
                    if (!nif.isUp || nif.isLoopback) continue
                    for (addr in java.util.Collections.list(nif.inetAddresses)) {
                        if (!addr.isLoopbackAddress && addr is java.net.Inet4Address) ips.add(addr.hostAddress ?: "")
                    }
                }
            } catch (e: Exception) { }
            a.done(id, true, "Network: $kind$wifi" + (if (ips.isNotEmpty()) " · IP " + ips.joinToString(", ") else "") + ".")
        } catch (e: Exception) {
            a.done(id, false, "Couldn't read the network: ${e.message}")
        }
    }

    private fun vibrate(id: String, o: JSONObject) {
        try {
            val v = a.getSystemService(Context.VIBRATOR_SERVICE) as android.os.Vibrator
            val ms = o.optInt("ms", 250).coerceIn(10, 3000)
            if (Build.VERSION.SDK_INT >= 26) {
                v.vibrate(android.os.VibrationEffect.createOneShot(ms.toLong(), android.os.VibrationEffect.DEFAULT_AMPLITUDE))
            } else @Suppress("DEPRECATION") v.vibrate(ms.toLong())
            a.done(id, true, "Vibrated for ${ms} ms.")
        } catch (e: Exception) {
            a.done(id, false, "Couldn't vibrate: ${e.message}")
        }
    }

    private fun appInfo(id: String, o: JSONObject) {
        val name = o.optString("name").trim()
        val found = bestApp(id, name)
        if (found == null) { a.done(id, false, "No installed app matches \"$name\"."); return }
        val (label, pkg) = found
        openNow(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$pkg")))
        a.done(id, true, "Opened the App info page for $label.")
    }

    private fun batterySettings(id: String) {
        openNow(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
        a.done(id, true, "Opened the battery optimization settings.")
    }

    private fun notifSettings(id: String) {
        try {
            openNow(Intent("android.settings.ACTION_NOTIFICATION_LISTENER_SETTINGS"))
        } catch (e: Exception) {
            openNow(Intent(Settings.ACTION_SETTINGS))
        }
        a.done(id, true, "Opened notification access settings. Switch on StonicX there and I can read your notifications.")
    }

    // ---------------------------------------------------------------- apps and alarms

    private fun apps(query: String): List<Triple<String, String, Int>> {
        val pm = a.packageManager
        val terms = listOf(a.norm(query))
        return pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), 0)
            .map {
                val label = it.loadLabel(pm).toString()
                Triple(it.activityInfo.packageName, label, if (query.isBlank()) 1 else a.score(label, terms))
            }
            .filter { it.third > 0 }
            .distinctBy { it.first }
    }

    private fun listApps(id: String, o: JSONObject) {
        val hits = apps(o.optString("query")).sortedBy { it.second.lowercase() }
        a.done(id, true, if (hits.isEmpty()) "No installed app matches." else hits.take(60).joinToString(", ") { it.second })
    }

    private fun bestApp(id: String, query: String): Pair<String, String>? {
        val hits = apps(query)
        val top = hits.maxOfOrNull { it.third }
        if (top == null) {
            a.done(id, false, "No installed app matches \"$query\".")
            return null
        }
        val best = hits.filter { it.third == top }
        if (best.size > 1) {
            a.done(id, false, "Several apps match \"$query\": ${best.take(5).joinToString { it.second }}. Ask the user which one.")
            return null
        }
        return best[0].first to best[0].second
    }

    private fun uninstall(id: String, o: JSONObject) {
        val app = bestApp(id, o.optString("name")) ?: return
        stage(id, "Opening the uninstall confirmation for ${app.second} (the user confirms)", Intent(Intent.ACTION_DELETE, Uri.parse("package:${app.first}")))
    }

    private fun installApp(id: String, o: JSONObject) {
        val q = Uri.encode(o.optString("name"))
        stage(id, "Opening the Play Store search for ${o.optString("name")}",
            Intent(Intent.ACTION_VIEW, Uri.parse("market://search?q=$q&c=apps")),
            Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/search?q=$q&c=apps")))
    }

    private fun cancelAlarm(id: String, o: JSONObject) {
        val label = o.optString("label").trim()
        val i = Intent(AlarmClock.ACTION_DISMISS_ALARM)
        if (label.isEmpty()) {
            i.putExtra(AlarmClock.EXTRA_ALARM_SEARCH_MODE, AlarmClock.ALARM_SEARCH_MODE_NEXT)
        } else {
            i.putExtra(AlarmClock.EXTRA_ALARM_SEARCH_MODE, AlarmClock.ALARM_SEARCH_MODE_LABEL)
            i.putExtra(AlarmClock.EXTRA_MESSAGE, label)
        }
        stage(id, "Cancelling the alarm", i)
    }
}
