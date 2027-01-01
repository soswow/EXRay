# Glossary

Alpha
: How much of a pixel is covered, from 0 to 1. See [Is the alpha right?](../guides/alpha.md)

Black level
: The number that a photosite reads without light. See [Black and white levels](../raw/levels.md).

Camera RGB
: The values of a sensor behind its red, green and blue filters, before conversion to standard primaries.

Chromaticities
: The coordinates of the primaries and the white of an RGB color space. An EXR can state them in its header.

Chromaticity
: The kind of a color without its brightness, given by two coordinates such as x and y or u′ and v′.

Clipping
: Cutting off values at a limit. A sensor clips light that is too strong, and a window clips values for display. EXRay can [estimate](../raw/highlights.md) what the sensor cut off.

Deep image
: An EXR with several samples at different depths in one pixel.

Demosaicing
: [Estimating](https://en.wikipedia.org/wiki/Demosaicing) the two missing colors of each photosite from its neighbors.

DN
: Data number, the integer that a camera stored for a photosite.

Dynamic range
: The ratio between the largest and the smallest usable signal, usually in stops. EXRay's *Engineering DR* takes the noise without light as the smallest.

Encoding
: The curve between linear light and the numbers sent to a display, such as the one of sRGB. Often called gamma.

Gamut
: The set of colors that can be made with given primaries.

Half
: A 16-bit floating-point number, the usual format in EXR files.

HDRI
: An image with a high dynamic range, often a panorama that lights a 3D scene.

Headroom
: How much brighter than SDR white a screen can go at the moment. See [HDR](../app/display.md#hdr).

Inf
: Infinity, a special floating-point value.

Layer, AOV, render pass
: A group of channels in an EXR, such as the diffuse light or the depth.

Linear, scene-linear
: Proportional to light. Twice the light gives twice the value.

Luminance, Y
: The brightness of a color, calculated as a weighted sum of red, green and blue.

Luther condition
: What a camera would have to meet to measure colors as the eye sees them. See [Why luminance is an estimate](../raw/color.md#why-luminance-is-an-estimate).

Masked border
: Covered photosites at the edge of a sensor, also called optical black.

Mosaic
: The raw image, in which every photosite has one color.

NaN
: Not a number, a special floating-point value for calculations without a result.

Noise floor
: The noise that remains without light. EXRay marks its standard deviation, σ.

Part
: An image inside a multi-part EXR, with its own header.

Photosite
: One light-sensitive element of a sensor. Called a pixel by many, although a finished pixel has three colors.

Premultiplied
: Color that has been multiplied by alpha, the convention of OpenEXR.

Primaries
: The red, green and blue that an RGB color space is built from.

Quantization
: Rounding to the steps that a number format can hold.

Rec.709
: The standard for HDTV. Its primaries are also those of sRGB.

Shot noise
: The random variation in the arrival of light. It grows with the square root of the amount of light.

Spectral sensitivities
: How strongly the red, green and blue of a sensor respond to each wavelength of light. EXRay has [camera matrices](../raw/color.md#sensor-sensitivities) calculated from them.

Spectral locus
: The colors of light with a single wavelength. It is the curved edge of a [chromaticity diagram](../app/gamut.md).

Stop
: A factor of two in light.

UniWB
: A custom white balance with gains near 1 for all colors, which makes the camera's histogram agree better with the RAW values. Its pictures are [green](../raw/color.md#unusual-wb).

View transform
: The processing that turns scene values into a pleasing picture for a display, as in ACES or AgX. EXRay has none.

White balance
: Factors for red and blue that make gray objects come out gray in the light of the scene.

White level
: The number at which a photosite clips.

Window
: The range of values that EXRay spreads over the screen.
