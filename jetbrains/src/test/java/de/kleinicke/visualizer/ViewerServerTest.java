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
}
