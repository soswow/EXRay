# The display window

The window is the range of values spread over the screen. In the histogram it is the area between the two orange lines, and the bar above it shows what each value turns into.

## Set it with the mouse

| Action in the histogram | Result |
| --- | --- |
| Drag an orange line | Move one end |
| Drag the bar between the lines | Move the whole window and keep its width |
| Drag outside the window in the bar | Select a new window |
| Hold `Shift` and drag anywhere | Select a new window |

```{figure} ../img/hist-select.webp
:alt: A window selected around the bright parts of a still life
:width: 100%

A window selected by dragging with `Shift` in [StillLife.exr](try:ScanLines/StillLife.exr). The values below it are marked in blue.
```

## Set it with the keyboard

| Key | Result |
| --- | --- |
| `[` and `]` | Move the window down or up by half a stop |
| `A` | Automatic window |

## Type numbers

The two **Window** fields hold the ends as values. For RAW files in a camera mode, they are in green [DN](../start/ideas.md#photosites-and-raw-numbers), which you can compare directly with the levels in the info panel.

The window stays within the smallest and the largest value of the image. If you type a number outside that range, the end stops at the limit.

## Auto and Full

**Auto** ignores the extremes:

- For EXR files, it covers the [percentiles](https://en.wikipedia.org/wiki/Percentile) from 0.5% to 99.9% of the positive luminance values. Each end is moved outward to the next quarter of a stop.
- For RAW files, it covers 0.001% to 99.999%, without rounding. The low end is at least the [noise](../raw/noise.md) measured in the masked border, or 1 DN above black if there is no measurement. Values below that say little about the scene, but would take up many stops in the Log₂ mode. In a dark photo, the noise raises the low end only until 1% of the pixels are below it. [Clipped highlights](../raw/highlights.md) count as they are drawn. If that is **White**, the high end is at most where the first color clips.

**With [HDR](display.md#hdr) on in the Linear mode, Auto ends lower**, because brighter things are still visible above the window. The high end is then at 99% of the positive luminance values, or 3 stops below the one without HDR, whichever is higher. Small lamps and reflections can go above white, and the rest of the picture is no longer dark because of them. In one photo of Christmas lights, this makes everything 1.8 stops brighter. A bright sky usually fills more than 1% of the picture, so photos with one hardly change. If lamps fill more than that, as in [Desk.exr](try:ScanLines/Desk.exr), lower the high end yourself.

The 99% matches a window that was set by hand for that photo, and we checked it against the brightness of about 20 pictures. The 3 stops are a limit because most screens can't show much more. Layers that hold data, such as depth, always use the range without HDR.

An automatic window changes when you turn HDR on or off, or switch between Linear and another mode. A window that you set yourself stays.

**Full** covers all positive values that are drawn, from the smallest to the largest in any channel. This includes [rebuilt highlights](../raw/highlights.md). The largest value is often in red or blue, so the window can end far to the right of the curve **Y**. In an image with noise around zero, the smallest positive value can be extremely small, and the image then looks washed out in the Log₂ mode.

The one that you pressed last is used for the next file.
