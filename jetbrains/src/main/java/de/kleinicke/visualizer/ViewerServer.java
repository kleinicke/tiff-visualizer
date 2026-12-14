package de.kleinicke.visualizer;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;

/** A per-editor, loopback-only origin exposing bundled assets, one selected file and its image siblings. */
public final class ViewerServer implements AutoCloseable {
    private final HttpServer server;
    private final ExecutorService executor;
    private final Path file;
    private final String kind;
    private final String prefix = "/" + UUID.randomUUID() + "/";
    private final String authority;
    public ViewerServer(Path file, String kind) throws IOException {
        if (!"image".equals(kind)) throw new IllegalArgumentException("Unknown viewer");
        this.file = file.toRealPath();
        if (!Files.isRegularFile(this.file)) throw new IOException("Not a regular file");
        this.kind = kind;
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        authority = "127.0.0.1:" + server.getAddress().getPort();
        executor = Executors.newFixedThreadPool(2, runnable -> {
            Thread thread = new Thread(runnable, "scientific-viewer-http");
            thread.setDaemon(true);
            return thread;
        });
        server.setExecutor(executor);
        server.createContext("/", this::serve);
        server.start();
    }
    public String url() { return "http://" + authority + prefix + kind + "/index.html?host=jetbrains"; }
    private void serve(HttpExchange exchange) throws IOException {
        try (exchange) {
            if (!authority.equals(exchange.getRequestHeaders().getFirst("Host"))
                    || "cross-site".equals(exchange.getRequestHeaders().getFirst("Sec-Fetch-Site"))) {
                exchange.sendResponseHeaders(403, -1); return;
            }
            String path = exchange.getRequestURI().getPath();
            if (!path.startsWith(prefix)) { exchange.sendResponseHeaders(404, -1); return; }
            String relative = path.substring(prefix.length());
            if (relative.contains("..") || relative.contains("\\") || relative.contains("\0")) {
                exchange.sendResponseHeaders(404, -1); return;
            }
            if ("PUT".equals(exchange.getRequestMethod()) && relative.startsWith("state/")) {
                saveState(exchange, relative.substring("state/".length()));
                return;
            }
            if (!"GET".equals(exchange.getRequestMethod())) {
                exchange.sendResponseHeaders(405, -1); return;
            }
            exchange.getResponseHeaders().set("Cache-Control", "no-store");
            exchange.getResponseHeaders().set("X-Content-Type-Options", "nosniff");
            exchange.getResponseHeaders().set("Referrer-Policy", "no-referrer");
            exchange.getResponseHeaders().set("Content-Security-Policy",
                "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; " +
                "style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; " +
                "connect-src 'self' blob: data:; worker-src 'self' blob:; " +
                "object-src 'none'; frame-src 'none'; frame-ancestors 'none'; base-uri 'self'");
            if (relative.equals("source")) {
                exchange.getResponseHeaders().set("Content-Type", "application/octet-stream");
                try (InputStream input = Files.newInputStream(file)) {
                    exchange.sendResponseHeaders(200, 0);
                    input.transferTo(exchange.getResponseBody());
                }
                return;
            }
            if (relative.startsWith("sibling/")) {
                Path sibling = sibling(relative.substring("sibling/".length()));
                if (sibling == null) { exchange.sendResponseHeaders(404, -1); return; }
                sendFile(exchange, sibling);
                return;
            }
            if (relative.equals("filename")) {
                byte[] name = file.getFileName().toString().getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().set("Content-Type", "text/plain; charset=utf-8");
                exchange.sendResponseHeaders(200, name.length);
                exchange.getResponseBody().write(name);
                return;
            }
            if (relative.equals(kind + "/index.html")) {
                try (InputStream input = ViewerServer.class.getResourceAsStream("/viewers/" + relative)) {
                    if (input == null) { exchange.sendResponseHeaders(404, -1); return; }
                    String html = new String(input.readAllBytes(), StandardCharsets.UTF_8)
                        .replaceFirst("</head>", java.util.regex.Matcher.quoteReplacement(
                            ViewerSessionState.script(file.toString()) + "</head>"));
                    byte[] body = html.getBytes(StandardCharsets.UTF_8);
                    exchange.getResponseHeaders().set("Content-Type", mime(relative));
                    exchange.sendResponseHeaders(200, body.length);
                    exchange.getResponseBody().write(body);
                }
                return;
            }
            String resource = relative.equals("bridge.js") ? "/bridge.js" : "/viewers/" + relative;
            if (!relative.equals("bridge.js") && !relative.startsWith(kind + "/")) {
                exchange.sendResponseHeaders(404, -1); return;
            }
            try (InputStream input = ViewerServer.class.getResourceAsStream(resource)) {
                if (input == null) { exchange.sendResponseHeaders(404, -1); return; }
                exchange.getResponseHeaders().set("Content-Type", mime(relative));
                exchange.sendResponseHeaders(200, 0);
                input.transferTo(exchange.getResponseBody());
            }
        }
    }
    /** Same-origin page writes only: the viewer's view state or the shared per-format settings. */
    private void saveState(HttpExchange exchange, String target) throws IOException {
        if (!"same-origin".equals(exchange.getRequestHeaders().getFirst("Sec-Fetch-Site"))
                || !(target.equals("document") || target.equals("formats"))) {
            exchange.sendResponseHeaders(403, -1); return;
        }
        byte[] body = exchange.getRequestBody().readNBytes(ViewerSessionState.MAX_BYTES + 1);
        String json = new String(body, StandardCharsets.UTF_8);
        if (body.length > ViewerSessionState.MAX_BYTES || !ViewerSessionState.acceptable(json)) {
            exchange.sendResponseHeaders(413, -1); return;
        }
        if (target.equals("document")) ViewerSessionState.document(file.toString(), json.strip());
        else ViewerSessionState.formats(json.strip());
        exchange.sendResponseHeaders(204, -1);
    }
    private static final java.util.regex.Pattern RANGE = java.util.regex.Pattern.compile("bytes=(\\d+)-(\\d*)");
    /** Streams a file, answering a single `bytes=a-b` Range with 206 so the viewer reads only the planes it shows. */
    private static void sendFile(HttpExchange exchange, Path path) throws IOException {
        long size = Files.size(path);
        exchange.getResponseHeaders().set("Content-Type", "application/octet-stream");
        exchange.getResponseHeaders().set("Accept-Ranges", "bytes");
        String header = exchange.getRequestHeaders().getFirst("Range");
        var match = header == null ? null : RANGE.matcher(header.trim());
        if (match == null || !match.matches()) {
            try (InputStream input = Files.newInputStream(path)) {
                exchange.sendResponseHeaders(200, size);
                input.transferTo(exchange.getResponseBody());
            }
            return;
        }
        long start;
        long end;
        try {
            start = Long.parseLong(match.group(1));
            end = match.group(2).isEmpty() ? size - 1 : Math.min(Long.parseLong(match.group(2)), size - 1);
        } catch (NumberFormatException error) {
            start = size;
            end = -1;
        }
        if (start >= size || end < start) {
            exchange.getResponseHeaders().set("Content-Range", "bytes */" + size);
            exchange.sendResponseHeaders(416, -1);
            return;
        }
        long length = end - start + 1;
        exchange.getResponseHeaders().set("Content-Range", "bytes " + start + "-" + end + "/" + size);
        try (var channel = java.nio.channels.FileChannel.open(path, StandardOpenOption.READ)) {
            exchange.sendResponseHeaders(206, length);
            OutputStream output = exchange.getResponseBody();
            var buffer = java.nio.ByteBuffer.allocate((int) Math.min(length, 1 << 20));
            long position = start;
            while (position <= end) {
                buffer.clear().limit((int) Math.min(buffer.capacity(), end - position + 1));
                int read = channel.read(buffer, position);
                if (read <= 0) break;
                output.write(buffer.array(), 0, read);
                position += read;
            }
        }
    }
    /**
     * A multi-file OME-TIFF names its other members by plain file name. Serve only
     * those: a regular file in the opened file's own directory, with a registered
     * image suffix, reached without following a link out of that directory.
     */
    Path sibling(String name) {
        if (name.isEmpty() || name.startsWith(".") || name.contains("/") || name.contains("\\")
                || name.contains("\0") || ViewerFormats.kindForName(name) == null) return null;
        Path directory = file.getParent();
        if (directory == null) return null;
        try {
            Path candidate = directory.resolve(name);
            if (!directory.equals(candidate.getParent())) return null;
            Path real = candidate.toRealPath();
            if (!directory.equals(real.getParent()) || !Files.isRegularFile(real)) return null;
            return real;
        } catch (IOException | InvalidPathException error) {
            return null;
        }
    }
    private static String mime(String path) {
        String extension = path.substring(path.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        return switch (extension) {
            case "html" -> "text/html; charset=utf-8";
            case "js" -> "text/javascript; charset=utf-8";
            case "css" -> "text/css; charset=utf-8";
            case "json", "map" -> "application/json";
            case "wasm" -> "application/wasm";
            case "png" -> "image/png";
            case "svg" -> "image/svg+xml";
            default -> "application/octet-stream";
        };
    }
    @Override public void close() { server.stop(0); executor.shutdownNow(); }
}
