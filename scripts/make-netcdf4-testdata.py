#!/usr/bin/env -S uv run --quiet --with numpy --with netCDF4 --script
# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "netCDF4"]
# ///
"""Regenerate the small NetCDF-4/HDF5 conformance fixtures.

`synthetic-temperature-nc4.nc` holds a deflated, shuffled
`temperature(time, latitude, longitude)` float field with a `_FillValue`
hole, a scaled `int16` `pressure` field, and a variable in a subgroup, so a
decode exercises HDF5 chunks and filters, CF masking and scaling, the record
dimension and group flattening. Expected values are printed for the tests.
"""

from pathlib import Path

import netCDF4
import numpy as np


def make_stack(out: Path) -> None:
    """Four-dimensional variables whose chunks cut across every axis, one of
    them shorter than the record dimension. Each sample is its own coordinates
    `1000 t + 100 z + 10 y + x`, so a plane read from the wrong place shows."""
    t, z, y, x = np.indices((5, 3, 7, 9), dtype=np.int32)
    values = 1000 * t + 100 * z + 10 * y + x
    with netCDF4.Dataset(out, "w", format="NETCDF4") as ds:
        for name, size in (("time", None), ("level", 3), ("y", 7), ("x", 9)):
            ds.createDimension(name, size)
        axes = ("time", "level", "y", "x")
        ds.createVariable("across", "i2", axes, zlib=True, chunksizes=(2, 2, 4, 5))[:] = values
        ds.createVariable("short", "f4", axes, zlib=True, chunksizes=(3, 1, 7, 9), fill_value=-1.0)[:2] = values[:2]


def main() -> None:
    out = Path(__file__).parent.parent / "test-samples" / "scientific" / "synthetic-temperature-nc4.nc"
    y, x = np.indices((24, 32), dtype=np.float32)
    with netCDF4.Dataset(out, "w", format="NETCDF4") as ds:
        ds.createDimension("time", None)
        ds.createDimension("latitude", 24)
        ds.createDimension("longitude", 32)
        ds.createVariable("latitude", "f4", ("latitude",))[:] = np.linspace(-60, 60, 24)
        ds.createVariable("longitude", "f4", ("longitude",))[:] = np.linspace(0, 310, 32)
        t = ds.createVariable(
            "temperature", "f4", ("time", "latitude", "longitude"),
            zlib=True, shuffle=True, chunksizes=(1, 8, 16), fill_value=-999.0,
        )
        t.units = "K"
        t.long_name = "Synthetic temperature"
        field = np.stack([250 + y + 0.5 * x + 10 * k for k in range(2)])
        t[:] = field
        t[0, 4:6, 4:7] = np.ma.masked
        p = ds.createVariable("pressure", "i2", ("latitude", "longitude"), zlib=True)
        p.scale_factor = 0.5
        p.add_offset = 1000.0
        p[:] = 1000.0 + (y - x) * 0.5
        g = ds.createGroup("surface")
        g.createDimension("rows", 3)
        g.createDimension("cols", 4)
        g.createVariable("elevation", "f8", ("rows", "cols"))[:] = np.arange(12).reshape(3, 4) * 1.25
    make_stack(out.with_name("synthetic-stack-nc4.nc"))
    with netCDF4.Dataset(out) as ds:
        for name in ["temperature", "pressure"]:
            plane = ds[name][0] if ds[name].ndim == 3 else ds[name][:]
            print(name, float(plane.sum()), int(np.ma.count_masked(plane)))
        print("temperature[1]", float(ds["temperature"][1].sum()))
        print("surface/elevation", float(ds.groups["surface"]["elevation"][:].sum()))


if __name__ == "__main__":
    main()
