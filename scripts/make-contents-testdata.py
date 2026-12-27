#!/usr/bin/env -S uv run --quiet --with numpy --with astropy --with h5py --with pydicom --script
# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "astropy", "h5py", "pydicom"]
# ///
"""Regenerate `test-samples/contents/`: files that hold more than a picture.

- `catalog.fits`: 40 stars, and the table that lists them by pixel (counted
  from 1, as FITS does) and by sky position, a text table and a spectrum.
- `table-only.fits`: a table and no picture.
- `mixed.h5`: tables, texts, values, curves and links beside two pictures.
  Row `i` of `scan/events` holds `i`, `i / 7` and `event i`.
- `linked.h5`: the file `mixed.h5` links to.
- `text-only.h5`: nothing that can be drawn.
- `report.dcm`, `document.dcm`: a structured report and an embedded PDF.
"""

from pathlib import Path

import h5py
import numpy as np
from astropy.io import fits
from astropy.wcs import WCS
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.sequence import Sequence
from pydicom.uid import EncapsulatedPDFStorage, ExplicitVRLittleEndian, generate_uid

OUT = Path(__file__).parent.parent / "test-samples" / "contents"
WIDTH, HEIGHT, STARS = 240, 160, 40


def stars() -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """The picture, and the positions (from 0) and brightnesses in it."""
    rng = np.random.default_rng(7)
    # One star per cell of an 8 x 5 grid, so that no two overlap.
    column, row = np.arange(STARS) % 8, np.arange(STARS) // 8
    x = 15 + 30 * column + rng.uniform(-6, 6, STARS)
    y = 16 + 32 * row + rng.uniform(-6, 6, STARS)
    flux = 200 * 10 ** rng.uniform(0, 1.2, STARS)
    yy, xx = np.indices((HEIGHT, WIDTH))
    image = rng.normal(100, 2, (HEIGHT, WIDTH))
    for at_x, at_y, height in zip(x, y, flux):
        image += height * np.exp(-((xx - at_x) ** 2 + (yy - at_y) ** 2) / 4.5)
    return image.astype("f4"), x, y, flux


def sources(x: np.ndarray, y: np.ndarray, flux: np.ndarray, wcs: WCS) -> fits.BinTableHDU:
    ra, dec = wcs.all_pix2world(x, y, 0)
    waves = np.outer(np.arange(1, STARS + 1), np.sin(np.arange(16) / 3)).astype("f4")
    return fits.BinTableHDU.from_columns(
        [
            fits.Column("NUMBER", "J", array=np.arange(1, STARS + 1)),
            fits.Column("X_IMAGE", "E", unit="pixel", array=x + 1),
            fits.Column("Y_IMAGE", "E", unit="pixel", array=y + 1),
            fits.Column("RA", "D", unit="deg", array=ra),
            fits.Column("DEC", "D", unit="deg", array=dec),
            fits.Column("FLUX", "E", unit="count", array=flux),
            fits.Column("NAME", "8A", array=[f"star {i + 1}" for i in range(STARS)]),
            fits.Column("CURVE", "16E", array=waves),
        ],
        name="SOURCES",
    )


def catalog() -> None:
    image, x, y, flux = stars()
    wcs = WCS(naxis=2)
    wcs.wcs.ctype = ["RA---TAN", "DEC--TAN"]
    wcs.wcs.crval = [83.8, -5.4]
    wcs.wcs.crpix = [WIDTH / 2, HEIGHT / 2]
    turn = np.deg2rad(20)
    wcs.wcs.cd = np.array([[-np.cos(turn), np.sin(turn)], [np.sin(turn), np.cos(turn)]]) / 3600
    header = wcs.to_header()
    header["OBJECT"] = "Forty stars"
    filters = fits.TableHDU.from_columns(
        [
            fits.Column("FILTER", "A4", array=["B", "V", "R"]),
            fits.Column("WAVE", "F8.2", unit="nm", array=[445.0, 551.0, 658.5]),
        ],
        name="FILTERS",
    )
    spectrum = fits.ImageHDU((1 + np.sin(np.arange(300) / 20)).astype("f4"), name="SPECTRUM")
    spectrum.header["CRPIX1"] = 1.0
    spectrum.header["CRVAL1"], spectrum.header["CDELT1"] = 4000.0, 2.0
    spectrum.header["CUNIT1"], spectrum.header["BUNIT"] = "Angstrom", "Jy"
    table = sources(x, y, flux, wcs)
    fits.HDUList([fits.PrimaryHDU(image, header), table, filters, spectrum]).writeto(
        OUT / "catalog.fits", overwrite=True
    )
    fits.HDUList([fits.PrimaryHDU(), table]).writeto(OUT / "table-only.fits", overwrite=True)


