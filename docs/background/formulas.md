# Formulas

This page has the exact arithmetic between a file and the screen. The source code is the final reference: [display.ts](code:src/display.ts), [renderer.ts](code:src/renderer.ts), [gamut.ts](code:src/gamut.ts), [raw-process.ts](code:src/raw-process.ts), [highlights.ts](code:src/highlights.ts) and [color-fit.mjs](code:scripts/color-fit.mjs).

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

Files that store XYZ directly skip the first two steps. RAW files in the Rec.709 modes get only the fourth. The info panel prints the combined matrix.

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

*t* is limited to 0 … 1 for each channel, and then encoded with the [**Curve**](../app/display.md#curve) chosen in the **Screen** menu. With [HDR](../app/display.md#hdr) only the lower limit remains. The sRGB encoding is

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

*range* is the white level minus the black level of green. If G and G2 differ, it is the smaller of the two. WB is 1 in the mode Camera RGB. In the Rec.709 modes, the demosaiced values are multiplied by a 3×3 matrix. This is `rgb_cam` from LibRaw or one of the [matrices below](#fitted-camera-matrices). Each row of these matrices adds up to 1, so a gray that is balanced stays gray.

$$
\text{Engineering DR} = \log_2 \frac{\text{white} - \text{black}}{\sigma}
$$

(rebuilt-highlights)=
## Rebuilt highlights

This is the calculation behind [Rebuilt](../raw/highlights.md) in the **Highlights** menu. It happens after white balance and demosaicing, and before the matrix. Unless noted, the constants were chosen with 19 photos, by [lowering the limit](../raw/highlights.md#highlight-error) artificially.

**Limit.** For each color, EXRay counts how many photosites have each DN. Up to 7 photosites at the very top are ignored, since they may be hot. There is a pile if the last 1% of the range, from black to white, has at least 64 photosites and more than 4 times as many as an average 1% of the range just below. The data also has to reach 85% of the range. Everything in this last 1% is then clipped. Without a pile, the limit is 0.5% of the range below the white level, unless the data goes on more than 3% above white.

**Clipped pixels.** A channel of a pixel is clipped if any of the photosites it was interpolated from is.

**Surroundings.** In squares of 8 × 8 pixels, EXRay averages ln(*R*/*G*) and ln(*B*/*G*) of every fourth pixel that isn't clipped. The weight is the sixth power of the mean of the three channels, so the brightest pixels decide. Pixels with a mean under 0.1 are left out. Squares with too few bright pixels take over the color of larger squares around them, and the last resort is a neutral color. This is only the fallback for the next step. Neutral means gray in the as-shot balance, or in daylight if that balance is [unusual](../raw/color.md#unusual-wb).

**Spreading along smooth areas.** The two logarithms then spread from square to square with the recursive filter of [Gastal and Oliveira (2011)](https://doi.org/10.1145/2010324.1964964), which stops at edges. The distance between two neighboring squares is

$$
\frac{1}{r} + \left(\frac{\Delta}{0.15}\right)^2
$$

where Δ is the largest difference of ln *R*, ln *G* and ln *B* between their means, as recorded, and *r* is the reach in squares. Squaring the difference is our change, so that the slow gradients of a sky hardly count. Here the weight is the square of the mean of the three channels. A pixel where only blue is clipped still gives its *R*/*G*, and one where only red is clipped its *B*/*G*, both with a weight of 1.

This is done with a reach of 128, 32 and 8 squares, which is 1024, 256 and 64 pixels. Each result fills in where the next, shorter one finds nothing, with a weight of 0.001. Fully clipped pixels use the longest reach, because their closest neighbors are often colored fringes. Pixels with one clipped channel use the color close by. With two, the color is a mix: the share of the longest reach is *u*/*L*ᵤ, where *u* is the channel that isn't clipped and *L*ᵤ is its limit.

The 0.15, the reaches and the weights were chosen with [19 photos that have darker frames](../raw/highlights.md#highlight-error).

**Colored lamps.** The rim of a lamp in the dark is so steep that it counts as an edge. Its color is therefore found separately, with a reach of 16 squares and with 1 in place of 0.15. Only pixels without a clipped channel count. Their weight is the eighth power of the channel that is closest to its limit, as a share of that limit, because other light mixes in further out.

Where a single channel *c* is clipped, the ratio of the other two, *i* and *j*, is still known. Each such pixel tells how likely it is part of a lamp:

$$
g \cdot e^{-\delta^2},\qquad g = \min\left(1, \max\left(0, \frac{t - t_0}{t_1 - t_0}\right)\right),\qquad t = \ln\frac{c}{\sqrt{i \cdot j}}
$$

where *t* is taken at the rim, and δ is the difference between ln(*i*/*j*) in the pixel and at the rim. The limits *t*₀ and *t*₁ are 0.25 and 0.75 for green, and 1 and 2 for red and blue, because daylight and light bulbs also vary between blue and orange. The average of this spreads in the same way into the clipped pixels beside it, and gives *k*, from 0 to 1. It is the share of the rim's color in the color of the surroundings. These constants were chosen with [four photos of Christmas lights](../raw/highlights.md#highlight-error), and then checked with the 19 photos.

Light varies between blue and orange, but seldom between green and magenta. A green or magenta tint is more likely the color of another object, so only half of it is used, except in a colored lamp:

$$
q_R = \frac{R}{G}\, e^{-(1-k)s/4},\quad q_G = 1,\quad q_B = \frac{B}{G}\, e^{-(1-k)s/4},\qquad s = \ln\frac{R}{G} + \ln\frac{B}{G}
$$

The brightest things are often less colorful than what is around them. *q* for red and blue is therefore raised to the power of

$$
1 - \frac{1}{2}\,(1-k)\,f
$$

With one clipped channel, *f* is 0 and *q* stays as it is. With three, *f* is 1. Outside of colored lamps the power is then ½, which halves the color on a logarithmic scale. With two clipped channels, *f* goes from one to the other:

$$
f = \frac{a}{a + b},\qquad b = \ln\frac{L_u}{u}
$$

Here *a* tells how far the second channel is above its limit, as the natural logarithm of its estimate over the limit. The estimate is made with the color close by, before this power. Of the two clipped channels, the one with the smaller *a* counts. *f* is therefore 0 where the second channel starts to clip and 1 where the third one does, so there is no step at either place. The ½ was chosen with [19 photos that have darker frames](../raw/highlights.md#highlight-error).

**Estimate.** With the channels *u* that aren't clipped, a clipped channel *c* becomes

$$
c = q_c \cdot \operatorname{mean}_u \frac{u}{q_u}
$$

In a lamp, this mean gives each channel the weight $q_u^{2k}$. The brighter one then counts more, as other light changes the darker one more.

The color of a lamp gets stronger toward the middle. Its strongest channel *c* is therefore also multiplied by

$$
\exp\left(k \cdot \min\left(0.3, \max\left(-0.3,\; \frac{m}{1 - m}\,(\ln j - \ln j_0)\right)\right)\right)
$$

Here *j* is the second strongest channel, as the mean above gives it, and *j*₀ is its value at the rim. *m* is the slope of a line through the unclipped pixels around the lamp, with ln *c* across and ln(*c*/*j*) up. It is at most ½. The line is fitted over *c* because *j* is darker and has more noise, and *m* / (1 − *m*) turns the slope into one over ln *j*. Pixels above 10% of the limit count, with the square of their share of the limit as the weight. 0.02 is added to the variance of ln *c*, which keeps the line flat where all pixels are about equally bright. The 0.3 is 0.43 stops, and was chosen with the same four photos.

A clipped green is also at least

$$
\sqrt{\frac{R}{q_R} \cdot \frac{B}{q_B}}
$$

with the *R* and *B* that result from the step before. This matters when only red or only blue isn't clipped and the surroundings have another color. No clipped channel is less than the recorded value, or more than 8 times the limit. If all three are clipped, each recorded channel is divided by its *q*, and the largest of the three takes the place of the mean. If two are clipped and that largest value is above *u* / *q*ᵤ, the share *f* of the difference is added, so the brightness has no step either. The results are stored with 9 bits for each channel and a shared exponent, which rounds them to about 1/500 of the largest channel.

**White** cuts all channels at the lowest of the three limits after white balance.

(fitted-camera-matrices)=
## Fitted camera matrices

The mode [Rec.709 from sensor sensitivities](../raw/color.md#sensor-sensitivities) takes its matrix from a table with one entry for each camera and light. The table is part of EXRay, and nothing is fitted in the browser. [color-fit.mjs](code:scripts/color-fit.mjs) has the calculation.

**Data.** The sensitivities, the spectra of 190 surface colors, the ISO 7589 light and the CIE 1931 observer come from [rawtoaces-data](https://github.com/AcademySoftwareFoundation/rawtoaces-data), at commit `e9b8503`. Everything is calculated from 380 to 780 nm in steps of 5 nm.

**Lights.** D50 to D75 follow the CIE's [method for daylight](https://en.wikipedia.org/wiki/Standard_illuminant#Computation), with the components S₀, S₁ and S₂ from [rawtoaces](https://github.com/AcademySoftwareFoundation/rawtoaces). The nominal temperature is multiplied by 1.4388 / 1.438, so D65 is at 6504 K, and the factors M₁ and M₂ are rounded to three decimals. Illuminant A follows its definition, a black body at 2848 K with c₂ = 1.435 × 10⁻² m·K. That is 2856 K with today's c₂.

**Camera.** The response of channel c to a surface with the reflectance *R*, in light with the spectrum *S*, is divided by its response to a perfect white. This is the white balance:

$$
\text{rgb}_c = \frac{\sum_\lambda s_c(\lambda)\, S(\lambda)\, R(\lambda)}{\sum_\lambda s_c(\lambda)\, S(\lambda)}
$$

The ratios between the sums below the line for green, red and blue are the white balance that the sensitivities predict. A light you pick applies these factors, unless **Keep as-shot white balance** is on. The Light menu's **Auto** applies those in the file and compares the two. It takes the light with the smallest distance, which is the root of the summed squares of the differences in red and blue, in stops.

**Reference.** The XYZ of the same surface in the same light, adapted from the white of the light to D65 with the [Bradford](http://www.brucelindbloom.com/index.html?Eqn_ChromAdapt.html) method.

**Fit.** Both are converted to L\*a\*b\* with a D65 white, the camera's values through the matrix and the primaries of Rec.709. The matrix is the one with the smallest sum of squared differences in L\*, a\* and b\* over all 190 colors. Its rows have to add up to 1, which leaves six free numbers. They are found with the [Levenberg–Marquardt](https://en.wikipedia.org/wiki/Levenberg%E2%80%93Marquardt_algorithm) method.

**Expected error.** The colors are split into ten groups. Each group is tested with a matrix that was fitted to the other nine. The error is the [CIEDE2000](https://hajim.rochester.edu/ece/sites/gsharma/ciede2000/) difference with all weights at 1. EXRay shows its mean and its 95th percentile over the 190 colors. These are predictions from the published data for exactly this light. No chart was photographed for them.

To make the table again, or to test another matrix on the same colors, run:

```bash
node scripts/fit-cameras.mjs
node scripts/fit-cameras.mjs --compare "Canon EOS R6" 1.7472 -0.8486 0.1014 -0.1794 1.6553 -0.4759 0.0018 -0.6074 1.6056
```

The nine numbers are a matrix from white-balanced camera RGB to linear Rec.709, row by row. Those above are LibRaw's `rgb_cam` for the R6, as the info panel shows it.

## Precision

EXRay calculates with 32-bit floats. These hold every half and float value exactly, and all RAW integers. Integer channels (UINT) are exact up to 2²⁴ = 16,777,216.

Pixels are read one by one and never averaged for the image, except at the borders between photosites in the mosaic at small sizes.

The histogram for EXR files has 1,024 bins per stop, one for each half-float value. They are equally wide in value, so a bin is 1/710 of a stop wide at the bottom of the stop and 1/1419 at the top. Percentiles are given as one of these values, and never as a position between two. The curves R, G and B for RAW files count integers and have no bins.
