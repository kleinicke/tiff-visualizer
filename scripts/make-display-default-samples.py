#!/usr/bin/env python3
"""Synthetic samples for the display-default switches (docs/experiments.md).

Writes test-samples/display-defaults/: for each switch a file it helps and,
where there is one, a file that shows its downside. Needs numpy, scipy,
pillow, openexr, astropy, pydicom, netCDF4, nibabel and global-land-mask.
"""
import pathlib
import sys

import numpy as np
from scipy import ndimage

OUT = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else 'test-samples/display-defaults')
OUT.mkdir(parents=True, exist_ok=True)
rng = np.random.default_rng(7)


def grid(height, width):
    return np.mgrid[0:height, 0:width].astype(np.float64)


def exr():
    import OpenEXR
    h, w = 300, 420
    y, x = grid(h, w)
    floor = np.where(y > 190, 0.16 + 0.10 * (((x // 35) + (y // 22)) % 2), 0.0)
    wall = np.where(y <= 190, 0.10 + 0.12 * x / w, 0.0)
    rgb = np.stack([(floor + wall) * tint for tint in (1.0, 0.92, 0.80)], -1)
    depth = np.where(y > 190, 9.0 - (y - 190) / 20, 9.0)
    for cx, cy, r, colour, dist in ((130, 175, 62, (0.75, 0.10, 0.08), 4.0), (285, 195, 48, (0.08, 0.30, 0.70), 3.2)):
        nx, ny = (x - cx) / r, (y - cy) / r
        inside = nx**2 + ny**2 < 1
        nz = np.sqrt(np.clip(1 - nx**2 - ny**2, 0, 1))
        light = np.clip(0.45 * nx - 0.65 * ny + 0.6 * nz, 0, 1) + 0.06
        shine = np.clip(0.30 * nx - 0.45 * ny + 0.84 * nz, 0, 1) ** 60
        for c in range(3):
            rgb[..., c] = np.where(inside, colour[c] * light + 0.8 * shine, rgb[..., c])
        depth = np.where(inside, dist - 0.6 * nz, depth)
    # A lamp far above 1, as an emitter or a stray sample leaves in a render.
    lamp = (x - 355) ** 2 + (y - 45) ** 2
    rgb += (0.25 * np.exp(-lamp / 1800))[..., None]
    rgb[lamp < 14**2] = 500.0
    half = rgb.astype(np.float16)
    header = {'compression': OpenEXR.ZIP_COMPRESSION, 'type': OpenEXR.scanlineimage}
    OpenEXR.File(header, {'RGB': half}).write(str(OUT / 'render-with-lamp.exr'))
    OpenEXR.File(header, {'Z': depth.astype(np.float32)}).write(str(OUT / 'render-depth-only.exr'))


def room_mm(h=300, w=400):
    y, x = grid(h, w)
    depth = 4600 - 700 * x / w
    depth = np.where(y > 200, np.minimum(depth, 4600 - (y - 200) * 34), depth)
    depth = np.where((x > 60) & (x < 170) & (y > 120) & (y < 240), 2300 + (x - 60) * 1.5, depth)
    ball = 1 - ((x - 280) / 52) ** 2 - ((y - 190) / 52) ** 2
    depth = np.where(ball > 0, 1700 - 260 * np.sqrt(np.clip(ball, 0, 1)), depth)
    return depth + rng.normal(0, 6, depth.shape)


def gray16():
    from PIL import Image
    depth = np.clip(room_mm(), 0, 65535).astype(np.uint16)
    Image.fromarray(depth).save(OUT / 'depth-millimetres.png')
    (OUT / 'depth-millimetres.pgm').write_bytes(b'P5\n400 300\n65535\n' + depth.astype('>u2').tobytes())
    # Downside: a night photograph that is meant to be dark.
    y, x = grid(300, 400)
    sky = 2200 + 1500 * y / 300
    hills = 190 + 22 * np.sin(x / 46) + 9 * np.sin(x / 17)
    night = np.where(y > hills, 900, sky)
    moon = (x - 300) ** 2 + (y - 70) ** 2
    night = night + 5200 * np.exp(-moon / 1500)
    night = np.where(moon < 20**2, 15500, night) + rng.normal(0, 90, sky.shape)
    Image.fromarray(np.clip(night, 0, 65535).astype(np.uint16)).save(OUT / 'dark-night-photo.png')


def float_gray():
    from PIL import Image
    y, x = grid(300, 400)
    disparity = (210 * 900 / np.clip(room_mm(), 900, None)).astype(np.float32)
    disparity[:, :12] = np.inf  # Middlebury marks unknown pixels this way
    (OUT / 'disparity.pfm').write_bytes(b'Pf\n400 300\n-1.0\n' + disparity[::-1].astype('<f4').tobytes())
    noise = ndimage.gaussian_filter(rng.normal(size=(300, 400)), 28) * 60
    height = 640 + 260 * noise + 90 * ndimage.gaussian_filter(rng.normal(size=(300, 400)), 7) * 12
    Image.fromarray(height.astype(np.float32)).save(OUT / 'terrain-metres.tif', compression='tiff_deflate')
    # Downside: a network's probabilities, where 0.3 should not look like a hit.
    unsure = 0.12 + 0.2 * np.exp(-((x - 140) ** 2 + (y - 150) ** 2) / 2600) + 0.08 * np.exp(-((x - 300) ** 2 + (y - 90) ** 2) / 900)
    Image.fromarray(unsure.astype(np.float32)).save(OUT / 'probability-never-above-0.33.tif', compression='tiff_deflate')


def fits():
    from astropy.io import fits as pyfits
    h, w = 400, 500
    y, x = grid(h, w)
    sky = rng.normal(1000, 30, (h, w))
    turn = np.deg2rad(28)
    u = (x - 210) * np.cos(turn) + (y - 210) * np.sin(turn)
    v = -(x - 210) * np.sin(turn) + (y - 210) * np.cos(turn)
    radius = np.hypot(u, v * 2.1)
    arms = 1 + 0.55 * np.cos(2 * np.arctan2(v * 2.1, u) - radius / 11)
    sky += 260 * np.exp(-radius / 42) * arms + 5200 * np.exp(-(radius / 7) ** 2)
    stars = np.zeros((h, w))
    n = 220
    stars[rng.integers(0, h, n), rng.integers(0, w, n)] = rng.pareto(1.1, n) * 900 + 300
    sky += np.minimum(ndimage.gaussian_filter(stars, 1.3) * 8, 60000)
    sky[rng.integers(0, h, 40), rng.integers(0, w, 40)] = 64000  # hot pixels
    header = pyfits.Header([('OBJECT', 'Synthetic galaxy'), ('BUNIT', 'adu')])
    pyfits.PrimaryHDU(np.clip(sky, 0, 65535).astype(np.uint16), header).writeto(OUT / 'galaxy-and-stars.fits', overwrite=True)


def ct_slice(shift):
    h = w = 320
    y, x = grid(h, w)

    def ellipse(cx, cy, rx, ry):
        return ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 < 1

    hu = np.full((h, w), -1000.0)
    hu[ellipse(160, 165, 138, 98)] = -95   # fat
    hu[ellipse(160, 165, 126, 86)] = 52    # muscle
    for cx in (105, 215):
        hu[ellipse(cx, 155, 40 - shift, 56 - shift)] = -860
        for _ in range(26):
            hu[ellipse(cx + rng.uniform(-26, 26), 155 + rng.uniform(-38, 38), *rng.uniform(1, 3.2, 2))] = -120
    hu[ellipse(160, 148, 27 + shift, 36)] = 38    # heart
    hu[ellipse(166, 152, 13, 17 + shift)] = 150   # contrast-filled chamber
    hu[ellipse(160, 222, 17, 14)] = 720           # vertebra
    hu[ellipse(160, 222, 11, 8)] = 260
    hu[ellipse(160, 206, 6, 5)] = 20
    for angle in np.linspace(0.25, 2 * np.pi + 0.25, 15)[:-1]:
        hu[ellipse(160 + 118 * np.cos(angle), 165 + 79 * np.sin(angle), 9, 4)] = 640
    hu = ndimage.gaussian_filter(hu, 0.8) + rng.normal(0, 11, hu.shape)
    hu[ellipse(250, 250, 4, 4)] = 2900            # a metal marker
    return hu


def dicom():
    import pydicom
    from pydicom.dataset import FileDataset, FileMetaDataset
    from pydicom.uid import CTImageStorage, ExplicitVRLittleEndian
    folder = OUT / 'ct-series'
    folder.mkdir(exist_ok=True)
    root = '1.2.826.0.1.3680043.8.498.20261226.'
    for i in range(3):
        meta = FileMetaDataset()
        meta.MediaStorageSOPClassUID = CTImageStorage
        meta.MediaStorageSOPInstanceUID = f'{root}3.{i + 1}'
        meta.TransferSyntaxUID = ExplicitVRLittleEndian
        ds = FileDataset(None, {}, file_meta=meta, preamble=b'\0' * 128)
        ds.SOPClassUID, ds.SOPInstanceUID = CTImageStorage, meta.MediaStorageSOPInstanceUID
        ds.StudyInstanceUID, ds.SeriesInstanceUID, ds.FrameOfReferenceUID = root + '1', root + '2', root + '4'
        ds.PatientName, ds.PatientID = 'Synthetic^Phantom', 'PHANTOM'
        ds.Modality, ds.SeriesDescription = 'CT', 'Synthetic chest'
        ds.InstanceNumber, ds.SeriesNumber = i + 1, 1
        ds.ImagePositionPatient, ds.ImageOrientationPatient = [0, 0, 5 * i], [1, 0, 0, 0, 1, 0]
        ds.PixelSpacing, ds.SliceThickness = [1.1, 1.1], 5
        ds.WindowCenter, ds.WindowWidth = [40, -600, 400], [400, 1500, 1800]
        ds.WindowCenterWidthExplanation = ['Soft tissue', 'Lung', 'Bone']
        ds.RescaleIntercept, ds.RescaleSlope, ds.RescaleType = -1024, 1, 'HU'
        ds.Rows, ds.Columns, ds.SamplesPerPixel, ds.PhotometricInterpretation = 320, 320, 1, 'MONOCHROME2'
        ds.BitsAllocated, ds.BitsStored, ds.HighBit, ds.PixelRepresentation = 16, 12, 11, 0
        ds.PixelData = np.clip(ct_slice(i * 3) + 1024, 0, 4095).astype('<u2').tobytes()
        ds.save_as(folder / f'slice-{i + 1}.dcm', enforce_file_format=True)


def netcdf():
    import netCDF4
    from global_land_mask import globe
    lat, lon = np.arange(-89.0, 90, 2), np.arange(-179.0, 180, 2)
    lon2, lat2 = np.meshgrid(lon, lat)
    land = globe.is_land(lat2, lon2)
    field = 302 - 48 * np.sin(np.deg2rad(lat2)) ** 2
    field += np.where(land, np.where(np.abs(lat2) > 62, -22, 7), 0)
    field = ndimage.gaussian_filter(field, 0.5) + rng.normal(0, 0.4, field.shape)
    for name, order, form in (('temperature-south-first.nc', 1, 'NETCDF3_CLASSIC'),
                              ('temperature-south-first-netcdf4.nc', 1, 'NETCDF4'),
                              ('temperature-north-first.nc', -1, 'NETCDF3_CLASSIC')):
        with netCDF4.Dataset(OUT / name, 'w', format=form) as nc:
            for axis, values, unit in (('lat', lat[::order], 'degrees_north'), ('lon', lon, 'degrees_east')):
                nc.createDimension(axis, len(values))
                variable = nc.createVariable(axis, 'f4', (axis,))
                variable.units = unit
                variable[:] = values
            tas = nc.createVariable('tas', 'f4', ('lat', 'lon'))
            tas.units, tas.long_name = 'K', 'Near-surface air temperature'
            tas[:] = field[::order]


def nifti():
    import nibabel
    n = 48
    x, y, z = np.mgrid[0:72, 0:88, 0:n].astype(np.float64)
    r = np.sqrt(((x - 36) / 30) ** 2 + ((y - 44) / 38) ** 2 + ((z - 24) / 17) ** 2)
    folds = np.sin(x / 2.6 + 2 * np.sin(y / 5)) * np.cos(y / 3.1 + z / 4)
    scan = np.where(r < 1, 420.0, 0)
    scan = np.where(r < 0.93, 90.0, scan)
    scan = np.where(r < 0.86, 520 + 130 * (folds > 0.15), scan)
    scan = np.where(r < 0.52, 760.0, scan)
    for side in (-1, 1):
        inside = ((x - 36 - side * 6) / 4) ** 2 + ((y - 46) / 13) ** 2 + ((z - 26) / 6) ** 2 < 1
        scan = np.where(inside, 150.0, scan)
    scan = ndimage.gaussian_filter(scan, 0.6) + np.where(r < 1, rng.normal(0, 14, scan.shape), 0)
    image = nibabel.Nifti1Image(np.clip(scan, 0, None).astype(np.int16), np.diag([2.5, 2.5, 3.0, 1]))
    image.header.set_xyzt_units('mm')
    nibabel.save(image, OUT / 'brain-phantom.nii.gz')


def color_fits():
    """Three 16-bit planes for red, green and blue, as Siril writes them, and
    three exposures of one filter, which nothing in the file tells apart."""
    from astropy.io import fits as pyfits
    h, w = 260, 360
    y, x = grid(h, w)
    cloud = ndimage.gaussian_filter(rng.normal(size=(h, w)), 14)
    cloud = (cloud - cloud.min()) / np.ptp(cloud)
    glow = np.exp(-(((x - 190) / 110) ** 2 + ((y - 125) / 75) ** 2))
    core = np.exp(-(((x - 175) / 42) ** 2 + ((y - 130) / 34) ** 2))
    planes = np.stack([900 + 9000 * glow * cloud, 850 + 5200 * core * cloud + 900 * glow, 900 + 7600 * core * (1 - 0.6 * cloud)])
    for _ in range(110):
        cx, cy, bright = rng.uniform(0, w), rng.uniform(0, h), rng.pareto(1.6) * 2600
        warm = rng.uniform(0.55, 1.0)
        spot = np.exp(-((x - cx) ** 2 + (y - cy) ** 2) / 3.2) * min(bright, 8000)
        planes += np.stack([spot * warm, spot * 0.85, spot * (1.55 - warm)])
    planes += rng.normal(0, 60, planes.shape)
    # FITS rows run upwards.
    data = np.clip(planes, 0, 65535).astype(np.uint16)[:, ::-1]
    pyfits.PrimaryHDU(data).writeto(OUT / 'color-nebula.fits', overwrite=True)
    star = planes[0][::-1]
    exposures = np.stack([np.roll(star * gain, shift, 1) for gain, shift in ((0.8, 0), (1.0, 3), (1.2, 6))])
    pyfits.PrimaryHDU(np.clip(exposures, 0, 65535).astype(np.uint16)).writeto(OUT / 'three-exposures.fits', overwrite=True)


def fading_star():
    """Five nights of a star that fades, in one stack."""
    from astropy.io import fits as pyfits
    h, w = 200, 280
    y, x = grid(h, w)
    sky = 200 + rng.normal(0, 4, (5, h, w))
    for _ in range(45):
        cx, cy, bright = rng.uniform(0, w), rng.uniform(0, h), rng.uniform(60, 700)
        sky += bright * np.exp(-((x - cx) ** 2 + (y - cy) ** 2) / 4)
    nova = np.exp(-((x - 140) ** 2 + (y - 100) ** 2) / 22)
    sky += np.array([2600, 1500, 850, 450, 150])[:, None, None] * nova
    hdu = pyfits.PrimaryHDU(sky[:, ::-1].astype(np.float32))
    hdu.header['CTYPE3'], hdu.header['CUNIT3'] = 'TIME', 'd'
    hdu.header['CRPIX3'], hdu.header['CRVAL3'], hdu.header['CDELT3'] = 1, 0, 1
    hdu.writeto(OUT / 'fading-star.fits', overwrite=True)


def map_axes():
    """Rain stored as (time, lon, lat), as GPM IMERG files are."""
    import netCDF4
    from global_land_mask import globe
    lat, lon = np.arange(-89, 90, 2.0), np.arange(-179, 180, 2.0)
    east, north = np.meshgrid(lon, lat, indexing='ij')
    land = globe.is_land(north, east)
    with netCDF4.Dataset(OUT / 'rain-lon-by-lat.nc', 'w', format='NETCDF4') as nc:
        nc.createDimension('time', None)
        for axis, values, unit in (('lon', lon, 'degrees_east'), ('lat', lat, 'degrees_north')):
            nc.createDimension(axis, len(values))
            variable = nc.createVariable(axis, 'f4', (axis,))
            variable.units = unit
            variable[:] = values
        time = nc.createVariable('time', 'i4', ('time',))
        time.units, time.calendar = 'days since 2024-01-15', 'standard'
        time[:] = [0, 91, 182, 274]
        rain = nc.createVariable('precipitation', 'f4', ('time', 'lon', 'lat'), zlib=True, chunksizes=(1, 180, 90))
        rain.units, rain.long_name = 'mm/day', 'Rain'
        for month, centre in enumerate((-8, 2, 12, 3)):
            belt = np.exp(-((north - centre - 5 * np.sin(np.radians(east * 2))) / 9) ** 2)
            storms = 0.35 * np.exp(-((np.abs(north) - 45) / 14) ** 2)
            rain[month] = (6 + 3 * month) * (belt + storms) * np.where(land, 0.55, 1.0) + 0.4 * land


for make in (exr, gray16, float_gray, fits, dicom, netcdf, nifti, color_fits, fading_star, map_axes):
    # `... OUT color_fits map_axes` writes only those.
    if len(sys.argv) < 3 or make.__name__ in sys.argv[2:]:
        make()
print(sum(1 for path in OUT.rglob('*') if path.is_file()), 'files in', OUT)
