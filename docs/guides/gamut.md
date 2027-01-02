# Which colors can't my screen show?

EXRay draws for [sRGB](https://en.wikipedia.org/wiki/SRGB) or, if your screen can show it, for the larger [Display P3](https://en.wikipedia.org/wiki/DCI-P3). Both span only a part of the colors that people can see. Files made for film or measurement can hold more.

The [**Screen**](../app/display.md#screen-gamut) menu in the toolbar picks between the two, under **Gamut**. The examples on this page use **sRGB**, which has the primaries of Rec.709. Choose it to see the same marks and numbers.

## Find colors outside the gamut

```{admonition} Try it
:class: tip
Open [WideColorGamut.exr](try:TestImages/WideColorGamut.exr), press `2` for **Linear**, then the **Full** button.
```

```{figure} ../img/gamut.webp
:alt: A triangle of colors surrounded by a larger, orange-marked triangle
:width: 100%

Orange marks the colors outside Rec.709. Those inside form the triangle that sRGB can show.
```

The pixel under the cursor holds R −0.707, G 1.568 and B 0.398. No screen can emit a negative amount of red. EXRay draws such a pixel with red at 0, which makes it less saturated than it should be, and marks it orange when **Clipping** is on. The probe says `outside Rec.709: R < 0`.

A pixel counts as out of gamut when a channel is below 0 after conversion to the screen gamut and its luminance isn't. The test runs in the color view of the **Log₂** and **Linear** modes. False color shows only luminance, so there is nothing to test there.

A color can also be too bright for the window rather than outside the gamut. That is a matter of exposure, and it is marked red.

## See how far outside they are

The [color picker](../app/picker.md) has a diagram for this. Press the pipette near the right end of the toolbar, and open **Gamut** in the sidebar.

```{image} ../img/diagram-pixel.webp
:alt: The green pixel on a chromaticity diagram, between P3 and Rec.2020
:class: panel
```

The solid triangle is the screen gamut, here Rec.709. The dot for this green pixel is outside the dashed triangle of P3 too, but inside the dotted one of Rec.2020. A display with the primaries of Rec.2020 could show it.

Real objects are usually less extreme. Drag across the slice of carrot in [Carrots.exr](try:ScanLines/Carrots.exr), left of the color chart, and the diagram shows all its pixels:

```{figure} ../img/diagrams.webp
:alt: The pixels of the carrot as a cloud that crosses the edge of Rec.709, on two diagrams
:width: 100%

The two kinds of diagram, u′v′ and xy. **pixels outside** has the share outside each gamut.
```

44.1% of these pixels are outside Rec.709, and none are outside P3. An sRGB screen shows this carrot less saturated than it was, while a P3 display has primaries that can reproduce it. Choose **Display P3** in the **Screen** menu of the toolbar, and the orange marks on the carrot disappear.

[The gamut diagram](../app/gamut.md) explains everything on it, and which of the two kinds to use.

## Files with other primaries

An EXR can say what its red, green, blue and white are in the attribute [`chromaticities`](https://openexr.com/en/latest/TechnicalIntroduction.html). EXRay uses it to convert the picture to the screen gamut for display.

```{admonition} Try it
:class: tip
Open [Carrots.exr](try:ScanLines/Carrots.exr). It uses the primaries of [ACES](https://en.wikipedia.org/wiki/Academy_Color_Encoding_System) (AP0), which enclose all visible colors.
```

```{image} ../img/probe-exr.webp
:alt: The probe with two columns, file and Rec.709
:class: panel
```

The probe has two columns here. **file** has the numbers as stored, and **Rec.709** the same color in the primaries of the screen. This red patch has a green of 0.0954 in the file and only 0.0573 in Rec.709, because the two "greens" are different colors.

Everything else in EXRay keeps to the file's own numbers. The histogram, the statistics and the single-channel views aren't converted. The info panel says which conversion was used and prints the matrix.

```{image} ../img/info-color.webp
:alt: The Color section of the info panel with the conversion and its matrix
:class: panel
```

The white of this file isn't exactly the white of the screen, so the conversion includes a [chromatic adaptation](http://www.brucelindbloom.com/index.html?Eqn_ChromAdapt.html). It uses the Bradford method, and maps the file's white to the screen's D65 so that a neutral gray stays gray.

:::{warning}
A file without `chromaticities` is taken as Rec.709, as OpenEXR specifies. Many programs write ACES or other wide-gamut images without the attribute. Such a file looks slightly dull in EXRay, and nothing in it tells that the primaries are different. Check **Display** under **Color** in the info panel when colors look wrong.
:::

## XYZ files

Some EXR files store [CIE XYZ](https://en.wikipedia.org/wiki/CIE_1931_color_space) values in the channels R, G and B. EXRay recognizes them by their chromaticities and labels the numbers X, Y and Z in the probe.

```{figure} ../img/xyz.webp
:alt: A photo stored as CIE XYZ, with X, Y and Z values in the probe
:width: 100%

[XYZ.exr](try:Chromaticities/XYZ.exr) with the window's white at 1. The red petals are brighter than that in Rec.709.
```

In XYZ, Y is the luminance by definition, so the info panel lists the Y coefficients 0, 1, 0. These files are converted without an adaptation, on the assumption that D65 white is meant to look white.
