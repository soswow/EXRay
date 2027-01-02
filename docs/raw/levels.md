# Black and white levels

Every value that EXRay shows for a RAW file depends on two numbers, the black level and the white level. Different sources often disagree about them, so EXRay lists all of them, says where each comes from and lets you choose.

```{image} ../img/raw-levels.webp
:alt: The Levels table with three black levels and four white levels for each color
:class: panel
```

The highlighted rows are in use. Hold the cursor over a row to read the exact source.

## Black

The black level is what a photosite reads without light.

**Canon**
: The level that the camera wrote to the file, `ChannelBlackLevel` in Canon's private metadata. It is listed for Canon files only.

**LibRaw**
: The level that [LibRaw](https://www.libraw.org/docs/API-datastruct-eng.html) uses. It comes from the file, from a table of cameras or from the masked border, depending on the camera. For Canon, LibRaw averages the border and drops the fraction, so its level can be up to 1 DN too low. In an EOS R6 file, the means of the left border are between 2047.97 and 2048.01 DN. LibRaw makes 2047 of this for R and G2 and 2048 for G and B, while Canon's metadata has 2048 for all four.

**Masked mean**
: Measured by EXRay in the [masked border](areas.md) of the sensor, whose photosites are covered. It is the mean after leaving out photosites that are more than five standard deviations off.

The masked mean is the default if it is within 1 DN of LibRaw's level in every color, because it keeps the fraction. Otherwise EXRay uses LibRaw's level.

A fraction of a DN is invisible in bright parts, but matters in deep shadows. Four DN above black, an error of 1 DN changes the value by 25%.

Some files have a black level of 0, such as [this one from a Nikon D3X](try-raw:RAW_NIKON_D3X.NEF). It means that the offset was already removed when the file was written.

## White

The white level is where a photosite stops responding to more light.

**LibRaw maximum**
: LibRaw's own number for the camera or the bit depth. This is the default.

**Canon specular** and **Canon normal**
: Two levels from Canon's metadata, `SpecularWhiteLevel` and `NormalWhiteLevel`. For files from other makers, a similar level may be listed as **LibRaw linear_max**.

**Data max**
: The highest number found in the area shown, and the number of photosites that have it. It is a white level only if something in the photo is clipped.

### Which one is right?

Let a clipped photo decide. In the example above, 493 to 669 photosites of each color are at 16383, well above both Canon levels. The sensor clearly recorded differences beyond 14888, so LibRaw's 16383 is the better number for this file.

When Data max is lower than the other levels and only a few photosites have it, nothing is clipped, and it says nothing about the true limit.

## Change the levels

Open the **Levels** menu in the toolbar. It has the black levels, the white levels and the [sensor areas](areas.md) of the file with their numbers, and marks the defaults. All values, the histogram and the statistics are recalculated when you choose one.

```{image} ../img/raw-chip.webp
:alt: The open Levels menu with the sensor areas, black levels and white levels. Canon specular is chosen, and the button above the menu reads white Canon specular
```

The menu stays open, so you can go from one level to another and compare the image and the histogram. Hold the cursor over a level to read where it comes from.

If the photo has [rebuilt highlights](highlights.md), the image with the new level appears first and the highlights follow, which can take a few seconds in a large photo. Until then, clipped places are drawn as recorded and can look pink. You don't have to wait before you choose something else.

The button names every setting that isn't the default, so that you don't overlook it later. Its tooltip lists all three settings.

(marks-in-the-histogram)=
## Marks in the histogram

Dotted lines in the histogram show the levels as values:

- **R white**, **G white** and **B white** are the clip points of the three colors. In the Rec.709 modes there is one line, **white (neutral)**, since the camera's clip points don't correspond to single channels there.
- The white levels that aren't in use, such as **Canon normal**.
- **1 DN** is one step above black. From 1 DN to 2 DN is a whole stop, so the curve is coarse in this region.
- **noise floor σ** is the [noise without light](noise.md).

With **Data max** as the white level, the lines are named **max** instead of white, because they are the highest numbers found and not a limit of the sensor.
