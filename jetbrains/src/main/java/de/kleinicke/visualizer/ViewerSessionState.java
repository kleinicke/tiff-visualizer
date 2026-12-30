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
    private static long revision;

    static synchronized void document(String key, String json) { DOCUMENTS.put(key, json); }
    record Update(boolean saved, long revision, String current) {}

    /** A stale editor must reapply its changes to the current session first. */
    static synchronized Update update(String expected, String json) {
        if (expected != null && !expected.equals("\"" + revision + "\"")) {
            return new Update(false, revision, formats == null ? "{}" : formats);
        }
        formats = json;
        return new Update(true, ++revision, formats);
    }

    /** Accepts only a bounded JSON object; the content is the viewer's own and never interpreted here. */
    static boolean acceptable(String json) {
        String trimmed = json.strip();
        return trimmed.length() <= MAX_BYTES && trimmed.startsWith("{") && trimmed.endsWith("}");
    }

    /** Snapshot and revision travel together. Embed data without evaluating it as JavaScript. */
    static synchronized String script(String key) {
        String document = DOCUMENTS.get(key);
        String json = "{\"document\":" + (document == null ? "null" : document)
            + ",\"formats\":" + (formats == null ? "{}" : formats) + ",\"revision\":" + revision + "}";
        return "<script type=\"application/json\" id=\"scientific-ide-state\">"
            + json.replace("<", "\\u003c") + "</script>";
    }

    static synchronized void clear() { DOCUMENTS.clear(); formats = null; revision++; }
    private ViewerSessionState() { }
}
