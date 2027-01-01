# Clipped highlights

Where too much light reached the sensor, its photosites stop at a limit, and the file doesn't say how much brighter the scene was. The **Highlights** menu sets how EXRay draws these places. It changes only the picture. The histogram, the statistics and the color samples always use the recorded values.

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

With **Rebuilt** and **White**, red [marks](../app/marks.md#marks-on-clipped-highlights) don't cover these places. Choose **As recorded** to see where the photo is clipped. EXRay remembers your choice for the next photo.

## Read the estimates

```{image} ../img/probe-highlights.webp
:alt: The probe with green at 0.99997, marked as clipped, and a line that says rebuilt, green about 1.16
:class: panel
```

The [probe](../app/probe.md#raw-files) always shows the recorded values first. A line below them has what is drawn instead. Here the green photosites are at 16382 and 16383, so green is **clipped** at 1. The estimate is 1.16, and the sign ≈ marks it as such. Red and blue weren't clipped and are drawn as recorded. In the Rec.709 modes every channel is a mixture, so all three have the sign.

**An estimate isn't a measurement.** Use it to look at the picture, and not to measure the light.

The row **Highlights** in the info panel has the limits that were found, in DN, and how many pixels were rebuilt.

## How it works

**1. Find the limit.** A sensor's limit can be lower than the [white level](levels.md) in use. EXRay therefore looks at the photo itself: if a pile of photosites lies at the end of a color's counts, that is the limit. If there is no pile, photosites count as clipped from 0.5% below the white level. The info panel says which of the two was used.

**2. Look at the color around it.** The ratios between red, green and blue are measured in the bright, unclipped pixels nearby. Brighter pixels count more, as they more likely belong to the same object.

**3. Calculate the missing channels.** The channels that aren't clipped give the brightness, and the ratios give the rest. In a neutral area, green gets the mean of red and blue after white balance.

The pixels nearby can belong to something else, such as the trees below a clipped sky. Their color would leave green too low, and the sky pink. Green is therefore never lower than red and blue together suggest.

**If all three channels are clipped, the brightness is unknown.** EXRay then draws the lowest brightness that is possible, in the color around it. The center of the sun therefore stays flat.

[Formulas](../background/formulas.md#rebuilt-highlights) has the details. Programs such as [darktable](https://docs.darktable.org/usermanual/5.6/en/module-reference/processing-modules/highlight-reconstruction/) and [RawTherapee](https://rawpedia.rawtherapee.com/Exposure) offer more elaborate methods, which also continue texture into the clipped area.

(highlight-error)=
## How far to trust it

We can't compare an estimate with light that wasn't recorded. We therefore took 53 photos from 52 cameras and lowered the limit, so that the brightest 4% of the green photosites were clipped. Then we compared the rebuilt green with the recorded one.

| Clipped channels | Error of green, in stops | Middle photo | Three quarters of the photos | Worst photo |
| --- | --- | --- | --- | --- |
| One or two | Median | 0.05 | up to 0.10 | 0.32 |
| | 95% of the pixels are below | 0.15 | up to 0.29 | 1.53 |
| All three | Median | 0.25 | up to 0.35 | 1.37 |
| | 95% of the pixels are below | 0.66 | up to 0.81 | 2.45 |

The first two rows are from 51 of the photos and the others from 29, those with enough such pixels. We also used 19 of the 53 to choose the constants of the method, so other photos may do slightly worse. Repeat it with your own photos by running [highlight-error.mjs](code:scripts/highlight-error.mjs).

- **It works best on neutral and evenly colored things**, such as clouds, snow and white walls.
- **It is worst on small objects that differ from their surroundings.** The worst photo in the first two rows shows a color chart, where the neighbors of a patch say nothing about its color.
- **Really clipped areas can be harder than this test.** In a photo of the sun, the light may be many stops above the limit, and no neighbor is close to it.

We also compared six overexposed photos from a Canon EOS R6, most of them with a large clipped sky, with frames taken 3 stops darker less than a second before. The dark frames still have the real values. Pixels clipped there too were left out.

| Clipped channels | Median error of green, rebuilt | The same, as recorded |
| --- | --- | --- |
| One | 0.06 to 0.11 stops | 0.12 to 0.18 stops |
| Two | 0.07 to 0.16 stops | 0.20 to 0.51 stops |
| All three | 0.26 to 0.65 stops | 1.28 to 1.66 stops |

Blue is harder than green in a blue sky, because it clips first. With two channels clipped, its median error was 0.22 to 0.39 stops. Such a sky comes out too pale.
