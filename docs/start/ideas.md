# Ideas and terms

EXRay shows numbers, so it helps to know what they stand for. If you work with scene-linear images every day, you can skip this page. The [glossary](../help/glossary.md) has short definitions.

## Values in proportion to light

The numbers in a JPEG or PNG are meant for a screen. They pass through an encoding, such as the one of [sRGB](https://en.wikipedia.org/wiki/SRGB), which spends more of the available numbers on dark tones. A pixel with the number 200 isn't twice as bright as one with 100.

An OpenEXR file normally stores **linear** values instead: twice the light gives twice the number. This is what makes them useful for combining images, lighting 3D scenes and measuring. The values also have no upper limit at 1. A white wall may be 0.8, a lamp 50 and the sun many thousands.

Linear values are relative unless somebody calibrated them. The number 1 doesn't stand for a particular amount of light, although by a common convention a gray card is [0.18](https://en.wikipedia.org/wiki/Middle_gray).

Before a screen can show such a value, it has to be scaled and encoded. [Hitchhiker's Guide to Digital Colour](https://hg2dc.com/) is a friendly introduction to this subject, and [Cinematic Color](https://cinematiccolor.org/) describes how film production handles it.

## Stops

A **stop** is a factor of two. Going up by three stops means eight times the light, and going down by one stop means half of it. The range between two values in stops is the base-2 logarithm of their ratio, log₂(high ÷ low).

Stops are a natural unit here because vision and photography both work with ratios. A shutter speed changed from 1/100 s to 1/50 s adds one stop, whether the scene is dark or bright.

## Histogram and window

A histogram counts the pixels at each value. EXRay's covers everything a 32-bit number can hold, and you can zoom in until you see individual values.

The **window** is the range of values that EXRay spreads over the brightness of your screen. Radiologists use the same idea to look at bone or at soft tissue in one scan. Everything below the window is too dark to see, and everything above it is [clipped](https://en.wikipedia.org/wiki/Clipping_(photography)) to the brightest level. The window affects only the view.

## Luminance

**Y** stands for [relative luminance](https://en.wikipedia.org/wiki/Relative_luminance), the brightness of a color as a weighted sum of red, green and blue. The weights follow from the primaries of the file. For [Rec.709](https://en.wikipedia.org/wiki/Rec._709) they are 0.2126, 0.7152 and 0.0722, so green counts most. EXRay prints the weights it used in the [info panel](../app/info.md).

Y isn't stored in most files. EXRay computes it, while R, G and B come from the file.

## Primaries and gamut

The same three numbers mean different colors depending on what "red", "green" and "blue" are. Those reference colors are the file's **primaries**, and an EXR can name them in its `chromaticities` attribute. Files without it are taken as Rec.709, whose primaries are also those of sRGB.

The colors that can be made from a set of primaries with positive amounts form its [gamut](https://en.wikipedia.org/wiki/Gamut). A color outside the gamut needs a negative amount of at least one primary. Negative values are therefore a normal way to write a very saturated color, and don't have to be errors. The [gamut diagram](../app/gamut.md) in the color picker shows where such a color lies.

EXRay converts files to the primaries of the screen, sRGB or Display P3, for display and leaves the numbers it reports as they are in the file. See [Colors outside the screen's gamut](../guides/gamut.md).

## Half floats and special values

Most EXR files store 16-bit [half-precision](https://en.wikipedia.org/wiki/Half-precision_floating-point_format) numbers. They reach up to 65,504 and have 1,024 steps in every stop, which means their precision is a fixed share of the value rather than a fixed amount. EXRay's histogram uses the same steps.

Floating-point numbers have two special values. **Inf**, infinity, usually results from a number too large to store or a division by zero. [NaN](https://en.wikipedia.org/wiki/NaN), "not a number", results from calculations without an answer, such as 0 ÷ 0. Both spread through later calculations, so a single NaN pixel can turn into a black square after a blur.

## Photosites and raw numbers

A camera sensor is a grid of **photosites**. Each one collects light behind a red, green or blue filter and is read out as one integer, called a data number or **DN**. A RAW file holds these integers, so no place in it has all three colors yet. Estimating the two missing colors from the neighbors is called [demosaicing](https://en.wikipedia.org/wiki/Demosaicing).

Two levels give the integers a meaning:

- The **black level** is the number a photosite reads without any light. Cameras add an offset, for example 2048, so that noise can go below it without being cut off.
- The **white level** is the number at which a photosite is full or the converter reaches its limit. More light doesn't raise it any further.

Subtracting black and dividing by the distance to white gives a linear value where 0 is no light and 1 is the clipping point. [From sensor to value](../raw/index.md) shows this step by step.
