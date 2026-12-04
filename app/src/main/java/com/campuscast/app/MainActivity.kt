package com.campuscast.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.webkit.GeolocationPermissions
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject

class MainActivity : AppCompatActivity() {
    private lateinit var webView: WebView

    // Remembers the page's location request while Android asks the user for permission.
    private var pendingOrigin: String? = null
    private var pendingCallback: GeolocationPermissions.Callback? = null

    // Voice input: the phone's own speech recognizer, used because WebView has no Web Speech API.
    private var recognizer: SpeechRecognizer? = null
    private var pendingSpeech = false
    private var pendingLang: String? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        webView = WebView(this)
        setContentView(webView)
        val settings: WebSettings = webView.settings
        settings.javaScriptEnabled = true
        settings.allowFileAccess = true
        settings.domStorageEnabled = true
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
        webView.webViewClient = WebViewClient()
        // Lets the page use "Use my current location" (navigator.geolocation).
        webView.webChromeClient = object : WebChromeClient() {
            override fun onGeolocationPermissionsShowPrompt(
                origin: String?,
                callback: GeolocationPermissions.Callback?
            ) {
                if (hasLocationPermission()) {
                    callback?.invoke(origin, true, false)
                } else {
                    pendingOrigin = origin
                    pendingCallback = callback
                    ActivityCompat.requestPermissions(
                        this@MainActivity,
                        arrayOf(
                            Manifest.permission.ACCESS_FINE_LOCATION,
                            Manifest.permission.ACCESS_COARSE_LOCATION
                        ),
                        LOCATION_REQUEST_CODE
                    )
                }
            }
        }
        // Lets voice.js use the phone's speech recognizer as window.AndroidSpeech.
        webView.addJavascriptInterface(SpeechBridge(), "AndroidSpeech")
        webView.loadUrl("file:///android_asset/index.html")
    }

    private fun hasLocationPermission(): Boolean {
        return ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
    }

    // ---------------------------------------------------------------------------------------
    // Voice input
    // ---------------------------------------------------------------------------------------

    /** The methods the page can call. They arrive on a WebView thread, so each hops to the UI thread. */
    inner class SpeechBridge {
        @JavascriptInterface
        fun start(lang: String?) {
            runOnUiThread { startSpeech(lang) }
        }

        @JavascriptInterface
        fun stop() {
            runOnUiThread { recognizer?.stopListening() }
        }

        @JavascriptInterface
        fun cancel() {
            runOnUiThread { cancelSpeech(false) }
        }
    }

    /** Only the app's own bundled page may use the microphone. */
    private fun isTrustedPage(): Boolean {
        val url = webView.url
        return url != null && url.startsWith("file:///android_asset/")
    }

    private fun startSpeech(lang: String?) {
        if (!isTrustedPage()) {
            speechError("not-allowed")
            return
        }
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            speechError("service-unavailable")
            return
        }
        val granted = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED
        if (!granted) {
            // Android shows its own "Allow CampusCast to record audio?" dialog here.
            pendingSpeech = true
            pendingLang = lang
            ActivityCompat.requestPermissions(
                this,
                arrayOf(Manifest.permission.RECORD_AUDIO),
                AUDIO_REQUEST_CODE
            )
            return
        }
        beginSpeech(lang)
    }

    private fun beginSpeech(lang: String?) {
        cancelSpeech(true)
        val speech = SpeechRecognizer.createSpeechRecognizer(this)
        recognizer = speech
        speech.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {
                if (recognizer === speech) sendSpeech("start")
            }

            override fun onPartialResults(partialResults: Bundle?) {
                if (recognizer !== speech) return
                val text = firstResult(partialResults)
                if (text.isNotEmpty()) sendSpeech("result", text, false)
            }

            override fun onResults(results: Bundle?) {
                if (recognizer !== speech) return
                val text = firstResult(results)
                finishSpeech(speech)
                if (text.isNotEmpty()) sendSpeech("result", text, true)
                sendSpeech("end")
            }

            override fun onError(error: Int) {
                if (recognizer !== speech) return
                finishSpeech(speech)
                sendSpeech("error", "", false, errorCode(error))
                sendSpeech("end")
            }

            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(rmsdB: Float) {}
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {}
            override fun onEvent(eventType: Int, params: Bundle?) {}
        })
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            if (!lang.isNullOrBlank()) putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang)
        }
        speech.startListening(intent)
    }

    private fun firstResult(bundle: Bundle?): String {
        val list = bundle?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
        return list?.firstOrNull() ?: ""
    }

    /** Maps Android's error numbers to the same names the browser's Web Speech API uses. */
    private fun errorCode(error: Int): String {
        return when (error) {
            SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "no-speech"
            SpeechRecognizer.ERROR_AUDIO -> "audio-capture"
            SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "not-allowed"
            SpeechRecognizer.ERROR_NETWORK,
            SpeechRecognizer.ERROR_NETWORK_TIMEOUT,
            SpeechRecognizer.ERROR_SERVER -> "network"
            SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "busy"
            SpeechRecognizer.ERROR_CLIENT -> "aborted"
            12, 13 -> "language-not-supported"
            else -> "error-$error"
        }
    }

    private fun finishSpeech(speech: SpeechRecognizer) {
        if (recognizer === speech) recognizer = null
        try {
            speech.destroy()
        } catch (e: Exception) {
            // already released
        }
    }

    /** Stops listening without results. With silent = false the page is told that recognition ended. */
    private fun cancelSpeech(silent: Boolean) {
        val hadPending = pendingSpeech
        pendingSpeech = false
        val speech = recognizer
        recognizer = null
        if (speech != null) {
            try {
                speech.cancel()
                speech.destroy()
            } catch (e: Exception) {
                // already released
            }
        }
        if (!silent && (speech != null || hadPending)) sendSpeech("end")
    }

    private fun speechError(code: String) {
        sendSpeech("error", "", false, code)
        sendSpeech("end")
    }

    /** Sends an event to voice.js (window.campusSpeechEvent). */
    private fun sendSpeech(type: String, text: String = "", isFinal: Boolean = false, error: String = "") {
        val json = JSONObject()
            .put("type", type)
            .put("text", text)
            .put("isFinal", isFinal)
            .put("error", error)
        webView.post {
            webView.evaluateJavascript("window.campusSpeechEvent && window.campusSpeechEvent($json)", null)
        }
    }

    override fun onPause() {
        super.onPause()
        // Never keep the microphone open in the background. Only when it is actually listening:
        // Android's own permission dialog also pauses this activity, and must not cancel the request.
        if (recognizer != null) cancelSpeech(false)
    }

    override fun onDestroy() {
        cancelSpeech(true)
        super.onDestroy()
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == LOCATION_REQUEST_CODE) {
            pendingCallback?.invoke(pendingOrigin, hasLocationPermission(), false)
            pendingCallback = null
            pendingOrigin = null
        } else if (requestCode == AUDIO_REQUEST_CODE) {
            val granted = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
            if (pendingSpeech) {
                pendingSpeech = false
                if (granted) beginSpeech(pendingLang) else speechError("not-allowed")
            }
        }
    }

    companion object {
        private const val LOCATION_REQUEST_CODE = 1001
        private const val AUDIO_REQUEST_CODE = 1002
    }
}
