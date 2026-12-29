# Can this HDRI light a scene?

A panorama used for [image-based lighting](https://en.wikipedia.org/wiki/Image-based_lighting) has to contain the real brightness of its light sources. If the sun was clipped when the photos were taken, the panorama still looks right as a background, but the light it casts is too weak and its shadows are too soft.

```{admonition} Try it
:class: tip
Open [StageEnvLatLong.exr](try:MultiResolution/StageEnvLatLong.exr), a panorama of a theater stage.
```

## Find the light sources

Press `3` for **False color** and `B` for stop bands. Press **Full**, then drag the left edge of the window to the right until only the lights remain. **Isolate** (`I`) dims the rest.

```{figure} ../img/stage.webp
:alt: Only a few lights of a stage panorama are visible, in bands of one stop
:width: 100%

The window is 16 … 4096, eight stops. What remains visible is the lights and their immediate reflections.
```

## Look at the peak

The **max** row of the table in the info panel has the largest value of each channel. Zoom in on the brightest spot and read the values around it.

```{figure} ../img/sun.webp
:alt: A photo with the sun at three exposures that are 100 times apart
:width: 100%

A veranda with the sun in view, fused from raw exposures. White is at 1, 100 and 10,000. The sun is still bright in the last picture.
```

```{figure} ../img/sun-peak.webp
:alt: The sun in stop bands with a red center
:width: 100%

The same sun in stop bands, between 0.1 and 80,000. The brightness rises band by band to a small center. The six rays come from the blades of the lens's [aperture](https://en.wikipedia.org/wiki/F-number).
```

## Look for a clipped top

A light source that was recorded completely has a peak whose values still vary. One that was clipped has a flat top, where many pixels share the largest value or nearly so. There are three signs of it:

- **All channels have the same maximum**, especially a round number.
- **The histogram ends in a spike** at the right edge. Zoom in on it and hold the cursor over the last value to see how many pixels it has.
- **The center of the light is one flat color** in false color, also after you narrow the window to its last stop.

In the panorama of the stage, all three channels end at exactly 4096, and 11 pixels have that value. That suggests a limit somewhere in the processing. In the photo of the veranda, the maxima are 80,794, 72,332 and 72,820, and only one pixel has the highest green.

## Is the peak plausible?

Whether a peak is high enough can't be read off the file alone. The sun is about 0.53° wide, so its brightest pixels are averages over a part of the sun that depends on the resolution. A smaller panorama has a lower peak for the same light.

A more reliable check is the total amount of light. One way to measure it is to photograph a gray or white card on the ground in the sun and compare its value with the one that the HDRI produces on a similar card in the renderer. The [rawfuse documentation](https://soswow.github.io/rawfuse/guides/sun-nd.html) describes how to record the sun with a dark filter.
