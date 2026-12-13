package de.kleinicke.visualizer;

import java.io.IOException;
import java.util.*;

/** Registry generated from the image VS Code manifest, with explicit host limitations. */
public final class ViewerFormats {
    private static final Properties FORMATS = new Properties();
    private static final Set<String> IMAGE_SUFFIXES;
    static {
        try (var input = ViewerFormats.class.getResourceAsStream("/formats.properties")) {
            if (input == null) throw new IOException("Missing format registry");
            FORMATS.load(input);
            IMAGE_SUFFIXES = Set.of(FORMATS.getProperty("image").split(","));
        } catch (IOException error) { throw new ExceptionInInitializerError(error); }
    }
    public static String kind(String extension) {
        if (extension == null) return null;
        String suffix = extension.toLowerCase(Locale.ROOT);
        return IMAGE_SUFFIXES.contains(suffix)
            ? "image" : null;
    }
    public static String kindForName(String name) {
        String lower = name.toLowerCase(Locale.ROOT);
        for (int dot = lower.indexOf('.'); dot >= 0; dot = lower.indexOf('.', dot + 1)) {
            if (IMAGE_SUFFIXES.contains(lower.substring(dot + 1))) return "image";
        }
        return null;
    }
    private ViewerFormats() { }
}
