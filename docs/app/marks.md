# Clipping marks

With **Clipping** on (`C`), pixels that the window can't show, and those that have special values, are drawn in signal colors.

```{figure} ../img/marks.webp
:alt: The desk photo with blue, red and teal areas
:width: 100%

Desk.exr with a window of 0.01 … 20. The bright glass is above it, and the dark area under the desk below it.
```

| Mark | Color | Meaning |
| --- | --- | --- |
| **under** | Blue | Below the window |
| **over** | Red | Above the window. In the color view, one channel is enough. Left out at first [with HDR](#marks-with-hdr) in the Linear mode, and on [clipped highlights](#marks-on-clipped-highlights) that are rebuilt or white. Click **over** in the legend to add it |
| **NaN/Inf** | Magenta | [Not a number, or infinite](../guides/strange-pixels.md#nan-and-infinity) |
| **negative** | Teal | Luminance, or the channel shown, is below 0. RAW files say **below black** |
| **out of gamut** | Orange | A color outside the [screen gamut](display.md#screen-gamut), which is [Rec.709 or P3](../guides/gamut.md) |

Values are compared with the window itself. One that is exactly at an edge is inside. This also holds with **Stop bands** on, where a mark follows the value and not its band.

To see how far outside the gamut a color is, use the [gamut diagram](gamut.md).

The mark for out of gamut exists in the color view of the Log₂ and Linear modes. False color shows luminance only, and the camera modes of RAW files have no gamut to compare with. In those camera modes, one channel below black is enough for the teal mark.

In false color, the marks are striped, so that they can't be confused with a color of the map. When the image is zoomed out, a single marked pixel can fall on a dark stripe and be hard to see.

```{figure} ../img/marks-false.webp
:alt: The same photo in false color with striped marks
:width: 100%

The same window in false color.
```

Turn off the marks to see the image as it is. Values below the window are then drawn in the darkest color and values above it in the brightest, or brighter than white with [HDR](display.md#hdr).

## Marks with HDR

With [HDR](display.md#hdr) in the Linear mode, values above the window are visible, so they aren't covered with red. The legend then says **over: shown in HDR**. All other marks stay, at the brightness of an ordinary page. A color that is above the window and also out of gamut is orange now, where the red mark would hide this otherwise.

**To see what is above the window, click this entry of the legend.** These values are then marked red, the legend says **over: marked red**, and another click shows them in HDR again. This is useful because the screen may not be able to show all of them: [EXRay doesn't know](display.md#what-it-can-t-tell-you) how far above white it can go.

## Marks on clipped highlights

In RAW photos with clipped photosites, the [**Highlights**](../raw/highlights.md) menu decides whether red covers them:

- With **Rebuilt** and **White**, values above the window aren't marked, so that you can see the result. The legend says **over: rebuilt** or **over: white**. Click this entry to mark them red, and again to remove the red.
- With **As recorded**, everything above the window is red.

The red marks also return if you lower the high end of the window below the limit of the sensor, or below the automatic window if that ends lower. They then tell you what the window cuts off. The [mosaic](../raw/mosaic.md) has them without a click, as it shows the recorded photosites, unless HDR is on.

The legend has one setting for HDR and for clipped highlights, and EXRay remembers it.

## Isolate

**Isolate** (`I`) dims everything outside the window. It answers "where are the values between these two numbers?", and works well together with a window that you [select](window.md) in the histogram. With [HDR](display.md#hdr) in the Linear mode, values above the window aren't dimmed, even if they are marked red.

```{figure} ../img/isolate.webp
:alt: Only the bright glass is visible
:width: 100%

The window is 5 … 180, and Clipping is off.
```
