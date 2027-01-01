# The histogram

```{figure} ../img/hist-parts.webp
:alt: The histogram panel with seven numbered parts
:width: 100%

The histogram of the desk photo.
```

1. The overview of the whole range of the data, with a frame around the visible part.
2. The bar that shows how values are displayed. It has the marks for values below and above the [window](window.md) in blue and red, and for negative ones in teal.
3. One end of the window.
4. The curve.
5. The value axis, labeled with linear values.
6. The column for values of exactly zero, between the negative and the positive values.
7. The number of special values, such as negative ones and NaN.

The button at the right end of the row above the histogram hides it, to leave more room for the image. Only a thin bar stays at the bottom of the window. Press the button again to bring the histogram back at the same height. The [window](window.md) and the keyboard shortcuts keep working while it is hidden.

## Move in it

| Action | Result |
| --- | --- |
| Mouse wheel | Zoom around the cursor |
| Drag, or scroll sideways | Pan |
| Double-click, or `H` | Fit the view to the data. A second time shows the entire range |
| Drag the frame in the overview, or its sides | Move or resize the visible part |

You can keep zooming in until a step in the curve is a single number that a [half float](../start/ideas.md#half-floats-and-special-values) can hold.

```{figure} ../img/hist-code.webp
:alt: The histogram zoomed in until its steps are single half-float values
:width: 100%

A narrow part of the range around 0.19. Each step is one half-float value, and 43 pixels have the one under the cursor.
```

## Hover to find pixels

Hold the cursor over the histogram. The pixels with the values under the cursor turn yellow in the image. The tooltip shows three things for each curve:

- the share of all values that are **below** the cursor,
- the number of values **here**, which are the ones highlighted,
- the number of values **above**.

Only the curves shown count. When only **B** is on, pixels are highlighted by their blue value.

When you hold the cursor over the image instead, lines in the histogram mark the values of that pixel. If a value lies outside the visible part, a label at that edge says so.

## The value axis

**Log₂**
: Every stop has the same width. This is the best choice for HDR images. There is no place for zero on a logarithmic scale, so zeros get a column of their own, and negative values are mirrored to its left according to their size. The labels follow 1, 2 and 5 of each power of ten, with finer steps as you zoom in. The small ticks between two labels are evenly spaced in value, so they crowd toward the upper one.

**Lin**
: Every value has the same width. Differences in the highlights are clear, while the shadows are squeezed against the left edge.

**Sqrt**
: Only for RAW files. The distance grows with the square root of the value, between the two others. [Shot noise](https://en.wikipedia.org/wiki/Shot_noise), the random variation of light itself, also grows with the square root. On this axis its spread therefore looks about the same at every level that is well above the noise of the electronics.

```{figure} ../img/hist-x.webp
:alt: The histogram of one RAW photo on the axes Log₂, Lin and Sqrt
:width: 100%

One photo on the three axes, **Log₂**, **Lin** and **Sqrt**, with the curves R, G and B.
```

The axis changes only the histogram. The image keeps its display mode.

## The count axis

**Lin** shows counts in proportion. **Sqrt**, the default, lifts small counts. **Log** makes even a single pixel visible.

```{figure} ../img/hist-count.webp
:alt: The same histogram with linear, square-root and logarithmic counts
:width: 100%

The same curve with the count axis on **Lin**, **Sqrt** and **Log**. Only the last shows that some values are around −0.01.
```

The labels are percentages of the tallest column in view. The thin line of [recorded highlights](../raw/highlights.md#highlights-histogram) isn't considered, and is cut off at the top if it goes higher. **Log** draws log₁₀(1 + n), where n is the number of values in a column of pixels, or in a single half-float value or DN when that is wider.

On the axes Log₂ and Lin, the area under a linear curve corresponds to the number of pixels, since Log₂ counts per stop and Lin per unit of value. On the Sqrt axis you can choose between two ways of counting:

**per value**
: The count per unit of value. The curve has the same heights as on Lin and is only stretched sideways.

**per x**
: The count per unit of distance on the axis. The area corresponds to the number of pixels, but the curve dips at black, where the axis stretches values apart.

```{figure} ../img/hist-per.webp
:alt: The same RAW histogram counted per value and per distance on the axis
:width: 100%

The green photosites of the moon photo, **per value** above and **per x** below. The share of pixels in each hump is easier to compare in the lower one.
```

## The curves

**Y** is the luminance, calculated for every pixel. **R**, **G** and **B** are the channels in the file's own primaries. Each curve is drawn as a share of its own values. An image with one channel has only one curve.

RAW files are special. Here R, G and B count the [photosites](../raw/index.md) themselves, one integer at a time, without interpolation. When you zoom in, every DN has its own step. The pixels highlighted are exactly those counted as long as the [mosaic](../raw/mosaic.md) is shown. The demosaiced image highlights by its interpolated values instead.

If a RAW photo has [clipped highlights](../raw/highlights.md#highlights-histogram) that are drawn rebuilt or white, the curves count the values drawn. A thin line then shows the recorded ones, and the tooltip has their number. Curves of photosites always count what was recorded.

```{figure} ../img/hist-dn.webp
:alt: A RAW histogram near black, with the axis in DN above black
:width: 100%

The green photosites of a RAW file near black. The tooltip names the raw number, 2055, and the axis counts in DN above black.
```

The dotted vertical lines in RAW histograms are [reference levels](../raw/levels.md#marks-in-the-histogram). Hold the cursor over one to read what it is and where it comes from.
