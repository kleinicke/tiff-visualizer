package de.kleinicke.visualizer;

import org.junit.Test;
import java.net.*;
import java.net.http.*;
import java.nio.file.*;
import static org.junit.Assert.*;

public class ViewerServerTest {
    @Test(expected = IllegalArgumentException.class)
    public void rejectsGeometryViewer() throws Exception {
        new ViewerServer(Path.of("unused.ply"), "ply");
    }

    @Test public void refusesDetailFromAReplacedSource() throws Exception {
        Path source = Files.createTempFile("revision-", ".tiff");
        Path replacement = Files.createTempFile("replacement-", ".tiff");
        Files.write(source, new byte[]{1, 2});
        try (ViewerServer server = new ViewerServer(source, "image")) {
            HttpClient client = HttpClient.newHttpClient();
            var request = HttpRequest.newBuilder(URI.create(server.url()).resolve("../source")).header("Range", "bytes=1-1");
            var bytes = HttpResponse.BodyHandlers.ofByteArray();
            var initial = client.send(request.build(), bytes);
            String tag = initial.headers().firstValue("ETag").orElseThrow();
            var detail = request.copy().header("If-Match", tag).build();
            assertArrayEquals(new byte[]{2}, client.send(detail, bytes).body());
            Files.write(replacement, new byte[]{3, 4});
            Files.setLastModifiedTime(replacement, Files.getLastModifiedTime(source));
            Files.move(replacement, source, StandardCopyOption.REPLACE_EXISTING);
            assertEquals(412, client.send(detail, bytes).statusCode());
            var fresh = client.send(request.build(), bytes);
            assertNotEquals(tag, fresh.headers().firstValue("ETag").orElseThrow());
            assertArrayEquals(new byte[]{4}, fresh.body());
        } finally { Files.deleteIfExists(source); Files.deleteIfExists(replacement); }
    }

    @Test public void packsOnlyRequestedBytesAcrossBatchesAndValidatesBounds() throws Exception {
        Path source = Files.createTempFile("rows-", ".tiff");
        int width = 1031, stride = 4099, count = 333, start = 17;
        byte[] raw = new byte[start + (count - 1) * stride + width];
        new java.util.Random(0).nextBytes(raw);
        Files.write(source, raw);
        try (ViewerServer server = new ViewerServer(source, "image")) {
            HttpClient client = HttpClient.newHttpClient();
            URI root = URI.create(server.url()).resolve("../");
            var bytes = HttpResponse.BodyHandlers.ofByteArray();
            var header = client.send(HttpRequest.newBuilder(root.resolve("source"))
                .header("Range", "bytes=0-15").build(), bytes);
            String tag = header.headers().firstValue("ETag").orElseThrow();
            var query = root.resolve("rows?start=" + start + "&stride=" + stride + "&width=" + width + "&count=" + count);
            var request = HttpRequest.newBuilder(query);
            assertEquals(412, client.send(request.build(), bytes).statusCode());
            request.header("If-Match", tag);
            var response = client.send(request.build(), bytes);
            assertEquals(200, response.statusCode());
            assertEquals(tag, response.headers().firstValue("ETag").orElseThrow());
            byte[] expected = new byte[width * count];
            for (int i = 0; i < count; i++) System.arraycopy(raw, start + i * stride, expected, i * width, width);
            assertArrayEquals(expected, response.body());
            // A whole preview row can be wider than the normal transfer buffer.
            int row = 145152;
            var wide = request.copy().uri(root.resolve("rows?start=17&stride=500000&width=" + row + "&count=3"));
            byte[] preview = new byte[3 * row];
            for (int i = 0; i < 3; i++) System.arraycopy(raw, start + i * 500000, preview, i * row, row);
            assertArrayEquals(preview, client.send(wide.build(), bytes).body());
            assertEquals(400, client.send(request.copy().header("Range", "bytes=0-1").build(), bytes).statusCode());
            for (String invalid : new String[]{"", "start=-1&stride=1&width=1&count=1",
                    "start=0&stride=1&width=2&count=4", "start=0&stride=1&width=0&count=1",
                    "start=0&stride=1048577&width=1048577&count=1",
                    "start=0&stride=1&width=1&count=8193", "start=0&stride=1&width=1&count=0",
                    "start=18&stride=4099&width=1031&count=333", "start=9223372036854775807&stride=2&width=1&count=2"}) {
                var bad = request.copy().uri(root.resolve("rows?" + invalid));
                assertEquals(400, client.send(bad.build(), bytes).statusCode());
            }
            Files.write(source, new byte[]{0});
            assertEquals(412, client.send(request.build(), bytes).statusCode());
        } finally { Files.deleteIfExists(source); }
    }

