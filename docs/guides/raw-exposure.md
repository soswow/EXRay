# Is this photo clipped?

The histogram on a camera is usually calculated from a JPEG, after white balance and a tone curve. It may show clipping where the sensor had room left, or the other way around. A RAW file has the sensor's own numbers, and EXRay counts those.

```{admonition} Try it
:class: tip
Open [RAW_CANON_EOS_7D.CR2](try-raw:RAW_CANON_EOS_7D.CR2) (22 MB).
```

## Read the photosite table

Open the info panel and scroll to **Photosites (raw DN)**, the last table. It has the largest number in each color and the number of photosites that have it.

For this photo, the largest green is 7864. The table **Levels (DN)** puts white at 13584 and black at 2048. The brightest green photosite therefore used (7864 − 2048) ÷ (13584 − 2048) = 0.50 of the range. The exposure could have been almost one stop longer before anything clipped.

If the highest number equals the white level, or nearly so, and many photosites have it, the photo is clipped. This is the table for a photo of a crescent moon, in which 991 green photosites are at the limit of 16383:

```{image} ../img/raw-photosites.webp
:alt: The photosite table with a maximum of 16383 in every color
:class: panel
```

## Read the histogram

Turn on the curves **R**, **G** and **B** in the row above the histogram and turn off **Y**. In the camera modes, these three curves count single photosites as recorded. The curve **Y** and the Rec.709 modes can contain [estimates](../raw/highlights.md#highlights-histogram). A clipped channel ends in a spike at its white mark.

```{figure} ../img/moon-hist.webp
:alt: The histogram of a RAW photo of the moon with its R, G and B curves and white marks
:width: 100%

The photo of the moon, with the count on a logarithmic scale. Few photosites are bright, but the curves reach the white marks at the right edge. Values below black on the left are noise.
```

The marks for red and blue are to the right of the one for green, because [white balance](https://en.wikipedia.org/wiki/Color_balance) multiplies these channels. The photosites of all three colors have the same white level of 16383 DN in this camera.

Watch out for the pink color that clipped highlights can have. When green is clipped at 1 but red and blue are multiplied up to 1.6 or 1.8, a white area comes out magenta. By default, EXRay [rebuilds such highlights](../raw/highlights.md) in the picture, so you may not notice them. Choose **As recorded** in the **Highlights** menu to see the pink, with red marks on it. If the menu is missing, no photosite is at the limit.

## Find the clipped photosites

Set the window's right edge to the white level by typing it in the second **Window** field. The camera modes accept DN there, so for the moon it is 16383. Then zoom in until the mosaic appears.

```{figure} ../img/moon-clipped.webp
:alt: The crescent of the moon as a mosaic of red, green and blue photosites, with clipped ones marked
:width: 100%

The lit edge of the moon, one square per photosite. The window ends at 16383 DN, the white level of green.
```

The probe shows the photosite under the cursor and its eight neighbors as raw numbers. Here the red and green ones read 16382 or 16383 and are full, while blue is still at 15658 and 12555. This part of the moon has lost its color, although its blue channel survived.

## Judge the shadows

Clipping is one side of the exposure. The other is noise in the dark parts, which decides how much you can brighten the picture later.

```{figure} ../img/moon-exposures.webp
:alt: The same photo at normal brightness and brightened, which reveals the dark side of the moon
:width: 100%

The same photo with white at 16383 and at 2700 DN. Brightening it reveals the dark side of the moon, lit by [light reflected from the Earth](https://en.wikipedia.org/wiki/Planetshine).
```

The histogram has a mark named **noise floor σ** for files that allow measuring it. Detail near or below that mark is buried in the noise of the sensor. [Noise and dynamic range](../raw/noise.md) explains the number.

## Which white level is the right one?

Cameras don't always clip at the largest number that fits in the file. EXRay lists every candidate it can find and [says where each comes from](../raw/levels.md). If the photo has a clipped area, the data shows which candidate is right: a spike at the end of the curve marks the true limit.
