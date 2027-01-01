# The gamut diagram

The diagram shows where a color lies among all the colors that people can see, and which displays could show it. It is part of the [color picker](picker.md). Open **Gamut** below the reading, and it follows the pixel under the cursor or the area you have dragged. Every sample in the list has a diagram of its own.

```{figure} ../img/diagrams.webp
:alt: The same area on a u′v′ and an xy diagram, with a cloud of pixels that crosses the edge of Rec.709
:width: 100%

The slice of carrot from [Carrots.exr](try:ScanLines/Carrots.exr) on both diagrams. The orange part of the cloud is outside Rec.709, the screen gamut here.
```

## What is drawn

A [chromaticity diagram](https://en.wikipedia.org/wiki/Chromaticity) leaves out brightness and keeps only the kind of color. Orange and brown share a place on it, since brown is a dark orange.

**The horseshoe**
: Its curved edge is the [spectral locus](https://en.wikipedia.org/wiki/Spectral_locus), the colors of light with a single wavelength. The numbers along it are wavelengths in nanometers. The straight edge is the [line of purples](https://en.wikipedia.org/wiki/Line_of_purples), the mixtures of the shortest and longest visible wavelengths. Every color that light can have is inside. EXRay draws it for the CIE 1931 2° standard observer, from 380 to 700 nm.

**The triangles**
: Each one encloses the colors that a set of primaries can make. They are [Rec.709](https://en.wikipedia.org/wiki/Rec._709), [P3-D65](https://en.wikipedia.org/wiki/DCI-P3) and [Rec.2020](https://en.wikipedia.org/wiki/Rec._2020). The solid one is the [screen gamut](display.md#screen-gamut), either Rec.709 or P3. The pictures on this page were taken with Rec.709. sRGB has the same primaries as Rec.709. If the file has other primaries than these three, its own triangle is added in violet.

**The cross**
: [D65](https://en.wikipedia.org/wiki/Illuminant_D65), the white of all three. Neutral grays are here, and colors become more saturated with the distance from it.

The colors that fill the horseshoe are only a guide. Those outside the solid triangle can't be drawn, so they are replaced with less saturated ones.

Hold the cursor over the diagram to read the coordinates of a place.

## One pixel

```{image} ../img/diagram-pixel.webp
:alt: A green pixel outside Rec.709, with a line to the nearest edge of the triangle
:class: panel
```

A dot marks the color. It is white inside the screen gamut and orange outside. From an orange dot, a line leads to the nearest color inside it. If the color is beyond the edge of the diagram, an arrowhead points to it.

The text says the same in words:

- The smallest of the three gamuts that holds the color. **outside Rec.2020** means that none of them does. **outside the locus: not a real color** means that no light looks like this, which is common for noise and for errors in a conversion.
- The coordinates of the color on the diagram.
- **Δu′v′**, the distance to the nearest color of the screen gamut. It is measured in u′v′ on both diagrams. For comparison, the green corners of Rec.709 and P3 are 0.03 apart.

## An area

The pixels of an area form a cloud, white inside the screen gamut and orange outside. Where pixels on both sides of the boundary share a spot, white and orange blend together. The cloud is denser where there are more pixels. Pixels more than 4 stops darker than the mean are drawn fainter, because their color is mostly noise.

The dot is the mean of the linear values. A mean can be inside a gamut when many of the pixels are not, so the text also has the share of pixels outside each gamut. For the carrot, the mean is inside Rec.709, but 44.1% of the pixels are outside. All of them are inside P3.

The percentages count dark pixels like any others. In a dark area, a few percent outside a gamut may be nothing but noise.

## u′v′ or xy

**u′v′**
: The [CIE 1976](https://en.wikipedia.org/wiki/CIELUV) diagram, and the default. Equal distances on it look more nearly equal to the eye, although not exactly. Use it to judge how far a color is from a gamut.

**xy**
: The [CIE 1931](https://en.wikipedia.org/wiki/CIE_1931_color_space) diagram. Most specifications give primaries in xy, so it is the one to compare with published numbers. It exaggerates differences between greens: the same step in u′v′ is several times as long in xy near green as it is near blue. [MacAdam's ellipses](https://en.wikipedia.org/wiki/MacAdam_ellipse) show this effect.

The choice applies to all diagrams, and so do the results. Whether a color is inside a gamut doesn't depend on the diagram.

## Where the colors come from

EXRay places a color after [converting it to linear Rec.709](../background/formulas.md#conversion-to-the-screen-s-primaries), without clipping. The picture goes through the same step. The diagram therefore agrees with the [out-of-gamut marks](marks.md) on the image. A note below the diagram says how the values of this file were converted.

A file without `chromaticities` is taken as Rec.709. If that assumption is wrong, so is the place on the diagram.

:::{note}
If the white of the file isn't D65, its colors are adapted to D65, and so is its triangle. The corners then differ from the published ones. The green of ACES AP0, for example, is at x 0, y 1 in the specification and at −0.006, 1.011 here. Only colors are adapted and not the horseshoe, so its tip near 440 nm reaches slightly over the edge of the AP0 triangle.
:::

### RAW files

Camera RGB has no place on the diagram, because it isn't defined by primaries. Choose [Linear Rec.709 primaries](../raw/color.md#linear-rec-709-primaries) in the **Values** menu, or [Rec.709 from sensor sensitivities](../raw/color.md#sensor-sensitivities) if it is there, and the diagram appears. It uses the white balance and camera matrix of that mode. For a mosaic sensor it uses the demosaiced values. The note below the diagram names the source of the white balance. Either matrix is an approximation, and it can put saturated colors outside the horseshoe. [Clipped highlights](../raw/highlights.md) are placed as they are drawn, so with **Rebuilt** their colors are estimates too. Take the diagram of a RAW file as an estimate.

### Values without a place

Black, NaN, Inf and pixels with a luminance below 0 have no chromaticity. In an area they are left out and counted. Layers with [data](../guides/layers.md#data-is-treated-differently-from-light) and files with a single channel have no diagram.
