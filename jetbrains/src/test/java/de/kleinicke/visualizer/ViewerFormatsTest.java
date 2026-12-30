package de.kleinicke.visualizer;
import org.junit.Test;
import static org.junit.Assert.*;
public class ViewerFormatsTest {
    @Test public void routesImagesWithoutClaimingGeometryOrGenericBinary() {
        for (String suffix : new String[]{"tiff", "DCM", "EXR", "npz", "psd", "jpg"}) assertEquals("image", ViewerFormats.kind(suffix));
        for (String suffix : new String[]{"PLY", "obj", "las", "glb", "sog", "nrrd"}) assertNull(ViewerFormats.kind(suffix));
        for (String suffix : new String[]{"bin", "nhdr", "json", "java", ""}) assertNull(ViewerFormats.kind(suffix));
        assertNull(ViewerFormats.kind(null));
        assertEquals("image", ViewerFormats.kindForName("patient.1.NII.GZ"));
        assertEquals("image", ViewerFormats.kindForName("scan.nii"));
        assertEquals("image", ViewerFormats.kindForName("scan.OME.TIFF"));
        for (String name : new String[]{"file.gz", "image.xenium", "scan.nii.gz.tmp", "png"}) {
            assertNull(ViewerFormats.kindForName(name));
        }
    }
    @Test public void dptNeedsTheSintelHeaderAndOneCompletePlane() {
        var prefix = java.nio.ByteBuffer.allocate(12).putInt(0x50494548).order(java.nio.ByteOrder.LITTLE_ENDIAN);
        prefix.putInt(1024).putInt(436);
        long size = 12L + 1024L * 436 * 4;
        assertTrue(ViewerFormats.isSintelDepth(prefix.array(), size));
        assertFalse(ViewerFormats.isSintelDepth(new byte[11], size));
        assertFalse(ViewerFormats.isSintelDepth("4000.0,0.65\n".getBytes(java.nio.charset.StandardCharsets.UTF_8), size));
        assertFalse(ViewerFormats.isSintelDepth(prefix.array(), size - 1));
        assertFalse(ViewerFormats.isSintelDepth(prefix.array(), size + 1));
        assertFalse(ViewerFormats.isSintelDepth(prefix.array(), size * 2 - 12));
        prefix.putInt(4, 0).putInt(8, 0);
        assertFalse(ViewerFormats.isSintelDepth(prefix.array(), 12));
        prefix.putInt(4, -1).putInt(8, -1);
        assertFalse(ViewerFormats.isSintelDepth(prefix.array(), 16));
        prefix.putInt(4, Integer.MAX_VALUE).putInt(8, Integer.MAX_VALUE);
        assertFalse(ViewerFormats.isSintelDepth(prefix.array(), 16));
    }
    @Test public void offersSharedSuffixesWithoutClaimingThemByName() {
        for (String name : new String[]{"frame.dpt", "SPECTRUM.DPT", "brain.nrrd", "RESULTS.MAT", "model.pt", "scan.raw", "dump.bin", "zarr.json", ".zgroup"}) {
            assertTrue(name, ViewerFormats.offeredFor(name));
            assertNull(name, ViewerFormats.kindForName(name));
        }
        for (String name : new String[]{"notes.txt", "package.json", "Main.java", "raw", "scan.tif"}) assertFalse(name, ViewerFormats.offeredFor(name));
    }
}
