# Files that open with a display default of their own

Synthetic, made for `test/web/display-defaults.spec.ts`,
`test/web/plane-choices.spec.ts` and
`test/vscode-display-defaults.cjs`; no third-party data.

- `galaxy-and-stars.fits`: faint galaxy, sky noise and a few saturated stars. Opens with the zscale range.
- `temperature-south-first.nc`, `temperature-south-first-netcdf4.nc`: a world grid stored from the south pole up. Opens turned, north at the top.
- `temperature-north-first.nc`: the same grid stored from the north pole down. Opens as stored.
- `rain-lon-by-lat.nc`: four times of a world grid stored as time, longitude, latitude. Opens turned upright.
- `color-nebula.fits`: red, green and blue planes without a named axis, as Siril writes them. Opens in color.
- `three-exposures.fits`: three exposures of one filter that nothing in the file tells apart from colors. Opens in color too.
- `fading-star.fits`: five nights of a star that fades, with a time axis. Opens as a stack.
- `brain-phantom.nii.gz`: a head in a volume whose outer slices are empty. Opens on the middle Z slice.
