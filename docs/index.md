---
hide-toc: true
---

# EXRay

```{figure} img/hero.webp
:alt: EXRay with a photo of vegetables and a color chart, the color picker with a gamut diagram beside it, and the histogram below
:width: 100%

The [color picker](app/picker.md) measures the slice of carrot in the dashed frame. The [gamut diagram](app/gamut.md) shows that 44.1% of its pixels are outside Rec.709, more saturated than an sRGB screen can show, and that P3 holds all of them.
```

**EXRay is a viewer for looking closely at the numbers in HDR images and camera RAW files.** It opens [OpenEXR](https://openexr.com/en/latest/TechnicalIntroduction.html) files and the RAW formats of most cameras, and shows every pixel's stored value, the distribution of all values, and exactly what was done to them on the way to your screen.

It runs in the browser at **[soswow.github.io/EXRay](https://soswow.github.io/EXRay/)**. Nothing is uploaded: files are read and decoded on your own computer.

::::{grid} 1 1 2 2
:gutter: 3

:::{grid-item-card} Start here
:link: start/first-look
:link-type: doc

Open an example image, find out how bright its window is, and learn to read the histogram.
:::

:::{grid-item-card} Guides
:link: guides/index
:link-type: doc

Answers to whole questions: is this photo clipped, did the HDRI keep the sun, where do the black pixels come from?
:::

:::{grid-item-card} The app
:link: app/index
:link-type: doc

Every button, menu, gesture and field.
:::

:::{grid-item-card} RAW files
:link: raw/index
:link-type: doc

How raw integers become the values on screen, and where each level comes from.
:::
::::

## What it is for

- **Seeing the whole range.** An HDR image can hold a lamp and the shadow under a table, thousands of times apart in brightness. A screen can't show both at once, so EXRay gives you a [window](app/window.md) into the values that you move and stretch.
- **Finding values.** Point at a peak in the [histogram](app/histogram.md) to see which pixels are in it, or point at a pixel to see where it falls in the histogram.
- **Measuring colors.** The [color picker](app/picker.md) averages areas and keeps samples, and its [diagram](app/gamut.md) shows which gamuts hold them.
- **Checking files.** Clipped highlights, negative values, NaN, colors outside the screen's range and missing blocks are [marked in the image](app/marks.md) and counted.
- **Examining what a sensor recorded.** RAW files can be shown [photosite by photosite](raw/mosaic.md), with the raw integers, black and white levels and [noise](raw/noise.md) of the sensor.

EXRay doesn't edit or convert images, and it doesn't try to make them look good. It has no tone curve and no "look". When a picture seems flat, dark or too saturated, that is a consequence of the arithmetic described under [Display modes](app/display.md), not a judgement about the image.

```{toctree}
:hidden:
:caption: Start here

start/first-look
start/ideas
```

```{toctree}
:hidden:
:caption: Guides

All guides <guides/index>
guides/range
guides/strange-pixels
guides/gamut
guides/layers
guides/alpha
guides/patches
guides/hdri
guides/raw-exposure
```

```{toctree}
:hidden:
:caption: The app

The window at a glance <app/index>
app/opening
app/viewing
app/display
app/window
app/histogram
app/marks
app/probe
app/picker
app/gamut
app/info
app/shortcuts
```

```{toctree}
:hidden:
:caption: RAW files

From sensor to value <raw/index>
raw/levels
raw/areas
raw/color
raw/highlights
raw/mosaic
raw/noise
```

```{toctree}
:hidden:
:caption: Help and background

help/troubleshooting
help/glossary
background/formulas
background/formats
background/internals
help/credits
```
