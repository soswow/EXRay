# From sensor to value

A [RAW file](https://en.wikipedia.org/wiki/Raw_image_format) holds the numbers that the camera's converter read from the sensor, one integer for each photosite. This page follows them to the values that EXRay shows.

```{figure} ../img/raw-open.webp
:alt: A jumping spider on a leaf, opened from a RAW file
:width: 100%

A RAW photo in the Linear mode with colors converted to Rec.709.
```

```{admonition} Try it
:class: tip
Open [RAW_CANON_EOS_7D.CR2](try-raw:RAW_CANON_EOS_7D.CR2) (22 MB). The collection also has files from [Nikon](try-raw:RAW_NIKON_D3X.NEF), [Panasonic](try-raw:RAW_PANASONIC_G1.RW2) and [Fujifilm](try-raw:RAW_FUJI_F700.RAF).
```

## The steps

**1. Unpack.** [LibRaw](https://www.libraw.org/) decompresses the file to integers, called data numbers or DN. EXRay doesn't change them, and shows them in the [probe](../app/probe.md#raw-files) and in the [histogram](../app/histogram.md#the-curves).

**2. Subtract black.** Each color of the filter can have its own [black level](levels.md).

**3. Divide by the range of green.** All photosites are divided by the same number, the white level minus the black level of green. The value 1 is therefore where green clips. Using one number for all colors keeps the ratios between them as the sensor recorded them.

**4. Apply white balance.** EXRay uses the gains the camera saved to make gray come out as gray in the light of the scene. If they are missing, it [falls back to daylight gains or unity](color.md#camera-rgb-as-shot-wb). Green has the factor 1. You can [turn this step off](color.md), [choose another balance](color.md#wb), or for some cameras set it for a [kind of light](color.md#light).

**5. Demosaic.** The two missing colors of every pixel are estimated from its neighbors. When you zoom in far enough, EXRay skips this step and shows the [photosites themselves](mosaic.md).

**6. Convert to Rec.709.** This is optional. A matrix for the camera model turns [camera RGB into the screen's primaries](color.md). It comes from LibRaw or, for some cameras, from [published sensitivities of the sensor](color.md#sensor-sensitivities).

In one line, for a photosite of the color c:

$$
\text{value} = \frac{\text{DN} - \text{black}_c}{\text{white}_G - \text{black}_G} \times \text{WB}_c
$$

The info panel prints this formula with the numbers for your file, and the probe does so for the photosite under the cursor.

## The Processing section

```{image} ../img/raw-processing.webp
:alt: The Processing section of the info panel for a Canon EOS R6 file
:class: panel
```

**Readout**
: The formula with the range in use. If the two kinds of green differ, the one with the smaller range is the reference, and the axis names it, for example as **G2 DN**.

**Clip points**
: The value at which each color reaches its white level. Red and blue clip above 1 after white balance.

**Highlights**
: Only if something is clipped: the limits found in the photo, and how the [clipped highlights](highlights.md) are drawn.

**Quantization**
: The number of stops from one DN above black to white. This is a limit of the number format, and noise usually sets a tighter one.

**Masked noise**, **Row / column noise** and **Engineering DR**
: Explained under [Noise and dynamic range](noise.md).

**White balance**
: The factors used, and where they come from. They are those that the camera saved with the photo, unless you choose others in the [WB](color.md#wb) or [Light](color.md#light) menu.

**rgb_cam**
: LibRaw's matrix for the last step, explained under [Turning sensor values into RGB](color.md#linear-rec-709-primaries).

**Fitted matrix**, **Light**, **Sensitivities**, **Fit** and **Expected error**
: These replace **rgb_cam** in the mode [Rec.709 from sensor sensitivities](color.md#sensor-sensitivities).

**Demosaic**
: The method. EXRay takes the mean of the nearest photosites of the same color (bilinear). It is simple and predictable, and shows more color fringes at fine detail than the methods of a [RAW developer](https://rawpedia.pixls.us/demosaicing/).

## DN on the axis

In the camera modes, the histogram axis and the window are labeled in green DN, with multiples of the green white level in a second row. For example, `+100` on the Log₂ axis is 100 DN above black, a value of 0.007.

After white balance, a red photosite at the same place on the axis has a different raw number, because its value was multiplied. The tooltip of the histogram names the actual DN of each curve.

In the Rec.709 modes, every value is a mixture of three colors, so there is no DN to show. The axis then has only the multiples of green white. The same goes for files whose integers were calculated by LibRaw, such as Canon sRAW.

## What EXRay leaves out

There is no lens correction, noise reduction, sharpening or tone curve. [Clipped highlights](highlights.md) are rebuilt in the picture and its histogram, but the recorded numbers stay. Your photo will look different from the camera's JPEG or a picture from a RAW developer.
