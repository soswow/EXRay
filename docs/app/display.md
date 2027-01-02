# Display modes

A display mode is the rule that turns a value into a color on the screen. All three use the [window](window.md), and none of them changes the numbers that EXRay reports.

```{figure} ../img/modes.webp
:alt: The same photo in the three display modes
:width: 100%

Log₂, Linear and False color with the same window.
```

Choose the mode in the menu to the left of its options, or press `1`, `2` or `3`.

None of the modes is a view transform like the ones of [ACES](https://en.wikipedia.org/wiki/Academy_Color_Encoding_System) or [OpenColorIO](https://opencolorio.org/). There is no tone curve, and values above the window clip separately in each channel, unless [HDR](#hdr) shows them. A bright, saturated color therefore changes its hue when one of its channels reaches the limit before the others.

[Formulas](../background/formulas.md) has the exact arithmetic.

## Log₂

*Key `1`.* The logarithm of the value is spread evenly over the brightness levels of the screen, from the low end of the window to the high end. Every stop gets the same share.

Use it to get an overview of an image with a large range, and to look into shadows and highlights together. It is a plain base-2 logarithm, not one of the log curves used by film cameras.

The menu beside the display mode sets what the logarithm is taken of:

**Each channel**
: Red, green and blue separately. This shows every channel over its whole range, but colors lose saturation and shift in hue, as in log footage without a [lookup table](https://en.wikipedia.org/wiki/3D_lookup_table).

**Y, keep hue**
: Only the luminance. It sets the brightness on the screen, and the ratios between red, green and blue stay as they are. Pictures look more natural this way. Very saturated colors may be too strong for the screen at their brightness, and then clip without a mark.

```{figure} ../img/log-of.webp
:alt: A still life in both variants of the Log₂ mode
:width: 100%

**Each channel** on the left and **Y, keep hue** on the right. The noisy red wall in the background is far below the brightness of the rest, but gets as many levels per stop.
```

RAW files are always shown demosaiced with **Y, keep hue**, since a single photosite has no luminance.

## Linear

*Key `2`.* Values are shown in proportion to light, as in a photograph. The high end of the window becomes white, so moving it has the effect of an exposure setting. With [HDR](#hdr) on, values above it are drawn brighter than white.

Use it to judge how an image looks at a certain exposure, and for anything that is about color.

### Curve

A screen expects encoded values. Under **Curve**, the [**Screen** menu](#screen-menu) offers four ways to do it:

| Choice | Meaning |
| --- | --- |
| **sRGB** | The [sRGB](https://en.wikipedia.org/wiki/SRGB) encoding. The browser decodes the picture with this curve, whether the gamut is sRGB or Display P3, so this is the correct choice. |
| **x^(1/2.4)** | The inverse of a 2.4 power, which is the [BT.1886](https://www.itu.int/rec/R-REC-BT.1886) curve of video displays with a black of zero. Middle tones look lighter than they should here. |
| **x^(1/2.2)** | The inverse of a 2.2 power. It is close to sRGB, except near black. |
| **None** | Linear values sent directly to the screen. Middle tones look much too dark. |

```{figure} ../img/encodings.webp
:alt: The same photo with the encodings sRGB, 2.2, 2.4 and none
:width: 100%

sRGB, x^(1/2.2), x^(1/2.4) and None.
```

The last three aren't alternatives for viewing. They show how an image looks when it was encoded for one kind of display and shown on another, which helps to recognize that mistake.

(black-point)=
### Black point

By default the low end of the window has no influence on the picture in this mode. It only decides which pixels are marked as under. Turn on **Black point** in the [**Screen** menu](#screen-menu) to subtract it from every channel, so that it becomes black.

This increases the contrast of hazy pictures, and it also makes dark colors more saturated, since the same amount is taken from each channel.

```{figure} ../img/black-point.webp
:alt: A landscape with and without the black point
:width: 100%

[Kapaa.exr](try:MultiResolution/Kapaa.exr) with a window of 0.08 … 1.2. The black point is off on the left and on on the right.
```

With the black point on, the low end of the window can also go below zero, down to the lowest value in the image. Negative values then show up as dark tones instead of marks. This helps with normals and motion vectors, and with the noise around black in RAW files.

(screen-menu)=
## The Screen menu

The **Screen** menu in the toolbar has the settings for how the picture is drawn on your screen: the [gamut](#screen-gamut), and in the Linear mode also the [curve](#curve) and the [black point](#black-point). None of them changes a value.

```{figure} ../img/screen-menu.webp
:alt: The open Screen menu with the choices for gamut, curve and black point
:width: 70%

The Screen menu in the Linear mode. It stays open after a choice, so you can compare several.
```

The button names the gamut and then the curve, such as **P3 · sRGB**. It says only **sRGB** when both are sRGB, or when the gamut has no effect. If the black point is on, the button says so too.

(screen-gamut)=
### Gamut

**Gamut** sets which red, green and blue the picture is drawn with. This is the *screen gamut*, the one that the [out-of-gamut marks](marks.md), the [probe](probe.md) and the [color picker](picker.md) test.

**Auto**
: Display P3 if the screen reports that it covers about that gamut, and sRGB otherwise. It follows the window to another screen. The menu says which one is used now. So does the button, such as **P3 (auto)** in the Log₂ mode.

**sRGB**
: The primaries of Rec.709, on every screen. Choose it to compare marks between screens.

**Display P3**
: The primaries of [P3](https://en.wikipedia.org/wiki/DCI-P3) with a D65 white, and the curve of sRGB. On a screen that shows less, the browser reduces the colors to what the screen has.

The choice never changes the values, the histogram or the statistics. Colors that fit sRGB look the same either way. The choice is missing in browsers that can't draw in P3.

It affects the color view of the Log₂ and Linear modes. Single channels, false color and the mosaic of a RAW file are always drawn as sRGB, and so are the camera modes of RAW files, which have no primaries to convert from. The menu says **no effect now** when the file or its mode is the reason, and outside the Linear mode the button is dimmed.

(values-gamut-and-curve)=
### Values, Gamut and Curve

Three settings have similar names in them. **Values** is a menu of its own, and the other two are in the **Screen** menu. Each one answers a different question:

| Setting | Question | Shown for |
| --- | --- | --- |
| [**Values**](../raw/color.md) | What do the numbers mean? The probe, the histogram and the statistics follow it. | RAW files |
| **Gamut** | Which red, green and blue is the picture drawn with? | All files |
| [**Curve**](#curve) | How is light turned into the numbers sent to the screen? | The Linear mode |

The **WB** and **Light** menus, which appear for RAW files, belong to **Values** and not to the picture on the screen. **WB** sets the [white balance](../raw/color.md#wb). **Light** selects the light that a [camera matrix](../raw/color.md#light) and the white balance are for, so it changes the numbers. The [**Highlights**](../raw/highlights.md) menu is different: it changes what is drawn in the places where the sensor clipped, and the histogram with it. The recorded values stay the same.

"sRGB" is a choice for both gamut and curve because it names a whole color space, which has both primaries and a curve. Display P3 has other primaries, but [the same curve](https://www.w3.org/TR/css-color-4/#predefined-display-p3). **P3 · sRGB** on the button is therefore correct.

(hdr)=
## HDR

An HDR screen can show some things brighter than the white of an ordinary page, which is called *SDR white*. Turn on **HDR** in the toolbar to use this in the **Linear** mode, for the color view and for single channels. It is off at first, and the choice is saved.

The high end of the window is SDR white. Values above it no longer clip but get brighter in proportion: twice the high end has twice the light, which is one stop more. There is still no tone curve. With the same window, the picture looks the same as without HDR up to the high end, and the [black point](#black-point) works as before. An [automatic window](window.md#auto-and-full) ends lower with HDR, so that small, bright things can go above white. Move it or type a number if you want to compare the two with the same window.

To try it, open [Desk.exr](try:ScanLines/Desk.exr), press `2` and set the window to 0.01 … 4. The colored glass is up to about 58 times as bright as the high end of this window. Press **HDR** a few times and watch the glass, while the desk stays as it is.

**Log₂** and **False color** spread the window over the brightness of an ordinary screen on purpose. HDR has no effect there, and the button is dimmed.

The histogram, the statistics and the stored values never change with HDR. [Marks](marks.md#marks-with-hdr) and the [probe](probe.md#brighter-than-white) work a little differently.

### What it can't tell you

Browsers only let a page set brightness relative to SDR white. EXRay therefore doesn't know how bright anything is in [nits](https://en.wikipedia.org/wiki/Candela_per_square_metre), and doesn't show such a number. The real level depends on the screen and on its brightness setting.

How far a screen can go above SDR white at the moment is its *headroom*. It often shrinks when you turn up the brightness. Highlights beyond the headroom may be clipped or compressed by the browser or the operating system, and EXRay can't see where this starts. If you want to know whether two highlights differ, move the window up or read the numbers.

### Other encodings

The browser decodes the picture with the sRGB curve, and continues this curve above 1. The other [encodings](#curve) continue with their own formula, so they are as wrong above the window as they are inside it. This is what twice the high end of the window becomes, without a black point:

| Choice | Light, compared with SDR white |
| --- | --- |
| **sRGB** | 2.00 × |
| **x^(1/2.4)** | 1.94 × |
| **x^(1/2.2)** | 2.06 × |
| **None** | 4.95 × |

The numbers are calculated from the [formulas](../background/formulas.md#linear-mode). The **Screen** menu also shows them while HDR is on.

### When the button is disabled

HDR needs two things. The browser has to report a screen with a [high dynamic range](https://drafts.csswg.org/mediaqueries-5/#dynamic-range), and it has to support extended brightness in [WebGPU](https://www.w3.org/TR/webgpu/#gpucanvastonemappingmode). If one is missing, the tooltip of the button says which. Your choice is kept, and HDR starts by itself when the window moves to a screen that can show it.

If the graphics processor stops accepting HDR frames, EXRay switches back to SDR. Reload the page to try HDR again.

It was tested in Chrome 159 and Safari 27 on a Mac. Firefox doesn't support this part of WebGPU yet.

## False color

*Key `3`.* The logarithm of the luminance, or of a single channel, selects a color from a colormap. Differences that look the same in gray become easy to see, and the bar above the histogram is the key.

```{figure} ../img/colormaps.webp
:alt: A candle and a glass in four colormaps
:width: 100%

Turbo, Viridis, Inferno and Gray.
```

**Turbo**
: Google's [improved rainbow](https://research.google/blog/turbo-an-improved-rainbow-colormap-for-visualization/). It separates the most levels, but its brightness goes up and down again.

**Viridis** and **Inferno**
: They get steadily lighter, by [equal steps for the eye](https://matplotlib.org/stable/users/explain/colors/colormaps.html). They also work for people with common kinds of color blindness, and in a gray print.

**Gray**
: The same mapping without color.

**Stop bands** (`B`) replaces the smooth scale by one flat color per stop. The bands start at powers of two, such as 0.5, 1 and 2. For RAW files in a camera mode they start at 1, 2, 4 … DN above black.
