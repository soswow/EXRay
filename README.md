# EXRay

Explore the full dynamic range of HDR OpenEXR images — entirely in the browser. Nothing is uploaded; files are decoded locally in a Web Worker and displayed with WebGL2 from full 32-bit float data.

**Open it: https://soswow.github.io/EXRay/**

**[Documentation](https://soswow.github.io/EXRay/docs/)**: a first look, guides with example images, and a description of every control.

![EXRay with a photo of vegetables and a color chart, the color picker with a gamut diagram beside it, and the histogram below](docs/img/hero.webp)

## Features

- **Zoomable log₂ histogram.** On its default log₂ axis (labelled with linear values) it spans the whole float32 range, denormals included, with one bin per half-float code: 1024 per stop, equal in value, so from 1/710 stop wide at the bottom of a stop to 1/1419 at the top. Each pixel column sums the bins it covers, so zoomed out nothing is skipped, and zoomed in one code is one flat step. It pans and zooms like a timeline, and an overview strip shows the full data extent. The count axis can be linear, sqrt or log, with Y (luminance) and R/G/B curves (a single-channel image has just its own). Log is log₁₀(1 + n), where n counts single values per pixel column, or per code or DN where one is wider, so even one value stands just above the baseline on every x axis. On Log₂ and Lin the count is per unit of the x axis (per stop on Log₂), so the area under the curve is the number of values. On Sqrt it is per unit of value (dN/dv) by default, which keeps the Lin shape, only stretched sideways; per unit of the axis is the other choice there, keeping area as count, but the curve dips to 0 at 0, where the axis stretches values apart.
- **X axis: Log₂, Lin or Sqrt.** Log₂ gives every stop the same width, which suits HDR data. Zero has no place on a log scale, so when the data has zeros or negatives the axis splits: zeros get a column of their own, and negatives mirror to its left by magnitude. Lin gives every value (for RAW, every DN) the same width. Sqrt, offered for RAW only, sits between the two: it makes photon shot noise look about equally wide at every level well above the read-noise floor. The X axis only changes the histogram; the image keeps its own Log₂ / Linear / False color display mode. Log₂ is labeled like a log plot, from one scheme at every zoom: each decade splits at 1, 2 and 5, and each part steps evenly by 1, 0.5, 0.2, 0.1 … of the decade, as finely as the labels fit, so zooming in goes from every few decades to 1, 2, 5 × each decade to 0.07, 0.08, 0.09, 0.1, 0.12, 0.14 … (RAW: in DN above black, so labels read +10, +20, +50 …). Every label is a highlighted line, and between two labels the unlabeled ticks step evenly in value, so they bunch up toward the upper label and start over there; labels decades apart have just the decades between them. On Lin and Sqrt they go at a round step between the labels, bunching up away from 0 on Sqrt. The count axis has a grid in % of the tallest column: every 10 % on Lin, 1…9 × each power of ten on Sqrt and Log.
- **Display window.** Drag the edges, drag the bar to move it, or shift-drag to select a new one. It stays within the image's smallest and largest positive values. The window maps to the screen as:
  - **Log₂**: log2 of the value spread linearly across the window, so every stop gets the same width (a plain log2, not a camera log curve). In the RGB view, either each channel on its own (colors desaturate and shift hue, like log footage without a LUT) or log2 of luminance Y setting the brightness on screen, with R:G:B kept in linear light (RAW then shows the demosaiced image)
  - **Linear**: an exposure (the window high becomes white), optionally with the window low as black point, then a display encoding. The window low can go below 0 (typed, or dragged on the Lin and Sqrt histogram axes), down to the lowest value in the data, so here negative channels (RAW below black, Rec.709 colors outside its gamut) show as levels instead of marks: sRGB, or x^(1/2.4), x^(1/2.2) or none to see how those would look on this sRGB screen
  - **False color**: Turbo, Viridis, Inferno or Gray, optionally in one band per stop

  None of these is a view transform: there is no tone curve, and values above the window clip per channel, so bright saturated colors shift hue.
- **Two-way linking.** Hovering the histogram highlights those pixels in the image, on any axis and at any sign, zeros and negatives included. It goes by the curves shown: with only B on, it highlights by B. The tooltip gives the range under the cursor and, for each curve, the share of values below it, the count in it and the count above, and those in it are exactly the pixels highlighted (RAW R/G/B count photosites, so that holds in the mosaic; the demosaiced view highlights by its own interpolated values). Zoomed in far enough, the range is one half-float code or one DN. Hovering the image marks the pixel's R/G/B/Y on the histogram; a value outside the zoomed view is labelled at that edge instead.
- **Clipping and special values.** Values are compared with the window itself, so one exactly at an edge is inside, and with stop bands on the marks still follow the value, not its band. Under-window, over-window, NaN/Inf, negative and out-of-gamut values are marked in distinct colors, striped in false color so no colormap color passes for a mark (a lone marked pixel at low zoom can land on the dark stripe). In the RGB view of Log₂ and Linear, a channel below 0 on screen while luminance Y ≥ 0 is out of gamut (a color outside Rec.709, the screen's primaries), and only Y < 0 counts as negative; false color shows Y only, and the RAW mosaic shows photosites, so neither marks the gamut. For RAW, negative reads below black; in camera RGB, which has no gamut, any channel below black counts. *Isolate* dims everything outside the window.
- **Pixel probe.** Shows the stored values under the cursor with every digit needed to tell them from their neighbors in the file's pixel type (whole numbers in full), and Y, which is computed, to five. In the RGB view (Log₂ and Linear) it also shows what becomes of the pixel: its linear Rec.709 values when the file has other primaries, whether that is inside Rec.709 and which channels are below 0 if not, and the 8-bit color drawn, without any mark over it. Pixel coordinates are the file's own, counted from its data window's corner.
- **Color picker.** The sidebar shows either the color picker or file info: the two-part button in the toolbar opens it on one or the other, and the button next to it shows or hides the sidebar. With the picker open, the probe's values move there from the corner of the image.
  - Click a pixel to add it to the samples. Drag to measure an area: mean, min and max per channel (NaN and Inf values are left out and counted), and the mean color as it is drawn. The mean is of the linear values, not of screen colors. The + button near the place where dragging stopped adds the area to the samples.
  - The table says which RGB its values are in. For an EXR with other primaries than Rec.709, it also has the mean, min and max in linear Rec.709, each pixel converted as for the screen.
  - For RAW mosaics, an area lists the raw DN of its photosites per CFA color, and its R, G and B values are means over photosites too, not over interpolated values. Y, and everything in Rec.709 mode, comes from the demosaiced image and says so.
  - *Gamut* opens a chromaticity diagram for the pixel under the cursor or the area just dragged, and each sample has its own. It shows the spectral locus (CIE 1931 2° observer), the Rec.709, P3-D65 and Rec.2020 triangles, and the file's own when it is another one. It starts as CIE 1976 u′v′, where equal distances look more alike, and can switch to CIE 1931 xy.
    - A pixel outside Rec.709 is orange, with a line to the nearest color of Rec.709 and the distance to it (Δu′v′), and the text names the smallest of the three gamuts that holds it. An area shows its pixels as a cloud, its mean as a dot, and the share of its pixels outside each gamut.
    - Colors are placed after the conversion used for the screen, adaptation to D65 included, so the diagram agrees with the out-of-gamut marks. The file's triangle is adapted as well, so with another white (ACES, say) its corners differ from the published ones.
    - RAW needs the Rec.709 mode: camera RGB has no place on the diagram until LibRaw's camera matrix converts it. Pixels with Y at or below 0 have no color to place and are left out.
  - Samples are marked on the image while the picker is open; the sampled pixels themselves stay uncovered. They can be renamed in the list, and deleted there or on the image.
  - Samples are kept in the browser's local storage by file name. They are stored in the file's own pixel coordinates, for RAW those of the full sensor readout, so they stay on the same photosites when another sensor area is shown.
- **Stats.** Luminance range of the image (min … max, 0.1–99.9 % and 1–99 %, over the pixels with Y > 0; RAW shows only the max, since noise sets the minimum; data layers show their own channel's range, or R, G and B pooled; each percentile is the half-float code nearest a value in the image, never a position between two), per-channel min/max, and counts of zero, negative, NaN and Inf values.
- **Multi-part files and layers/AOVs.** For example `diffuse.RGB`, `Z`, or `disparityL.x`.
- **Data layers.** Layers named like depth, normals, positions, motion vectors, disparity, texture coordinates, IDs, alpha or masks (`Z`, `N.x`, `forward.u`, `VRayZDepth`, `Pworld`, …) are treated as data, not light: no luminance channel or curve, no color conversion, and no out-of-gamut marks. Range stats and the Auto window use the channel itself, or R, G and B pooled. The info panel says what a layer was taken for. In false color, the RGB view of three-channel data still shows a mix weighted by the file's Y coefficients; pick a channel instead. Log₂ and false color show only the positive values of signed data and mark the negatives; the histogram has both (negatives binned by magnitude, one bin per half-float code).
- **Single channels** are labelled with their own name, except a single `Y`, which is luminance.
- **Alpha.** RGBA layers are premultiplied (the OpenEXR convention) and shown as they are, which is the image over black. The info panel says so and counts partly transparent pixels, pixels with A = 0 that still carry light, and alpha outside 0–1.
- **Color-accurate luminance.** Relative luminance Y uses the Y row of RGB → XYZ from the file's `chromaticities` (Rec.709 when absent). The info panel says which.
- **Primaries converted for display.** An EXR with non-Rec.709 `chromaticities` (ACES, P3, CIE XYZ, …) is converted to Rec.709 for the RGB view only. Values, histograms and single channels stay in the file's own RGB; the probe shows both.
- **Header viewer.** Lists every header attribute.
- **Incomplete files.** When an EXR is cut off or damaged, the blocks that can be read are shown (except in B44 and DWA files). The missing pixels are shown and counted as NaN, never as 0, and a message says how many there are. UINT values above 2²⁴, which float32 can't hold exactly, are counted and marked too.
- **Camera RAW files** (CR2/CR3, NEF, ARW, DNG, RAF, ORF, RW2, PEF, X3F, …), unpacked by [LibRaw](https://www.libraw.org/) compiled to WebAssembly and loaded only when a RAW file is opened.
  - Values are (DN − black) ÷ (green white − green black), × the white-balance gain in the WB modes: one scale for every photosite (green with the smaller range, when G and G2 differ), so 1.0 is where green clips. Without WB the ratios between channels stay as recorded. Each channel's own clip point (its white − black, × WB when applied) is marked on the histogram; with Data max as the white level, those marks are the highest DN present instead.
  - **Every level shows its source.** Black levels per CFA channel from the camera's makernote (Canon `ChannelBlackLevel`), from LibRaw, and measured as the 5σ-clipped mean of the masked border; white levels from LibRaw's `maximum`, the makernote (Canon specular and normal white levels), and the data maximum with its count. Pick which black and white are applied. The default black is the measured masked-border mean when it is within 1 DN of LibRaw's black in every channel: LibRaw then has the same level as a whole number, and the mean keeps the fraction. For Canon, for instance, LibRaw truncates the border mean, so its black can sit up to 1 DN low and not equally per channel (on an EOS R6 file, left-border means of 2047.97–2048.01 DN become 2047 for R and G2 but 2048 for G and B, while Canon's own metadata says 2048 for all four). Otherwise LibRaw's black is the default. A toolbar button shows which of the black, white and area differ from the defaults; its tooltip lists all three.
  - **Sensor area.** The camera's default crop (Canon makernote), its active area, LibRaw's visible area, or the full readout including the masked border. The camera's crop is the default, so the resolution matches the camera's. The area shown is also the area measured: histogram, statistics, Auto window and Data max.
  - Zoom in (or press `M`) to see the **mosaic**: every photosite in its own color with its true value, no interpolation. Zoomed out, a bilinear demosaic is shown. With the mosaic set to always, a photosite smaller than 2 screen pixels has no room for its true shape: the CFA pattern is then drawn on the screen's pixels, each showing the nearest photosite of its color, so no false color tiles appear. From 2 to 16 screen pixels, a pixel on the edge between photosites mixes them by area. The Y channel always shows the demosaiced image, since a single photosite has no luminance; so do the single Rec.709 channels, which mix all three camera channels.
  - The pixel probe shows the 3×3 photosites around the cursor as raw integers, the formula applied to the one under it, and the demosaiced values labelled as photosite, interpolated or mixed. Interpolated values are never shown as DN. In the RGB view it ends with the 8-bit color drawn and, in Rec.709 mode, whether that is inside Rec.709; camera RGB is drawn unconverted and a single photosite has one channel, so neither has a gamut to test.
  - R/G/B histograms are **exact**: one value per raw integer per photosite, so clipped photosites sit at exactly their channel's clip point and the tooltip counts photosites at and above the cursor. Y comes from the demosaiced image in bins one half-float code wide (1024 per stop).
  - Three ways to turn sensor values into RGB: camera RGB, white-balanced camera RGB (the default), or linear Rec.709 primaries through LibRaw's camera matrix (`rgb_cam`). That is one D65 matrix for every illuminant, with white balance as gains on camera RGB, so colors are closest to right for scenes lit near D65. Channel names say which RGB is shown (camera or Rec.709), and Y is labelled an estimate: a camera doesn't meet the Luther condition, so no 3×3 matrix gives true luminance.
  - In the camera-RGB modes, the histogram axis and the window read out in green DN, the green raw integer each level stands for, with multiples of the green white level below. In Rec.709 mode the values mix all three channels, so they read out only as multiples of the green white level; so do files whose integers are LibRaw's rather than the file's (Canon sRAW, and layouts LibRaw demosaics itself). When G2 has the smaller range, it is the reference instead of G.
  - The histogram marks each channel's clip point (in Rec.709 mode, one neutral white at 1.0, since camera clip points don't map onto Rec.709 channels), the other white-level candidates, 1 DN above black (one quantization step; 1 → 2 DN is a whole stop) and the masked-border noise floor.
  - Noise is measured from the sensor's masked border: the camera's own optical-black areas when the makernote gives them, else LibRaw's margins, used only if their mean sits near LibRaw's black level. σ is the standard deviation after 5σ clipping (so hot photosites don't count), with each border region and CFA position measured about its own mean, then pooled. It includes everything a dark photosite shows: read noise, ADC quantization, pattern noise and dark current. Below 0.5 DN it is reported as below quantization. Row and column offset noise are reported separately. The engineering dynamic range is log₂((white − black) ÷ σ).
  - Any CFA pattern works (Bayer, X-Trans, …), including per-position black levels. Images are rotated per the file's orientation. Linear DNG, sRAW and Foveon files are shown as three-channel data, and unusual layouts such as Fuji SuperCCD fall back to LibRaw's own demosaic.

## Usage

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # regression tests for decoding, RAW processing and histograms
npm run build    # static site in dist/ (host anywhere)
```

Every push to `main` builds and deploys to GitHub Pages via `.github/workflows/pages.yml`.

The documentation is in `docs/`. To build it in `build-docs/`:

```bash
pip install -r docs/requirements.txt
python3 docs/check.py                               # compares it with the source
sphinx-build -W --keep-going docs build-docs
```

`docs/shot-list.mjs` describes its pictures and `docs/shots.mjs` takes them in Chrome, from the development server.

Open a file with the button or drag and drop. `?url=<exr url>` loads a file on startup (the server must allow CORS).

For local testing, symlink a folder of EXRs as `samples/` in the project root (it's git-ignored). For example, symlink a checkout of [openexr-images](https://github.com/AcademySoftwareFoundation/openexr-images), then open `/?url=samples/ScanLines/Desk.exr`.

### Shortcuts

| Key | Action |
| --- | --- |
| `1` `2` `3` | Log₂ / Linear / False color |
| `C` / `I` / `B` | Clipping / Isolate / Stop bands |
| `A` | Auto window (0.5–99.9 % percentiles of positive luminance; RAW: exactly 0.001–99.999 %) |
| `[` `]` | Shift window by ½ stop |
| `F` / `0` | Fit image / 1:1 pixels |
| `H` | Fit histogram (press again to show everything) |
| `O` | Open file |
| `M` | RAW: mosaic when zoomed in / always / never |
| `Esc` | Color picker: drop the area just dragged |

In the image and in the histogram, the wheel zooms, dragging pans, and double-clicking fits. Dragging with the middle mouse button, or with the space bar held, always pans, also where a plain drag does something else: with the color picker open, a drag on the image measures an area, and double-clicking doesn't fit.

## How it works

- **Decoding** runs in a worker.
  - NONE, RLE, ZIPS, ZIP, PIZ and PXR24 files use EXRay's own decoder. It handles any channel names, mixed HALF/FLOAT/UINT channels, and tiled files including mip/ripmaps (top level only). ZIP chunks are inflated by the browser's native `DecompressionStream`.
  - B44/B44A, DWAA/DWAB and deep files use three.js `EXRLoader`. EXRLoader only understands R/G/B/A/Y channel names, so to view other layers EXRay rewrites the channel list in a copy of the header and shifts the chunk offset tables.
- **Histogram**: built from float bit patterns. The exponent gives the stop, and a mantissa lookup table gives the fraction, so no `log2` is needed per pixel. Prefix sums make any zoom level O(1) per screen column. Bins are only storage: the window, markers, hover and percentiles are all values, and log₂ is just one way to lay them out (an axis) or show them (Log₂ and false color, which start at the smallest positive value when the window low is at or below 0).
- **Display**: a single fragment shader reads the RGBA32F texture with `texelFetch`, so values are exact and unfiltered.

## Known limitations / roadmap

- Not decoded yet:
  - deep images whose channels have different pixel types (the others are flattened, front to back by alpha)
  - HTJ2K compression
  - subsampled chroma outside B44
  - with B44 or DWA compression: RIPMAP tiles, and channels of mixed pixel types

  The next step is likely a WASM build of the OpenEXR core library.
- RAW: the demosaic is plain bilinear, there is no highlight reconstruction, and the decoded image takes 16 bytes per pixel (about 400 MB for 24 MP).
- RAW: makernote levels and sensor areas are read for Canon only. Other makers and DNG crop tags show LibRaw's values. The Canon sensor areas are read from LibRaw's struct at fixed offsets, because `@colorhythm/libraw-wasm` 1.1.1 decodes those fields wrongly; they are only used when the sensor size stored with them matches the raw buffer.
- The screen is assumed to be sRGB. EXR files with other `chromaticities` are converted to linear Rec.709 for display only (RGB → XYZ, a Bradford adaptation from the file's white to D65, XYZ → Rec.709; CIE XYZ files skip the adaptation, and single-channel layers aren't converted); colors outside Rec.709 clip per channel. No Display P3 or HDR output, and no OCIO-style view transforms yet.
- Images larger than the GPU's max texture size (often 16384 px) aren't tiled yet.
- When zoomed out, display uses nearest sampling (no min/max-preserving mipmaps yet).

## License

[GPL-3.0](LICENSE). The bundled three.js `EXRLoader` is MIT-licensed and includes code derived from OpenEXR (BSD-3-Clause). RAW support uses [LibRaw](https://www.libraw.org/) (LGPL-2.1 / CDDL-1.0) via the MIT-licensed [`@colorhythm/libraw-wasm`](https://github.com/colorhythm/libraw-wasm) bindings.
