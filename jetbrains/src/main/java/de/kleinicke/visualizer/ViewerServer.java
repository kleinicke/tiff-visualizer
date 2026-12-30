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

/** A per-editor, loopback-only origin exposing bundled assets and one selected file with its image siblings, or one Zarr folder. */
public final class ViewerServer implements AutoCloseable {
    private final HttpServer server;
    private final ExecutorService executor;
    private final Path file;
    private final String kind;
    private final boolean folder;
    private final String prefix = "/" + UUID.randomUUID() + "/";
    private final String authority;
    private final Exporter exporter;

    /** Receives a file the viewer exports, as a temporary file that is then the receiver's to delete. */
    public interface Exporter { void export(String name, Path content); }

    public ViewerServer(Path file, String kind) throws IOException { this(file, kind, null); }
    public ViewerServer(Path file, String kind, Exporter exporter) throws IOException {
        this.exporter = exporter;
        if (!"image".equals(kind)) throw new IllegalArgumentException("Unknown viewer");
        this.file = file.toRealPath();
        folder = Files.isDirectory(this.file);
        if (!folder && !Files.isRegularFile(this.file)) throw new IOException("Not a regular file");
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
    public String url() { return "http://" + authority + prefix + kind + "/index.html?host=jetbrains" + (folder ? "&folder=zarr" : ""); }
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
            if ("PUT".equals(exchange.getRequestMethod()) && relative.equals("export")) {
                receiveExport(exchange);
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
            if (folder && relative.startsWith("folder/")) {
                Path member = member(relative.substring("folder/".length()));
                if (member == null || !Files.isRegularFile(member)) { exchange.sendResponseHeaders(404, -1); return; }
                sendFile(exchange, member);
                return;
            }
            if (folder && relative.startsWith("entries/")) {
                sendEntries(exchange, member(relative.substring("entries/".length())));
                return;
            }
            if (!folder && (relative.equals("source") || relative.equals("rows"))) {
                serveSource(exchange, relative.equals("rows"));
                return;
            }
            if (!folder && relative.startsWith("sibling/")) {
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

    // Raw crops and preview rows use equally spaced byte ranges. Pack the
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
            if (width <= 0 || width > stride || width > 1024 * 1024 || count <= 0 || count > 8192
                    || span > 32L * 1024 * 1024 || start > channel.size() - span) {
                throw new NumberFormatException();
            }
        } catch (NumberFormatException invalid) {
            exchange.sendResponseHeaders(400, -1);
            return;
        }

        exchange.sendResponseHeaders(200, (long) width * count);
        int batch = Math.min(count, Math.max(1, 128 * 1024 / width));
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
        if (target.equals("document")) {
            ViewerSessionState.document(file.toString(), json.strip());
        } else {
            var result = ViewerSessionState.update(exchange.getRequestHeaders().getFirst("If-Match"), json.strip());
            var headers = exchange.getResponseHeaders();
            headers.set("ETag", "\"" + result.revision() + "\"");
            if (!result.saved()) {
                headers.set("Content-Type", "application/json; charset=utf-8");
                byte[] current = result.current().getBytes(StandardCharsets.UTF_8);
                exchange.sendResponseHeaders(412, current.length);
                exchange.getResponseBody().write(current);
                return;
            }
        }
        exchange.sendResponseHeaders(204, -1);
    }
    /** Same-origin page writes only. The page is answered before anyone is asked where the file goes. */
    private void receiveExport(HttpExchange exchange) throws IOException {
        String query = Objects.toString(exchange.getRequestURI().getRawQuery(), "");
        if (exporter == null || !"same-origin".equals(exchange.getRequestHeaders().getFirst("Sec-Fetch-Site"))
                || !query.startsWith("name=")) {
            exchange.sendResponseHeaders(403, -1); return;
        }
        String name = URLDecoder.decode(query.substring("name=".length()), StandardCharsets.UTF_8)
            .replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_");
        Path content = Files.createTempFile("viewer-export-", null);
        try {
            Files.copy(exchange.getRequestBody(), content, StandardCopyOption.REPLACE_EXISTING);
            exchange.sendResponseHeaders(204, -1);
        } catch (IOException error) {
            Files.deleteIfExists(content);
            throw error;
        }
        exporter.export(name, content);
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
     * The images of a LAS X project lie in folders beside its .xlef file, so only
     * for such a file the name may be a path to somewhere below that directory.
     */
    Path sibling(String name) {
        boolean project = file.getFileName().toString().toLowerCase(Locale.ROOT).endsWith(".xlef");
        if (name.isEmpty() || name.startsWith(".") || name.contains("/.") || (!project && name.contains("/")) || name.contains("\\")
                || name.contains("\0") || ViewerFormats.kindForName(name) == null) return null;
        Path directory = file.getParent();
        if (directory == null) return null;
        try {
            Path candidate = directory.resolve(name);
            if (project ? !candidate.startsWith(directory) : !directory.equals(candidate.getParent())) return null;
            Path real = candidate.toRealPath();
            if (project ? !real.startsWith(directory) : !directory.equals(real.getParent())) return null;
            if (!Files.isRegularFile(real)) return null;
            return real;
        } catch (IOException | InvalidPathException error) {
            return null;
        }
    }
    /** Something inside the opened folder, by its path from there; the folder itself for an empty path. */
    private Path member(String name) {
        try {
            Path real = file.resolve(name).toRealPath();
            return !name.startsWith("/") && real.startsWith(file) ? real : null;
        } catch (IOException | InvalidPathException error) {
            return null;
        }
    }
    /** The names in a folder, one per line, those of folders with a slash at the end. */
    private static void sendEntries(HttpExchange exchange, Path directory) throws IOException {
        if (directory == null || !Files.isDirectory(directory)) { exchange.sendResponseHeaders(404, -1); return; }
        var names = new StringBuilder();
        try (var entries = Files.newDirectoryStream(directory)) {
            for (Path entry : entries) {
                String name = entry.getFileName().toString();
                if (name.contains("\n")) continue;
                names.append(name).append(Files.isDirectory(entry) ? "/\n" : "\n");
            }
        }
        byte[] body = names.toString().getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().set("Content-Type", "text/plain; charset=utf-8");
        exchange.sendResponseHeaders(200, body.length == 0 ? -1 : body.length);
        exchange.getResponseBody().write(body);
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
