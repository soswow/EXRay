# Turning sensor values into RGB

A camera has red, green and blue filters, but its "red" isn't the red of your screen. The **Values** menu, the first one in the toolbar, offers three ways to deal with this, and a fourth for some cameras. They differ in what the numbers mean, so choose the one that fits your question. How the picture is drawn on your screen is up to [the **Screen** menu](../app/display.md#values-gamut-and-curve).

```{image} ../img/raw-mode-menu.webp
:alt: The Values menu with Camera RGB, Camera RGB × as-shot WB, Linear Rec.709 primaries, and Rec.709 from sensor sensitivities
:class: panel
```

```{figure} ../img/raw-modes.webp
:alt: The same photo in the first three modes: greenish, neutral and saturated
:width: 100%

Camera RGB, Camera RGB × as-shot WB, and Linear Rec.709 primaries.
```

## Camera RGB (no WB)

The values as recorded, after subtracting black and dividing by the range of green. The picture looks green, because most sensors are more sensitive to green under common light.

Use it to study the sensor. All three colors clip near 1 here, and the [**Highlights**](highlights.md) menu is hidden.

## Camera RGB × as-shot WB

The default. Red and blue are multiplied by the [white balance](https://en.wikipedia.org/wiki/Color_balance) that the camera saved. Gray objects look gray, while other colors remain those of the camera and look rather dull on a screen.

EXRay reads the saved gains from LibRaw’s `cam_mul` and divides each by the green gain. You can choose [another white balance](#wb). If the file has no usable as-shot balance, the menu says **Camera RGB × WB**. EXRay uses LibRaw’s daylight gains (`pre_mul`) instead. If LibRaw has none for the file, for example because the camera is unknown and the file has no color matrix, all three gains are 1. The menu and the info panel call that **unity**. The info panel shows which source was used.

Use it to judge exposure and clipping. Every value still belongs to one photosite, and the histogram counts them exactly.

## Linear Rec.709 primaries

After white balance, a 3×3 matrix converts the camera's colors to those of the screen. The colors look natural in this mode.

The full name in the menu is **Linear Rec.709 primaries (WB + rgb_cam)**. Use it to look at the photo as a picture, or to compare it with linear Rec.709 images. Each value is now a mixture of all three camera channels. Some mixtures are negative, which means that the [color is outside Rec.709](../guides/gamut.md). The [gamut diagram](../app/gamut.md) of the color picker works for RAW files only in this mode and the next one.

The matrix is `rgb_cam` from LibRaw. For most cameras it is derived from a matrix by Adobe for daylight (D65), and for DNG files from one in the file. Two things limit its accuracy:

- **It is one matrix for every kind of light.** DNG files can have matrices for two illuminants to interpolate between, but EXRay doesn't do that. The colors are therefore best for photos taken in daylight.
- **The white balance is applied to camera RGB**, and not in a color space made for [chromatic adaptation](https://en.wikipedia.org/wiki/Chromatic_adaptation).

(wb)=
## Choose the white balance

The **WB** menu appears next to **Values** in the modes **Camera RGB × as-shot WB** and **Linear Rec.709 primaries**. Use it if the saved balance doesn't suit the photo, for example if a gray wall has a color cast.

```{image} ../img/raw-wb-menu.webp
:alt: The WB menu with As shot, Camera auto, six presets of the camera and LibRaw daylight, each with its gains
:class: panel
```

| Choice | Gains |
| --- | --- |
| **As shot** | Those the camera saved for this photo. The default. |
| **Camera auto** | What the camera's automatic white balance came to for this photo, even if it was set to something else. If it was set to automatic, they are usually the same as **As shot**. |
| **Daylight**, **Cloudy**, **Shade**, **Tungsten**, **Fluorescent**, **Flash** | The presets of the camera. **Fluorescent** is the one for white tubes. |
| **LibRaw daylight** | Calculated by LibRaw for D65 from its color matrix for the camera (`pre_mul`). |
| **Unity** | All gains are 1. Only listed if the file has neither an as-shot balance nor a color matrix. |

The second line of each choice shows its gains for red and blue. Green is always 1. They change the values and the histogram, and not only the picture.

**The camera's own estimate and presets come from the file.** LibRaw reads them (`WB_Coeffs`), and EXRay lists the ones it finds. Canon, Sony, Fujifilm, Olympus, Panasonic and Pentax files have most of them. Many DNG files and most Nikon files have none that LibRaw can read, so only **As shot** and **LibRaw daylight** are left. EXRay leaves out presets that can't be right. In files from the Canon EOS D60, for example, the numbers stored for cloudy weather are warmer than those for tungsten light.

The button says only **WB** while the balance is as shot, and names any other choice. The menu returns to **As shot** for every file you open. **Camera RGB** has no white balance, and the next mode has the [**Light**](#light) menu instead, which doesn't use your choice here.

(unusual-wb)=
### An unusual white balance

If the **WB** button is amber and says **As shot (unusual)**, the saved gains are far from what this camera needs in any common light. EXRay still applies them, because they are what the file says, but the picture may look green or magenta. To replace them, choose another balance in the menu, such as **Daylight**.

The file doesn't say why. The balance may have been measured on something that wasn't gray, or set on purpose. The camera calculates its histogram and clipping warnings after white balance, so they don't describe the RAW values. Some photographers therefore set all gains to about 1, known as **UniWB**, which brings them closer to what the sensor recorded. The price is a green picture in the camera and in every program that uses the saved balance.

EXRay compares the saved gains with LibRaw's daylight gains. Warm light needs less red and more blue, and bluish light the opposite, so the product of the two gains stays nearly the same. EXRay calls a balance unusual if the product is off by more than one stop, which is half a stop for each of the two gains on average:

$$
\left| \tfrac{1}{2} \log_2 \frac{R \cdot B}{R_\text{daylight} \cdot B_\text{daylight}} \right| > 0.5
$$

We chose this limit from test files of about 80 cameras, whose saved balances were at most 0.25 stops off. The test can miss UniWB in cameras whose daylight gains are close to 1, and it can't tell whether a balance was merely set for the wrong light.

(sensor-sensitivities)=
## Rec.709 from sensor sensitivities

This mode also applies white balance and a 3×3 matrix, and its values are linear Rec.709 too. Only the matrix comes from somewhere else. It was calculated from published measurements of how strongly the camera's sensor responds to each wavelength, its *spectral sensitivities*. There is one matrix for each of six kinds of light.

On the toolbar the mode is called **Rec.709 (fitted)**. LibRaw's matrix stays available as **Linear Rec.709 primaries**, so you can switch between the two and compare.

Use it to see how much the choice of matrix matters, and for photos taken in tungsten light, which a matrix for daylight fits less well.

(light)=
### Light

The **Light** menu appears next to **Values** in this mode. It selects the light that the matrix was calculated for, and a light you pick sets the white balance too. The menu belongs to **Values**: another light changes the numbers, and not only how they are drawn.

```{image} ../img/raw-light-menu.webp
:alt: The Light menu with Auto, four kinds of daylight, two kinds of tungsten light and the switch Keep as-shot white balance
:class: panel
```

| Choice | Light |
| --- | --- |
| **Auto** | The one of the lights below that fits the photo's white balance best. The white balance stays as shot. |
| **D50**, **D55**, **D65**, **D75** | [CIE daylight](https://en.wikipedia.org/wiki/Standard_illuminant#Illuminant_series_D) from 5000 K, which is warm, to 7500 K, which is bluish |
| **2856 K (illuminant A)** | The [CIE standard](https://en.wikipedia.org/wiki/Standard_illuminant#Illuminant_A) for household tungsten bulbs |
| **ISO 7589 studio tungsten** | Tungsten studio lamps, less orange than illuminant A |

**A light you pick sets both the matrix and the white balance.** The two belong together, because each matrix was calculated for colors that are balanced for its light. The sensitivities predict which balance that is. [rawtoaces](https://github.com/AcademySoftwareFoundation/rawtoaces) does the same when you name a light. It also corrects a photo whose balance was wrong, for example one taken in tungsten light with the camera set to daylight. If you pick the wrong light, the whole picture gets a color cast.

Turn on **Keep as-shot white balance** at the end of the menu if you trust the balance in the file, for example one set from a gray card. It was measured in the real light with your own camera and lens, while the prediction is for a standard light and another unit of the camera. The light you pick then selects only the matrix.

**Auto is a guess.** It keeps the white balance saved in the file, and picks the light whose predicted white balance is nearest to it, measured in stops of red and blue. The button shows the result, such as **D55 (auto)**, and the info panel says how far off it is.

The guess can be wrong:

- The white balance in the file may have been set by hand, or by a camera that misjudged the scene.
- LED and fluorescent lights have other spectra. Auto can't recognize them, and none of the matrices is made for them.
- Neighboring kinds of daylight are close to each other. In a comparison with the daylight white balances in LibRaw's table for 48 of the cameras, the predictions differed by up to 0.17 stops. That is about one step in the menu, and it matters little, because the matrices of neighboring steps are similar.

If you know the light, choose it yourself. The menu returns to **Auto** for every file you open, and the switch turns off. If a file has no white balance of its own, Auto selects the D65 matrix and uses the same fallback gains as **Camera RGB × WB**. If the saved balance is [unusual](#unusual-wb), the button says **Auto (unusual WB)**. Auto can't guess a light from such a balance, so it uses the D65 matrix, but it keeps the balance as it is. The picture isn't balanced for D65. Pick a light to replace the balance.

### How far to trust it

The info panel lists the matrix, the light, where the sensitivities come from, how the matrix was calculated, and the expected error:

```{image} ../img/raw-fit-info.webp
:alt: The rows Fitted matrix, Light, Sensitivities, Fit and Expected error in the info panel
:class: panel
```

**The expected errors are predictions from published data, not measurements of a chart.** They are given in [CIEDE2000](https://en.wikipedia.org/wiki/Color_difference#CIEDE2000), where a difference of about 1 is roughly the smallest that people notice side by side. The *mean* is the average over 190 surface colors, and 95% of the colors have no larger error than the *95th percentile*. For the Canon EOS R6, the two matrices compare like this:

| Light | LibRaw's matrix: mean, 95th percentile | Fitted for this light: mean, 95th percentile |
| --- | --- | --- |
| D50 | 1.92, 4.18 | 1.16, 2.75 |
| D55 | 1.80, 3.91 | 1.12, 2.58 |
| D65 | 1.78, 4.12 | 1.08, 2.44 |
| D75 | 1.91, 4.41 | 1.07, 2.37 |
| Illuminant A | 3.84, 6.90 | 1.71, 4.21 |
| ISO 7589 | 3.45, 6.35 | 1.59, 3.89 |

[Formulas](../background/formulas.md#fitted-camera-matrices) explains the calculation and how to repeat it. The comparison favors the fitted matrix a little, because both the fit and the test use the same collection of colors, though never the same color for both.

**Expect a subtle change in daylight.** On one R6 photo of a spider on leaves in daylight, with **Auto** at D55, the two matrices differ by about 0.6 CIEDE2000 on average. Under tungsten light the difference is larger.

Some limits remain:

- **The sensitivities come from another unit of the same model.** Yours may differ slightly. The published files also don't say whether a lens was included, and a lens absorbs some violet light.
- **The light has to be known or guessed.** The expected errors are for exactly that light and a white balance that suits it. A matrix for the wrong light can be worse than LibRaw's. With the R6's matrix for illuminant A, the predicted mean error in D65 light is 3.29, compared with 1.78 for LibRaw's matrix. Being one step off among the kinds of daylight costs little, 1.25 at most. These numbers assume a correct white balance, as with **Keep as-shot white balance**.
- **It is still a 3×3 matrix.** No matrix can be right for every color, for the reason given [below](#why-luminance-is-an-estimate).

### Which files have it

The menu offers this mode only if both of these are true:

- **The camera is one of the 52 in the [data](https://github.com/AcademySoftwareFoundation/rawtoaces-data)**, or is listed there as another name for one of them, or as a model with the same sensor. The info panel says so if the sensitivities are those of such a model. Names have to match exactly, since a wrong camera would be worse than none.
- **The file has a [mosaic](mosaic.md).** In linear DNG and Canon sRAW files, a program or the camera has already processed the values. EXRay can't check that they are still those of the sensor.

:::{dropdown} Cameras with sensitivities
**ARRI** D21 · **Canon** Digital Rebel XTi (EOS 400D), EOS-1D X Mark II, EOS-1Ds Mark II, EOS-1Ds Mark III, EOS 5D, EOS 5D Mark II, EOS 5D Mark III, EOS 5D Mark IV, EOS 5DS, EOS 100D, EOS 200D, EOS 200D II, EOS 600D, EOS M, EOS R, EOS R5, EOS R5 Mark II, EOS R6, EOS R6 Mark II, EOS R10, EOS RP, PowerShot S90 · **Fujifilm** GFX 100, X-T3, X-T4 · **Hasselblad** L1D-20c, L2D-20c · **Insta360** X5 · **Nikon** D70, D200, D700, D800E, D810, D850, D3300, D5100, D5300, D7000, Z f · **Panasonic** DC-GX9 · **Sony** DSC-RX100M4, ILCE-6400, ILCE-7CM2, ILCE-7M3, ILCE-7M4, ILCE-7RM2, ILCE-7RM3, ILCE-7RM4, ILCE-7SM2, ILCE-7SM3, ILCE-9

With the same sensor as one of these: Canon EOS 5DS R, EOS 6D Mark II, EOS R5 C, EOS R8, EOS R50, Fujifilm GFX100S, Nikon D800, Z 6II, Sony ILCE-7RM3A, ILCE-7RM4A, ILCE-7RM5.

For the Nikon D5100 and the ARRI D21, Auto always uses D65. Their published sensitivities have each color scaled to a peak of 1, which removes the information that a white balance could be predicted from. A light you pick therefore selects only the matrix for these two. The matrices aren't affected.
:::

If you choose this mode and then open a file that can't have it, EXRay shows that file with LibRaw's matrix and says so in the info panel. Your choice is kept for the next file.

## Files with fewer choices

Some files don't fit the steps above, and the **Values** menu offers only what makes sense for them. The info panel says why.

- **Monochrome sensors** have only **Camera RGB**. There are no colors to balance or convert, so red, green and blue are the same number.
- **Sensors with four filter colors** have only **Linear Rec.709 primaries**. Four colors don't fit into R, G and B, so LibRaw applies the white balance to all four and converts them with a 3×4 matrix. It cuts off negative results at 0.
- **Files with the white balance already applied** aren't balanced a second time. This is the case for Nikon sRAW, Sony's reduced-size RAW files and in-camera multiple exposures. LibRaw reports it (`as_shot_wb_applied`). All gains are 1, and **Camera RGB** looks the same with and without white balance.

(foveon)=
### Foveon files

LibRaw gives no as-shot white balance for the Sigma X3F files we tested, so EXRay uses daylight gains. They are rarely exact, and Rec.709 makes the error larger, because the matrices for these sensors subtract a lot of one color from another. In a photo from a Sigma DP2 Merrill, a blue gain that was about 12% too low made gray areas yellow-green, with blue 1.1 stops below green. We compared them with the gray areas of the camera's JPEG. **Camera RGB × WB** is closer to neutral for such files.

## Why luminance is an estimate

EXRay calculates Y from camera RGB with a camera matrix, and labels it as estimated. The mode **Rec.709 from sensor sensitivities** uses its own matrix for this, and the other three use LibRaw's.

To measure luminance exactly, the sensitivities of a camera's three colors would have to be linear combinations of those of the human eye, as described by the CIE color matching functions. This is known as the [Luther condition](https://arxiv.org/abs/2003.12645), and real cameras don't meet it. Two surfaces that look the same to a person can give different raw values, and no matrix can undo that.

The weights in the info panel may surprise you. For the camera in these examples they are 0.2432, 0.9596 and −0.2028 for white-balanced RGB. The weight of blue is negative because the matrix has to subtract the part of the camera's blue that overlaps with the other colors.
