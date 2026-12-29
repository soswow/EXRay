# Noise and dynamic range

Even without light, a sensor doesn't read the same number everywhere. This noise decides how dark a detail can be before it is lost. EXRay measures it in the [masked border](areas.md) of the photo. It uses the regions that the camera names as optical black, or else the margins that LibRaw cuts off.

The results are in the **Processing** section of the info panel.

```{image} ../img/raw-processing.webp
:alt: The Processing section with masked noise, row and column noise and engineering dynamic range
:class: panel
```

## The three numbers

**Masked noise σ**
: The [standard deviation](https://en.wikipedia.org/wiki/Standard_deviation) of the covered photosites, in DN. For this photo at ISO 1600 it is 4.83 DN, which means that about two thirds of them read within 4.83 DN of the mean.

**Row / column noise**
: How much whole rows and columns differ from each other, beyond what the noise of single photosites explains. The eye notices stripes more easily than grain, so even a small number can be visible in brightened shadows.

**Engineering DR**
: The [dynamic range](https://en.wikipedia.org/wiki/Dynamic_range), calculated as log₂((white − black) ÷ σ) for green. Here it is log₂(14335 ÷ 4.83) = 11.53 stops.

In the histogram, a dotted line named **noise floor σ** marks the value where the signal equals this noise.

## What is included

Everything that a dark photosite shows: the read noise of the electronics, the rounding to whole numbers ([quantization](https://en.wikipedia.org/wiki/Quantization_(signal_processing))), fixed patterns, and [dark current](https://en.wikipedia.org/wiki/Dark_current_(physics)), which grows with exposure time and temperature. Hot photosites aren't included, since values more than five standard deviations off are left out.

Each part of the border and each position in the filter pattern is compared with its own mean, so differences in black level between them don't count as noise.

A σ below 0.5 DN is reported as below quantization. At that point the numbers are mostly rounded to one integer, and their spread doesn't show the true noise any more.

## How to read the dynamic range

The engineering dynamic range is an upper limit. At its lower end, the signal is as strong as the noise without light, and the additional [shot noise](https://en.wikipedia.org/wiki/Shot_noise) makes the picture there even noisier. The range in which a photo looks good is several stops smaller.

Keep these points in mind when you compare numbers:

- **It is measured per photosite.** A camera with more and smaller photosites can have a lower number and still give the same quality when both pictures are printed at the same size. Published figures such as [Photons to Photos](https://www.photonstophotos.net/Charts/PDR.htm) take the size into account and use a stricter lower limit, so they are smaller.
- **It depends on the ISO setting.** Compare cameras at the same ISO.
- **It depends on the white level.** Choosing another [white level](levels.md) changes it.
- **Some cameras process the RAW data**, for example by smoothing noise at long exposures. That lowers σ without recording more detail.

Emil Martinec's article [Noise, Dynamic Range and Bit Depth in Digital SLRs](https://homes.psd.uchicago.edu/~ejmartin/pix/20d/tests/noise/) explains the subject in depth. [EMVA 1288](https://www.emva.org/standards-technology/emva-1288/) is the industrial standard for such measurements. It needs a series of test exposures, which one photo can't replace.

## Measure noise at any brightness

The [color picker](../app/picker.md) shows the mean and the extremes of an area, but not its standard deviation. To see the spread of a flat area, look at the histogram on the **Sqrt** axis instead. Shot noise has about the same width everywhere on this axis, so a hump that is much wider than others comes from real differences in brightness.
