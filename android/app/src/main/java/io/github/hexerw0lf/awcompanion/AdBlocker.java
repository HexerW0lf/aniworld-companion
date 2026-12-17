package io.github.hexerw0lf.awcompanion;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.webkit.WebResourceResponse;

import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Blockt Anfragen an Werbe-, Pop-under- und Tracking-Server – für die ganze App,
 * also auch innerhalb des Video-Players (VOE usw.), wo ein Userscript nicht hinkommt.
 *
 * Liste: eingebaute Werbenetzwerke + die öffentliche StevenBlack-Hosts-Liste
 * (wird einmal pro Woche aktualisiert und lokal gespeichert).
 */
public class AdBlocker {
    static final String HOSTS_URL = "https://raw.githubusercontent.com/StevenBlack/hosts/master/hosts";
    static final long REFRESH_MS = 7L * 24 * 3600 * 1000;

    // Typische Netzwerke für Pop-unders, Weiterleitungen und Banner auf Streaming-Seiten.
    static final String[] BUILTIN = {
        "doubleclick.net", "googlesyndication.com", "googleadservices.com", "adservice.google.com",
        "popads.net", "popcash.net", "propellerads.com", "propellerclick.com", "onclkds.com", "onclickads.net",
        "onclicka.com", "onclickalgo.com", "adsterra.com", "adsterratools.com", "highperformanceformat.com",
        "highcpmgate.com", "profitablegatecpm.com", "effectivegatecpm.com", "highrevenuegate.com",
        "exoclick.com", "exosrv.com", "exdynsrv.com", "juicyads.com", "trafficjunky.net", "clickadu.com",
        "hilltopads.net", "hilltopads.com", "a-ads.com", "adcash.com", "acscdn.com", "admaven.com",
        "ad-maven.com", "mgid.com", "revcontent.com", "yllix.com", "monetag.com", "galaksion.com",
        "richpush.co", "pushame.com", "adskeeper.com", "bidvertiser.com", "realsrv.com", "tsyndicate.com",
        "pemsrv.com", "magsrv.com", "adnxs.com", "criteo.com", "amazon-adsystem.com", "pubmatic.com",
        "rubiconproject.com", "openx.net", "smartadserver.com", "taboola.com", "outbrain.com",
        "scorecardresearch.com", "quantserve.com", "histats.com", "dolohen.com", "zeroredirect1.com",
        "adspyglass.com", "adtng.com", "ad-delivery.net", "popmyads.com", "clickaine.com", "adxadserv.com",
        "aclib.net", "dtscout.com", "dtscdn.com", "s.cpx.to", "betterads.co", "push-sdk.com", "pushnest.com",
        "notifpush.com", "inpagepush.com", "lijit.com", "33across.com", "sharethrough.com", "zedo.com",
    };

    // Diese Seiten werden nie geblockt, sonst funktioniert AniWorld oder die App nicht mehr.
    static final String[] NEVER = {
        "aniworld.to", "anilist.co", "github.com", "githubusercontent.com", "challenges.cloudflare.com",
        "cdnjs.cloudflare.com", "jsdelivr.net", "gstatic.com", "fonts.googleapis.com",
    };

    private final Context ctx;
    private final SharedPreferences prefs;
    private volatile Set<String> hosts;
    private final AtomicInteger blocked = new AtomicInteger();

    public AdBlocker(Context ctx, SharedPreferences prefs) {
        this.ctx = ctx;
        this.prefs = prefs;
        Set<String> s = new HashSet<>();
        Collections.addAll(s, BUILTIN);
        hosts = s;
    }

    public boolean enabled() { return prefs.getBoolean("adblock", true); }
    public void setEnabled(boolean on) { prefs.edit().putBoolean("adblock", on).apply(); }
    public int count() { return blocked.get(); }

    public boolean shouldBlock(Uri uri) {
        if (!enabled() || uri == null) return false;
        String host = uri.getHost();
        if (host == null || host.isEmpty()) return false;
        host = host.toLowerCase(Locale.ROOT);
        for (String n : NEVER) {
            if (host.equals(n) || host.endsWith("." + n)) return false;
        }
        Set<String> h = hosts;
        String cur = host;
        while (true) {
            if (h.contains(cur)) {
                blocked.incrementAndGet();
                return true;
            }
            int dot = cur.indexOf('.');
            if (dot < 0 || cur.indexOf('.', dot + 1) < 0) return false; // nur noch "domain.tld" übrig
            cur = cur.substring(dot + 1);
        }
    }

    public static WebResourceResponse empty() {
        return new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
    }

    /** Lädt die gespeicherte Liste und aktualisiert sie im Hintergrund, wenn sie älter als eine Woche ist. */
    public void loadAsync(ExecutorService io) {
        io.execute(() -> {
            File f = new File(ctx.getFilesDir(), "hosts.txt");
            if (f.exists()) {
                try (InputStream in = new FileInputStream(f)) { merge(parse(in)); } catch (Exception ignored) { }
            }
            if (!f.exists() || System.currentTimeMillis() - f.lastModified() > REFRESH_MS) {
                try {
                    HttpURLConnection c = (HttpURLConnection) new URL(HOSTS_URL).openConnection();
                    c.setConnectTimeout(15000);
                    c.setReadTimeout(30000);
                    if (c.getResponseCode() == 200) {
                        File tmp = new File(ctx.getFilesDir(), "hosts.tmp");
                        try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(tmp)) {
                            byte[] buf = new byte[16384];
                            int n;
                            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                        }
                        Set<String> parsed;
                        try (InputStream in = new FileInputStream(tmp)) { parsed = parse(in); }
                        if (parsed.size() > 1000 && tmp.renameTo(f)) merge(parsed);
                    }
                    c.disconnect();
                } catch (Exception ignored) { }
            }
        });
    }

    private void merge(Set<String> extra) {
        Set<String> s = new HashSet<>(extra);
        Collections.addAll(s, BUILTIN);
        hosts = s;
    }

    private static Set<String> parse(InputStream in) throws Exception {
        Set<String> out = new HashSet<>();
        BufferedReader r = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8));
        String line;
        while ((line = r.readLine()) != null) {
            line = line.trim();
            if (line.isEmpty() || line.charAt(0) == '#') continue;
            String[] p = line.split("\\s+");
            if (p.length < 2) continue;
            if (!p[0].equals("0.0.0.0") && !p[0].equals("127.0.0.1")) continue;
            String host = p[1].toLowerCase(Locale.ROOT);
            if (host.equals("localhost") || host.equals("0.0.0.0") || host.indexOf('.') < 0) continue;
            out.add(host);
        }
        return out;
    }
}
