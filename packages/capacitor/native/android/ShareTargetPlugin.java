package com.photoquest.app;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Receives media and links shared from other Android apps and uploads them to
 * the Photo Quest server.
 *
 * Intents are parsed in MainActivity.onNewIntent and queued here. The web layer
 * calls getPending() once the app has a configured server, then upload() per
 * item (native streaming avoids sending large files through the WebView
 * bridge), and remove() after each attempt.
 */
@CapacitorPlugin(name = "ShareTarget")
public class ShareTargetPlugin extends Plugin {

    private static final String KIND_FILE = "file";
    private static final String KIND_URL = "url";
    private static final Pattern URL_PATTERN = Pattern.compile("https?://[^\\s<>\"']+", Pattern.CASE_INSENSITIVE);
    private static final String SUPPORTED_EXTENSIONS =
        "jpg jpeg png gif webp bmp heic jfif mp4 mkv avi mov wmv flv webm m4v mpg mpeg 3gp ts";

    private static final List<ShareItem> PENDING = Collections.synchronizedList(new ArrayList<>());
    private static ShareTargetPlugin instance;

    @Override
    public void load() {
        instance = this;
    }

    /** Parse a share intent and queue its media files or http(s) links. */
    public static void handleIntent(Context context, Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) return;
        /* Re-opening the app from recents redelivers the original share intent;
           do not import the same item again. */
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;

        List<ShareItem> added = new ArrayList<>();
        String intentType = intent.getType();
        List<Uri> streams = getStreamUris(intent);
        for (Uri uri : streams) {
            addFileItem(context, uri, intentType, added);
        }
        if (added.isEmpty()) {
            CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
            addUrlItems(text, added);
        }
        if (added.isEmpty()) return;

