package de.kleinicke.visualizer;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.*;
import java.net.*;
import java.nio.ByteBuffer;
import java.nio.channels.Channels;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.util.regex.Pattern;
import java.nio.file.*;
import java.nio.file.attribute.BasicFileAttributes;
import java.nio.file.attribute.FileTime;
import java.util.*;
import java.util.concurrent.*;

/** A per-editor, loopback-only origin exposing bundled assets and one selected file. */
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
            if (!"GET".equals(exchange.getRequestMethod())) {
                exchange.sendResponseHeaders(405, -1); return;
            }
            String path = exchange.getRequestURI().getPath();
            if (!path.startsWith(prefix)) { exchange.sendResponseHeaders(404, -1); return; }
            String relative = path.substring(prefix.length());
            if (relative.contains("..") || relative.contains("\\") || relative.contains("\0")) {
                exchange.sendResponseHeaders(404, -1); return;
            }
            exchange.getResponseHeaders().set("Cache-Control", "no-store");
            exchange.getResponseHeaders().set("X-Content-Type-Options", "nosniff");
            exchange.getResponseHeaders().set("Referrer-Policy", "no-referrer");
            exchange.getResponseHeaders().set("Content-Security-Policy",
                "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; " +
                "style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; " +
                "connect-src 'self' blob: data:; worker-src 'self' blob:; " +
                "object-src 'none'; frame-src 'none'; frame-ancestors 'none'; base-uri 'self'");
            if (relative.equals("source") || relative.equals("rows")) {
                serveSource(exchange, relative.equals("rows"));
                return;
            }
            if (relative.equals("filename")) {
                byte[] name = file.getFileName().toString().getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().set("Content-Type", "text/plain; charset=utf-8");
                exchange.sendResponseHeaders(200, name.length);
                exchange.getResponseBody().write(name);
                return;
            }
            String resource = "/viewers/" + relative;
            if (!relative.startsWith(kind + "/")) {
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
    private static final Pattern SINGLE_RANGE = Pattern.compile("bytes=([0-9]*)-([0-9]*)", Pattern.CASE_INSENSITIVE);

    // A detail request can arrive long after the preview. Keep the revision
    // opaque and local to this editor, including across atomic replacements.
    private record Revision(Object key, FileTime created, FileTime modified, long size) {}
    private Revision revision;
    private String etag;
    private synchronized String currentTag() throws IOException {
        var attrs = Files.readAttributes(file, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
        if (!attrs.isRegularFile()) throw new IOException("Selected file is no longer regular");
        var next = new Revision(attrs.fileKey(), attrs.creationTime(), attrs.lastModifiedTime(), attrs.size());
        if (!next.equals(revision)) {
            revision = next;
            etag = "\"" + UUID.randomUUID() + "\"";
        }
        return etag;
    }

    /** One selected file. Read only the requested bytes, including for the viewer's header probe. */
    private void serveSource(HttpExchange exchange, boolean rows) throws IOException {
        var headers = exchange.getResponseHeaders();
        headers.set("Content-Type", "application/octet-stream");
        if (!rows) headers.set("Accept-Ranges", "bytes");
        String tag = currentTag();
        String expected = exchange.getRequestHeaders().getFirst("If-Match");
        if (expected != null && !expected.equals(tag)) {
            exchange.sendResponseHeaders(412, -1); return;
        }
        try (FileChannel fileChannel = FileChannel.open(file, StandardOpenOption.READ, LinkOption.NOFOLLOW_LINKS)) {
            if (!tag.equals(currentTag())) { exchange.sendResponseHeaders(412, -1); return; }
            headers.set("ETag", tag);
            if (rows) {
                if (expected == null) { exchange.sendResponseHeaders(412, -1); return; }
                serveRows(exchange, fileChannel, tag);
                return;
            }
            long size = fileChannel.size();
            long start = 0, end = size - 1;
            var ranges = exchange.getRequestHeaders().get("Range");
            if (ranges != null) {
                var match = SINGLE_RANGE.matcher(ranges.get(0));
                try {
                    if (ranges.size() != 1 || !match.matches()) throw new NumberFormatException();
                    if (match.group(1).isEmpty()) {
                        start = Math.max(0, size - Long.parseLong(match.group(2)));
                    } else {
                        start = Long.parseLong(match.group(1));
                        if (!match.group(2).isEmpty()) end = Math.min(end, Long.parseLong(match.group(2)));
                    }
                    if (start > end) throw new NumberFormatException();
                } catch (NumberFormatException invalid) {
                    headers.set("Content-Range", "bytes */" + size);
                    exchange.sendResponseHeaders(416, -1);
                    return;
                }
                headers.set("Content-Range", "bytes " + start + "-" + end + "/" + size);
            }
            long length = end - start + 1;
            exchange.sendResponseHeaders(ranges == null ? 200 : 206, length == 0 ? -1 : length);
            if (length == 0) return;
            fileChannel.position(start);
            InputStream input = Channels.newInputStream(fileChannel);
            OutputStream output = exchange.getResponseBody();
            byte[] buffer = new byte[(int) Math.min(128 * 1024, length)];
            while (length > 0) {
                int read = input.read(buffer, 0, (int) Math.min(buffer.length, length));
                if (read < 0) throw new EOFException("Selected file shrank during transfer");
                // Leave the fixed-length response incomplete if the file changed during the read.
                if (read == length && !tag.equals(currentTag())) throw new IOException("Selected file changed");
                output.write(buffer, 0, read);
                length -= read;
            }
        }
    }

    // A raw crop is a sequence of equally spaced byte ranges. Pack the
    // requested spans before the loopback transfer. The renderer owns all
    // image layout decisions, including sample type and byte order.
    private static final Pattern ROWS = Pattern.compile("start=([0-9]+)&stride=([0-9]+)&width=([0-9]+)&count=([0-9]+)");

    private void serveRows(HttpExchange exchange, FileChannel channel, String tag) throws IOException {
        var match = ROWS.matcher(Objects.toString(exchange.getRequestURI().getRawQuery(), ""));
        long start;
        int stride, width, count;
        try {
            if (!match.matches() || exchange.getRequestHeaders().containsKey("Range")) throw new NumberFormatException();
            start = Long.parseLong(match.group(1));
            stride = Integer.parseInt(match.group(2));
            width = Integer.parseInt(match.group(3));
            count = Integer.parseInt(match.group(4));
            long span = (count - 1L) * stride + width;
            if (width <= 0 || width > stride || width > 128 * 1024 || count <= 0 || count > 8192
                    || span > 32L * 1024 * 1024 || start > channel.size() - span) {
                throw new NumberFormatException();
            }
        } catch (NumberFormatException invalid) {
            exchange.sendResponseHeaders(400, -1);
            return;
        }

        exchange.sendResponseHeaders(200, (long) width * count);
        int batch = Math.min(count, 128 * 1024 / width);
        ByteBuffer buffer = ByteBuffer.allocate(batch * width);
        for (int first = 0; first < count; first += batch) {
            buffer.clear();
            int rows = Math.min(batch, count - first);
            for (int i = 0; i < rows; i++) {
                buffer.limit((i + 1) * width);
                long pos = start + (long) (first + i) * stride;
                while (buffer.hasRemaining()) {
                    int read = channel.read(buffer, pos);
                    if (read <= 0) throw new EOFException("Incomplete selected file row");
                    pos += read;
                }
            }
            if (first + rows == count && !tag.equals(currentTag())) throw new IOException("Selected file changed");
            exchange.getResponseBody().write(buffer.array(), 0, buffer.position());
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