    @Test public void streamsOnlyTheSelectedFileAndRejectsCrossSiteRequests() throws Exception {
        Path source = Files.createTempFile("viewer-µ-", ".tiff");
        Files.write(source, new byte[]{0, 1, 2, (byte)255});
        try (ViewerServer server = new ViewerServer(source, "image")) {
            HttpClient client = HttpClient.newHttpClient();
            URI root = URI.create(server.url()).resolve("../");
            var response = client.send(HttpRequest.newBuilder(root.resolve("source")).build(), HttpResponse.BodyHandlers.ofByteArray());
            assertEquals(200, response.statusCode());
            assertArrayEquals(Files.readAllBytes(source), response.body());
            assertEquals("4", response.headers().firstValue("Content-Length").orElseThrow());
            assertEquals("bytes", response.headers().firstValue("Accept-Ranges").orElseThrow());
            for (String range : new String[]{"1-3", "1-", "-3", "1-4095"}) {
                var part = client.send(HttpRequest.newBuilder(root.resolve("source"))
                    .header("Range", "bytes=" + range).build(), HttpResponse.BodyHandlers.ofByteArray());
                assertEquals(206, part.statusCode());
                assertEquals("bytes 1-3/4", part.headers().firstValue("Content-Range").orElseThrow());
                assertArrayEquals(new byte[]{1, 2, (byte)255}, part.body());
            }
            var prefix = client.send(HttpRequest.newBuilder(root.resolve("source"))
                .header("Range", "bytes=0-1").build(), HttpResponse.BodyHandlers.ofByteArray());
            assertArrayEquals(new byte[]{0, 1}, prefix.body());
            for (String range : new String[]{"4-", "3-1", "-0", "0-1,2-3", "-", "abc", "999999999999999999999-"}) {
                var rejected = client.send(HttpRequest.newBuilder(root.resolve("source"))
                    .header("Range", "bytes=" + range).build(), HttpResponse.BodyHandlers.ofByteArray());
                assertEquals(416, rejected.statusCode());
                assertEquals("bytes */4", rejected.headers().firstValue("Content-Range").orElseThrow());
                assertEquals(0, rejected.body().length);
            }
            assertEquals(404, client.send(HttpRequest.newBuilder(root.resolve("other.tiff")).build(), HttpResponse.BodyHandlers.discarding()).statusCode());
            assertEquals(404, client.send(HttpRequest.newBuilder(root.resolve("../../source")).build(), HttpResponse.BodyHandlers.discarding()).statusCode());
            assertEquals(403, client.send(HttpRequest.newBuilder(root.resolve("source")).header("Sec-Fetch-Site", "cross-site").build(), HttpResponse.BodyHandlers.discarding()).statusCode());
            assertEquals(405, client.send(HttpRequest.newBuilder(root.resolve("source")).POST(HttpRequest.BodyPublishers.noBody()).build(), HttpResponse.BodyHandlers.discarding()).statusCode());
        } finally { Files.deleteIfExists(source); }
    }

