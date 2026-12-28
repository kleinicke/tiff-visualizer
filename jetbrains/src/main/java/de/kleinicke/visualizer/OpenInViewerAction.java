package de.kleinicke.visualizer;

import com.intellij.openapi.actionSystem.ActionUpdateThread;
import com.intellij.openapi.actionSystem.AnActionEvent;
import com.intellij.openapi.actionSystem.CommonDataKeys;
import com.intellij.openapi.fileEditor.FileEditorManager;
import com.intellij.openapi.project.DumbAwareAction;
import com.intellij.openapi.project.Project;
import com.intellij.openapi.vfs.VirtualFile;
import org.jetbrains.annotations.NotNull;
import java.util.Arrays;

/**
 * Opens what the IDE does not open here by itself: a Zarr folder, files whose
 * suffix other tools use too (DPT, NRRD, MATLAB, PyTorch) and samples without a header.
 */
public final class OpenInViewerAction extends DumbAwareAction {
    @Override public @NotNull ActionUpdateThread getActionUpdateThread() { return ActionUpdateThread.BGT; }

    @Override public void update(@NotNull AnActionEvent event) {
        VirtualFile target = event.getProject() == null ? null : target(event.getData(CommonDataKeys.VIRTUAL_FILE));
        // Find Action offers it for every file, which then opens as raw samples.
        event.getPresentation().setEnabledAndVisible(target != null
            && (!event.isFromContextMenu() || ViewerFormats.offeredFor(target.getName())));
    }

    @Override public void actionPerformed(@NotNull AnActionEvent event) {
        Project project = event.getProject();
        VirtualFile target = target(event.getData(CommonDataKeys.VIRTUAL_FILE));
        if (project != null && target != null) open(project, target);
    }

    /** The file to open: a Zarr folder is opened through its metadata file. */
    private static VirtualFile target(VirtualFile selected) {
        if (selected == null || !selected.isInLocalFileSystem()) return null;
        if (!selected.isDirectory()) return selected;
        return ViewerFormats.zarrDocuments().stream().map(selected::findChild)
            .filter(child -> child != null && !child.isDirectory()).findFirst().orElse(null);
    }

    static void open(Project project, VirtualFile file) {
        FileEditorManager manager = FileEditorManager.getInstance(project);
        file.putUserData(VisualizerEditorProvider.REQUESTED, true);
        // An open tab keeps the editors it was created with.
        if (manager.isFileOpen(file) && Arrays.stream(manager.getAllEditors(file)).noneMatch(VisualizerEditor.class::isInstance)) {
            manager.closeFile(file);
        }
        manager.openFile(file, true);
        manager.setSelectedEditor(file, VisualizerEditorProvider.TYPE_ID);
    }
}
