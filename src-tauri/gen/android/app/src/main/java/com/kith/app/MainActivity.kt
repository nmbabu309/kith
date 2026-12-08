package com.kith.app

import android.content.Intent
import android.os.Bundle
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import org.json.JSONObject

class MainActivity : TauriActivity() {
  private var activeWebView: WebView? = null
  private var pendingDeepLink: String? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    pendingDeepLink = intent?.dataString
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    val uri = intent.dataString ?: return
    pendingDeepLink = uri
    dispatchDeepLinkToWebView(uri)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    activeWebView = webView
    // Enable third-party storage/media playback cleanly for mobile WebRTC + Watch
    webView.settings.mediaPlaybackRequiresUserGesture = false
    pendingDeepLink?.let { dispatchDeepLinkToWebView(it) }
  }

  private fun dispatchDeepLinkToWebView(uri: String) {
    val webView = activeWebView ?: return
    val quoted = JSONObject.quote(uri)
    val js = "window.__KITH_DEEP_LINK__ = $quoted; window.dispatchEvent(new CustomEvent('kith_deep_link', { detail: $quoted }));"
    webView.post {
      webView.evaluateJavascript(js, null)
    }
  }
}