    @Test public void servesOnlyImageSiblingsInTheSameDirectory() throws Exception {
        Path directory = Files.createTempDirectory("viewer-ome-");
        Path master = Files.write(directory.resolve("set_C0.ome.tif"), new byte[]{1});
        Path member = Files.write(directory.resolve("set C1.ome.tif"), new byte[]{2, 3});
        Path secret = Files.write(directory.resolve("notes.txt"), new byte[]{4});
        Path nested = Files.createDirectory(directory.resolve("nested"));
        Path outside = Files.write(Files.createTempFile("viewer-outside-", ".tif"), new byte[]{5});
        Path link = directory.resolve("link.tif");
        try { Files.createSymbolicLink(link, outside); } catch (UnsupportedOperationException | java.io.IOException ignored) { link = null; }
        try (ViewerServer server = new ViewerServer(master, "image")) {
            HttpClient client = HttpClient.newHttpClient();
            URI root = URI.create(server.url()).resolve("../");
            var response = client.send(HttpRequest.newBuilder(root.resolve("sibling/set%20C1.ome.tif")).build(), HttpResponse.BodyHandlers.ofByteArray());
            assertEquals(200, response.statusCode());
            assertArrayEquals(new byte[]{2, 3}, response.body());
            var ranged = client.send(HttpRequest.newBuilder(root.resolve("sibling/set%20C1.ome.tif")).header("Range", "bytes=1-").build(), HttpResponse.BodyHandlers.ofByteArray());
            assertEquals(206, ranged.statusCode());
            assertEquals("bytes 1-1/2", ranged.headers().firstValue("Content-Range").orElse(""));
            assertArrayEquals(new byte[]{3}, ranged.body());
            assertEquals(416, client.send(HttpRequest.newBuilder(root.resolve("sibling/set%20C1.ome.tif")).header("Range", "bytes=5-9").build(), HttpResponse.BodyHandlers.discarding()).statusCode());
            for (String rejected : new String[]{"sibling/notes.txt", "sibling/nested", "sibling/missing.tif", "sibling/", "sibling/link.tif", "sibling/..%2Fx.tif", "sibling/nested%2Fx.tif"})
                assertEquals(rejected, 404, client.send(HttpRequest.newBuilder(root.resolve(rejected)).build(), HttpResponse.BodyHandlers.discarding()).statusCode());
        } finally {
            for (Path path : new Path[]{link, outside, master, member, secret, nested, directory}) if (path != null) Files.deleteIfExists(path);
        }
    }

    @Test public void servesTheImagesOfALasXProjectBelowItsDirectory() throws Exception {
        Path parent = Files.createTempDirectory("viewer-lasx-");
        Path directory = Files.createDirectory(parent.resolve("project"));
        Path project = Files.write(directory.resolve("project.xlef"), new byte[]{1});
        Path folder = Files.createDirectory(directory.resolve("Metadata"));
        Path member = Files.write(folder.resolve("Stack 1.xlif"), new byte[]{2, 3});
        Path hidden = Files.write(folder.resolve(".hidden.tif"), new byte[]{4});
        Path notes = Files.write(folder.resolve("notes.txt"), new byte[]{4});
        Path outside = Files.write(parent.resolve("outside.tif"), new byte[]{5});
        Path link = directory.resolve("link");
        try { Files.createSymbolicLink(link, parent); } catch (UnsupportedOperationException | java.io.IOException ignored) { link = null; }
        try (ViewerServer server = new ViewerServer(project, "image")) {
            HttpClient client = HttpClient.newHttpClient();
            URI root = URI.create(server.url()).resolve("../");
            var response = client.send(HttpRequest.newBuilder(root.resolve("sibling/Metadata/Stack%201.xlif")).build(), HttpResponse.BodyHandlers.ofByteArray());
            assertEquals(200, response.statusCode());
            assertArrayEquals(new byte[]{2, 3}, response.body());
            for (String rejected : new String[]{"sibling/Metadata", "sibling/Metadata/.hidden.tif", "sibling/Metadata/notes.txt", "sibling/Metadata%2F..%2F..%2Foutside.tif", "sibling/..%2Foutside.tif", "sibling/%2Fetc%2Fx.tif", "sibling/link/outside.tif"})
                assertEquals(rejected, 404, client.send(HttpRequest.newBuilder(root.resolve(rejected)).build(), HttpResponse.BodyHandlers.discarding()).statusCode());
        } finally {
            for (Path path : new Path[]{link, member, hidden, notes, folder, project, directory, outside, parent}) if (path != null) Files.deleteIfExists(path);
        }
    }

