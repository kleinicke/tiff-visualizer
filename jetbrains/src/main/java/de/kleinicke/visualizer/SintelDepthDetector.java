package de.kleinicke.visualizer;

import com.intellij.openapi.fileTypes.FileType;
import com.intellij.openapi.fileTypes.FileTypeRegistry;
import com.intellij.openapi.util.io.ByteSequence;
import com.intellij.openapi.vfs.VirtualFile;
import org.jetbrains.annotations.NotNull;
import org.jetbrains.annotations.Nullable;

/** Use the IDE's prefix for unassociated files. Spectroscopy tables and WPS
 * templates share the suffix, so there is no blanket DPT file association. */
public final class SintelDepthDetector implements FileTypeRegistry.FileTypeDetector {
    @Override public int getDesiredContentPrefixLength() { return 12; }

    @Override public @Nullable FileType detect(
        @NotNull VirtualFile file, @NotNull ByteSequence bytes, @Nullable CharSequence text
    ) {
        if (!"dpt".equalsIgnoreCase(file.getExtension()) || bytes.length() < 12 || !file.isInLocalFileSystem()) return null;
        return ViewerFormats.isSintelDepth(bytes.subSequence(0, 12).toBytes(), file.getLength())
            ? ScientificImageFileType.INSTANCE : null;
    }
}
