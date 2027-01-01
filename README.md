# EXRay

Explore the full dynamic range of OpenEXR and camera RAW images in the browser. Nothing is uploaded: files are decoded on your own computer and shown from full 32-bit float data.

**Open it: https://soswow.github.io/EXRay/**

**[Documentation](https://soswow.github.io/EXRay/docs/)**: a first look, guides with example images, and a description of every control.

![EXRay with a photo of vegetables and a color chart, the color picker with a gamut diagram beside it, and the histogram below](docs/img/hero.webp)

## Features

- **[Histogram](https://soswow.github.io/EXRay/docs/app/histogram.html)** over the whole range of 32-bit floats, on a log₂, linear or square-root axis. Zoom in until each step is one half-float value or one raw number.
- **[Linked views](https://soswow.github.io/EXRay/docs/app/histogram.html#hover-to-find-pixels).** Point at the histogram to see which pixels are there, or at a pixel to see where it falls.
- **[Display modes](https://soswow.github.io/EXRay/docs/app/display.html)**: log₂, linear with a choice of encodings, and false color, all driven by one [window](https://soswow.github.io/EXRay/docs/app/window.html). There is no hidden tone curve.
- **[HDR output](https://soswow.github.io/EXRay/docs/app/display.html#hdr)** on screens and browsers that support it: in the linear mode, values above the window are drawn brighter than white instead of clipping.
- **[Clipping marks](https://soswow.github.io/EXRay/docs/app/marks.html)** for values outside the window, NaN, Inf, negative values and colors outside the screen gamut.
- **[Pixel probe](https://soswow.github.io/EXRay/docs/app/probe.html)** with the stored values, and the color that is drawn from them.
- **[Color picker](https://soswow.github.io/EXRay/docs/app/picker.html)** that measures areas, keeps samples and places them on a [gamut diagram](https://soswow.github.io/EXRay/docs/app/gamut.html).
- **[Layers and parts](https://soswow.github.io/EXRay/docs/guides/layers.html).** Depth, normals, motion and IDs are treated as data and not as light.
- **[Color conversion](https://soswow.github.io/EXRay/docs/guides/gamut.html)** for ACES, P3, XYZ and other primaries, drawn in sRGB or [Display P3](https://soswow.github.io/EXRay/docs/app/display.html#screen-gamut), for display only. The numbers stay those of the file.
- **[Camera RAW](https://soswow.github.io/EXRay/docs/raw/index.html)** through LibRaw: every [photosite](https://soswow.github.io/EXRay/docs/raw/mosaic.html) with its raw number, black and white [levels](https://soswow.github.io/EXRay/docs/raw/levels.html) with their sources, and [noise](https://soswow.github.io/EXRay/docs/raw/noise.html) measured from the masked border. [Clipped highlights](https://soswow.github.io/EXRay/docs/raw/highlights.html) are rebuilt in the picture, and the estimates are labeled. For 52 cameras, there are also [color matrices for six kinds of light](https://soswow.github.io/EXRay/docs/raw/color.html#sensor-sensitivities), calculated from published sensor sensitivities.

The documentation also has the [keyboard shortcuts](https://soswow.github.io/EXRay/docs/app/shortcuts.html), the [supported formats and limits](https://soswow.github.io/EXRay/docs/background/formats.html), the [formulas](https://soswow.github.io/EXRay/docs/background/formulas.html) and a page on [how EXRay works](https://soswow.github.io/EXRay/docs/background/internals.html).

## Development

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # regression tests for decoding, RAW processing and histograms
npm run build    # static site in dist/ (host anywhere)
```

Every push to `main` builds the app and the documentation and deploys them to GitHub Pages.

For test images, link a checkout of [openexr-images](https://github.com/AcademySoftwareFoundation/openexr-images) as `samples/` in the project root, which git ignores. Then open `/?url=samples/ScanLines/Desk.exr`.

`src/camera-fits.json` holds the camera matrices calculated from published sensitivities. `node scripts/fit-cameras.mjs` downloads the data and makes it again. [Formulas](https://soswow.github.io/EXRay/docs/background/formulas.html#fitted-camera-matrices) describes the method.

### Documentation

The documentation is in `docs/`. To build it in `build-docs/`:

```bash
pip install -r docs/requirements.txt
python3 docs/check.py                               # compares it with the source
sphinx-build -W --keep-going docs build-docs
```

`docs/shot-list.mjs` describes its pictures and `docs/shots.mjs` takes them in Chrome, from the development server.

### Roadmap

The next step for the [formats that can't be opened yet](https://soswow.github.io/EXRay/docs/background/formats.html) is likely a WebAssembly build of the OpenEXR core library.

## License

[GPL-3.0](LICENSE). The bundled three.js `EXRLoader` is MIT-licensed and includes code derived from OpenEXR (BSD-3-Clause). RAW support uses [LibRaw](https://www.libraw.org/) (LGPL-2.1 / CDDL-1.0) via the MIT-licensed [`@colorhythm/libraw-wasm`](https://github.com/colorhythm/libraw-wasm) bindings. The table of camera matrices is calculated from [rawtoaces-data](https://github.com/AcademySoftwareFoundation/rawtoaces-data) and [rawtoaces](https://github.com/AcademySoftwareFoundation/rawtoaces) (Apache-2.0) and the CIE 1931 observer (CC BY 4.0), see the [notice](public/licenses/camera-fits.txt).
