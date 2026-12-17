package io.github.hexerw0lf.awcompanion;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageInfo;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Message;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class MainActivity extends Activity {
    static final String HOME = "https://aniworld.to/";
    static final String REPO = "HexerW0lf/aniworld-companion";
    static final String SCRIPT_URL = "https://raw.githubusercontent.com/" + REPO + "/main/aniworld-companion.user.js";
    static final String RELEASES_API = "https://api.github.com/repos/" + REPO + "/releases/latest";
    static final String APK_URL = "https://github.com/" + REPO + "/releases/latest/download/AniWorld-Companion.apk";
    /** Nur diese Server darf das Script über die App direkt ansprechen. */
    static final HashSet<String> API_HOSTS = new HashSet<>(Arrays.asList("graphql.anilist.co"));
    /** Diese Seiten werden bei Antippen im normalen Browser geöffnet statt geblockt. */
    static final String[] EXTERNAL_OK = { "anilist.co", "github.com" };

    // Stellt GM_xmlhttpRequest für das Userscript bereit (für AniList-Anfragen ohne CORS/CSP-Probleme).
    static final String BRIDGE_JS =
        "(function(){if(window.GM_xmlhttpRequest||!window.AWCNative)return;var cbs={},n=0;" +
        "window.__awcCb=function(id,status,text,headers){var o=cbs[id];delete cbs[id];if(!o)return;" +
        "if(status<0){o.onerror&&o.onerror({error:text});return;}" +
        "o.onload&&o.onload({status:status,responseText:text,responseHeaders:headers});};" +
        "window.GM_xmlhttpRequest=function(o){var id=String(++n);cbs[id]=o;" +
        "AWCNative.request(id,o.method||'GET',o.url,JSON.stringify(o.headers||{}),o.data||'');};" +
        "window.__awcApp=true;})();\n";

    static final String CLOSE_PANEL_JS =
        "(function(){var h=document.getElementById('awc-host');var r=h&&h.shadowRoot;" +
        "var p=r&&r.querySelector('.panel.open');if(p){r.querySelector('[data-close]').click();return 'closed';}return 'no';})()";

    WebView web;
    FrameLayout root, fullscreen;
    View customView;
    WebChromeClient.CustomViewCallback customCallback;
    AdBlocker blocker;
    SharedPreferences prefs;
    final ExecutorService io = Executors.newFixedThreadPool(3);
    final Handler ui = new Handler(Looper.getMainLooper());
    String injection;
    boolean documentStartScript;
    long lastToast;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        prefs = getSharedPreferences("awc", MODE_PRIVATE);
        blocker = new AdBlocker(this, prefs);
        blocker.loadAsync(io);

        root = new FrameLayout(this);
        root.setBackgroundColor(0xFF0F1016);
        web = new WebView(this);
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        fullscreen = new FrameLayout(this);
        fullscreen.setBackgroundColor(Color.BLACK);
        fullscreen.setVisibility(View.GONE);
        root.addView(fullscreen, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);

        setupWebView();
        if (state != null && web.restoreState(state) != null) {
            // Zustand wiederhergestellt
        } else {
            web.loadUrl(startUrl(getIntent()));
        }
        io.execute(this::updateScriptCache);
        io.execute(this::checkAppUpdate);
    }

    @SuppressLint({"SetJavaScriptEnabled", "JavascriptInterface"})
    void setupWebView() {
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setSupportMultipleWindows(true);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        // Ohne "; wv" sieht die Seite einen normalen Chrome – manche Seiten behandeln WebViews sonst anders.
        s.setUserAgentString(s.getUserAgentString().replace("; wv", ""));
        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(web, true);

        web.addJavascriptInterface(new Bridge(), "AWCNative");
        injection = BRIDGE_JS + loadUserscript();
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(web, injection,
                new HashSet<>(Arrays.asList("https://aniworld.to", "https://*.aniworld.to")));
            documentStartScript = true;
        }
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());
    }

    String startUrl(Intent intent) {
        Uri data = intent != null ? intent.getData() : null;
        if (data != null && isAniWorld(data.getHost())) return data.toString();
        return HOME;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (intent.getData() != null) web.loadUrl(startUrl(intent));
    }

    // ------------------------------------------------------------------ Navigation & Blocker

    static boolean isAniWorld(String host) {
        if (host == null) return false;
        host = host.toLowerCase(Locale.ROOT);
        return host.equals("aniworld.to") || host.endsWith(".aniworld.to");
    }

    static boolean isExternalOk(String host) {
        if (host == null) return false;
        host = host.toLowerCase(Locale.ROOT);
        for (String h : EXTERNAL_OK) if (host.equals(h) || host.endsWith("." + h)) return true;
        return false;
    }

    /** true = Navigation wurde abgefangen. */
    boolean handleMainFrameNavigation(Uri uri, boolean userGesture) {
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        if (scheme.equals("http") || scheme.equals("https")) {
            String host = uri.getHost();
            if (isAniWorld(host)) return false;
            if (userGesture && isExternalOk(host)) { openExternal(uri); return true; }
            if (userGesture) askOpenExternal(uri);
            else notifyBlocked("Weiterleitung blockiert: " + host);
            return true;
        }
        if (scheme.equals("about") || scheme.equals("blob") || scheme.equals("data") || scheme.equals("javascript")) return false;
        notifyBlocked("Sprung in andere App blockiert");
        return true;
    }

    void handlePopup(Uri uri) {
        String host = uri.getHost();
        if (isAniWorld(host)) web.loadUrl(uri.toString());
        else if (isExternalOk(host)) openExternal(uri);
        else notifyBlocked("Pop-up blockiert: " + (host == null ? uri.getScheme() : host));
    }

    void askOpenExternal(Uri uri) {
        if (isFinishing()) return;
        new AlertDialog.Builder(this)
            .setTitle("Externe Seite öffnen?")
            .setMessage("Die Seite will dich zu " + uri.getHost() + " schicken. Das ist oft Werbung.")
            .setNegativeButton("Abbrechen", null)
            .setPositiveButton("Im Browser öffnen", (d, w) -> openExternal(uri))
            .show();
    }

    void openExternal(Uri uri) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE));
        } catch (ActivityNotFoundException e) {
            toast("Keine App zum Öffnen gefunden");
        }
    }

    void notifyBlocked(String msg) {
        long now = System.currentTimeMillis();
        if (now - lastToast < 2500) return;
        lastToast = now;
        toast("🛡 " + msg);
    }

    void toast(String msg) {
        ui.post(() -> Toast.makeText(this, msg, Toast.LENGTH_SHORT).show());
    }

    class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
            if (!req.isForMainFrame()) return false; // Player-iframes in Ruhe lassen
            return handleMainFrameNavigation(req.getUrl(), req.hasGesture());
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
            if (req.isForMainFrame()) return null;
            return blocker.shouldBlock(req.getUrl()) ? AdBlocker.empty() : null;
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            // Fallback für alte WebView-Versionen ohne Document-Start-Scripts
            if (!documentStartScript && isAniWorld(Uri.parse(url).getHost())) view.evaluateJavascript(injection, null);
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (!documentStartScript && isAniWorld(Uri.parse(url).getHost())) view.evaluateJavascript(injection, null);
            CookieManager.getInstance().flush();
        }
    }

    class Chrome extends WebChromeClient {
        @Override
        public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
            if (!isUserGesture) { notifyBlocked("Pop-up blockiert"); return false; }
            // Ziel des Pop-ups herausfinden, ohne es wirklich zu öffnen
            final WebView probe = new WebView(MainActivity.this);
            final boolean[] done = { false };
            probe.setWebViewClient(new WebViewClient() {
                void take(Uri uri) {
                    if (done[0]) return;
                    done[0] = true;
                    handlePopup(uri);
                    ui.post(probe::destroy);
                }
                @Override
                public boolean shouldOverrideUrlLoading(WebView w, WebResourceRequest r) { take(r.getUrl()); return true; }
                @Override
                public void onPageStarted(WebView w, String url, Bitmap f) { w.stopLoading(); take(Uri.parse(url)); }
            });
            WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
            transport.setWebView(probe);
            resultMsg.sendToTarget();
            return true;
        }

        @Override
        public void onShowCustomView(View view, CustomViewCallback callback) {
            if (customView != null) { callback.onCustomViewHidden(); return; }
            customView = view;
            customCallback = callback;
            fullscreen.addView(view, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            fullscreen.setVisibility(View.VISIBLE);
            setSystemBarsHidden(true);
            setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
        }

        @Override
        public void onHideCustomView() { hideCustomViewDirect(); }
    }

    @SuppressWarnings("deprecation")
    void setSystemBarsHidden(boolean hidden) {
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = getWindow().getInsetsController();
            if (c == null) return;
            if (hidden) {
                c.hide(WindowInsets.Type.systemBars());
                c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            } else {
                c.show(WindowInsets.Type.systemBars());
            }
        } else {
            getWindow().getDecorView().setSystemUiVisibility(hidden
                ? View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                : 0);
        }
    }

    // ------------------------------------------------------------------ Zurück-Taste & Lebenszyklus

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (customView != null) { hideCustomViewDirect(); return; }
        web.evaluateJavascript(CLOSE_PANEL_JS, result -> {
            if ("\"closed\"".equals(result)) return;
            if (web.canGoBack()) web.goBack();
            else finish();
        });
    }

    void hideCustomViewDirect() {
        if (customView == null) return;
        fullscreen.removeView(customView);
        fullscreen.setVisibility(View.GONE);
        customView = null;
        setSystemBarsHidden(false);
        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        if (customCallback != null) customCallback.onCustomViewHidden();
        customCallback = null;
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onPause() {
        super.onPause();
        web.onPause();
        CookieManager.getInstance().flush();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
    }

    @Override
    protected void onDestroy() {
        io.shutdownNow();
        web.destroy();
        super.onDestroy();
    }

    // ------------------------------------------------------------------ Userscript laden & aktualisieren

    String loadUserscript() {
        String asset = readAsset("aniworld-companion.user.js");
        File cache = new File(getFilesDir(), "userscript.js");
        if (cache.exists()) {
            String cached = readFile(cache);
            if (cached != null && compareVersions(versionOf(cached), versionOf(asset)) > 0) return cached;
        }
        return asset == null ? "" : asset;
    }

    /** Holt die neueste Script-Version von GitHub; sie wird beim nächsten App-Start benutzt. */
    void updateScriptCache() {
        try {
            String remote = httpGet(SCRIPT_URL, null);
            if (remote == null || !remote.contains("==UserScript==")) return;
            String current = loadUserscript();
            if (compareVersions(versionOf(remote), versionOf(current)) > 0) {
                File tmp = new File(getFilesDir(), "userscript.tmp");
                try (OutputStream out = new FileOutputStream(tmp)) { out.write(remote.getBytes(StandardCharsets.UTF_8)); }
                tmp.renameTo(new File(getFilesDir(), "userscript.js"));
            }
        } catch (Exception ignored) { }
    }

    static String versionOf(String script) {
        if (script == null) return "0";
        Matcher m = Pattern.compile("@version\\s+([0-9.]+)").matcher(script);
        return m.find() ? m.group(1) : "0";
    }

    static int compareVersions(String a, String b) {
        String[] x = a.split("\\."), y = b.split("\\.");
        for (int i = 0; i < Math.max(x.length, y.length); i++) {
            int p = i < x.length ? parseIntSafe(x[i]) : 0, q = i < y.length ? parseIntSafe(y[i]) : 0;
            if (p != q) return Integer.compare(p, q);
        }
        return 0;
    }

    static int parseIntSafe(String s) {
        try { return Integer.parseInt(s); } catch (Exception e) { return 0; }
    }

    // ------------------------------------------------------------------ App-Update

    @SuppressWarnings("deprecation")
    long myVersionCode() {
        try {
            PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
            return Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
        } catch (Exception e) { return 0; }
    }

    void checkAppUpdate() {
        try {
            String json = httpGet(RELEASES_API, "application/vnd.github+json");
            if (json == null) return;
            String tag = new JSONObject(json).optString("tag_name", "");
            Matcher m = Pattern.compile("(\\d+)$").matcher(tag);
            if (!m.find()) return;
            long latest = Long.parseLong(m.group(1));
            if (latest <= myVersionCode() || prefs.getLong("skipUpdate", 0) == latest) return;
            ui.post(() -> {
                if (isFinishing()) return;
                new AlertDialog.Builder(this)
                    .setTitle("Update verfügbar")
                    .setMessage("Version 1." + latest + " ist da. Herunterladen und installieren?")
                    .setPositiveButton("Herunterladen", (d, w) -> openExternal(Uri.parse(APK_URL)))
                    .setNegativeButton("Später", null)
                    .setNeutralButton("Überspringen", (d, w) -> prefs.edit().putLong("skipUpdate", latest).apply())
                    .show();
            });
        } catch (Exception ignored) { }
    }

    // ------------------------------------------------------------------ Brücke zum Userscript

    class Bridge {
        @JavascriptInterface
        public void request(String id, String method, String url, String headersJson, String body) {
            io.execute(() -> {
                int status;
                String text;
                StringBuilder headers = new StringBuilder();
                HttpURLConnection c = null;
                try {
                    URL u = new URL(url);
                    if (!"https".equals(u.getProtocol()) || !API_HOSTS.contains(u.getHost())) throw new SecurityException("Host nicht erlaubt");
                    c = (HttpURLConnection) u.openConnection();
                    c.setConnectTimeout(15000);
                    c.setReadTimeout(30000);
                    c.setRequestMethod(method == null ? "GET" : method.toUpperCase(Locale.ROOT));
                    JSONObject h = new JSONObject(headersJson == null || headersJson.isEmpty() ? "{}" : headersJson);
                    for (Iterator<String> it = h.keys(); it.hasNext(); ) {
                        String k = it.next();
                        c.setRequestProperty(k, h.getString(k));
                    }
                    if (body != null && !body.isEmpty() && !"GET".equalsIgnoreCase(method)) {
                        c.setDoOutput(true);
                        try (OutputStream os = c.getOutputStream()) { os.write(body.getBytes(StandardCharsets.UTF_8)); }
                    }
                    status = c.getResponseCode();
                    InputStream is = status >= 400 ? c.getErrorStream() : c.getInputStream();
                    text = is == null ? "" : readAll(is);
                    for (Map.Entry<String, List<String>> e : c.getHeaderFields().entrySet()) {
                        if (e.getKey() != null) headers.append(e.getKey().toLowerCase(Locale.ROOT)).append(": ").append(String.join(", ", e.getValue())).append("\r\n");
                    }
                } catch (Exception ex) {
                    status = -1;
                    text = String.valueOf(ex.getMessage());
                } finally {
                    if (c != null) c.disconnect();
                }
                String js = "window.__awcCb&&window.__awcCb(" + JSONObject.quote(id) + "," + status + ","
                    + JSONObject.quote(text) + "," + JSONObject.quote(headers.toString()) + ")";
                ui.post(() -> web.evaluateJavascript(js, null));
            });
        }

        @JavascriptInterface public boolean getAdblock() { return blocker.enabled(); }
        @JavascriptInterface public void setAdblock(boolean on) { blocker.setEnabled(on); }
        @JavascriptInterface public int blockedCount() { return blocker.count(); }

        /** Bildschirm wach halten, solange ein langer Scan läuft. */
        @JavascriptInterface
        public void keepAwake(boolean on) {
            ui.post(() -> {
                if (on) getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }

        @JavascriptInterface
        public void shareText(String title, String text) {
            ui.post(() -> {
                Intent send = new Intent(Intent.ACTION_SEND).setType("text/plain")
                    .putExtra(Intent.EXTRA_SUBJECT, title).putExtra(Intent.EXTRA_TEXT, text);
                startActivity(Intent.createChooser(send, title));
            });
        }
    }

    // ------------------------------------------------------------------ Hilfsfunktionen

    String readAsset(String name) {
        try (InputStream in = getAssets().open(name)) { return readAll(in); } catch (Exception e) { return null; }
    }

    static String readFile(File f) {
        try (InputStream in = new FileInputStream(f)) { return readAll(in); } catch (Exception e) { return null; }
    }

    static String readAll(InputStream in) throws java.io.IOException {
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        byte[] buf = new byte[16384];
        int n;
        while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
        return bo.toString("UTF-8");
    }

    static String httpGet(String url, String accept) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        if (accept != null) c.setRequestProperty("Accept", accept);
        try {
            if (c.getResponseCode() != 200) return null;
            try (InputStream in = c.getInputStream()) { return readAll(in); }
        } finally {
            c.disconnect();
        }
    }
}
