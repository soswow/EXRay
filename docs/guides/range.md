# How much range is in this image?

The answer depends on which pixels you count. A single hot pixel can add several stops, so EXRay reports the range three times, each time leaving out more of the extremes.

```{admonition} Try it
:class: tip
Open [Desk.exr](try:ScanLines/Desk.exr) and press **Info**, the circled *i* near the right end of the toolbar.
```

## Read the numbers

Scroll the info panel to **Luminance (Y) range**.

```{image} ../img/info-range.webp
:alt: The luminance range and the channel table in the info panel
:class: panel
```

**Min … max**
: The smallest positive value and the largest one. In this image they are 31.98 stops apart, but that says little. The smallest value, 4.76e-8, is so close to zero that it is noise around black.

**0.1–99.9%**
: The range left after ignoring the darkest and the brightest thousandth of the pixels. Here it is 18.53 stops, a fair description of the picture as a whole.

**1–99%**
: The same with one percent ignored on each side.

**Median**
: Half of the pixels are darker than this value. It is 0.18 here, and it tells you what exposure the image as a whole is at.

Only pixels with Y above zero can be placed on a scale of ratios. The note below the numbers says how many were left out.

:::{note}
This is the range of luminance **in the image**. The [dynamic range](https://en.wikipedia.org/wiki/Dynamic_range) of a camera is a different quantity, the ratio between the clipping point and the noise of its sensor. For RAW files, EXRay reports it [separately](../raw/noise.md).
:::

## See where the range is

Press `3` for **False color** and `B` for stop bands. Each band is one stop, so counting bands between two places gives you their ratio in stops.

```{figure} ../img/bands.webp
:alt: A candle and a wine glass in false color with one flat color per stop
:width: 100%

[CandleGlass.exr](try:ScanLines/CandleGlass.exr) in stop bands. The bar above the histogram is the key to the colors.
```

To see only one part of the range, hold `Shift` and drag across it in the histogram. That range becomes the window. Then press `I` for **Isolate**, which dims everything outside it.

```{figure} ../img/isolate.webp
:alt: Only the bright parts of the stained-glass window are visible
:width: 100%

Desk.exr with the window set to 5 … 180. Only the glass is this bright.
```

## Compare with a screen

A screen with a contrast of 1000:1 covers about 10 stops. When an image has more than that, showing it in proportion loses the darkest or the brightest parts, and fitting it all in requires [tone mapping](https://en.wikipedia.org/wiki/Tone_mapping). EXRay does neither for you. The **Linear** mode shows a part of the range as it is, and **Log₂** squeezes all of it evenly.
