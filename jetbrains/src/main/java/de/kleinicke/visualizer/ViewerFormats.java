package de.kleinicke.visualizer;

import java.io.IOException;
import java.util.*;

/** Registry generated from the image VS Code manifest, with explicit host limitations. */
public final class ViewerFormats {
    private static final Properties FORMATS = new Properties();
    static {
        try (var input = ViewerFormats.class.getResourceAsStream("/formats.properties")) {
            if (input == null) throw new IOException("Missing format registry");
            FORMATS.load(input);
        } catch (IOException error) { throw new ExceptionInInitializerError(error); }
    }
    private static final Set<String> IMAGE =
        Set.copyOf(Arrays.asList(FORMATS.getProperty("image").split(",")));

    public static String kind(String extension) {
        if (extension == null) return null;
        return IMAGE.contains(extension.toLowerCase(Locale.ROOT)) ? "image" : null;
    }

    /**
     * Routes by file name so compound suffixes such as {@code scan.nii.gz} match;
     * IntelliJ's {@code getExtension()} only returns the last suffix ({@code gz}).
     */
    public static String kindForName(String fileName) {
        if (fileName == null) return null;
        String name = fileName.toLowerCase(Locale.ROOT);
        for (int dot = name.indexOf('.', 1); dot >= 0; dot = name.indexOf('.', dot + 1)) {
            if (IMAGE.contains(name.substring(dot + 1))) return "image";
        }
        return null;
    }
    private ViewerFormats() { }
}
