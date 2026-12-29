# What are these strange pixels?

Black dots, holes that spread when you blur an image, and areas that turn the wrong color in compositing often come from special values. EXRay marks and counts them.

## NaN and infinity

```{admonition} Try it
:class: tip
Open [BrightRingsNanInf.exr](try:TestImages/BrightRingsNanInf.exr), a test image that contains both.
```

```{figure} ../img/nan.webp
:alt: Magenta dots on a dark background, and a table that counts NaN and Inf values
:width: 100%

NaN and Inf pixels are drawn in magenta. The table counts them per channel.
```

First look at the table under **Channels** in the info panel. The rows **NaN** and **Inf** show how many values of each kind there are. A dot means none.

If there are any, find them in the image. With **Clipping** on (`C`), they are magenta in every display mode. A single pixel is easy to miss when a large image is zoomed out, so also zoom in on the places where you expect trouble, such as reflections, edges of objects and very bright lights. The probe shows `NaN` or `+Inf` for them.

In this file the channels have 2 NaN and 4 Inf values each, while Y has 4 and 8. A sum with a NaN in it is NaN, so one bad channel is enough to spoil the luminance of a pixel.

Statistics, percentiles and the histogram leave these values out.

## Negative values

There are two kinds, and EXRay tells them apart in the color view:

- **One or two channels are negative, but Y isn't.** This is a color outside the screen's gamut. It is marked orange and is usually a legitimate color. See [Which colors can't my screen show?](gamut.md)
- **Y itself is negative.** Light can't be negative, so this comes from processing. It is marked teal.

Common causes of the second kind are sharpening and resizing filters that overshoot beside a bright edge, noise after a black level was subtracted, and a color conversion applied to noise. The values are often tiny. In [Desk.exr](try:ScanLines/Desk.exr), 0.86% of the pixels have a negative Y, but the lowest one is −0.0086.

The logarithmic histogram draws negative values to the left of zero, mirrored by their size. Point at them there to see where they are in the image.

Whether you need to act depends on what comes next. A logarithm or a power of a negative number is undefined, and typically produces the NaN described above.

## Missing blocks

```{figure} ../img/damaged.webp
:alt: The top half of an image, with the rest filled in magenta
:width: 100%

An EXR whose download was cut short.
```

An EXR is stored in blocks of rows or tiles. When the file ends early or some blocks are damaged, EXRay shows the blocks that it can still read and fills the others with NaN. A message gives the number of blocks and pixels lost.

The missing area is never filled with zeros, because black pixels could pass for a part of the picture. Files with B44 or DWA compression are an exception. They are opened with another decoder, which fails when a block is damaged.
