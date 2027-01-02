# Troubleshooting

## A file doesn't open

**"Couldn't open … Failed to fetch"** or a similar message for a web address
: The server doesn't allow other websites to read the file, or the address is wrong. Download the file and [open it from your computer](../app/opening.md).

**"… isn't where it was"**
: The file or folder was moved, renamed or deleted since you added it to the [list](../app/opening.md#list-of-files). Drop it again from its new place.

**"The browser doesn't let EXRay read …"**
: After a refresh, the browser [asks for permission](../app/opening.md#after-a-refresh) before EXRay can read your files again. Click the file once more and allow it. If no question appears, the site is blocked from reading files in the browser's settings. Dropping the file again also works.

**"… compression isn't supported by the decoder yet"**
: See the list of [supported formats](../background/formats.md). Saving the image again with ZIP or PIZ compression solves this without any loss.

**"… but this GPU's texture limit is …"**
: The image is larger than your graphics processor can show in one piece. Scale it down or cut it into parts.

**"No readable pixel data"**
: The header of the file is intact, but none of its image blocks can be decoded. The file is probably incomplete.

**A message about WebGL2**
: The browser can't use the graphics processor. Check that hardware acceleration is turned on in its settings.

**A RAW file fails, or shows wrong colors**
: The camera may be newer than the bundled LibRaw. Converting the file to [DNG](https://en.wikipedia.org/wiki/Digital_Negative) usually helps, though the converter may change some of the metadata.

## The picture looks wrong

**It is gray and flat**
: This is how the Log₂ mode looks. Press `2` for **Linear**, or choose **Y, keep hue** in the menu beside the display mode.

**It is all white or all black**
: Press `A` for the automatic window. A few extreme pixels can make **Full** useless.

**It has areas in bright blue, red, teal, orange or magenta**
: These are [marks](../app/marks.md) for values that the window can't show or that are special. Press `C` to turn them off.

**It is dark except for a few spots, or partly dimmed**
: **Isolate** is on, or the cursor is over the histogram. Press `I`.

**The HDR button is disabled, or HDR makes no difference**
: The tooltip of the button says what is missing. If it is on, check that the mode is **Linear** and that the image has values above the window. Turning down the screen's brightness often gives [more room](../app/display.md#what-it-cant-tell-you) above white.

**The colors are too dull or too strong**
: The file may have been written with other primaries than its header says. See [Files with other primaries](../guides/gamut.md#files-with-other-primaries).

**A RAW photo is dull**
: Camera colors aren't converted by default. Choose [Linear Rec.709 primaries](../raw/color.md#linear-rec-709-primaries) in the **Values** menu, or [Rec.709 from sensor sensitivities](../raw/color.md#sensor-sensitivities) if it is there.

**A whole RAW photo is green or magenta**
: If the **WB** button is amber, the white balance saved in the file is [unusual](../raw/color.md#unusual-wb). Choose another one in the **WB** menu, such as **Daylight**. In **Camera RGB**, green is normal, because that mode has no white balance.

**Rec.709 from sensor sensitivities is missing from the Values menu**
: EXRay's data has no sensitivities for the camera, or the file has no mosaic. See [Which files have it](../raw/color.md#which-files-have-it).

**The colors of a RAW photo are slightly off in Rec.709 (fitted)**
: The [**Light**](../raw/color.md#light) menu may have guessed wrong. Choose the light that the photo was taken in.

**The whole picture has a color cast in Rec.709 (fitted)**
: A light you pick in the [**Light**](../raw/color.md#light) menu sets the white balance too. Choose another light or **Auto**, or turn on **Keep as-shot white balance**.

**A RAW photo is dark green when zoomed in**
: This is the [mosaic](../raw/mosaic.md). Press `M` until the label in the corner of the image says `demosaiced`.

**A Sigma X3F photo has a green or yellow cast**
: The white balance isn't known, and Rec.709 [makes the error larger](../raw/color.md#foveon). Choose **Camera RGB × WB** in the **Values** menu.

**A RAW photo looks too wide or too narrow**
: The camera's photosites [aren't square](../background/formats.md#camera-raw). The info panel says so under **Pixel aspect**.

**White clouds are pink in a RAW photo**
: Green is [clipped](../raw/highlights.md#why-white-turns-pink), while red and blue continue to rise after white balance. Choose **Rebuilt** or **White** in the **Highlights** menu.

**Clipped highlights aren't marked in red**
: They are drawn rebuilt or white. Choose **As recorded** in the [**Highlights**](../raw/highlights.md) menu.

**It looks different from the same image in another program**
: The other program probably applies a view transform or a tone curve, or takes the file to have other primaries. EXRay does neither.

## The numbers look wrong

**The probe differs from another program's**
: Check whether the other program converts the color, divides by alpha or shows encoded values. EXRay's R, G, B and A are the numbers stored in the file.

**Values from two files don't agree**
: Linear values have no absolute unit. Compare ratios, for example to a white patch.

**The RAW numbers differ from another tool's**
: Compare the [levels](../raw/levels.md) in both. Some tools subtract black first, scale to 16 bits or count from a different corner of the sensor.

## Reset the app

EXRay stores its settings and your color samples in the browser. To delete them, clear the site data of `soswow.github.io` in the browser's settings. This also deletes the samples.

## Report a problem

Open an [issue on GitHub](https://github.com/soswow/EXRay/issues) and say which browser you use and what the file is. A small file that shows the problem is the most helpful thing you can attach. Issues are public, so don't attach pictures that you wouldn't publish.
