# The color picker

The color picker measures single pixels and areas, and keeps a list of them. Press **Color picker**, the pipette near the right end of the toolbar, to open it in the sidebar. The button next to it goes back to the [file information](info.md).

```{figure} ../img/picker.webp
:alt: The color picker with samples on a color chart
:width: 100%

Six samples on the gray patches of a color chart.
```

[What is the color of this patch?](../guides/patches.md) is a worked example.

## Take samples

| Action on the image | Result |
| --- | --- |
| Move the cursor | Read the pixel under it in the sidebar |
| Click | Select a pixel |
| Drag | Measure an area |
| Press **+** next to the pixel or area | Add it to the samples |
| `Esc` | Drop the pixel or area |
| Drag with the middle button, or with the space bar held | Pan |

The selected pixel or area has a dashed mark until you add it. The **+** shows when the cursor is near. Another click or drag replaces the selection.

While a pixel is selected, the sidebar still reads the pixel under the cursor. Hold the cursor over the **+**, or move it off the image, to read the selected pixel again.

Double-clicking doesn't fit the image while the picker is open. Use `F` for that.

(what-the-numbers-mean)=
## What the numbers mean

```{figure} ../img/picker-values.webp
:alt: A saved pixel with all its values, and an explanation above one of them
:width: 100%

All the values of a saved pixel of a RAW file. The explanation shows how the green of Rec.709 was calculated.
```

Hover over a number or a label in the sidebar, and an explanation appears. For a calculated number, it repeats the calculation with the values of that pixel. For the black level, white level and white balance of a RAW file, it gives the source. To hover over the reading of a pixel, click the pixel first, so that the reading stays when the cursor leaves the image.

A saved pixel shows only a few values at first. Open **All values** under it for everything that the [pixel probe](probe.md) says.

## The numbers of an area

**mean**, **min** and **max**
: The average and the extremes of each channel. They are calculated from linear values. NaN and Inf are left out of each channel’s statistics. The picker counts each pixel with one or more such values once, even if only alpha is NaN or infinite.

**Values**
: The heading says which RGB the numbers are in. When the picture is converted for the screen, a second table has the same statistics after converting each pixel to the [screen gamut](display.md#screen-gamut), Rec.709 or P3.

**mean color**
: The average as it is drawn on the screen, and whether it is inside the gamut. With [HDR](display.md#hdr) in the Linear mode it can be [brighter than white](probe.md#brighter-than-white).

**Gamut**
: A diagram of the colors in the area, with the share of pixels outside Rec.709, P3 and Rec.2020. See [The gamut diagram](gamut.md).

## RAW files

```{figure} ../img/picker-raw.webp
:alt: A sample on a RAW file, with raw numbers for each color
:width: 100%

An area of 128 × 128 photosites. The table begins with their raw numbers, and **count** says how many there are of each color.
```

For a RAW file, the table has three parts:

- **Photosites, raw DN** has the integers of each filter color, with G and G2 separate.
- **Values** has the same photosites after the black level, scale and white balance were applied.
- **Estimated luminance** has Y. It is calculated from the demosaiced image, because it needs all three colors.

All of them are recorded values. If the area has [clipped highlights](../raw/highlights.md) that are drawn rebuilt or white, a fourth part, **Drawn**, has the values that are drawn instead. The mean color, the swatch in the list and the gamut diagram then use these. Rebuilt values are estimates, not measurements. A note says how many pixels this concerns.

In the Rec.709 modes, the values also come from the demosaiced image, and their heading says so.

The mean of the DN of a flat area minus the black level is proportional to the light on it. You can use this to compare exposures or lights without any color processing in between.

## Keep and remove samples

Samples have a frame and a name on the image while the picker is open. Click on a name in the list to change it. The trash button in the list or beside the frame removes a sample.

The swatch in the list has the color on the screen. With [HDR](display.md#hdr), a **+** on it means that the color is brighter than the swatch can show. Its tooltip has the numbers.

In Chrome and Edge, samples are saved with the file's entry in the [list of files](opening.md#list-of-files). They appear again when you open that file, and two files with the same name in different folders each have their own. Removing the entry deletes them. In other browsers, and for files from a web address, samples are saved under the name of the file and appear for every file with that name. This is also how samples were saved before EXRay had the list, and a file shows those until you change them.

For RAW files, the positions refer to the full sensor readout, so samples stay on the same photosites when you choose another [sensor area](../raw/areas.md).
