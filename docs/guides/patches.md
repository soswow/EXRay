# What is the color of this patch?

One pixel is a poor measurement, since it carries noise and may sit on a scratch. The [color picker](../app/picker.md) averages an area and keeps a list of the places you measured.

This guide measures the gray patches of a [color chart](https://en.wikipedia.org/wiki/ColorChecker) to find out whether the values in a photo are linear.

```{admonition} Try it
:class: tip
Open [Carrots.exr](try:ScanLines/Carrots.exr) and press `2` for **Linear**. Then press **Color picker**, the pipette near the right end of the toolbar.
```

## Measure an area

Zoom in on the chart with the mouse wheel. Drag across the inside of a patch and stay away from its border.

```{figure} ../img/picker-area.webp
:alt: An area marked on the red patch, with mean, min and max values in the sidebar
:width: 100%

An area of 16 × 15 pixels on the red patch.
```

The sidebar shows the mean, the minimum and the maximum of each channel. The minimum and maximum are a quick check of the selection. If one of them is far from the mean, the area includes something it shouldn't, such as the black frame between patches. That happened here: the red channel has a mean of 0.225, but a minimum of 0.062.

Press the **+** next to the area to add it to the samples. To pan while the picker is open, drag with the middle mouse button, or hold the space bar and drag.

## Measure the gray row

Do the same for the six gray patches and give the samples names by clicking on them in the list.

```{figure} ../img/picker.webp
:alt: Six named samples on the gray patches of the color chart
:width: 100%

The samples are marked on the image. EXRay keeps them for the next time you open a file with this name.
```

The reflectance of these patches is known, so the measured Y should be proportional to it. The table divides both by their white patch, which removes the exposure from the comparison. The reference values are the luminances that GretagMacbeth published in 2005, as [listed in the Colour library](https://github.com/colour-science/colour/blob/develop/colour/characterisation/datasets/colour_checkers/chromaticity_coordinates.py).

| Patch | Measured Y | ÷ white | Reference Y | ÷ white | Difference |
| --- | ---: | ---: | ---: | ---: | ---: |
| White | 0.8927 | 1 | 0.9131 | 1 | 0 stops |
| Gray 4 | 0.5815 | 0.651 | 0.5894 | 0.645 | +0.01 stops |
| Gray 3 | 0.3577 | 0.401 | 0.3632 | 0.398 | +0.01 stops |
| Gray 2 | 0.1933 | 0.217 | 0.1915 | 0.210 | +0.05 stops |
| Gray 1 | 0.1014 | 0.114 | 0.0883 | 0.097 | +0.23 stops |
| Black | 0.0455 | 0.051 | 0.0311 | 0.034 | +0.58 stops |

The first four patches agree within 0.05 stops, so the values are linear. The darkest two are too bright, by an amount that would make little difference on the lighter patches. That is the typical sign of [veiling glare](https://en.wikipedia.org/wiki/Veiling_glare), light scattered in the lens or reflected by the surface of the chart, which adds about the same everywhere. A wrong black level would look similar.

## Means and colors

- The mean is calculated from linear values, which is the physically meaningful average. The average of the colors on the screen would be different.
- When the picture is converted for the screen, there is a second table with the values in the [screen gamut](../app/display.md#screen-gamut), Rec.709 or P3.
- In RAW files, an area lists the [raw numbers of its photosites](../app/picker.md#raw-files) for each color of the filter. Interpolated values are left out of these.
