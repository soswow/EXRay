# Sensor areas

A sensor has more photosites than the finished photo has pixels. The extra ones are at the border. Some are covered, to measure black, and others help with demosaicing the edge.

```{image} ../img/raw-areas.webp
:alt: The table of sensor areas with their sizes and origins
:class: panel
```

**Canon default crop**
: The area of the camera's own pictures. It is the default for Canon files, so the size agrees with the camera's.

**Camera crop**
: The same for other makers, if the file states it. It is then the default. In DNG files it comes from the tags DefaultCropOrigin and DefaultCropSize, and in others from the maker's own metadata. LibRaw reads both (`raw_inset_crops`).

**Canon active area**
: The area that receives light, according to the camera.

**LibRaw visible area**
: The full readout without the margins that LibRaw cuts off. It is the default if the file states no crop.

**Full readout**
: Everything in the file, including the masked border.

Choose an area in the [**Levels** menu](levels.md#change-the-levels) of the toolbar, under **Sensor area, shown and measured**. As the name says, the area shown is also the one that is measured. The histogram, the statistics, the automatic window and Data max all cover it. Only the noise and the masked mean always come from the masked border.

The sizes are in the orientation of the sensor, before a portrait photo is rotated.

## Look at the masked border

Choose **Full readout** and zoom in on the upper left corner.

```{figure} ../img/raw-border.webp
:alt: The corner of the full readout with the masked border in teal around the gray image
:width: 100%

The masked border of an EOS R6, with the sky inside it. Noise goes both ways, so about half of the covered photosites read below black. One color below black is enough for the teal mark, which is why it covers most of the border.
```

The border should be an even mixture of values around black. A gradient or bright stripes in it mean that the measured black level isn't reliable for this photo. In that case, choose another black level.

Masked borders aren't available for every camera. Some files don't include them, as the [Panasonic example](try-raw:RAW_PANASONIC_G1.RW2) shows, whose panel says "no usable masked border in this file". EXRay uses a border only if its mean is within 8 DN or one standard deviation of LibRaw's black level, whichever is larger, since a border isn't always free of light. In a file from a Ricoh GR, for example, the border averages about 70 DN above it.
