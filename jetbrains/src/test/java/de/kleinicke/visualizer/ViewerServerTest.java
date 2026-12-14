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

    @Test public void streamsOnlyTheSelectedFileAndRejectsCrossSiteRequests() throws Exception {
        Path source = Files.createTempFile("viewer-µ-", ".tiff");
        Files.write(source, new byte[]{0, 1, 2, (byte)255});
        try (ViewerServer server = new ViewerServer(source, "image")) {
            HttpClient client = HttpClient.newHttpClient();
            URI root = URI.create(server.url()).resolve("../");
            var response = client.send(HttpRequest.newBuilder(root.resolve("source")).build(), HttpResponse.BodyHandlers.ofByteArray());
            assertEquals(200, response.statusCode());
            assertArrayEquals(Files.readAllBytes(source), response.body());
            var ranged = client.send(HttpRequest.newBuilder(root.resolve("source")).header("Range", "bytes=1-2").build(), HttpResponse.BodyHandlers.ofByteArray());
            assertEquals(206, ranged.statusCode());
            assertEquals("bytes 1-2/4", ranged.headers().firstValue("Content-Range").orElse(""));
            assertArrayEquals(new byte[]{1, 2}, ranged.body());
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
