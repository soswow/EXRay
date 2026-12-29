# Turning sensor values into RGB

A camera has red, green and blue filters, but its "red" isn't the red of your screen. The **Values** menu, the first one in the toolbar, offers three ways to deal with this. They differ in what the numbers mean, so choose the one that fits your question. How the picture is drawn on your screen is up to [two other menus](../app/display.md#values-gamut-and-curve).

```{image} ../img/raw-mode-menu.webp
:alt: The Values menu with Camera RGB, Camera RGB × as-shot WB, and Linear Rec.709 primaries
:class: panel
```

```{figure} ../img/raw-modes.webp
:alt: The same photo in the three modes: greenish, neutral and saturated
:width: 100%

Camera RGB, Camera RGB × as-shot WB, and Linear Rec.709 primaries.
```

## Camera RGB (no WB)

The values as recorded, after subtracting black and dividing by the range of green. The picture looks green, because most sensors are more sensitive to green under common light.

Use it to study the sensor. All three colors clip near 1 here.

## Camera RGB × as-shot WB

The default. Red and blue are multiplied by the [white balance](https://en.wikipedia.org/wiki/Color_balance) that the camera saved. Gray objects look gray, while other colors remain those of the camera and look rather dull on a screen.

Use it to judge exposure and clipping. Every value still belongs to one photosite, and the histogram counts them exactly.

## Linear Rec.709 primaries

After white balance, a 3×3 matrix converts the camera's colors to those of the screen. The colors look natural in this mode.

The full name in the menu is **Linear Rec.709 primaries (WB + rgb_cam)**. Use it to look at the photo as a picture, or to compare it with linear Rec.709 images. Each value is now a mixture of all three camera channels. Some mixtures are negative, which means that the [color is outside Rec.709](../guides/gamut.md). The [gamut diagram](../app/gamut.md) of the color picker works for RAW files only in this mode.

The matrix is `rgb_cam` from LibRaw. For most cameras it is derived from a matrix by Adobe for daylight (D65), and for DNG files from one in the file. Two things limit its accuracy:

- **It is one matrix for every kind of light.** DNG files can have matrices for two illuminants to interpolate between, but EXRay doesn't do that. The colors are therefore best for photos taken in daylight.
- **The white balance is applied to camera RGB**, and not in a color space made for [chromatic adaptation](https://en.wikipedia.org/wiki/Chromatic_adaptation).

## Why luminance is an estimate

EXRay calculates Y from camera RGB with the same matrix, and labels it as estimated.

To measure luminance exactly, the sensitivities of a camera's three colors would have to be linear combinations of those of the human eye, as described by the CIE color matching functions. This is known as the [Luther condition](https://arxiv.org/abs/2003.12645), and real cameras don't meet it. Two surfaces that look the same to a person can give different raw values, and no matrix can undo that.

The weights in the info panel may surprise you. For the camera in these examples they are 0.2432, 0.9596 and −0.2028 for white-balanced RGB. The weight of blue is negative because the matrix has to subtract the part of the camera's blue that overlaps with the other colors.
