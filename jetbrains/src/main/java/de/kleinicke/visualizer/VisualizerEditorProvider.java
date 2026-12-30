package de.kleinicke.visualizer;

import com.intellij.openapi.fileEditor.*;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.project.DumbAware;
import com.intellij.openapi.util.Key;
import com.intellij.openapi.vfs.VirtualFile;
import org.jetbrains.annotations.NotNull;

public final class VisualizerEditorProvider implements FileEditorProvider, DumbAware {
    static final String TYPE_ID = "kleinicke.scientificimagevisualizer";
    /** Marks a file the user opened here through {@link OpenInViewerAction}. */
    static final Key<Boolean> REQUESTED = Key.create("kleinicke.scientificimagevisualizer.requested");
    @Override public boolean accept(@NotNull Project project, @NotNull VirtualFile file) {
        if (file.isDirectory() || !file.isInLocalFileSystem()) return false;
        return ViewerFormats.kindForName(file.getName()) != null || REQUESTED.isIn(file)
            || ("dpt".equalsIgnoreCase(file.getExtension()) && file.getFileType() == ScientificImageFileType.INSTANCE);
    }
    @Override public @NotNull FileEditor createEditor(@NotNull Project project, @NotNull VirtualFile file) {
        return new VisualizerEditor(file);
    }
    @Override public @NotNull String getEditorTypeId() { return TYPE_ID; }
    @Override public @NotNull FileEditorPolicy getPolicy() { return FileEditorPolicy.PLACE_BEFORE_DEFAULT_EDITOR; }
}
