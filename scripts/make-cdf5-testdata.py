#!/usr/bin/env python3
"""Write test-samples/scientific/synthetic-cdf5.nc, a CDF-5 (64-bit data) file.

Needs netCDF4. Two record steps of a 6 x 4 grid: `counts` is uint16 with
scale_factor 0.5 (stored 40000 + 500 k), `ids` is int64 (k - 24) * 2^40,
where k counts samples in file order.
"""
from pathlib import Path

import netCDF4
import numpy as np

OUT = Path(__file__).resolve().parent.parent / "test-samples" / "scientific" / "synthetic-cdf5.nc"


def main():
    ds = netCDF4.Dataset(OUT, "w", format="NETCDF3_64BIT_DATA")
    ds.createDimension("time", None)
    ds.createDimension("y", 4)
    ds.createDimension("x", 6)
    ds.createVariable("time", "f8", ("time",))[:] = [0, 1]
    counts = ds.createVariable("counts", "u2", ("time", "y", "x"))
    ids = ds.createVariable("ids", "i8", ("time", "y", "x"))
    counts.set_auto_maskandscale(False)
    counts.scale_factor = 0.5
    k = np.arange(48).reshape(2, 4, 6)
    counts[:] = (40000 + 500 * k).astype("u2")
    ids[:] = (k - 24).astype("i8") * 2**40
    ds.close()


if __name__ == "__main__":
    main()
