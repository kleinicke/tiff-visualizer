#!/usr/bin/env -S uv run --quiet --with numpy --with rasterio --script
"""Write test-samples/cog_utm_scaled.tif with GDAL itself.

A two-band Cloud-Optimized GeoTIFF with one overview. GDAL stores the
placement, the band scales, the units and the band names on the
full-resolution page only, which is what the fixture is for.
"""

import sys
import tempfile
from pathlib import Path

import numpy as np
import rasterio
from rasterio.shutil import copy
from rasterio.transform import from_origin

out = Path(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).resolve().parent.parent / "test-samples")
first = (np.arange(128 * 128).reshape(128, 128) % 5000).astype("uint16")
with tempfile.TemporaryDirectory() as folder:
    source = Path(folder) / "source.tif"
    with rasterio.open(
        source, "w", driver="GTiff", width=128, height=128, count=2, dtype="uint16",
        crs="EPSG:32633", transform=from_origin(500000, 5000000, 10, 10), nodata=0,
    ) as raster:
        raster.write(np.stack([first, first // 2]))
        raster.scales = (1e-4, 1e-4)
        raster.offsets = (-0.1, 0)
        raster.units = ("reflectance", "reflectance")
        raster.descriptions = ("B04", "B08")
    copy(
        source, out / "cog_utm_scaled.tif", driver="COG", blocksize=64,
        compress="DEFLATE", overview_resampling="average", overview_count=1,
    )
