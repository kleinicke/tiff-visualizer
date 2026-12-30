# Change Log

## Unreleased

- See everything a file holds, not only its picture: **Contents** in the Metadata panel (`I`) lists the images, tables, texts and links of FITS, HDF5, NetCDF, DICOM, CZI, ND2 and LIF files, and says what cannot be shown.
- Open tables of any length: only the rows on screen are read. Draw a column as a curve; spectra open as one.
- See the rows of a FITS catalog as rings in the image, by pixel or by sky position. Click a ring to find its row, or a row to find its object. Tables in other files can be marked too.
- Read XML and JSON metadata as a tree or as indented text, such as the OME-XML of a TIFF or the settings of a microscope, and DICOM reports as text. Documents stored in DICOM files, such as a PDF, can be saved.
- Open the files that an HDF5 file links to with a click. The list says when one is missing.
- Files without an image, such as a FITS catalog or a DICOM report, show what they hold instead of an error message.
- Open the raw photos of cameras (`.dng`, `.cr2`, `.cr3`, `.nef`, `.arw`, `.raf`, `.rw2`, `.orf` and others). The JPEG the camera stored shows first, for which only a part of the file is read. **View** in the plane control loads the sensor values: the readout, histogram and measurements then use the stored numbers, and the graphics card calculates the colors with the camera's white balance and color matrix. In VS Code on a Mac, the photo as macOS develops it can be chosen as well.

## 1.12.0

### What works differently now

- **Keys on a Mac:** `Cmd+H` and `Cmd+M` hide and minimize the window again. Press `G` for the histogram and `I` for the metadata; both keys work on Windows and Linux too, beside `Ctrl+H` and `Ctrl+M`. `?` lists all keys.
- **Explorer menu:** the right-click entries are in a **Visualizer** submenu, shared with the 3D Visualizer.
- **Color EXR, HDR and color PFM** open as linear light with a gamma of 2.2, so that one very bright pixel no longer turns a render black. Choose the automatic range in the status bar for the old view of an EXR.
- **Gray float TIFF and PFM**, such as depth or elevation, open on their own minimum and maximum instead of 0 to 1.
- **FITS** images open on the zscale range astronomers use, instead of minimum to maximum.
- **DICOM** images open with the window stored in the file, such as "Soft tissue 40/400". Color DICOM opens in its recorded colors.
- **NetCDF** maps open with north at the top. Turn off **North Up** in the right-click menu, or the setting `tiffVisualizer.netcdfNorthUp`, for the stored order.
- **CZI, ND2, LIF, JPEG XR and JPEG 2000** pictures with 8 bits per color open in their stored colors instead of stretched.
- **ImageJ TIFFs** open with the range they were saved with, and pixels outside a GeoTIFF's mask are hidden.

The stored values, the pixel readout and measurements do not depend on these defaults.

### All changes

