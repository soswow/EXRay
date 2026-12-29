# A first look at an HDR image

This page takes about five minutes. It uses one of the [example images](https://github.com/AcademySoftwareFoundation/openexr-images) published by the makers of OpenEXR, so there is nothing to download or install.

## Open the image

Open [Desk.exr in EXRay](try:ScanLines/Desk.exr). The link starts the app and loads the picture into it. To open a file of your own later, press the folder button in the toolbar or drop the file anywhere on the page.

```{figure} ../img/first-open.webp
:alt: EXRay with the desk photo above and its histogram below
:width: 100%

The image is on top and its histogram is below. Here the menu next to the display modes is set to **Y, keep hue**.
```

The photo shows a desk under a stained-glass window. The colors may look flat at first. By default EXRay shows the logarithm of each value, which fits a very large range of brightness on the screen at the price of contrast and saturation. To get the picture above, open the **Each channel** menu in the toolbar and choose **Y, keep hue**.

## Read the histogram

The [histogram](https://en.wikipedia.org/wiki/Image_histogram) counts how many pixels have each value. Dark values are on the left and bright ones on the right. In this image the values run from thousandths, under the desk, to about 200 in the brightest glass.

The axis is logarithmic: the same distance always means the same ratio. From 0.1 to 1 is as wide as from 1 to 10. Photographers count such ratios in [stops](ideas.md#stops), where one stop is a factor of two.

The part of the axis at and to the left of 0 is for zero and negative values. A photograph shouldn't contain negative light, but this file has 4,834 pixels with a slightly negative brightness. The guide to [strange pixels](../guides/strange-pixels.md) explains how that happens.

## Change the exposure

Now press the **Linear** button, the second of the three display modes, or the `2` key. In this mode the picture behaves like a photograph: values are shown in proportion to the light, up to a chosen white.

That white is the right edge of the **window**, the range marked by two orange lines in the histogram. Drag the right line to the left and the picture gets brighter. You can also type a number in the second **Window** field.

```{figure} ../img/first-exposure.webp
:alt: The same photo with three different white points
:width: 100%

The same file with the right edge of the window at 1, 10 and 150. At 1 you can see the desk, and at 150 the glass.
```

Nothing in the file changes when you do this. All three pictures come from the same values, and a screen simply can't show them all at once in proportion.

Press `[` and `]` to move the window by half a stop, and `A` to go back to the automatic window.

## Ask what a peak is

The histogram has two narrow spikes close to 1. Press `1` to return to the logarithmic view and hold the cursor over the spike on the right.

```{figure} ../img/hist-spike.webp
:alt: The right page of the book highlighted in yellow while the cursor is over a spike in the histogram
:width: 100%

The pixels with values around 1.5 are highlighted in yellow, and the rest of the image is dimmed.
```

The right-hand page of the open book lights up, because its paper is lit evenly and many pixels share nearly the same value. The other spike, near 0.75, is mostly the left-hand page. The left page therefore receives about one stop less light.

The box beside the cursor says that 10,147 pixels are in the range under the cursor, that 72.22% have a lower value and that 146,241 have a higher one.

## Ask what a pixel is

Move the cursor over the image instead. The box in the corner is the [pixel probe](../app/probe.md). It shows the position of the pixel and the numbers stored in the file for it, followed by the color drawn on your screen. At the same time, lines in the histogram mark where these values are.

```{image} ../img/probe-desk.webp
:alt: The probe showing R 10.32, G 14.4, B 5.355 and Y 12.878
:class: panel
```

This pixel is a piece of yellow-green glass. **Y** is its [luminance](ideas.md#luminance), a single number for brightness calculated from red, green and blue. The last line says that, with white at 181, the pixel is drawn as 68, 80, 48, which is rather dark.

## Map the brightness to colors

Press `3` for **False color**. Every pixel is now colored by its luminance alone, from blue for the darkest to red for the brightest. Press `B` to give each stop one flat color, which makes ratios easy to count.

```{figure} ../img/modes.webp
:alt: The desk photo in logarithmic, linear and false-color display
:width: 100%

The three display modes: Log₂, Linear and False color.
```

## Where to go next

- [Ideas and terms](ideas.md) explains the few concepts that the rest of these pages use.
- [The guides](../guides/index.md) answer particular questions, each with an example.
- [The window at a glance](../app/index.md) names every part of the app.
- [From sensor to value](../raw/index.md) is the place to start for camera RAW files.
