# Is the alpha right?

[Alpha](https://en.wikipedia.org/wiki/Alpha_compositing) says how much of a pixel is covered: 1 is fully covered, 0 is empty, and the edges of objects are in between.

```{admonition} Try it
:class: tip
Open [CandleGlass.exr](try:ScanLines/CandleGlass.exr) and choose **Alpha** in the [channel menu](../app/viewing.md#channels), the three colored circles in the toolbar, to see only the alpha.
```

```{figure} ../img/alpha.webp
:alt: A candle and a glass in color, and their alpha channel
:width: 100%

The picture and its alpha channel. The glow around the flame isn't in the alpha, because it covers nothing.
```

## Premultiplied color

OpenEXR files store color that is already [multiplied by alpha](https://openexr.com/en/latest/TechnicalIntroduction.html). A half-covered red pixel is stored as 0.5, 0, 0 with an alpha of 0.5. EXRay shows and measures these stored values, so what you see is the image placed over black.

This has a consequence for measuring. At the edge of an object, the value is the surface's color times the alpha. To get the color of the surface, divide by A.

It also allows something that can look like an error: a pixel with an alpha of 0 and a color above 0. Such a pixel adds light without hiding what is behind it, as a flame or a glow does. In this file, 688,912 pixels are like that.

## What to check

The info panel has a sentence about alpha under **Color**. It counts three things:

- **Pixels with 0 < A < 1.** These are edges, glass, hair and blur. An image with soft edges should have some.
- **Pixels with A = 0 and RGB above 0.** This is right for glows. If it covers the whole picture, as in [Carrots.exr](try:ScanLines/Carrots.exr), whose alpha is 0 everywhere, the alpha channel was probably never filled in.
- **Pixels with A outside 0–1.** Sharpening pixel filters overshoot at edges and can produce values slightly above 1 or below 0.

If the edges of an object have a dark or a bright fringe after compositing, one program in the chain probably multiplied by alpha twice, or never. Zoom in on an edge and compare its color with its alpha. When the surface has an even color, R ÷ A should stay about the same from the inside of the object to its edge.
