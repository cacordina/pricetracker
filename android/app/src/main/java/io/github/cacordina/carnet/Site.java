package io.github.cacordina.carnet;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/** Le site, dans une WebView qui n'affiche que lui : tout autre lien s'ouvre dans le navigateur. */
final class Site {
    static final String ORIGIN = BuildConfig.ORIGIN;
    static final String URL = ORIGIN + "/pricetracker/";

    private static final String SCAN = "carnet:scan"; // lien du scanner du site (site/views/scan.js)

    private Site() {}

    static boolean isSite(Uri uri) {
        return ORIGIN.equals(uri.getScheme() + "://" + uri.getEncodedAuthority())
                && uri.getPath() != null && uri.getPath().startsWith("/pricetracker/");
    }

    @SuppressLint("SetJavaScriptEnabled")
    static WebView create(Context context) {
        WebView web = new WebView(context);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true); // session et cadre du site
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setUserAgentString(settings.getUserAgentString() + " CarnetLive/" + BuildConfig.VERSION_CODE); // le site propose alors l'essai de la caméra
        Brain brain = new Brain(context);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap icon) { brain.disconnect(); }

            @Override
            public void onPageFinished(WebView view, String url) { if (isSite(Uri.parse(url))) brain.connect(view); }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (isSite(request.getUrl())) return false;
                if (SCAN.equals(request.getUrl().toString())) {
                    if (request.hasGesture()) view.getContext().startActivity(new Intent(view.getContext(), ScanActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                    return true;
                }
                if ("https".equals(request.getUrl().getScheme())) {
                    try {
                        view.getContext().startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                    } catch (android.content.ActivityNotFoundException e) { /* pas de navigateur : rien à faire */ }
                }
                return true;
            }
        });
        return web;
    }
}