        synchronized (PENDING) {
            PENDING.addAll(added);
        }
        ShareTargetPlugin plugin = instance;
        if (plugin != null) {
            JSObject data = new JSObject();
            data.put("count", added.size());
            plugin.notifyListeners("shareReceived", data);
        }
    }

    @SuppressWarnings("deprecation")
    private static List<Uri> getStreamUris(Intent intent) {
        List<Uri> uris = new ArrayList<>();
        if (Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())) {
            ArrayList<Uri> streams = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (streams != null) {
                for (Uri uri : streams) {
                    if (uri != null && !uris.contains(uri)) uris.add(uri);
                }
            }
        } else {
            Uri stream = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (stream != null) uris.add(stream);
        }
        ClipData clip = intent.getClipData();
        if (clip != null) {
            for (int i = 0; i < clip.getItemCount(); i++) {
                ClipData.Item item = clip.getItemAt(i);
                if (item == null) continue;
                Uri uri = item.getUri();
                if (uri != null && !uris.contains(uri)) uris.add(uri);
            }
        }
        return uris;
    }

    private static void addFileItem(Context context, Uri uri, String intentType, List<ShareItem> out) {
        ContentResolver resolver = context.getContentResolver();
        String mime = null;
        try {
            mime = resolver.getType(uri);
        } catch (Exception ignored) {}
        if (mime == null || mime.isEmpty() || "*/*".equals(mime)) mime = intentType;
        String rawName = queryDisplayName(resolver, uri);
        if (rawName == null || rawName.trim().isEmpty()) rawName = uri.getLastPathSegment();
        String name = ensureExtension(rawName, mime);
        long size = querySize(resolver, uri);
        out.add(new ShareItem(
            UUID.randomUUID().toString(), KIND_FILE, name, mime, size, uri.toString(), null
        ));
    }

    private static void addUrlItems(CharSequence text, List<ShareItem> out) {
        if (text == null) return;
        Matcher matcher = URL_PATTERN.matcher(text.toString());
        Set<String> seen = new HashSet<>();
        while (matcher.find()) {
            String url = trimTrailingPunctuation(matcher.group());
            if (!url.startsWith("http://") && !url.startsWith("https://")) continue;
            if (!seen.add(url)) continue;
            out.add(new ShareItem(UUID.randomUUID().toString(), KIND_URL, null, null, -1, null, url));
        }
    }

    private static String trimTrailingPunctuation(String url) {
        String trimmed = url;
        while (trimmed.length() > 0) {
            char last = trimmed.charAt(trimmed.length() - 1);
            if (")]},.;:!?'\"".indexOf(last) >= 0) {
                trimmed = trimmed.substring(0, trimmed.length() - 1);
            } else {
                break;
            }
        }
        return trimmed;
    }

    private static String queryDisplayName(ContentResolver resolver, Uri uri) {
        try (Cursor cursor = resolver.query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (index >= 0) return cursor.getString(index);
            }
        } catch (Exception ignored) {}
        return null;
    }

    private static long querySize(ContentResolver resolver, Uri uri) {
        try (Cursor cursor = resolver.query(uri, new String[] { OpenableColumns.SIZE }, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int index = cursor.getColumnIndex(OpenableColumns.SIZE);
                if (index >= 0 && !cursor.isNull(index)) return cursor.getLong(index);
            }
        } catch (Exception ignored) {}
        return -1;
    }

    private static String extensionOf(String name) {
        if (name == null) return "";
        int dot = name.lastIndexOf('.');
        if (dot < 0 || dot == name.length() - 1) return "";
        return name.substring(dot + 1).toLowerCase(Locale.US);
    }

    private static String ensureExtension(String rawName, String mime) {
        String name = rawName != null ? rawName.trim() : "";
        if (name.isEmpty()) name = "shared";
        String ext = extensionOf(name);
        boolean supported = !ext.isEmpty() && (" " + SUPPORTED_EXTENSIONS + " ").contains(" " + ext + " ");
        if (!supported && mime != null) {
            String mimeExt = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime);
            if (mimeExt != null && !mimeExt.isEmpty()) {
                name = name + "." + mimeExt.toLowerCase(Locale.US);
            }
        }
        return name;
    }

    private static boolean isMediaMime(String mime) {
        return mime != null && (mime.startsWith("image/") || mime.startsWith("video/"));
    }

    private static String fileNameFromUrl(String url) {
        String segment = null;
        try {
            segment = Uri.parse(url).getLastPathSegment();
        } catch (Exception ignored) {}
        if (segment == null || segment.trim().isEmpty()) return "shared";
        return segment;
    }

    @PluginMethod
    public void getPending(PluginCall call) {
        JSObject result = new JSObject();
        JSArray items = new JSArray();
        synchronized (PENDING) {
            for (ShareItem item : PENDING) {
                items.put(item.toJSObject());
            }
        }
        result.put("items", items);
        call.resolve(result);
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String id = call.getString("id");
        if (id != null) {
            synchronized (PENDING) {
                java.util.Iterator<ShareItem> it = PENDING.iterator();
                while (it.hasNext()) {
                    if (it.next().id.equals(id)) it.remove();
                }
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void upload(PluginCall call) {
        String id = call.getString("id");
        String uploadUrl = call.getString("uploadUrl");
        if (id == null || uploadUrl == null) {
            call.reject("Missing id or uploadUrl");
            return;
        }
        ShareItem item = null;
        synchronized (PENDING) {
            for (ShareItem candidate : PENDING) {
                if (candidate.id.equals(id)) {
                    item = candidate;
                    break;
                }
            }
        }
        if (item == null) {
            call.reject("Shared item is no longer available");
            return;
        }
        final ShareItem queuedItem = item;
        final Context context = getContext();
        new Thread(() -> {
            try {
                JSObject result = KIND_URL.equals(queuedItem.kind)
                    ? uploadUrlItem(queuedItem, uploadUrl)
                    : uploadFileItem(context, queuedItem, uploadUrl);
                call.resolve(result);
            } catch (Exception err) {
                String message = err.getMessage();
                call.reject(message != null && !message.isEmpty() ? message : "Upload failed", err);
            }
        }).start();
    }

    private static JSObject uploadFileItem(Context context, ShareItem item, String uploadUrl) throws IOException {
        Uri uri = Uri.parse(item.uri);
        InputStream stream = context.getContentResolver().openInputStream(uri);
        if (stream == null) throw new IOException("Could not open the shared file");
        try (InputStream input = stream) {
            return uploadStream(uploadUrl, item.name, item.mimeType, input);
        }
    }

    private static JSObject uploadUrlItem(ShareItem item, String uploadUrl) throws IOException {
        HttpURLConnection source = (HttpURLConnection) new URL(item.url).openConnection();
        source.setInstanceFollowRedirects(true);
        source.setConnectTimeout(15000);
        source.setReadTimeout(60000);
        source.setRequestProperty("User-Agent", "Photo Quest");
        try {
            int code = source.getResponseCode();
            if (code < 200 || code >= 300) {
                throw new IOException("Could not download link (HTTP " + code + ")");
            }
            String finalUrl = source.getURL().toString();
            String contentType = source.getContentType();
            String mime = contentType != null ? contentType.split(";")[0].trim().toLowerCase(Locale.US) : "";
            String rawName = fileNameFromUrl(finalUrl);
            if (!isMediaMime(mime)) {
                String guessed = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extensionOf(rawName));
                if (isMediaMime(guessed)) {
                    mime = guessed;
                } else {
                    throw new IOException("Only image and video links can be shared");
                }
            }
            String name = ensureExtension(rawName, mime);
            try (InputStream input = source.getInputStream()) {
                return uploadStream(uploadUrl, name, mime, input);
            }
        } finally {
            source.disconnect();
        }
    }

    private static JSObject uploadStream(
        String uploadUrl,
        String fileName,
        String mimeType,
        InputStream input
    ) throws IOException {
        String target = uploadUrl + (uploadUrl.contains("?") ? "&" : "?") + "fileName=" + Uri.encode(fileName);
        HttpURLConnection conn = (HttpURLConnection) new URL(target).openConnection();
        try {
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(120000);
            conn.setChunkedStreamingMode(64 * 1024);
            conn.setRequestProperty(
                "Content-Type",
                mimeType != null && !mimeType.isEmpty() ? mimeType : "application/octet-stream"
            );
            try (OutputStream output = conn.getOutputStream()) {
                byte[] buffer = new byte[64 * 1024];
                int read;
                while ((read = input.read(buffer)) != -1) {
                    output.write(buffer, 0, read);
                }
                output.flush();
            }
            return readResponse(conn);
        } finally {
            conn.disconnect();
        }
    }

    private static JSObject readResponse(HttpURLConnection conn) throws IOException {
        int code = conn.getResponseCode();
        InputStream stream = code >= 200 && code < 300 ? conn.getInputStream() : conn.getErrorStream();
        String body = "";
        if (stream != null) {
            try (InputStream input = stream) {
                ByteArrayOutputStream output = new ByteArrayOutputStream();
                byte[] buffer = new byte[8192];
                int read;
                while ((read = input.read(buffer)) != -1) {
                    output.write(buffer, 0, read);
                }
                body = new String(output.toByteArray(), StandardCharsets.UTF_8);
            }
        }
        if (code < 200 || code >= 300) {
            String message = null;
            try {
                message = new JSObject(body).getString("error");
            } catch (Exception ignored) {}
            if (message == null || message.isEmpty()) message = "Server responded with HTTP " + code;
            throw new IOException(message);
        }
        try {
            return body.isEmpty() ? new JSObject() : new JSObject(body);
        } catch (Exception err) {
            JSObject result = new JSObject();
            result.put("ok", true);
            return result;
        }
    }

    private static final class ShareItem {

        final String id;
        final String kind;
        final String name;
        final String mimeType;
        final long size;
        final String uri;
        final String url;

        ShareItem(
            String id,
            String kind,
            String name,
            String mimeType,
            long size,
            String uri,
            String url
        ) {
            this.id = id;
            this.kind = kind;
            this.name = name;
            this.mimeType = mimeType;
            this.size = size;
            this.uri = uri;
            this.url = url;
        }

        JSObject toJSObject() {
            JSObject object = new JSObject();
            object.put("id", id);
            object.put("kind", kind);
            if (name != null) object.put("name", name);
            if (mimeType != null) object.put("mimeType", mimeType);
            if (size > 0) object.put("size", size);
            if (url != null) object.put("url", url);
            return object;
        }
    }
}