- Open NIfTI-1 and NIfTI-2 volumes (`.nii`, `.nii.gz`), including `bgzip` files, complex voxels and CIFTI-2 matrices. They open on the middle slice, scaled values match nibabel exactly, and the Metadata panel shows voxel size, axis directions, time step, intent and description.
- Open NetCDF-4 and HDF5 files (`.h5`, `.hdf5`), beside classic NetCDF. A dropdown lists the datasets of an HDF5 file.
- Open tile-compressed FITS files (`.fits.fz`), decoded on several processor cores from 6 MB on.
- Keep more large images open in VS Code before memory runs out. An image tab in the background gives its graphics memory back after 10 seconds, and an open image no longer keeps its whole file, or a second copy of the picture, beside its values.
- Fix image tabs that stayed blank after many others were opened, or after the graphics driver restarted. They are drawn again when shown.
- See HDR PNG and 10-bit AVIF pictures (PQ and HLG) by the light they stand for: **Interpret as Light (HDR)** in the right-click menu, off by default. Exposure then works on real light, and the pixel readout adds the brightness in nits beside the stored values.
- See EXR files in ACES and other color spaces in the colors of the screen: **Convert Colors to sRGB** in the right-click menu, off by default. The values stay as stored. In VS Code, both choices also hold for files opened in new tabs until the window is closed.
- Keep the colors of HDR and other color-tagged PNG files in VS Code when the gamma or brightness changes. They used to jump to the flat stored values.
- Show the whole DICOM header in the Metadata panel: the File Meta group and the dataset as separate sections, sequences as an expandable tree, and private tags under their Private Creator. A new filter box searches every section by name, tag number or value, and long headers with thousands of elements scroll smoothly.
- Stop an animated PNG, WebP or AVIF and step through its frames. It still plays on opening; once paused, the pixel readout, histogram, measurements and metadata belong to the frame shown, in 16 bits for a 16-bit PNG.
- Fix transparent EXR files: glow without alpha and soft edges keep their light instead of turning dark or disappearing.
- Show a cropped EXR at its place in the full frame, and EXR pixels that are not square in their real shape. **Show Full Frame** and **Show Real Pixel Shape** in the right-click menu switch back. Only the view changes, not the values.
- Open 32-bit PSD and PSB files as bright as an EXR of the same scene, instead of too dark.
- Open HDR PNG files (PQ and HLG) on the website in the colors of the screen, as VS Code does, instead of flat and grey. The readout, the histogram and a chosen range keep the stored numbers.
- Add a blue-white-red colormap for signed data such as differences, and a display range centered on zero to go with it.
- Add a **Labels** colormap that gives every whole number in a mask or segmentation its own color.
- Add a display range without outliers, which leaves out the lowest and highest 0.1% of the pixels.
- Open FITS files with red, green and blue planes as one color picture. **Color** in the plane control, or `[` and `]`, shows each color alone and switches back.
- Turn NetCDF maps stored on their side (longitude by latitude, or time last) upright. **North Up** in the right-click menu still switches to the stored rows and columns.
- Keep the same brightness range while stepping through pages, slices or time points: **Keep Brightness Range Between Planes** in the right-click menu, off by default. **Fit this plane** in the range menu sets a new range.
- Show the brightness range and the image information of the tab you are in, also after switching between tabs in VS Code. They used to describe the file opened last.
- Name the real range on images that open nearly black or white, such as 12-bit data in a 16-bit PNG or a mask, with a **Fit range** button that shows them. Nothing changes until it is clicked.
- Drag two handles on the histogram to set the darkest and brightest value while watching the image. **Reset range** goes back to the automatic range.
- Press **Find pixels** in the histogram and point at a bar to light up its pixels in the image, for example one class of a mask or one distance in a depth image. It is off until you press it.
- Start a manual display range from the range on screen instead of 0 to 1.
- Click a metadata row to read its whole value, wrapped and selectable, instead of a value cut off with "…". Long DICOM values are read in full when opened.
- Keep the Metadata panel open for files opened in new VS Code tabs once it is turned on, like the histogram.
- Open HEIC photos (`.heic`, `.heif`, `.hif`) with the HEVC decoder the computer already has; the viewer includes none because HEVC is patent-licensed. This works in the browser viewer where the browser offers HEVC, such as Chrome on a Mac, and in VS Code on Macs. Elsewhere the viewer says that no decoder was found and what to do. Photos are shown as 8-bit.
- Open ND2 files with lossless compression, without their index, or with frames missing after an interrupted acquisition. Missing frames are shown empty and named as missing instead of shifting all later frames, and 16-bit colour camera images appear in colour.
- Open LIF files that contain xz, xt or line scans, empty or aborted series, channels of different bit depths, or colour images stored as blue, green, red. Channels carry their dye names.
- Show the channels of CZI, ND2 and LIF files together as a coloured composite. Choose **Show Channels Panel** in the right-click menu; names and colours come from the file. Files still open on one channel unless `tiffVisualizer.channels.autoComposite` is on.
- Open single Leica images (`.lof`), which LAS X saves next to its projects. LIF files name the lifetime (FLIM) recordings the viewer cannot show instead of leaving them out silently.
- Open large colour CZI images faster and in less memory: they load in tiles from 16.7 megapixels on, and pointing at a pixel still reads its exact value.
- Use the real range of 12 and 14-bit cameras in gamma mode for CZI, ND2 and LIF files, instead of the full 16 bits, which showed them almost black.
- Show colour pictures with 8 bits per colour in CZI, ND2, LIF and JPEG XR files as they were stored, instead of stretching their brightness.
- Open HDR screenshots from Windows (`.jxr`) with a white desktop instead of almost black. The pixel readout still shows the stored values.
- Use the regions and binary layers that NIS-Elements stores in ND2 files: the **ROIs** tab of the Measure panel draws a layer over the image and adds stored regions and objects as ROIs, ready to count and measure.
- Open Leica LAS X projects (`.xlef`) with all their images from LOF and TIFF files.
- Hide the pixels that a GeoTIFF's mask page declares to be outside the scene. They no longer count in the range, the histogram and measurements; **Show Masked Pixels** in the right-click menu brings them back.
- Open TIFFs from ImageJ with the brightness range they were saved with, for each channel of a composite. **Full range** in the range menu goes back to the image's minimum and maximum.
- Offer the brightness range last set in ZEN for CZI files, as **Saved in ZEN** in the range menu.
- Name the CZI sliders Scene, Phase, Illumination, View, Rotation and Block instead of single letters.
- Plot the decay curve of lifetime images (`.sdt`): the pixel under the pointer beside the selected ROIs or the whole image. Choose **Show Decay Curve** in the right-click menu.
- See all scenes of a CZI slide at their places on it, with **Show All Scenes Together** in the right-click menu.
- Show the photos of the slide label and the whole slide that slide scanners store in CZI files, with **Slide Label and Overview…** in the right-click menu.
- Find the right image in a LIF with many series, or an ND2 with many stage positions: **Overview of All Series…** in the right-click menu shows a small picture of each, and a click opens it.
- Show a stack in one picture: **Maximum Projection** in the right-click menu of CZI, ND2, LIF and FITS files, volumes (NIfTI, NRRD, MetaImage, MRC), NumPy stacks and multi-page TIFFs, with mean, sum and minimum beside it. It works along Z, time or another axis, and for every channel of a composite.
- Step through Z and time in a channel composite without a grey flash of one channel in between, in OME-TIFF files too.
- Show the objective, exposure, wavelengths and acquisition date of CZI files in the Metadata panel, and open CZI files with complex samples as their magnitude.
- Step through the time bins of compressed SDT files without decompressing them again each time.
- Keep images opened from a URL apart when they have the same name, and delete the downloaded copies after 30 days or beyond 1 GB. **Clear Downloaded Images…** deletes them at once.
- Recover after a damaged file: a crashed decoder is replaced, and the memory a broken header made it reserve is given back instead of being kept until the tab closes.
- Open NRRD (`.nrrd`), MetaImage (`.mha`) and MRC (`.mrc`, `.mrcs`, `.ccp4`) volumes, compressed ones too, with sliders for slices, time points and vector components. The voxel size reaches the scale bar and Measure, and the Metadata panel lists orientation and header fields.
- Open compressed NIfTI, NRRD, MetaImage and MRC volumes that unpack to more than 1 GiB, such as long fMRI series.
- Look at NIfTI, NRRD, MetaImage and MRC volumes in coronal and sagittal slices with the new **View** control. Slices far apart are drawn with their real proportions.
- Turn the slices of NIfTI, NRRD and MetaImage volumes the way brain viewers show them with the new **Turn** control: front or top up, with the patient's left on the right (**Radiological**) or on the left (**Neurological**). Files still open as stored, and the pixel readout keeps naming the stored position.
- Stay on the same slice when stepping to another volume or NumPy stack of the same shape, to compare scans and masks.
- Open NIfTI files that say they hold labels (intent code 1002) with the **Labels** colormap.
- Open a DICOM folder on the series with the most slices instead of the first one, which is often an overview scan.
- Show the notes, marks and regions stored in DICOM files over the image with **Show Notes and Marks** in the right-click menu. They are off until you turn them on.
- See which side is which on medical slices: letters at the edges name the patient's left (L), right (R), front (A), back (P), head and feet, in DICOM, NIfTI, NRRD and MetaImage files that say how the patient lies. **Hide Orientation Letters** in the right-click menu turns them off.
- Show color DICOM pictures, such as endoscopy, ultrasound and tissue slides, as they were recorded, instead of stretching their brightness. CT, MRI and other gray images keep the automatic range.
- Play slices, frames and time points as a film with the play button beside their slider, in every format that has one. DICOM films start at their recorded speed.
- Open the numeric variables of MATLAB `.mat` files, versions 5 to 7.
- Open files without a header (`.raw` and others) by entering their width, height and number type. The form suggests sizes that fit the file and remembers your answers, so the next file of the same size opens at once. In VS Code, run **Open Raw Data File…**.
- Open Zarr folders, versions 2 and 3 and OME-Zarr, with **Open Folder as Zarr Dataset** or by dropping the folder on the website. Only the chunks on screen are read, so large images open on an overview and sharpen as you zoom.
- JetBrains IDEs: every export asks where to save, in the IDE's own dialog. Before, it did nothing in IDEs up to 2025.1, and 2026.1 saved to the Downloads folder without asking.
- JetBrains IDEs: open Zarr folders, NRRD, MATLAB (`.mat`), PyTorch and raw files with **Open in Scientific Image Visualizer** in the project view.
- Open the tensors of safetensors and PyTorch (`.pt`, `.pth`) files, without executing anything in them.
- Show all channels of a NumPy tensor together: argmax, largest, mean, norm, side by side, and optical flow as colors, magnitude or angle.
- See a zoom level of a whole-slide DICOM image as one picture instead of single tiles: choose **Whole slide** under **Series**, for levels of up to 25 megapixels.
- Look at the slices of a Siemens mosaic one by one: choose **Single slices** under **Series**, for a file or a folder.
- Open files that are both DICOM and TIFF as DICOM, also when their name ends in `.tif`.
- Show standardised uptake values (SUV) beside the stored values of PET images in DICOM files.
- Plot an ROI along the slices, frames or time points of a file, such as the time course of a region, and export it as CSV.
- Show the first slice of large compressed NIfTI, NRRD and MRC volumes at once, and unpack the rest while you look at it.
- Open Becker & Hickl SDT files from FIFO imaging, with several detector channels in one block, with LZ4 compression, or that begin with a decay curve. Files that are cut short show the part that is there.
- Open CZI files whose channels, slices or time points do not all exist, whose channels differ in bit depth, or that contain a damaged tile or a damaged directory. What is missing stays empty and is named instead of failing the file.
- Fix CZI mosaics that drew overlapping tiles in the wrong order or lost the edge of a pyramid level, and channel names taken from the experiment settings instead of the image. Line scans show as an image, and scenes carry their names.
- Zoom into large CZI mosaics with detail appearing tile by tile from the centre, instead of all at once, and pan without decoding the same tiles again. Mosaics stored without a pyramid open with far less memory, on an averaged overview instead of single noisy pixels.
- Open more JPEG XR files: fixed-point, RGBE, 5:5:5, 5:6:5, 10:10:10, black-and-white, and files with five to eight channels. Fix scrambled pixels in formats with an unused fourth channel (32-bit BGR, 64-bit half, 128-bit float), invisible images whose alpha is stored inside the image, and wrong CMYK colours.
- Show the rows a cut JPEG XR file holds, and say how many are missing, instead of filling the rest with invented pixels. JPEG XR tiles in TIFF and CZI files are checked in the same way.
- Take the pixel size of ND2 and LIF files for the scale bar and Measure.
- Show the names of ND2 stage positions in their selector, and the depth, time or delay of the current plane beside the sliders of ND2, LIF, CZI and SDT files.
- Open `.geotiff` files as TIFFs in VS Code, the browser viewer and JetBrains IDEs.
- Open JPEG 2000 files above 50 megapixels, such as satellite bands and orthophotos, several times sooner: a reduced picture first, with full detail loaded where you zoom in.
- Read and measure pixels in JPEG and PNG pictures above 268 megapixels, such as stitched panoramas, where every value was 0.
- Report a damaged size in a JPEG 2000 file or JPEG 2000 TIFF at once, instead of first taking up to 2.5 GB of memory for it.
- Show map coordinates for georeferenced JPEG 2000 files, and take their pixel size for Measure and the scale bar.
- Open JPEG XL images and JPEG XL-compressed TIFFs written by libjxl 0.12 or older that strictly conforming decoders reject, such as some lossless float32 depth maps.
- Step through the frames of JPEG XL animations and multi-page files, and look at the depth, thermal, mask and other extra channels of a JPEG XL file with the new **Frame** and **Channel** controls.
- Open JPEG XL files that are cut short, showing what is there; files with more than four extra channels; CMYK files; and integers of 17 to 24 bits with their stored values.
- Show JPEG XL pictures in Display P3, Adobe RGB and other profiles in their right colours, and fix colours that were too dark at the edges of images with premultiplied alpha.
- List the Exif data, colour space and coding of JPEG XL files in the Metadata panel.
- Decode JPEG XL faster and with far less memory for 8- and 16-bit pictures. TIFF and DICOM files with JPEG XL inside no longer freeze the viewer while they decode.
- Open more JPEG XL-compressed TIFFs: extra bands, half floats, 9 to 15 bits, and files whose opaque alpha channel the encoder left out.
- Add optional barcode and QR code scanning with Tapirscan. Turn on **Scan Barcodes** in the image's right-click menu to scan every image you view; each code shows its type and text on the image, ready to select or copy. It reads QR Code, Data Matrix, PDF417, Aztec, MaxiCode, EAN, UPC, Code 128, Code 39, Code 93, ITF, Codabar and DataBar.
- Show the stored values in 8- and 16-bit `WhiteIsZero` TIFFs and invert only what is painted. Compressed and tiled files used to report inverted values, and uncompressed ones were not painted inverted.
- Step through the planes of FITS cubes and compressed TIFF stacks several times faster and with less memory, and open integer FITS images about twice as fast.
- Keep the viewer responsive while files in JPEG 2000, JPEG XR, LERC or LZMA decode.
- Use less memory for 8- and 16-bit DICOM, FITS, ND2, LIF, JPEG 2000 and JPEG XR images.
- Decode small or few-strip floating-point TIFFs faster.
- Decode CCITT fax TIFFs (Group 3, Group 4 and Modified Huffman) faster: an A0 drawing at 600 dpi now builds its preview about 14 times faster.
- Open JPEG 2000 files that used to fail: files that are cut short (with a message that parts are missing), images with more than four components (a **Component** selector switches between them), 17 to 20 bits per sample, unusual colour spaces, more than 32 quality layers, changed progression orders and very wide images. `.jph` and `.jhc` files (HTJ2K) open too.
- Show JPEG 2000 colours correctly: palette images in their colours, sYCC and CMYK as RGB, and a fourth component as transparency only when the file says so. Lossy files are up to a few brightness levels closer to the original, and files with a region of interest, mixed bit depths or settings that change between tiles show their correct values.
- Open 8-bit colour JPEG 2000 files with their stored colours, like a PNG, instead of stretching their contrast. Gray and deeper files still open on the range of their values.
- Decode JPEG 2000 about a quarter faster.
- Open JPEG-LS files (`.jls`), with the largest error of near-lossless files in the Metadata panel, and JPEGs named `.jfif`, `.jpe`, `.jif`, `.jps`, `.mpo` or `.thm`.
- Open lossless JPEGs that used to fail, such as files with separate scans per colour or subsampled components, and show the readable part of files that are cut short. Lossless JPEG, also inside DICOM, decodes about three times faster and no longer blocks the viewer. A fourth component is no longer drawn as transparency.
- Read the stored values of JPEGs with a colour profile, such as Display P3 photos from a phone, Adobe RGB, camera and grey profiles. The readout, histogram, measurements and exports showed the values the browser had converted to sRGB. The picture keeps its colours, also after a range or gamma change.
- List a JPEG's coding, chroma subsampling, estimated quality, colour profile, density and comment in the Metadata panel.
- Open arithmetic-coded JPEG, 12-bit progressive JPEG and 12-bit JPEG with any whole-number chroma subsampling. Turn lossless, JPEG-LS and 12-bit JPEGs upright by their Exif orientation, as other JPEGs are. JPEGs with padding before the Exif data list their metadata, and lossless or 12-bit files with a very large colour profile no longer open empty.
- Say how many rows are missing when a JPEG is cut short, as a photo or inside DICOM and CZI, instead of showing grey filler as if it were measured. Cut-off lossless and 12-bit JPEG frames in DICOM show their readable part. JPEG frames wider than 16,384 pixels open in DICOM and CZI.
- Open TIFFs whose blocks are lossless JPEG or 12-bit JPEG, as scanners, DNG converters and GDAL (`NBITS=12`) write them.
- Apply colormaps to 8-bit grey JPEG and PNG images, which also take a quarter of the memory once their pixels are read.
- Name Exif and GPS tags of photos and show their values in readable form.
- Convert Aperio slides with compression 33003 from YCbCr whatever their photometric tag says, and refuse JPEG 2000 TIFF blocks that do not match the TIFF's own tags instead of showing noise.
- Decode 16-bit and float64 TIFFs, FITS, NumPy, NetCDF, SGI and uncompressed CZI files faster.
- Decode DICOM, Becker & Hickl SDT, ND2, LIF, EXR, MPAS NetCDF meshes and 16-bit PGM/PPM files faster. Zstandard TIFFs decode two to four times faster in most cases.
- Decode LZW-compressed TIFFs about twice as fast, and Deflate TIFFs with a horizontal predictor and tiled Deflate/LZW TIFFs faster.
- Open uncompressed TIFFs and switch between TIFF pages faster.
- Show large compressed TIFFs sooner in the browser viewer: decoding starts in smaller pieces while the file is still being read, so a 536 MB tiled Deflate float image appears about a quarter sooner and an 80 MB one about a tenth sooner.
- Show very large uncompressed tiled TIFFs about twice as fast in the browser viewer: a 604 MB tiled float image now reads only what the preview and zoomed detail need.
- Large PIZ, RLE, ZIP1, PXR24 and B44 EXR files decode across the parallel workers that ZIP files already used, with the same samples as before: an 8k RGB half-float PIZ file opens in about 2 s instead of 10 s. Files outside that path decode in the background worker again rather than on the viewer's thread.
- Open NumPy matrices too large for a canvas, or larger than 2 GB, which used to fail. They open on an overview and read the stored values from the file as you zoom: a 2.15 GB float32 array opens in about 3 seconds in the browser viewer, and a 1 GB one twice as fast as before.
- Open colour TIFFs too large for a canvas (more than 268 megapixels, or a side above 32,767 pixels), which used to fail. 8- and 16-bit RGB and RGBA in strips or tiles, including JPEG-compressed tiles, open on a generated preview and load the original pixels as you zoom. The browser viewer reads uncompressed RGB strips from the file as needed, so a 2.5 GB image opens in a few seconds.
- Open TIFF pyramids stored in SubIFDs, such as pyramidal OME-TIFF, at the level that fits the window and load detail as you zoom, like pyramids stored as reduced-resolution pages. A 16384 × 16384 RGB pyramid that took about four seconds now appears in well under one.
- Open TIFF stacks and pyramids from disk by reading only the page or level on screen, as files on the web already do. A pyramid of several gigabytes opens within the browser viewer's memory, each channel or page of a multi-page pyramid opens at the level that fits the window, and zooming in loads full detail for every compression and colour type, including palettes, WebP, LERC and turned images.
- Show the right channel, Z and T when an OME-TIFF pyramid opens at a reduced level.
- Open the TIFF files of slide scanners and microscopes under their own suffixes: Aperio `.svs`, Akoya `.qptiff`, Leica `.scn`, MetaMorph `.stk` and Zeiss `.lsm`. The pixel size in Aperio, Leica, Philips, MetaMorph and Zeiss metadata sets the scale bar and Measure.
- Show every plane of TIFF stacks that describe only their first one, such as ImageJ stacks above 4 GB, MetaMorph stacks and volumetric TIFFs.
- Measure and draw on images too large to load whole, such as slides, large maps and CZI mosaics, where shapes, lines, points and the scale bar did nothing above 50 megapixels and had the wrong scale between 40 and 50. Positions and lengths are in pixels of the whole image. Intensities of regions up to 16 megapixels are read from the stored pixels; those of larger regions come from the smaller version of the image and are marked.
- Show images two to three times sooner on computers without a graphics card (cloud machines, VMs, remote desktops) whose browser draws WebGL in software: the viewer now uses its own CPU renderer there. A 4000 × 3000 photo appears after about 0.3 s instead of 0.8 s, and a display change takes about 0.1 s instead of 0.3 s. Computers with a graphics card are unaffected.
- Open images a little sooner in VS Code: the viewer code an image needs is fetched at once instead of piece by piece, most noticeably on the first TIFF of a session.
- Update the histogram of 8- and 16-bit images almost instantly when display settings change, and show the exact histogram of large images right away.
- Keep channel sliders smooth on large multichannel images, and render 16- and 32-bit integer NumPy, FITS and DICOM images on the GPU.
- Re-render zoomed regions of large tiled TIFFs from already decoded samples when display settings change.
- Fix a range mismatch between the GPU and CPU renderers for 16-bit images in normalized float mode.
- Fix panning that kept following the cursor after the mouse button was released outside the window, and keep a drag-pan going when the cursor leaves the window in the image viewer, as in the Xenium viewer.
- Add a Xenium viewer with image channels, cell outlines and gene transcripts.
- Add a scale bar to the Xenium viewer and make Toggle Scale Bar work there.
- Keep a dragged scale bar at its place in the image. The new `tiffVisualizer.scaleBar.anchorToImage` setting (default on) controls this; turn it off to keep the bar in the bottom left of the viewer instead.
- Add cell overlays to ordinary images using TIFF label masks or Parquet boundaries, with CSV/TSV measurement tables.
- Add `tiffVisualizer.cells.sampleNamePattern` to take `{sample_name}` from the image name with a regular expression, and allow wildcards (`*`, `?`, `[a-z]`, `{a,b}`) in cell file paths.
- Fix the scale bar and Measure values for ImageJ TIFFs with fractional pixel sizes, and keep trailing zeros in large values (`2000` was shown as `2`).
- Add channel and gene groups, and improve multichannel image controls.
- Add optional scroll-to-zoom and drag-to-pan controls.
- Zoom about the cursor with modifier-wheel and trackpad pinch
- Improve Fit for small images and window resizing.
- Open Radiance files with the extensions `.rgbe` and `.xyze`.
- Show the readable part of PNG, TGA, BMP, HDR, PFM, PGM, PPM, PBM, PAM and SGI files that are cut off or still being written, with a note of how many rows are there, instead of only an error. Missing rows do not count for the display range.
- Fill the Metadata panel for TGA, BMP, WebP, AVIF, ICO and HEIC images, with their size, channels, bit depth and statistics. It used to stay empty. It also lists what the file says about itself: Exif data, colour profile, coding and chroma subsampling, frames of an animation, a BMP's pixel size, the pictures in an icon, and the author, date and gamma of a TGA.
- Read the class number of a segmentation mask stored as a palette PNG: the pixel readout shows `index 1` before the colour. **Use Palette Index as Value** in the right-click menu makes the histogram, measurements and colormaps read the numbers too.
- Look at every picture in an icon or cursor file with the new **Picture** control; only the largest one could be seen.
- Read 10 and 12-bit AVIF images at their full precision, where the values used to be reduced to 8 bits. Files with transparency, animation, HDR or wide-gamut colours still give 8 bits, and the viewer says so.
- Open `.pnm`, `.phm` (half-float) and `.pf4` (RGB with alpha) files, PGM and PPM files redirected to a file in Windows PowerShell as text, and more header variants of NetPBM, PFM and Radiance HDR files. PAM files whose last band is not transparency are no longer shown partly transparent, and CMYK ones appear in colour.
- Say more about simple image files in the Metadata panel: a PFM scale factor (which is not applied to the values), samples outside the range a PGM or PPM header declares, and how many images a file holds. An `.hdr` file that is really an ENVI, ESRI or NIfTI header is named as such.
- Show Photoshop files saved without "Maximize Compatibility", and Krita and OpenRaster files without a merged image, as composed from their layers. They used to show the white placeholder or a small thumbnail.
- Draw Photoshop layers closer to the original: fill opacity, mask density, "Hide All" masks and layers with both a pixel and a vector mask are applied, and Levels and Curves of grayscale documents no longer tint the picture red. 16-bit Lab documents with transparency open.
- Draw the blend modes that layers used to lose: Color Burn, Linear Burn, Darker Color, Color Dodge, Linear Dodge, Lighter Color, Soft Light, Hard Light, Vivid Light, Linear Light, Pin Light, Hard Mix, Hue, Saturation, Color, Luminosity, and Photoshop's Subtract and Divide. They were shown as Normal. You can also choose them for your own layers.
- Draw pass-through groups that have partial opacity or a mask as Photoshop and GIMP do. Adjustments in them used to have no effect, and blend modes ignored the layers below the group.
- Fix edits to a layer inside a pass-through group, such as its opacity or blend mode, which did not change the picture.
- Composite documents with layer masks, clipped layers or moved layers in a blend mode two to three times faster where WebAssembly does it.
- Show Krita's clone layers, solid fill layers, canvas background colour, CMYK and Lab layers, and several transparency masks on one layer. Animated layers show the frame Krita has open instead of the first one, and 16-bit layers keep their 16-bit values.
- Use less memory for Krita documents: a layer takes the size of its painted area instead of the whole canvas.
- Use less memory for documents with many groups or clipped layers: a group takes the size of its layers instead of the whole canvas.
- Fix a group turning the whole picture invalid when it held only layers clipped to a hidden one.
- Draw Photoshop's adjustment layers with Photoshop's own formulas. Levels, Curves, Exposure, Brightness/Contrast, Hue/Saturation, Black & White (now with its tint), Posterize and Threshold used to look clearly different; the filters you add yourself change in the same way.
- Draw Photoshop fill layers and shapes whose pixels the file does not store: solid colours, gradients, vector masks and artboards with their background. They used to be missing or uncut.
- Fix Photoshop gradient map layers, which were read and exported with their colours at the wrong positions.
- Show Photoshop, Krita, OpenRaster and GIMP files in the colours of their embedded profile (Adobe RGB, Display P3 and similar), flattened and as layers. They used to look dull. The Metadata panel names the profile; pixel values stay the stored ones.
- Open 16-bit Photoshop files of up to 100 megapixels (they stopped at 78), and decode 16 and 32-bit ones and their layers faster, on several processor cores.
- Report files that are cut off or damaged to Python, REST and MCP clients: `inspect` says how many rows or tiles could be read.
- Open PAM files with more than four bands, one at a time with the new **Band** control.
- Pick one EXR layer after another without reading the file again each time (files up to 128 MB).
- View the saved selections, spot plates and other extra channels of Photoshop files one by one with the new **Channel** control, under the names they have in Photoshop. Multichannel files show their inks on white instead of only the first channel in gray.
- Fix the browser viewer covering the bar with **Open Layers** and the preview choice of layered documents with its toolbar.
- Open `.pdd`, `.psdt` and `.xcf.gz` files.
- Draw the layers of GIMP files as GIMP does: soft edges, partial opacity and blend modes in linear light, and Soft Light, Grain Extract, Grain Merge, Luminance and the HSV and LCh modes with GIMP's own formulas. They used to be approximated. XCF exports keep these settings.
- Show GIMP images of more than 8 bits with 16 bits instead of 8, and read hidden GIMP layers only when Layers opens.
- Fix exported XCF files opening in GIMP with their layers in reverse order.
- Open GIMP files with a damaged or empty layer, and files of the newest GIMP versions. The first view of a GIMP file now blends pass-through groups as the Layers view does.
- Keep blend modes the viewer cannot draw, such as Dissolve, when exporting layers to a format that has them, keep group masks in PSD and KRA, and name what is lost before and after the export.
- Decode the layers of Krita and OpenRaster files only when the Layers view is opened, which saves memory. Layer names containing ">" no longer lose layers.
- Open `.krz`, `.afdesign` and `.afpub` files. Affinity files say that only their thumbnail can be shown, and its size.
- Add SGI RGB image support.
- Open TIFFs from a URL with the same decoder as local files. Remote JPEG, ZSTD, WebP, LERC, JPEG 2000, JPEG XL, LZMA, palette, CMYK, sparse and rotated TIFFs used to fail or show wrong colours or values, and placement in the metadata now matches too. A busy server is asked again instead of leaving the image or a tile empty.
- Recognize the levels of slide scans that do not mark them as reduced (Aperio SVS and similar layouts), so the thumbnail, label and overview photo stay separate pages.
- Open TIFFs that name JPEG XL by its newer compression number (52546).
- Fix a browser viewer page that stayed blank after a reload when a measurement region had been drawn, and a shared link that sometimes opened to an empty page.
- Open CCITT fax TIFFs (Group 3, Group 4 and Modified Huffman) stored as tiles, not only as strips.
- Fix Group 3 fax TIFFs with fill bits, which failed to open or showed wrong pixels.
- Fix 1-bit `WhiteIsZero` TIFFs without fax compression showing inverted.
- Keep thin lines and small text visible when a black-and-white scan or mask is zoomed far out.
- Open very large fax scans, such as A0 drawings at 600 dpi, as a preview that loads full detail when you zoom in.
- Improve NumPy dataset loading and navigation.
- Add an intensity color bar for single-channel images, with value labels that follow the display range, gamma and colormap. Turn it on with **Toggle Color Bar** or the right-click menu, and include it in PNG exports and copied images. A fitted image leaves room for the bar.
- Name menu entries for what they do next: **Show Histogram** or **Hide Histogram** instead of **Toggle Histogram**, likewise for the metadata, measure and channels panels, the scale bar and the decay curve. Commands in the Command Palette keep their **Toggle** names. On the website, **Scroll to zoom** and **Light theme** show a check mark while they are on.
- Keep the digits of small display ranges in the VS Code status bar, its tooltip and the range menu: data between 0.0001 and 0.004 used to read `[0.00, 0.00]`.
- Decode TIFFs with any combination of compression, sample size (1 to 32 and 64 bits), signedness, byte order, bit order, strips, tiles and planes. Many of these were refused, and some showed wrong pixels, such as 64-bit integers in LZMA and 2-bit samples in ZSTD.
- Open SGI LogL and LogLuv TIFFs, L\*a\*b\* TIFFs in their colours, and uncompressed YCbCr TIFFs.
- Open TIFFs that leave out or misstate the byte counts of their strips.
- Shorten very long lists in the TIFF tag view, and name more private tags.
- Fix wrong values in some TIFFs: tiled files with extra bands and a predictor or an uneven tile width, tiled palette files with LZW compression, and LERC pixels that the file marks as invalid (they now read NaN).
- Keep the map position, band scales, units and band names of large GeoTIFFs, which open at an overview.
- Fix swapped red and blue in some JPEG XR files, EXR files that mixed the channels of several layers, ND2 files whose dimensions were mislabelled, and the CZI pixel size of files that store it only in their image metadata.
- Fix layers in the Layers view: later GIMP groups lost their children, moved Krita layers and masks were drawn at the wrong place, and masks on Photoshop groups were ignored.
- Open gzip-compressed FITS files (`.fits.gz`, `.fit.gz`, `.fts.gz`, `.ftz`) directly.
- Show where a pixel lies as DS9 counts it, from 1 at the bottom left, beside the position in FITS images.
- Choose which image of a multi-extension FITS file to show, such as `SCI`, `ERR` and `DQ`, by name and size.
- Read only the plane on screen from FITS cubes and multi-extension files of 32 MB and more, so files larger than 2 GB open and planes past 4 GB are reachable.
- Step through FITS cubes with the arrow keys without losing the slider.
- Fix wrong values in some FITS files: unsigned 64-bit integers were rounded twice, PLIO-compressed masks and older `.fz` files with 8- or 16-bit GZIP or RICE tiles were misread, and `BLANK` was applied to floating-point images, where it has no meaning.
- Open FITS files whose first extension is a spectrum or an unsupported table, and drop axes of length 1.
- Open FITS images too large to show whole, such as survey mosaics, on an overview that loads the stored values as you zoom.
- Show the readable part of FITS files that are cut short or have damaged compressed tiles, with a warning, instead of failing.
- Start the debayer panel with the colour filter pattern a FITS file from an astronomy camera names.
- List the FITS header, and the attributes of NetCDF variables and files, in the Metadata panel.
- Show the date, pressure level, frequency or other coordinate of each step beside the plane controls of NetCDF and FITS files.
- Read only the plane on screen from classic NetCDF files of 32 MB and more and NetCDF-4 files of 128 MB and more, so files larger than 2 GB open.
- Open NetCDF and HDF5 files on their first field instead of on cell bounds or coordinates, and list supporting variables last.
- Open HDF5 and NetCDF-4 variables compressed with Zstandard, LZ4, bitshuffle, Blosc, SZIP or JPEG-LS, and half-precision, boolean and enum variables. A file with an unsupported filter now says which one.
- Fix wrong values in some NetCDF files: bytes equal to -127 or 255 were hidden as missing, 64-bit fill values near other values hid those too, and files with a single record variable of an odd size were read with a shift.
- Open NetCDF files that are still being written, use other calendars, or name their axes unusually.
- Open DICOM folders with JPEG 2000, JPEG-LS, lossless JPEG, JPEG XL, RLE and deflated files, search their subfolders in VS Code too, and reach every volume, diffusion weighting and cardiac phase of a series instead of one image per slice position. Series show their description, and scanning reads only the file headers.
- Add NIfTI files as layers, such as a segmentation over its scan. Volumes and NumPy stacks in the Layers view follow the slice of the image below them.
- Show the real values of more DICOM files: enhanced CT, MR and PET used to ignore the rescale of their frames (air read 0 instead of -1000), dose files read raw integers instead of gray, and lookup tables, 64-bit integers, left-aligned samples and 10- to 16-bit YBR colour were read wrongly. The pixel readout adds the unit, such as HU.
- Open more NumPy files: structured arrays one field at a time, dates and durations, `scipy.sparse` archives as their matrix, `(H, W, C)` arrays with any number of channels, stacks above 4 GB, and small but very long arrays such as point lists. Compressed archives open about 40% faster and Fortran-order arrays three times faster.
- List every member of an NPZ archive in the Metadata panel, with the reason when one cannot be shown.
- Adjust the range of inverted X-rays (`MONOCHROME1`) and WhiteIsZero TIFFs without copying and uploading the image again at every step.
- Open large JPEG 2000 DICOM frames, such as mammograms, about twice as fast by decoding them in several workers.
- Open large multi-frame DICOM files, such as enhanced CT or tomosynthesis, by reading only the header and the frame on screen.
- Open large NPZ archives by reading only the array and slice on screen. Local archives above 2 GB, which failed before, now open.
- Open Fortran-order NumPy matrices that are too large to open whole, such as those written by MATLAB or Julia, by zooming into pieces like other large matrices.
- Open large masks, label maps and big-endian NumPy arrays with a fraction of the memory and up to a third faster.
- Read and measure label numbers in DICOM label map segmentations, with the segment's name, instead of the palette colour.
- Browse enhanced multi-frame DICOM by slice position, time, b-value or echo instead of by stored frame, and pick the segments of a segmentation by name.
- Measure in millimetres in enhanced DICOM, ultrasound and scanned film, and leave the padding around a CT out of the automatic range.
- Open more DICOM files: frames split into fragments without an offset table, the complete frames of a file that ends early, files without a preamble, and deflated, uncompressed-in-items and progressive JPEG frames. Files that hold no image, such as reports or PDFs, say what they are.
- Leave an OME-TIFF channel out of the composite when the open file does not hold it, instead of drawing another plane under its name.
- Show small float values such as `1.61e-17` in the pixel readout, which used to read `0`.
- Report a damaged or unsupported file once instead of decoding it a second time on the viewer's own thread, which could freeze the tab, and let a slow decode of a large file finish instead of stopping it after 30 seconds and starting over.
- Show an error when a decoder returns too few or too many samples for the image size, instead of a black or shifted picture.
- Open local files in VS Code by their content when the name is wrong, such as a PNG called `scan.tif` or a FITS image called `frame.dat`, as the browser viewer already does. NIfTI, NetCDF-4 and DICOM files without a preamble are now recognised by content everywhere.
- Say what a file really is when it is not an image: a Git LFS pointer that still needs `git lfs pull`, a web page saved by a failed download, a PDF, an archive or a raw photo.
- Open gzip-compressed TIFF, EXR, NumPy, NetCDF, DICOM, PFM and PNM files directly, such as `image.tif.gz`, and read `.nii.gz` files that were compressed in several blocks, as `bgzip` does.
- Show the previous image at once when you switch back to a FITS, CZI, ND2, LIF, SDT, NetCDF, JPEG XL, JPEG XR, JPEG 2000 or SGI file, instead of reading and decoding it again.
- Offer **Add Image to Visualizer Collection** and **Add Image as Layer** in the Explorer for every supported format; PGM, PBM, NIfTI, JPEG 2000, JPEG XR, SDT and others were missing. `.nc4`, ND2, LIF, SDT, JPEG XR and JPEG 2000 files open a little sooner in VS Code.
- Apply brightness, gamma, normalisation and colour maps to WebP, AVIF, ICO and BMP images again. After the fast first display they were ignored.
- Read PNG samples exactly in every variant: 8-bit files with a colour profile or gamma tag, sub-byte and palette images, `tRNS` keys and interlaced files. PNGs saved under a `.jpg` name open, rotated PNGs stand upright, and files with a wrong checksum or a missing end open.
- Read BMPs with palettes, run lengths, 16-bit colour and channel masks in the background instead of through the browser. A grey-palette BMP reports one channel.
- Show 32-bit TGAs whose alpha channel is unused, which opened as an empty picture, and open run-length and palette TGAs without waiting for a second decoder to start.
- Show the readable part of EXR files that are cut off, damaged in places or still being rendered, and say how much of the image is missing. They used to fail.
- Decode tiled, DWAA, DWAB, ZSTD and multi-part EXR files across the parallel workers as well, and open files with deep parts beside ordinary ones, unusual header attributes or rows stored bottom to top.
- Find EXR channels by name in any case (`r`, `Red`), read integer ids exactly, and list the header in the Metadata panel in plain words: windows, compression, channel types, time code, frame rate and colour primaries.
- Open `.apng`, `.dib`, `.cur`, `.icb` and `.vda` files.
- Show GDAL band names and units as written instead of with XML escapes such as `&amp;`, and name bands of converted netCDF files by their `long_name`.
- Read OME-TIFF files whose channel names contain `>`, whose RGB pages do not say that they hold three samples, or whose pages refer to their own file by name.
- Open single-band TIFFs of signed, 32- and 64-bit samples that are too large for a canvas, such as int16 elevation models, with a preview and detail on zoom. White-is-zero and palette images, such as film scans and land-cover maps, open the same way.
- Load white-is-zero TIFFs across the parallel workers, and keep them the right way round when zooming into remote ones.
- Read int32, uint32 and float64 values exactly while a TIFF is shown at a reduced level; values past seven digits were rounded.
- Say why a TIFF took too long or needed too much memory, instead of decoding it a second time while the window is blocked. The Metadata panel names the fallback decoder when it was used.
- Open TIFF files with old-style JPEG compression (compression 6), as older scanners and document archives wrote them.
- Show the class number of palette TIFFs, such as land-cover maps and masks, before the colour in the pixel readout. Their nodata value no longer hides colours that happen to contain the same number.
- Show TIFFs in their right colours when their tags call JPEG data RGB although it states that it is YCbCr. The Metadata panel says so.
- Set the contrast of very large web TIFFs without a small overview from about nine blocks across the image instead of the first one, which could be all cloud or water.
- Show the readable part of TIFF files that are cut short or have damaged strips or tiles, and say how much is missing, instead of refusing them.
- Open TIFF files in VS Code from servers that do not allow web pages to read them (no CORS headers).
- Set Gamma and Set Brightness offer to switch to gamma mode when an automatic or manual range is active, instead of accepting a value that changes nothing.
- Shorten the descriptions of the cell settings and link them to the guide, and remove the setting `experimentalRegionDecode`, which changed nothing.

