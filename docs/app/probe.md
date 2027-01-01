# The pixel probe

Hold the cursor over the image to read the pixel under it. When the [color picker](picker.md) is open, the same reading appears in the sidebar.

## EXR files

```{image} ../img/probe-exr.webp
:alt: The probe for a red patch, with the columns file and Rec.709
:class: panel
```

**x** and **y**
: The position in the file's own coordinates. They start at the corner of its [data window](https://openexr.com/en/latest/TechnicalIntroduction.html), which doesn't have to be 0, 0.

**R**, **G**, **B**, **A**
: The stored values, with as many digits as it takes to tell each number from its neighbors in the file's number format. `0.0954` is therefore an exact reading, although a longer number would be stored internally.

**Y**
: The luminance, calculated by EXRay and rounded to five digits.

**Rec.709** or **P3-D65**
: The second column shows the color after conversion to the primaries of the [screen gamut](display.md#screen-gamut). It appears when the file has other primaries. RAW files in the Rec.709 modes have a line for this when the picture is drawn in P3.

**gamut**
: Whether the color can be shown with those primaries. If it can't, the line names the channels that are below 0.

**screen**
: The 8-bit color that is drawn, with a short description of how it was calculated. `÷ 0.9726, sRGB` means that the value was divided by the high end of the window and encoded as sRGB. Clipping marks aren't included. `8-bit P3` means that the numbers are for Display P3.

The last two appear in the color view of the modes Log₂ and Linear.

(brighter-than-white)=
### Brighter than white

With [HDR](display.md#hdr) in the Linear mode, a color can be brighter than SDR white, the white of an ordinary page. An 8-bit number can't describe that. The line **screen** then has the light of each channel as a multiple of SDR white, such as `32.9× 29.4× 11.6×`. The line **HDR** below it says how many stops the brightest channel is above SDR white.

This is what EXRay asks the browser for. The screen may [show less](display.md#what-it-cant-tell-you). The small swatch is an ordinary part of the page and can't be brighter than SDR white, and the line says so.

## RAW files

```{image} ../img/probe-demosaiced.webp
:alt: The probe for a RAW file, with nine raw numbers, a formula and three demosaiced values
:class: panel
```

**photosites (raw DN)**
: The integers of the photosite under the cursor and of its eight neighbors, as they are in the file. `G2` is the second kind of green photosite, the one that shares its rows on the sensor with blue.

**The formula**
: How the photosite in the middle becomes a value. Here 2351 is reduced by the black level of its color, divided by the range of green, and multiplied by the white balance for red.

**demosaiced**
: The three values of the finished pixel. Each one says whether it is the **photosite** itself or **interpolated** from its neighbors. After conversion to Rec.709, they are all **mixed**. Interpolated values are never given as DN, because no photosite recorded them.

**clipped**
: A photosite at the limit of the sensor is part of this value, so the true one is higher. In the Rec.709 modes, the line names the camera's channels that are clipped.

**Y … est. luminance**
: An estimate. [Turning sensor values into RGB](../raw/color.md) explains why it can't be more than that.

**rebuilt** or **cut to**
: What is drawn instead of the values above, if the pixel has [clipped highlights](../raw/highlights.md). The sign ≈ marks an estimate. A dash means that the recorded values are drawn. The line appears only in photos that have such pixels, and the lines below it follow the color that is drawn.

When the mosaic is shown, the probe leaves out the demosaiced values, because they aren't on the screen.
