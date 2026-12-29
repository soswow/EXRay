# Formulas

This page has the exact arithmetic between a file and the screen. The source code is the final reference: [display.ts](code:src/display.ts), [renderer.ts](code:src/renderer.ts), [gamut.ts](code:src/gamut.ts) and [raw-process.ts](code:src/raw-process.ts).

In the formulas, *v* is a value, and *lo* and *hi* are the ends of the [window](../app/window.md).

## Luminance

$$
Y = w_R R + w_G G + w_B B
$$

The weights are the second row of the matrix from the file's RGB to CIE XYZ, which follows from its [primaries and white](http://www.brucelindbloom.com/index.html?Eqn_RGB_XYZ_Matrix.html). For Rec.709 they are 0.2126, 0.7152 and 0.0722.

## Conversion to the screen's primaries

The RGB view of an EXR with other primaries than the [screen gamut](../app/display.md#screen-gamut) is multiplied by one matrix, made of up to four steps:

1. From the file's RGB to XYZ, using its `chromaticities`.
2. From the file's white to D65 with the [Bradford](http://www.brucelindbloom.com/index.html?Eqn_ChromAdapt.html) method, unless the white is D65 already.
3. From XYZ to linear Rec.709.
4. If the picture is drawn in P3, from linear Rec.709 to linear P3. Both have a D65 white, so nothing is adapted. Values below 0 aren't clipped before this step.

Files that store XYZ directly skip the first two steps. RAW files in the Rec.709 mode get only the fourth. The info panel prints the combined matrix.

## Chromaticity

The [gamut diagram](../app/gamut.md) converts linear Rec.709 to CIE XYZ, and from there to

$$
x = \frac{X}{X + Y + Z},\quad
y = \frac{Y}{X + Y + Z}
$$

or

$$
u' = \frac{4X}{X + 15Y + 3Z},\quad
v' = \frac{9Y}{X + 15Y + 3Z}.
$$

Δu′v′ is the length of the straight line between two places on the u′v′ diagram. A color is inside a gamut when none of its channels is below 0 in the primaries of that gamut. For P3 and Rec.2020, up to 0.001% of the largest channel is allowed for rounding.

## Log₂ mode

$$
t = \frac{\log_2 v - \log_2 \mathit{lo}}{\log_2 \mathit{hi} - \log_2 \mathit{lo}}
$$

*t* is limited to 0 … 1. If *lo* is 0 or negative, the smallest positive value of the image takes its place.

- **Each channel**: *t* is calculated for red, green and blue and written to the screen as it is, without the sRGB encoding.
- **Y, keep hue**: *t* is calculated from Y and taken as the encoded brightness. It is decoded with the inverse of the sRGB curve to linear light. The converted RGB is scaled to have this luminance, with the Y weights of the screen gamut (P3: 0.2290, 0.6917 and 0.0793), and is then encoded as sRGB.

## Linear mode

$$
t = \frac{v}{\mathit{hi}}
\qquad\text{or, with the black point,}\qquad
t = \frac{v - \mathit{lo}}{\mathit{hi} - \mathit{lo}}
$$

*t* is limited to 0 … 1 for each channel, and then encoded with the choice in the [**Curve**](../app/display.md#curve) menu. With [HDR](../app/display.md#hdr) only the lower limit remains. The sRGB encoding is

$$
\text{sRGB}(t) =
\begin{cases}
12.92\,t & t \le 0.0031308\\
1.055\,t^{1/2.4} - 0.055 & \text{otherwise.}
\end{cases}
$$

HDR uses the same formula above 1. The browser decodes the result with the inverse of this curve, also continued above 1, as [CSS Color 4](https://drafts.csswg.org/css-color-4/#color-conversion-code) defines it for sRGB and Display P3. The light is therefore *t* times SDR white. For the other encodings it is

$$
\text{light} = \left(\frac{e(t) + 0.055}{1.055}\right)^{2.4}\quad\text{where } e(t) > 0.04045
$$

with *e*(*t*) = *t*^(1/2.4), *t*^(1/2.2) or *t*. Encoded numbers are limited to 65504, the largest half-float value.

## False color

*t* is calculated as in the Log₂ mode, from Y or from the channel shown, and selects one of 256 colors. With **stop bands**, log₂ *v* is first set to the middle of its stop.

## RAW values

$$
\text{value} = \frac{\text{DN} - \text{black}_c}{\text{range}} \times \text{WB}_c
$$

*range* is the white level minus the black level of green. If G and G2 differ, it is the smaller of the two. WB is 1 in the mode Camera RGB. In the Rec.709 mode, the demosaiced values are multiplied by `rgb_cam`. Each row of this matrix adds up to 1, so a gray that is balanced stays gray.

$$
\text{Engineering DR} = \log_2 \frac{\text{white} - \text{black}}{\sigma}
$$

## Precision

EXRay calculates with 32-bit floats. These hold every half and float value exactly, and all RAW integers. Integer channels (UINT) are exact up to 2²⁴ = 16,777,216.

Pixels are read one by one and never averaged for the image, except at the borders between photosites in the mosaic at small sizes.

The histogram for EXR files has 1,024 bins per stop, one for each half-float value. They are equally wide in value, so a bin is 1/710 of a stop wide at the bottom of the stop and 1/1419 at the top. Percentiles are given as one of these values, and never as a position between two. The curves R, G and B for RAW files count integers and have no bins.
