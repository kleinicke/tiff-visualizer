package de.kleinicke.visualizer;

import java.util.*;

/**
 * Viewer state kept for the IDE session, matching the VS Code extension's
 * session scope: each file's view (zoom, pan, dataset position) and the shared
 * per-format display settings. Every editor runs on its own loopback origin,
 * so browser storage cannot carry these between editors.
 */
final class ViewerSessionState {
    static final int MAX_BYTES = 256 * 1024;
    private static final int MAX_DOCUMENTS = 200;
    private static final Map<String, String> DOCUMENTS = new LinkedHashMap<>(16, 0.75f, true) {
        @Override protected boolean removeEldestEntry(Map.Entry<String, String> eldest) {
            return size() > MAX_DOCUMENTS;
        }
    };
    private static String formats;

    static synchronized String document(String key) { return DOCUMENTS.get(key); }
    static synchronized void document(String key, String json) { DOCUMENTS.put(key, json); }
    static synchronized String formats() { return formats; }
    static synchronized void formats(String json) { formats = json; }

    /** Accepts only a bounded JSON object; the content is the viewer's own and never interpreted here. */
    static boolean acceptable(String json) {
        String trimmed = json.strip();
        return trimmed.length() <= MAX_BYTES && trimmed.startsWith("{") && trimmed.endsWith("}");
    }

    /** The initial state as an inline script, with `<` escaped so the JSON cannot close the tag. */
    static String script(String key) {
        String document = document(key);
        String formats = formats();
        String json = "{\"document\":" + (document == null ? "null" : document)
            + ",\"formats\":" + (formats == null ? "null" : formats) + "}";
        return "<script>window.__scientificIdeState=" + json.replace("<", "\\u003c") + ";</script>";
    }

    static synchronized void clear() { DOCUMENTS.clear(); formats = null; }
    private ViewerSessionState() { }
}