    @Test public void servesAZarrFolderAndNothingOutsideIt() throws Exception {
        Path parent = Files.createTempDirectory("viewer-zarr-");
        Path directory = Files.createDirectory(parent.resolve("my cells #1.zarr"));
        Path document = Files.writeString(directory.resolve("zarr.json"), "{}");
        Path chunks = Files.createDirectory(directory.resolve("c"));
        Path chunk = Files.write(chunks.resolve("0"), new byte[]{1, 2, 3});
        Path outside = Files.write(parent.resolve("outside"), new byte[]{5});
        Path link = directory.resolve("link");
        try { Files.createSymbolicLink(link, outside); } catch (UnsupportedOperationException | java.io.IOException ignored) { link = null; }
        try (ViewerServer server = new ViewerServer(directory, "image")) {
            assertTrue(server.url(), server.url().endsWith("?host=jetbrains&folder=zarr"));
            HttpClient client = HttpClient.newHttpClient();
            URI root = URI.create(server.url()).resolve("../");
            var text = HttpResponse.BodyHandlers.ofString();
            assertEquals("my cells #1.zarr", client.send(HttpRequest.newBuilder(root.resolve("filename")).build(), text).body());
            var names = new java.util.TreeSet<>(client.send(HttpRequest.newBuilder(root.resolve("entries/")).build(), text).body().lines().toList());
            names.remove("link");
            assertEquals(java.util.Set.of("c/", "zarr.json"), names);
            assertEquals("0\n", client.send(HttpRequest.newBuilder(root.resolve("entries/c")).build(), text).body());
            assertEquals("{}", client.send(HttpRequest.newBuilder(root.resolve("folder/zarr.json")).build(), text).body());
            var part = client.send(HttpRequest.newBuilder(root.resolve("folder/c/0")).header("Range", "bytes=1-1").build(), HttpResponse.BodyHandlers.ofByteArray());
            assertEquals(206, part.statusCode());
            assertEquals("bytes 1-1/3", part.headers().firstValue("Content-Range").orElse(""));
            assertArrayEquals(new byte[]{2}, part.body());
            for (String rejected : new String[]{"folder/c", "folder/c/1", "folder/", "folder/link", "folder/..%2Foutside", "folder/%2Fetc%2Fpasswd",
                    "entries/zarr.json", "entries/..", "entries/%2Fetc", "source", "rows", "sibling/zarr.json"})
                assertEquals(rejected, 404, client.send(HttpRequest.newBuilder(URI.create(root + rejected)).build(), HttpResponse.BodyHandlers.discarding()).statusCode());
        } finally {
            for (Path path : new Path[]{link, document, chunk, chunks, directory, outside, parent}) if (path != null) Files.deleteIfExists(path);
        }
    }

    @Test public void handsExportsOfItsOwnPageToTheIde() throws Exception {
        Path source = Files.createTempFile("viewer-export-source-", ".tif");
        var received = new java.util.concurrent.LinkedBlockingQueue<java.util.Map.Entry<String, Path>>();
        try (ViewerServer server = new ViewerServer(source, "image", (name, content) -> received.add(java.util.Map.entry(name, content)));
                ViewerServer without = new ViewerServer(source, "image")) {
            HttpClient client = HttpClient.newHttpClient();
            java.util.function.BiFunction<ViewerServer, byte[], HttpRequest.Builder> put = (target, bytes) ->
                HttpRequest.newBuilder(URI.create(target.url()).resolve("../export?name=..%2Fa%20b%2B%C3%A9..x-export.png"))
                    .PUT(HttpRequest.BodyPublishers.ofByteArray(bytes));
            var discard = HttpResponse.BodyHandlers.discarding();
            // Rejection happens before reading the body. A multi-MB upload still in flight
            // can reset the connection on Linux before the client receives the 403.
            byte[] probe = {1, 2, 3};
            assertEquals(403, client.send(put.apply(server, probe).build(), discard).statusCode());
            assertEquals(403, client.send(put.apply(without, probe).header("Sec-Fetch-Site", "same-origin").build(), discard).statusCode());
            assertTrue(received.isEmpty());
            byte[] body = new byte[3_000_000];
            new java.util.Random(1).nextBytes(body);
            assertEquals(204, client.send(put.apply(server, body).header("Sec-Fetch-Site", "same-origin").build(), discard).statusCode());
            var export = received.poll(10, java.util.concurrent.TimeUnit.SECONDS);
            assertNotNull(export);
            try {
                assertEquals(".._a b+\u00e9..x-export.png", export.getKey());
                assertArrayEquals(body, Files.readAllBytes(export.getValue()));
            } finally { Files.deleteIfExists(export.getValue()); }
        } finally { Files.deleteIfExists(source); }
    }