## 1.11.0 (2026-09-06)

- Noticeable loading speedup for tiff, exr, png, jpg and other image formats by improving the startup procedure
- Add several additional tiff compression standards
- Read GeoTIFF georeferencing: named GeoKeys and a CRS label in the metadata panel, and map coordinates under the cursor
- Allow loading of massive tiff images. For images above 130 MP use lower resolution image combined with a high resolution area currently visible.
- Open standalone JPEG 2000 files (`.jp2`, `.jpf`, `.jpx`, `.j2k`, `.j2c`, `.jpc`) at native precision
- Load images from url using command

## 1.10.0 (2026-08-22)

- Rename the Command Palette category and the settings section from "TIFF Visualizer" to "Scientific Image Visualizer".
- Massive rust rewrite
- Speedup through parallelism, rust, gpu and general optimizations
- Improve performance logs and automatic tests
- Add measurement palette for segmenting objects
- Add experimental debayering mode, to try out different debayering schemes.
- Improve DICOM reading and add CZI, nd2, lif compatibility
- Add documentation command to see
- Set max canvas size to 268 megapixel
- Created corresponding website version

## 1.9.0 (2026-07-24)

- Add a metadata panel with file details, image statistics, and EXIF/GPS tags.
- Expand TIFF decoding support and handle additional sample, compression, orientation, and metadata edge cases.
- Add multidimensional navigation for OME-TIFF, FITS, DICOM, and NetCDF datasets.
- Add embedded or saved previews for ORA, KRA, PSD/PSB, XCF, and Affinity Photo documents.
- Reconstruct editable layers from ORA, KRA, PSD/PSB, and XCF, including groups, masks, clipping, common blend modes, and compatible adjustment filters.
- Add layer/filter duplication, filter copying, undo/redo, persistent layer state, and responsive worker-based compositing.
- Add compatibility-aware export to PNG, PSD, GIMP 3 XCF, KRA, and ORA.

