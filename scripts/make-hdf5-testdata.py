#!/usr/bin/env -S uv run --quiet --with numpy --with netCDF4 --with h5py --with hdf5plugin --with imagecodecs --script
# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "netCDF4", "h5py", "hdf5plugin", "imagecodecs"]
# ///
"""Regenerate the fixtures of `test/netcdf-variants-test.js`.

- `synthetic-filters.h5`: one field in every compression the decoder reads,
  as uint16 and float32. Sample (y, x) is `(37 y + 11 x) mod 500`, except for
  a constant block in rows 8 to 15.
- `synthetic-climate-nc4.nc`, `synthetic-climate.nc`: the layout of a CMIP file
  (cell bounds first, time and pressure of equal length, a fixed field), without
  the attribute netCDF-C before 4.6.3 did not write. Sample values are
  coordinates: `1000 t + 100 p + 10 y + x`.
- `synthetic-odd-records.nc`: one record variable of three bytes per record,
  which is stored without padding, still being written (record count -1).
"""

import warnings
from pathlib import Path

import h5py
import hdf5plugin as plugin
import imagecodecs
import netCDF4
import numpy as np

warnings.filterwarnings("ignore")
OUT = Path(__file__).parent.parent / "test-samples" / "scientific"


def filters() -> None:
    y, x = np.indices((20, 24))
    field = (37 * y + 11 * x) % 500
    field[8:16] = 7
    options = {
        "gzip": {"compression": "gzip", "shuffle": True, "fletcher32": True},
        "lzf": {"compression": "lzf"},
        "szip_nn": {"compression": "szip", "compression_opts": ("nn", 8)},
        "szip_ec": {"compression": "szip", "compression_opts": ("ec", 16)},
        "zstd": dict(plugin.Zstd()),
        "zstd_shuffle": {**plugin.Zstd(), "shuffle": True, "fletcher32": True},
        "lz4": dict(plugin.LZ4(nbytes=128)),
        "bitshuffle": dict(plugin.Bitshuffle(nelems=16, cname="none")),
        "bitshuffle_lz4": dict(plugin.Bitshuffle(nelems=16, cname="lz4")),
        "bitshuffle_zstd": dict(plugin.Bitshuffle(nelems=16, cname="zstd")),
        "bzip2": dict(plugin.BZip2()),
    }
    for name in ("blosclz", "lz4", "zlib", "zstd"):
        for shuffle in (0, 1, 2):
            options[f"blosc_{name}_{shuffle}"] = dict(plugin.Blosc(cname=name, shuffle=shuffle))
    with h5py.File(OUT / "synthetic-filters.h5", "w", libver=("earliest", "v114")) as f:
        for name, option in options.items():
            for kind in ("u2", "f4"):
                f.create_dataset(f"{name}_{kind}", data=field.astype(kind), chunks=(13, 16), **option)
            # Blosc does not shuffle the bits of 195 elements, which are no multiple of 8.
            if name.endswith("_2"):
                f.create_dataset(f"{name}_odd", data=field.astype("u2"), chunks=(13, 15), **option)
        # The JPEG-LS filter (32018) has no writer here: store its chunk as is.
        dcpl = h5py.h5p.create(h5py.h5p.DATASET_CREATE)
        dcpl.set_chunk((20, 24))
        dcpl.set_filter(32018, h5py.h5z.FLAG_OPTIONAL, (8,))
        dataset = h5py.h5d.create(f.id, b"jpegls_u2", h5py.h5t.NATIVE_UINT16, h5py.h5s.create_simple((20, 24)), dcpl)
        dataset.write_direct_chunk((0, 0), imagecodecs.jpegls_encode(field.astype("u2")))
        f["half"] = (field / 4).astype("f2")
        f["flags"] = field % 2 == 1
        f["big"] = field.astype(">i4")


def climate(path: Path, fmt: str) -> None:
    with netCDF4.Dataset(path, "w", format=fmt) as ds:
        ds.title = "Größe in µm"
        for name, size in (("time", None), ("bnds", 2), ("plev", 4), ("lat", 6), ("lon", 8)):
            ds.createDimension(name, size)
        ds.createVariable("time_bnds", "f8", ("time", "bnds"))[:4] = 0
        time = ds.createVariable("time", "f8", ("time",))
        time.units = "days since 2000-01-01"
        time.calendar = "noleap"
        time.bounds = "time_bnds"
        time[:] = [15.5, 45, 74.5, 105]
        plev = ds.createVariable("plev", "f4", ("plev",))
        plev.units = "hPa"
        plev[:] = [1000, 850, 500, 0.1]
        ds.createVariable("orog", "f4", ("lat", "lon"))[:] = np.arange(48).reshape(6, 8)
        t, p, y, x = np.indices((4, 4, 6, 8))
        ta = ds.createVariable("ta", "i2", ("time", "plev", "lat", "lon"), fill_value=np.int16(-1))
        ta.long_name = "Air temperature"
        ta.units = "K"
        ta[:] = 1000 * t + 100 * p + 10 * y + x
    if fmt == "NETCDF4":
        with h5py.File(path, "a") as f:
            for name in ("orog", "ta", "time_bnds"):
                del f[name].attrs["_Netcdf4Coordinates"]


def odd_records() -> None:
    path = OUT / "synthetic-odd-records.nc"
    with netCDF4.Dataset(path, "w", format="NETCDF3_CLASSIC") as ds:
        ds.createDimension("time", None)
        ds.createDimension("x", 3)
        ds.createVariable("v", "i1", ("time", "x"))[:] = np.arange(15).reshape(5, 3) - 7
    data = bytearray(path.read_bytes())
    data[4:8] = b"\xff\xff\xff\xff"
    path.write_bytes(data)


if __name__ == "__main__":
    filters()
    climate(OUT / "synthetic-climate-nc4.nc", "NETCDF4")
    climate(OUT / "synthetic-climate.nc", "NETCDF3_CLASSIC")
    odd_records()
