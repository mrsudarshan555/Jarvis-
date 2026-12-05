package com.mrsudarshan.jarvis

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Bundle

/** Receives the PendingIntent result of a Termux RUN_COMMAND. */
class TermuxResultReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
        if (intent == null) { onResult?.invoke(null); return }
        val bundle: Bundle? = intent.getBundleExtra("result") ?: intent.extras
        onResult?.invoke(bundle)
    }

    companion object {
        @Volatile var onResult: ((Bundle?) -> Unit)? = null
    }
}
