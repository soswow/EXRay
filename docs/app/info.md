# The info panel

Press **Info**, the circled *i* near the right end of the toolbar, to open the panel. This page describes the sections for EXR files and the statistics. The sections about [levels](../raw/levels.md), [sensor area](../raw/areas.md) and [processing](../raw/index.md) of RAW files have pages of their own.

## Image

```{image} ../img/info-image.webp
:alt: The Image section with name, size, compression and channels
:class: panel
```

**Compression**
: The method and, for a lossy one, a note about what it loses.

**Storage**
: `scanline` or `tiled`, and `deep` for files with several samples in a pixel.

**Channels**
: Each channel with its number format: `half`, `float` or `uint`.

**Data window** and **Display window**
: The area that has pixels, and the area of the intended picture. The second is listed when it differs. EXRay shows the data window.

**Content**
: What a layer of [data](../guides/layers.md#data-is-treated-differently-from-light) was taken for, going by its channel names.

**Y coefficients**
: The weights of red, green and blue in the luminance, and where they come from.

**Decode**
: The time taken to decode the file and to build the histogram.

A warning appears here when [blocks are missing](../guides/strange-pixels.md#missing-blocks).

## Color

This section says how the colors get to the screen, with the matrix if there is a conversion. A paragraph on [alpha](../guides/alpha.md) follows for files that have it.

## Range

```{image} ../img/info-range.webp
:alt: The range and channel tables
:class: panel
```

The upper list has the range of the luminance in values and stops. [How much range is in this image?](../guides/range.md) explains the three ranges. For data layers, the heading names the channel measured. In RAW photos with rebuilt or white [highlights](../raw/highlights.md), the range is that of the values drawn, and the recorded maximum is listed beside the one drawn.

The table below it has the numbers for each channel:

**max**, **min > 0** and **min**
: The largest, the smallest positive, and the smallest value of all.

**zero**, **negative**, **NaN** and **Inf**
: How many values of each kind there are. Small numbers are counts and larger ones percentages. A dot means none.

RAW files don't list a minimum for the luminance. It would be determined by noise and interpolation. Instead, the last table counts the photosites as raw numbers, including those at the maximum and at or below black.

## All header attributes

```{image} ../img/info-header.webp
:alt: The list of all header attributes of an EXR file
:class: panel
```

Open this section to see everything in the header of the EXR. Some attributes are [defined by OpenEXR](https://openexr.com/en/latest/StandardAttributes.html), such as `chromaticities`, and programs can add their own.
