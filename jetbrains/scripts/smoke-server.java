import de.kleinicke.visualizer.ViewerServer;
import java.nio.file.*;

class SmokeServer {
    public static void main(String[] args) throws Exception {
        // Exports go to a folder where the IDE would ask for a destination.
        ViewerServer.Exporter exporter = args.length < 3 ? null : (name, content) -> {
            try { Files.move(content, Path.of(args[2], name), StandardCopyOption.REPLACE_EXISTING); }
            catch (java.io.IOException error) { throw new java.io.UncheckedIOException(error); }
        };
        try (ViewerServer server = new ViewerServer(Path.of(args[0]), args[1], exporter);
             ViewerServer companion = args.length > 3 ? new ViewerServer(Path.of(args[3]), args[1], exporter) : null) {
            System.out.println(server.url() + (companion == null ? "" : " " + companion.url()));
            System.out.flush();
            System.in.read();
        }
    }
}
