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
        settings.setAllowContentAccess(true); // photo choisie pour le scanner (adresse content://)
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (isSite(request.getUrl())) return false;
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
