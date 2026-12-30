# Where each feature works

The same viewer and the same Rust decoders run in every host, so a file that
opens in one host decodes the same way in the others. What differs is the thin
layer around the viewer: how files reach it, which commands exist, and what is
remembered between sessions.

| Capability | VS Code desktop | VS Code for the Web | Website | JetBrains IDEs |
| --- | --- | --- | --- | --- |
| Formats | All | All (every TIFF codec is pure Rust) | All | All, registered from the same list, including gzip-compressed ones such as `.nii.gz` |
| Open files | Explorer, Open With, drag and drop | Workspace files | Pick or drop files, or open an https link | Editor tabs |
| Multi-file OME-TIFF | Yes | Yes, inside the workspace | When all members are picked together | Members in the same folder are read on demand |
| DICOM folder as one dataset | **Open Folder as DICOM Dataset** | Same command | **More → Open DICOM folder…**, or drop the folder | Single files |
| Zarr folders | **Open Folder as Zarr Dataset** | Same command | **More → Open Zarr folder…**, or drop the folder | **Open in Scientific Image Visualizer** in the project view |
| Sintel DPT | Open directly, checked by header on disk | Open directly | Pick or drop | Detected by header for unassociated files |
| NRRD, MATLAB, PyTorch and raw files | **Visualizer** menu in the Explorer | Same menu | Like any other file | **Open in Scientific Image Visualizer** in the project view |
| Large and pyramidal TIFFs (COG, whole slide) | Streamed, region reads at Auto level | Same | Same, for local files and https links | Same, read in ranges from the IDE |
| Side-by-side compare | Two editor groups | Two editor groups | **More → Select for compare**, then **Compare side by side with selected** | Split the editor and open both files |
| Collections and comparison gallery | Yes | Yes | Tabs | No |
| Cells panel (masks, cell tables) | Yes | Not yet tested | Yes, files chosen with **Browse…** | Same as the website, not yet verified in the IDE |
| Xenium bundles | Yes | Not yet tested | No | No |
| Measurement, channels, layers, histogram | Yes | Yes | Yes | Yes |
| Display settings between images | Per format, for the session | Per format, for the session | Per format, for the page | Per format, for the IDE session |
| View state when reopening a file | Restored | Restored | n/a | Restored for the IDE session |
| Scroll to zoom preference | Setting, off by default | Setting, off by default | **More → Scroll to zoom**, on by default, kept in the browser | On by default, per editor |
| Status bar | Native | Native | Web status strip | IDE status widgets |

The website keeps files on the device: it reads them in the page and never
uploads them. Links opened with **Open URL** are read straight from their host.

A command that a host cannot run says so with a message rather than failing
silently. If a capability above is missing where you need it, please open an
issue.
