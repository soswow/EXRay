# Clipped highlights

Where too much light reached the sensor, its photosites stop at a limit, and the file doesn't say how much brighter the scene was. The **Highlights** menu sets how EXRay draws these places. The [histogram](#highlights-histogram) follows the picture, with a thin line for the recorded values. The photosite counts and the photosite table always use the recorded values, and the [color picker](../app/picker.md#raw-files) lists both.

```{figure} ../img/highlights.webp
:alt: A bright reflection three times: with a pink center, white, and cream-colored with some texture
:width: 100%

A reflection on the spider, about 200 pixels wide: as recorded, white and rebuilt.
```

The menu appears only if the photo has clipped photosites. In **Camera RGB** it is hidden, because there is no white balance that could turn them pink. It is also hidden for [files that LibRaw has to demosaic](mosaic.md#when-the-mosaic-isnt-available), since their numbers no longer show what was clipped.

## Why white turns pink

All three colors of a sensor usually stop at about the same number, but they don't get there together. Most sensors are more sensitive to green, so green stops first, while red and blue go on. [White balance](color.md#wb) then multiplies red and blue, for example by 2.09 and 1.39. In a white cloud, green ends at 1, red and blue continue above it, and the cloud comes out pink.

**It is pinkest where all three colors are clipped.** Equal numbers from the sensor don't mean white, since white light gives more green than red or blue. With all three at the limit, white balance still multiplies them by 2.09, 1 and 1.39. This is what a white surface becomes as it gets brighter:

| Brightness, where green clips at 1 | Clipped | R, G, B after white balance |
| --- | --- | --- |
| 1 | Nothing yet | 1.00, 1.00, 1.00 |
| 1.3 | Green | 1.30, **1.00**, 1.30 |
| 1.8 | Green and blue | 1.80, **1.00**, **1.39** |
| 2.1 and more | All | **2.09**, **1.00**, **1.39** |

In the Rec.709 modes, the [probe](../app/probe.md#raw-files) shows these numbers for every pixel, in the line under **camera RGB × WB**. The camera matrix then makes the pink stronger.

## The choices

```{image} ../img/raw-highlights-menu.webp
:alt: The Highlights menu with Rebuilt, White and As recorded
:class: panel
```

| Choice | What is drawn |
| --- | --- |
| **Rebuilt** | The clipped channels are estimated. The default. |
| **White** | Every channel is cut where the first one clips, so white stays white. Detail that only the other channels recorded is lost. [dcraw](https://man.archlinux.org/man/dcraw.1.en) does the same by default (`-H 0`). |
| **As recorded** | The values of the file, with the pink. |

With **Rebuilt** and **White**, red [marks](../app/marks.md#marks-on-clipped-highlights) don't cover these places. Click **over** in the legend to mark every value above the window, or choose **As recorded** to see where the photo is clipped. EXRay remembers your choice for the next photo.

(highlights-histogram)=
## In the histogram

```{figure} ../img/hist-highlights.webp
:alt: The bright end of a histogram. A thin line rises to a hump near 1.1 and falls steeply, while the filled curve goes on to the right
:width: 100%

The brightest part of the spider photo in Rec.709. The thin line has the recorded luminance, and the filled curve has what is drawn.
```

With **Rebuilt** and **White**, the curves count the values that are drawn. A thin line in the same color shows the recorded values where they differ. This applies to **Y**, and in the Rec.709 modes also to **R**, **G** and **B**. In **Camera × WB**, those three count [photosites](../app/histogram.md#the-curves), which are never rebuilt.

**The thin line often has a spike where all three colors are clipped.** All these pixels have the same recorded value, whatever the light was. There can be values to the right of the spike, because blue can have a negative weight in the luminance. For the Canon EOS R6 in **Camera × WB**, it is −0.20, calculated from LibRaw's matrix and listed in the info panel. A pixel whose blue isn't clipped yet can then have a higher luminance than one with all three colors at the limit. These pixels are mostly clipped as well, in green or red.

**Auto** and **Full** set the [window](../app/window.md#auto-and-full) by what is drawn. Choose **As recorded** to have only the recorded values in the histogram.

When you zoom in, the rebuilt part of a curve can look like a comb. The estimates are stored with [9 bits for each channel](../background/formulas.md#rebuilt-highlights), so they fall on fewer different values than recorded ones.

## Read the estimates

```{image} ../img/probe-highlights.webp
:alt: The probe with green at 0.99997, marked as clipped, and a line that says rebuilt, green about 1.16
:class: panel
```

The [probe](../app/probe.md#raw-files) always shows the recorded values first. A line below them has what is drawn instead. Here the green photosites are at 16382 and 16383, so green is **clipped** at 1. The estimate is 1.16, and the sign ≈ marks it as such. Red and blue weren't clipped and are drawn as recorded. In the Rec.709 modes every channel is a mixture, so all three have the sign.

**An estimate isn't a measurement.** Use it to look at the picture, and not to measure the light. This is also true for the part of the histogram that comes from estimates.

The row **Highlights** in the info panel has the limits that were found, in DN, and how many pixels were rebuilt.

## How it works

**1. Find the limit.** A sensor's limit can be lower than the [white level](levels.md) in use. EXRay therefore looks at the photo itself: if a pile of photosites lies at the end of a color's counts, that is the limit. If there is no pile, photosites count as clipped from 0.5% below the white level. The info panel says which of the two was used.

**2. Look at the color around it.** The ratios between red, green and blue are measured in the bright, unclipped pixels nearby. Brighter pixels count more, as they more likely belong to the same object. The color spreads from there into the clipped area, along smooth parts of the picture, and stops at edges. A clipped sky therefore takes the color of the sky further up, and not that of the trees below it. Where no color arrives this way, the closest bright pixels give it, whatever they belong to. Each highlight therefore gets a color of its own.

**3. Calculate the missing channels.** The channels that aren't clipped give the brightness, and the ratios give the rest. In a neutral area, green gets the mean of red and blue after white balance.

The color can still come from something else, such as the leaves around a small gap of sky. It could leave green too low, and the sky pink. Green is therefore never lower than red and blue together suggest.

**If all three channels are clipped, the brightness is unknown.** EXRay then draws the lowest brightness that is possible, with half of the color around it. The center of the sun therefore stays flat, and a large clipped area is usually drawn too dark.

Light often gets brighter toward a clipped area, so we tested continuing that slope into it. We compared 567 clipped areas in 18 photos with [darker frames](#highlight-error), and read the slope over 16 to 256 pixels. It said almost nothing about how bright the inside really was. Continuing it did lower the average error, but so did adding the same small rise everywhere, as real highlights are brighter than the lowest possible value. EXRay keeps that lowest value, because it is a limit and not a guess.

It is only half of the color because the brightest things are often less colorful than what surrounds them. A clipped cloud isn't as blue as the sky beside it. If two channels are clipped, the color is reduced less: not at all where the second one starts to clip, and by half where the third one does. This avoids visible edges at both places.

**Colored lamps keep their color.** In a red lamp, red clips first, and green and blue are still recorded for a while. If their ratio is about the same as at the rim of the lamp, the inside very likely has the color of the rim too. EXRay then uses all of that color, also in the middle, where all three may be clipped. It works the same way for green and blue lamps.

The color of a lamp usually gets stronger toward its middle, because there its own light outshines all other light more. EXRay reads from the rim how fast the color changes with brightness, and continues this into the clipped part, by 0.43 stops at most. This is not the same as the slope that didn't work above. That one had to guess the brightness where nothing was recorded. Here the other channels still record the brightness, and only the color is estimated.

Only strong colors count, so that skies, sunlit walls and leaves are not taken for lamps.

With **White**, such a lamp changes its color. Red is cut where green would clip, while green goes on, so the inside of a red lamp turns orange or yellow. Choose **Rebuilt** for colored lights.

[Formulas](../background/formulas.md#rebuilt-highlights) has the details. Programs such as [darktable](https://docs.darktable.org/usermanual/5.6/en/module-reference/processing-modules/highlight-reconstruction/) and [RawTherapee](https://rawpedia.rawtherapee.com/Exposure) offer more elaborate methods, which also continue texture into the clipped area.

(highlight-error)=
## How far to trust it

We can't compare an estimate with light that wasn't recorded. We therefore took 53 photos from 52 cameras and lowered the limit, so that the brightest 4% of the green photosites were clipped. Then we compared the rebuilt green with the recorded one.

| Clipped channels | Error of green, in stops | Middle photo | Three quarters of the photos | Worst photo |
| --- | --- | --- | --- | --- |
| One or two | Median | 0.05 | up to 0.10 | 0.32 |
| | 95% of the pixels are below | 0.15 | up to 0.31 | 1.43 |
| All three | Median | 0.26 | up to 0.39 | 1.50 |
| | 95% of the pixels are below | 0.66 | up to 0.90 | 2.57 |

The first two rows are from 51 of the photos and the others from 29, those with enough such pixels. We also used 19 of the 53 to choose the constants of the method, so other photos may do slightly worse. Repeat it with your own photos by running [highlight-error.mjs](code:scripts/highlight-error.mjs).

- **It works best on neutral and evenly colored things**, such as clouds, snow and white walls.
- **It is worst on small objects that differ from their surroundings.** The worst photo in the first two rows shows a color chart, where the neighbors of a patch say nothing about its color.
- **Really clipped areas can be harder than this test.** In a photo of the sun, the light may be many stops above the limit, and no neighbor is close to it.

We also compared 19 overexposed photos with darker frames of the same scene, 2 to 4 stops darker or more. The dark frames still have the real values. Pixels clipped there too were left out. 13 of the photos are from a Canon EOS R6 and 6 from a Samsung Gear 360. Most are outdoors with a large clipped sky. The table has the lowest, middle and highest of the median errors of the photos, in stops. The error of the color combines those of the ratios *R*/*G* and *B*/*G*.

| Clipped channels | Color, rebuilt | Green, rebuilt | Green, as recorded |
| --- | --- | --- | --- |
| One | 0.04 · 0.13 · 0.17 | 0.04 · 0.07 · 0.26 | 0.08 · 0.14 · 0.49 |
| Two | 0.06 · 0.08 · 0.31 | 0.03 · 0.07 · 0.18 | 0.22 · 0.48 · 1.06 |
| All three | 0.13 · 0.28 · 0.36 | 0.07 · 0.56 · 1.93 | 0.96 · 1.75 · 3.08 |

These photos were also used to choose the method. Three choices mattered most:

- **Half of the surrounding color for fully clipped areas.** With all of it, the error of their color went up to 0.56 stops, mostly in clouds that came out too blue. With half of it, 12 of 18 photos got better and 3 got worse. The one that got clearly worse is a night scene.
- **Color that stops at edges.** If the closest bright pixels always give the color instead, a clipped sky near the horizon can turn tan like the trees and the ground. Where two channels are clipped, stopping at edges lowered the middle error of the color from 0.24 to 0.10 stops. 13 of 17 photos got better and none got worse.
- **No edge where the second channel clips.** Reducing the color gradually from there lowered the same error from 0.10 to 0.08 stops. 14 of 17 photos got better and one got worse.

The step for colored lamps hardly changed these photos, which have no such lights. We tested it with four photos of Christmas lights from a Sony camera. Here the limit of all photosites was lowered by 2 stops, so the real values are known. The table has the median error of the clipped channel where only one is clipped, in stops:

| Lights | Photos | Without the step | With it |
| --- | --- | --- | --- |
| Green | 4 | 0.26 to 0.68 | 0.03 to 0.07 |
| Blue | 2 | 0.13 and 0.32 | 0.02 and 0.22 |
| Red | 2 | 0.36 and 0.61 | 0.10 and 0.36 |

The version without the step also lacked the gradual change described above. Without continuing the color of the rim, the errors for red were 0.23 and 0.50. In the second photo, red lights are still drawn too dark, and the further a light is above the limit, the larger the error gets. We chose the constants of the step with these four photos, so other lights may do worse. Run [highlight-lights.mjs](code:scripts/highlight-lights.mjs) to repeat it with yours.


Run [highlight-brackets.mjs](code:scripts/highlight-brackets.mjs) to compare your own brackets.