def hdf5() -> None:
    with h5py.File(OUT / "linked.h5", "w") as f:
        f["frames"] = np.arange(12.0).reshape(3, 4)
    text = h5py.string_dtype()
    with h5py.File(OUT / "mixed.h5", "w") as f:
        f.attrs["title"] = "A scan"
        scan = f.create_group("scan")
        scan.attrs["operator"] = "nobody"
        y, x = np.indices((60, 80))
        scan["detector"] = (y * 100 + x).astype("u2")
        scan["detector"].attrs["units"] = "counts"
        scan["mask"] = ((x // 8 + y // 8) % 2).astype("u1")
        scan["angle"] = np.linspace(0, 90, 50)
        scan["angle"].attrs["units"] = "deg"
        scan["current"] = np.linspace(100, 90, 50, dtype="f4")
        scan["label"] = np.array([f"step {i}" for i in range(50)], dtype=text)
        kind = h5py.enum_dtype({"DARK": 0, "LIGHT": 1}, basetype="i1")
        events = np.zeros(
            3000, [("id", "i4"), ("time", "f8"), ("name", "S12"), ("box", "f4", (4,)), ("kind", kind)]
        )
        events["id"] = np.arange(3000)
        events["time"] = np.arange(3000) / 7
        events["name"] = [f"event {i}".encode() for i in range(3000)]
        events["box"] = np.arange(4)
        events["kind"] = np.arange(3000) % 2
        scan.create_dataset("events", data=events, chunks=(256,), compression="gzip")
        lists = np.empty(3, dtype=h5py.vlen_dtype("f4"))
        for i in range(3):
            lists[i] = np.arange(i + 1, dtype="f4")
        scan.create_dataset("lists", data=lists)
        scan["energy"] = 12.4
        scan["notes"] = "First line\nSecond line"
        scan["config"] = '{"exposure": 0.5, "filters": ["Al", "Cu"], "detector": {"name": "D1", "gain": null}}'
        scan["instrument"] = '<NXinstrument name="beamline"><detector distance="1.5"/><!-- far --></NXinstrument>'
        scan["empty"] = np.zeros((0, 4))
        links = f.create_group("links")
        links["same"] = h5py.SoftLink("/scan/angle")
        links["frames"] = h5py.ExternalLink("linked.h5", "/frames")
        links["gone"] = h5py.ExternalLink("missing.h5", "/frames")
        layout = h5py.VirtualLayout((3, 4), "f8")
        layout[:] = h5py.VirtualSource("linked.h5", "frames", (3, 4))
        links.create_virtual_dataset("virtual", layout)
        # Enough links for a group stored in a heap instead of its header.
        many = f.create_group("many", track_order=True)
        for i in range(24):
            many[f"link {i:02}"] = h5py.SoftLink("/scan/energy")
    with h5py.File(OUT / "text-only.h5", "w") as f:
        f["comment"] = "Nothing to draw"
        f["names"] = np.array(["one", "two"], dtype=text)


def dicom(name: str, sop_class: str, dataset: Dataset) -> None:
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = dataset.SOPClassUID = sop_class
    meta.MediaStorageSOPInstanceUID = dataset.SOPInstanceUID = generate_uid(entropy_srcs=[name])
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    dataset.PatientName, dataset.PatientID = "Phantom^One", "0"
    dataset.file_meta = meta
    dataset.save_as(OUT / name, enforce_file_format=True)


def content(relation: str, kind: str, name: str, **values: object) -> Dataset:
    item, code = Dataset(), Dataset()
    item.RelationshipType, item.ValueType = relation, kind
    code.CodeValue, code.CodingSchemeDesignator, code.CodeMeaning = "0", "99TEST", name
    item.ConceptNameCodeSequence = Sequence([code])
    for keyword, value in values.items():
        setattr(item, keyword, value)
    return item


def measured(value: str, unit: str) -> Sequence:
    amount, code = Dataset(), Dataset()
    code.CodeValue, code.CodingSchemeDesignator, code.CodeMeaning = unit, "UCUM", unit
    amount.NumericValue = value
    amount.MeasurementUnitsCodeSequence = Sequence([code])
    return Sequence([amount])


def reports() -> None:
    report = content("CONTAINS", "CONTAINER", "Chest report")
    del report.RelationshipType
    report.Modality, report.ContentDate = "SR", "20261227"
    findings = content("CONTAINS", "CONTAINER", "Findings")
    findings.ContentSequence = Sequence(
        [
            content("CONTAINS", "TEXT", "Finding", TextValue="Small nodule, left lung"),
            content("CONTAINS", "NUM", "Diameter", MeasuredValueSequence=measured("6.5", "mm")),
        ]
    )
    summary = content("CONTAINS", "TEXT", "Conclusion", TextValue="Benign")
    report.ContentSequence = Sequence([findings, summary])
    dicom("report.dcm", "1.2.840.10008.5.1.4.1.1.88.11", report)
    document = Dataset()
    document.MIMETypeOfEncapsulatedDocument = "application/pdf"
    document.DocumentTitle = "Letter"
    pdf = b"%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n"
    document.EncapsulatedDocument = pdf + b"\0" * (len(pdf) % 2)
    dicom("document.dcm", EncapsulatedPDFStorage, document)


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    catalog()
    hdf5()
    reports()
