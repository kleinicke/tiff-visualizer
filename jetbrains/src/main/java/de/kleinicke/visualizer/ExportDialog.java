package de.kleinicke.visualizer;

import com.intellij.openapi.application.ApplicationManager;
import com.intellij.openapi.application.ModalityState;
import com.intellij.openapi.fileChooser.FileChooserFactory;
import com.intellij.openapi.fileChooser.FileSaverDescriptor;
import com.intellij.openapi.ui.Messages;
import com.intellij.openapi.vfs.LocalFileSystem;
import java.awt.Component;
import java.io.IOException;
import java.nio.file.AccessDeniedException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;

/**
 * Asks where to save what the viewer exports. This does not use browser
 * downloads: their handler changed its signature after 2025.1, has no dialog on
 * Linux, and is never called where JCEF runs in its own process, as in 2026.1.
 */
final class ExportDialog implements ViewerServer.Exporter {
    private final Component parent;
    private final Path folder;

    /** @param folder where the dialog starts */
    ExportDialog(Component parent, Path folder) {
        this.parent = parent;
        this.folder = folder;
    }

    @Override public void export(String name, Path content) {
        ApplicationManager.getApplication().invokeLater(() -> {
            // The array picks the constructor that every supported IDE has.
            var descriptor = new FileSaverDescriptor("Export", "", new String[0]);
            var target = FileChooserFactory.getInstance().createSaveFileDialog(descriptor, parent).save(folder, name);
            Path destination = target == null ? null : target.getFile().toPath();
            ApplicationManager.getApplication().executeOnPooledThread(() -> save(content, destination));
        }, ModalityState.stateForComponent(parent));
    }

    /** Copies the exported file to its destination, or only discards it without one. */
    private void save(Path content, Path destination) {
        try {
            if (destination != null) {
                Files.copy(content, destination, StandardCopyOption.REPLACE_EXISTING);
                LocalFileSystem.getInstance().refreshAndFindFileByNioFile(destination);
            }
        } catch (IOException error) {
            ApplicationManager.getApplication().invokeLater(() -> Messages.showErrorDialog(parent,
                "Could not save " + destination + ": "
                    + (error instanceof AccessDeniedException ? "no permission to write there." : error.getMessage()), "Export"));
        } finally {
            try { Files.deleteIfExists(content); } catch (IOException ignored) { /* the system clears its temp folder */ }
        }
    }
}