## 1.8.0 (2026-06-20)

- Support more tiff compression formats
- Improve colormap support
- Speed up loading and decoding by in average 30% by using WebGL2/GPU
- Use Rust/WASM for HDR, 16bit PNG, EXR and TIFF

## 1.7.0 (2026-06-14)

- Add more file formats: webp, hdr, jxl, tga, bmp and ico files
- Renamed extension to Scientific Image Visualizer
- Improving the collection feature to have multiple images next to each other.
- Adding a layer feature allowing to compose multiple images with each other.
- Reworked colormaps into a unified feature: apply a colormap (pseudocolor) to any single-channel image as a non-destructive render setting that also works in layers, and decode colormapped RGB images back to float through the central pipeline.

## 1.6.0 (2026-03-30)

- Add option to add multiple files to collection
- Stabilize quick switching between images

## 1.5.0 (2025-12-01)

- Use a centralized rendering pipeline
- Use Rust decoding for tiff and npy files
- Use native png and jpg decoding
- Speedup webview creation time
- Improve Histogram appearance
- Can convert 8 bit rgb images into 24 bit float images

## 1.4.0 (2025-11-12)

- Add support for OpenEXR (.exr) HDR image files
- Support for 16-bit half-float and 32-bit full-float EXR images using the parse-exr library with Single channel (grayscale/depth), RGB, and RGBA support
- Speed up normalization changes
- Add right click menu with previously hidden commands
- Allow color picker to show modified values
- Add simple histogram support

## 1.3.0 (2025-10-21)

- Allow manual normalizations for all data formats
- Simplify the normalization implementations
- Allow interpreting rgb uint8 images as 24 bit image
- Fix several implementation issues regarding the normalizations

## 1.2.0 (2025-09-09)

- Fix Image size visualization
- Allow masks to filter images
- Add option to switch NaN color to fuchsia
- Fix Image jumps to top left when starting to zoom in
- Add support for npy, png, jpg, pfm, ppm and pgm files

## 1.1.0 (2025-07-01)

- Add automatic float normalization and gamma/brightness settings for float images

## 1.0.0 (2025-06-15)

- Initial release of TIFF Visualizer.
