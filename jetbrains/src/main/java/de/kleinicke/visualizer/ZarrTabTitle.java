package de.kleinicke.visualizer;

import com.intellij.openapi.fileEditor.impl.EditorTabTitleProvider;
import com.intellij.openapi.project.DumbAware;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.vfs.VirtualFile;
import org.jetbrains.annotations.NotNull;

/** Names the tab of a Zarr dataset after its folder instead of the metadata file it was opened through. */
public final class ZarrTabTitle implements EditorTabTitleProvider, DumbAware {
    @Override public String getEditorTabTitle(@NotNull Project project, @NotNull VirtualFile file) {
        boolean dataset = ViewerFormats.isZarrDocument(file.getName()) && VisualizerEditorProvider.REQUESTED.isIn(file);
        return dataset && file.getParent() != null ? file.getParent().getName() : null;
    }
}
