package de.kleinicke.visualizer;
import org.junit.Test;
import static org.junit.Assert.*;
public class ViewerFormatsTest {
    @Test public void routesImagesWithoutClaimingGeometryOrGenericBinary() {
        for (String suffix : new String[]{"tiff", "DCM", "EXR", "npz", "psd", "jpg"}) assertEquals("image", ViewerFormats.kind(suffix));
        for (String suffix : new String[]{"PLY", "obj", "las", "glb", "sog", "nrrd"}) assertNull(ViewerFormats.kind(suffix));
        for (String suffix : new String[]{"bin", "nhdr", "json", "java", ""}) assertNull(ViewerFormats.kind(suffix));
        assertNull(ViewerFormats.kind(null));
    }
    @Test public void routesCompoundSuffixesByFileName() {
        for (String name : new String[]{"brain.nii.gz", "BRAIN.NII.GZ", "brain.nii", "scan.v2.tif", "slide.ome.tiff"})
            assertEquals(name, "image", ViewerFormats.kindForName(name));
        for (String name : new String[]{"archive.gz", "notes.txt", "cells.xenium", ".nii", "nii", "", "cloud.ply"})
            assertNull(name, ViewerFormats.kindForName(name));
        assertNull(ViewerFormats.kindForName(null));
    }
}
