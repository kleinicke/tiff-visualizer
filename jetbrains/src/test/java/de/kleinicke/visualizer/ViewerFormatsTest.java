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
    @Test public void offersFilesOtherToolsUseOnRequestOnly() {
        for (String name : new String[]{"frame.dpt", "SPECTRUM.DPT", "brain.nrrd", "RESULTS.MAT", "model.pt", "scan.raw", "dump.bin", "zarr.json", ".zgroup"}) {
            assertTrue(name, ViewerFormats.offeredFor(name));
            assertNull(name, ViewerFormats.kindForName(name));
        }
        for (String name : new String[]{"notes.txt", "package.json", "Main.java", "raw", "scan.tif"}) assertFalse(name, ViewerFormats.offeredFor(name));
    }
}
