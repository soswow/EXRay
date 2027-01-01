# The mosaic

A photosite sees only one color. The filters in front of them form a pattern, in most cameras the [Bayer pattern](https://en.wikipedia.org/wiki/Bayer_filter) with two green photosites for each red and blue one. The mosaic view shows this pattern with the true value of every photosite.

```{figure} ../img/mosaic.webp
:alt: Three zoom steps into the eye of a spider, ending with single red, green and blue squares
:width: 100%

Zooming in on the eye of a jumping spider. From a zoom of 400%, EXRay shows photosites instead of the demosaiced image.
```

## Choose the view

```{image} ../img/raw-sensor-menu.webp
:alt: The menu with Mosaic when zoomed in, Mosaic and Demosaiced
:class: panel
```

**Mosaic when zoomed in**
: The default. The mosaic appears when a photosite is at least 4 pixels wide on the screen.

**Mosaic**
: Photosites at every zoom. When they are smaller than 2 pixels, each pixel of the screen shows the nearest photosite of its color. Between 2 and 16 pixels, a pixel on the border between photosites mixes them by area. The fine pattern can look like a dark green picture from a distance.

**Demosaiced**
: The interpolated image at every zoom.

The key `M` goes through the three choices. The label in the lower right corner of the image says what is shown.

## What you can see in it

```{figure} ../img/mosaic-vs.webp
:alt: The same detail as a mosaic and demosaiced
:width: 100%

The same photosites as a mosaic and demosaiced.
```

- **What was measured and what was calculated.** Two of three numbers in a demosaiced pixel are estimates. Color fringes and maze patterns that disappear in the mosaic were made by the demosaicing.
- **Hot and dead photosites.** One of them is a single square in the mosaic, but spreads to its neighbors in the demosaiced image.
- **Clipping of one color.** See the example of the [moon](../guides/raw-exposure.md#find-the-clipped-photosites).

```{image} ../img/probe-mosaic.webp
:alt: The probe over the mosaic, with nine raw numbers and the formula for the one in the middle
:class: panel
```

The probe lists the raw numbers of the photosite under the cursor and its neighbors.

## When the mosaic isn't available

Some views need all three colors, and are demosaiced at any zoom: the **Y** channel, the Log₂ mode with **Y, keep hue**, and the single channels of the Rec.709 modes.

Other patterns work as well, such as Fujifilm's [X-Trans](https://en.wikipedia.org/wiki/Fujifilm_X-Trans_sensor). These files have no mosaic to show:

- **Linear DNG, Canon sRAW and Foveon** (X3F) files, which have three values per pixel.
- **Monochrome sensors**, which have no color filters. Every photosite is already a complete gray pixel, so nothing is interpolated.
- **Sensors with four filter colors**, such as the Sony DSC-F828 (red, green, blue and emerald) and the Nikon E5700 (cyan, magenta, yellow and green). LibRaw demosaics them and [converts them to Rec.709](color.md#files-with-fewer-choices).
- Files with unusual layouts such as Fujifilm's Super CCD. LibRaw demosaics them, and the info panel names the levels and the area **LibRaw output**, because the numbers are LibRaw's and not the file's. [RAW_FUJI_F700.RAF](try-raw:RAW_FUJI_F700.RAF) is an example.