    @Test public void rejectsStaleSettingsAndReturnsTheLatestSnapshot() throws Exception {
        ViewerSessionState.clear();
        Path source = Files.createTempFile("settings-", ".tif");
        try (ViewerServer server = new ViewerServer(source, "image")) {
            HttpClient client = HttpClient.newHttpClient();
            var put = HttpRequest.newBuilder(URI.create(server.url()).resolve("../state/formats"))
                .header("Sec-Fetch-Site", "same-origin");
            var body = HttpResponse.BodyHandlers.ofString();
            var first = client.send(put.copy().PUT(HttpRequest.BodyPublishers.ofString("{}")).build(), body);
            String initial = first.headers().firstValue("ETag").orElseThrow();
            var update = put.copy().header("If-Match", initial);
            String saved = "{\"display\":{\"tiff-int\":{\"brightness\":{\"offset\":1.5}}}}";
            var newer = client.send(update.copy().PUT(HttpRequest.BodyPublishers.ofString(saved)).build(), body);
            assertEquals(204, newer.statusCode());
            var stale = client.send(update.copy().PUT(HttpRequest.BodyPublishers.ofString("{}")).build(), body);
            assertEquals(412, stale.statusCode());
            assertEquals(saved, stale.body());
            String current = stale.headers().firstValue("ETag").orElseThrow();
            assertNotEquals(initial, current);
            assertEquals(newer.headers().firstValue("ETag").orElseThrow(), current);
            String page = ViewerSessionState.script(source.toRealPath().toString());
            assertTrue(page.contains("type=\"application/json\""));
            assertTrue(page.contains(saved));
        } finally { Files.deleteIfExists(source); ViewerSessionState.clear(); }
    }

    @Test public void keepsSessionStateForSameOriginWritesOnly() throws Exception {
        ViewerSessionState.clear();
        Path source = Files.createTempFile("viewer-state-", ".tif");
        try (ViewerServer server = new ViewerServer(source, "image")) {
            HttpClient client = HttpClient.newHttpClient();
            URI root = URI.create(server.url()).resolve("../");
            java.util.function.BiFunction<String, String, HttpRequest.Builder> put = (target, body) ->
                HttpRequest.newBuilder(root.resolve("state/" + target)).PUT(HttpRequest.BodyPublishers.ofString(body));
            assertEquals(403, client.send(put.apply("document", "{\"scale\":2}").build(), HttpResponse.BodyHandlers.discarding()).statusCode());
            assertEquals(204, client.send(put.apply("document", "{\"scale\":2,\"note\":\"</script>\"}").header("Sec-Fetch-Site", "same-origin").build(), HttpResponse.BodyHandlers.discarding()).statusCode());
            assertEquals(204, client.send(put.apply("formats", "{\"tiff-float\":{\"gamma\":{\"in\":1,\"out\":1}}}").header("Sec-Fetch-Site", "same-origin").build(), HttpResponse.BodyHandlers.discarding()).statusCode());
            assertEquals(403, client.send(put.apply("other", "{}").header("Sec-Fetch-Site", "same-origin").build(), HttpResponse.BodyHandlers.discarding()).statusCode());
            assertEquals(413, client.send(put.apply("document", "not json").header("Sec-Fetch-Site", "same-origin").build(), HttpResponse.BodyHandlers.discarding()).statusCode());
            assertEquals(413, client.send(put.apply("document", "{" + "x".repeat(ViewerSessionState.MAX_BYTES) + "}").header("Sec-Fetch-Site", "same-origin").build(), HttpResponse.BodyHandlers.discarding()).statusCode());
            String script = ViewerSessionState.script(source.toRealPath().toString());
            assertTrue(script, script.contains("\"document\":{\"scale\":2,"));
            assertTrue(script, script.contains("\"tiff-float\""));
            assertFalse(script, script.contains("</script>\"}"));
            // Another file shares the per-format settings but not the view.
            Path other = Files.createTempFile("viewer-state-other-", ".tif");
            try { assertTrue(ViewerSessionState.script(other.toRealPath().toString()).contains("\"document\":null")); }
            finally { Files.deleteIfExists(other); }
        } finally { Files.deleteIfExists(source); ViewerSessionState.clear(); }
    }
}
