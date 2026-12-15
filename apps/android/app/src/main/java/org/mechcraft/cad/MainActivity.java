package org.mechcraft.cad;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;
import androidx.webkit.WebViewAssetLoader;
import java.io.ByteArrayInputStream;
import java.io.OutputStream;
import java.util.Objects;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Экспериментальная локальная оболочка; сеть приложению не разрешена. */
public final class MainActivity extends Activity {
    private static final String ORIGIN = "https://appassets.androidplatform.net";
    private static final int OPEN = 11, SAVE = 12, MAX_BYTES = 24 * 1024 * 1024;
    private WebView web;
    private ValueCallback<Uri[]> openCallback;
    private byte[] pendingFile;
    private boolean saving;
    private final ExecutorService fileWriter = Executors.newSingleThreadExecutor();

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        if ((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0) WebView.setWebContentsDebuggingEnabled(true);
        WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this)).build();
        web = new WebView(this);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        web.addJavascriptInterface(new SaveBridge(), "MechCraftAndroid");
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (Objects.equals(u.getScheme(), "https") && Objects.equals(u.getHost(), "appassets.androidplatform.net") && u.getPort() == -1) {
                    WebResourceResponse response = loader.shouldInterceptRequest(u);
                    if (response != null) {
                        if (u.getPath() != null && u.getPath().endsWith(".wasm")) response.setMimeType("application/wasm");
                        return response;
                    }
                }
                return new WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", java.util.Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                return !Objects.equals(u.getScheme(), "https") || !Objects.equals(u.getHost(), "appassets.androidplatform.net") || u.getPort() != -1 || !Objects.equals(u.getPath(), "/assets/www/index.html");
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (openCallback != null) openCallback.onReceiveValue(null);
                openCallback = callback;
                android.util.Log.i("MechCraft", "file chooser opened");
                try { startActivityForResult(params.createIntent(), OPEN); }
                catch (ActivityNotFoundException e) { openCallback.onReceiveValue(null); openCallback = null; toast("Не найден выбор файла"); }
                return true;
            }
        });
        setContentView(web);
        web.loadUrl(ORIGIN + "/assets/www/index.html");
    }

    private void toast(String message) { runOnUiThread(() -> Toast.makeText(this, message, Toast.LENGTH_LONG).show()); }

    // Только заранее заданные коды; произвольные строки не попадают в JavaScript.
    private void saveResult(String result, String message) {
        runOnUiThread(() -> {
            if (isFinishing() || isDestroyed()) return;
            Toast.makeText(this, message, Toast.LENGTH_LONG).show();
            if (web != null && (result.equals("saved") || result.equals("cancelled") || result.equals("error") || result.equals("busy"))) {
                web.evaluateJavascript("window.dispatchEvent(new CustomEvent('mechcraft-save-result',{detail:'" + result + "'}))", null);
            }
        });
    }

    private final class SaveBridge {
        @JavascriptInterface public void save(String filename, String mime, String encoded) {
            if (encoded == null || encoded.length() > ((MAX_BYTES + 2) / 3) * 4 || filename == null || filename.length() > 180) {
                saveResult("error", "Файл слишком большой для экспериментальной сборки (максимум 24 МиБ)"); return;
            }
            final byte[] data;
            try { data = Base64.decode(encoded, Base64.DEFAULT); }
            catch (IllegalArgumentException e) { saveResult("error", "Не удалось подготовить файл"); return; }
            if (data.length > MAX_BYTES) { saveResult("error", "Файл слишком большой (максимум 24 МиБ)"); return; }
            runOnUiThread(() -> {
                if (pendingFile != null || saving) { saveResult("busy", "Сначала завершите предыдущее сохранение"); return; }
                pendingFile = data;
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                    .setType(mime != null && mime.matches("[A-Za-z0-9.+-]+/[A-Za-z0-9.+-]+") ? mime : "application/octet-stream")
                    .putExtra(Intent.EXTRA_TITLE, filename.replaceAll("[/\\\\]", "_"));
                try { startActivityForResult(intent, SAVE); }
                catch (ActivityNotFoundException e) { pendingFile = null; saveResult("error", "Не найден диалог сохранения"); }
            });
        }
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == OPEN && openCallback != null) {
            Uri[] selected = WebChromeClient.FileChooserParams.parseResult(result, data);
            android.util.Log.i("MechCraft", "file chooser result=" + result + ", selected=" + (selected != null ? selected.length : 0));
            openCallback.onReceiveValue(selected);
            openCallback = null;
        } else if (request == SAVE) {
            byte[] bytes = pendingFile;
            pendingFile = null;
            if (result != RESULT_OK || data == null || data.getData() == null || bytes == null) { saveResult("cancelled", "Сохранение отменено"); return; }
            Uri destination = data.getData();
            saving = true;
            fileWriter.execute(() -> {
                boolean success = false;
                try {
                    try (OutputStream out = getContentResolver().openOutputStream(destination, "w")) {
                        if (out == null) throw new java.io.IOException("Нет доступа к файлу");
                        out.write(bytes);
                    }
                    success = true;
                } catch (Exception ignored) { /* Ошибка показывается пользователю без раскрытия пути. */ }
                final boolean done = success;
                runOnUiThread(() -> {
                    saving = false;
                    saveResult(done ? "saved" : "error", done ? "Файл сохранён" : "Не удалось сохранить файл");
                });
            });
        }
    }
    /** Android Back не должен закрывать модель без явного подтверждения. */
    @SuppressWarnings("deprecation")
    @Override public void onBackPressed() {
        new AlertDialog.Builder(this)
            .setTitle("Выйти из MechCraft CAD?")
            .setMessage("Несохранённые изменения могут быть потеряны. Сохраните проект перед выходом.")
            .setNegativeButton("Остаться", (dialog, which) -> dialog.dismiss())
            .setPositiveButton("Выйти", (dialog, which) -> finish())
            .show();
    }

    @Override protected void onDestroy() {
        if (openCallback != null) openCallback.onReceiveValue(null);
        pendingFile = null;
        fileWriter.shutdown();
        if (web != null) { web.removeJavascriptInterface("MechCraftAndroid"); web.destroy(); }
        super.onDestroy();
    }
}
