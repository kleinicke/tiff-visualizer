package de.kleinicke.visualizer;

import java.io.IOException;
import java.util.*;

/** Registry generated from the image VS Code manifest, with explicit host limitations. */
public final class ViewerFormats {
    private static final Properties FORMATS = new Properties();
    private static final Set<String> IMAGE_SUFFIXES;
    private static final Set<String> REQUEST_SUFFIXES;
    private static final List<String> ZARR_DOCUMENTS = List.of("zarr.json", ".zgroup", ".zarray", ".zmetadata", ".zattrs");
    static {
        try (var input = ViewerFormats.class.getResourceAsStream("/formats.properties")) {
            if (input == null) throw new IOException("Missing format registry");
            FORMATS.load(input);
            IMAGE_SUFFIXES = Set.of(FORMATS.getProperty("image").split(","));
            REQUEST_SUFFIXES = Set.of(FORMATS.getProperty("onRequest").split(","));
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
    /** Files other tools use too: offered in the project view, never opened unasked. */
    public static boolean offeredFor(String name) {
        int dot = name.lastIndexOf('.');
        return dot >= 0 && REQUEST_SUFFIXES.contains(name.substring(dot + 1).toLowerCase(Locale.ROOT)) || isZarrDocument(name);
    }
    /** The metadata files that make a folder a Zarr dataset. */
    public static List<String> zarrDocuments() { return ZARR_DOCUMENTS; }
    public static boolean isZarrDocument(String name) { return ZARR_DOCUMENTS.contains(name); }
    private ViewerFormats() { }
}
