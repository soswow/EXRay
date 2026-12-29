# How EXRay works

This page is for readers who want to know what happens between the file and the screen, or who want to change the [source code](https://github.com/soswow/EXRay).

## Decoding

Files are decoded in a [web worker](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API), so the page stays responsive.

- EXRay has its own decoder for NONE, RLE, ZIPS, ZIP, PIZ and PXR24. It handles any channel names and channels with mixed number formats. The browser's own [`DecompressionStream`](https://developer.mozilla.org/en-US/docs/Web/API/DecompressionStream) unpacks ZIP blocks.
- B44, DWA and deep files go to the `EXRLoader` of [three.js](https://threejs.org/). It knows only the channel names R, G, B, A and Y. To show another layer, EXRay renames its channels in a copy of the header.
- RAW files are unpacked by [LibRaw](https://www.libraw.org/), compiled to WebAssembly. EXRay does everything after that itself, except for the [layouts it can't handle](../raw/mosaic.md#when-the-mosaic-isnt-available).

The sensor areas and optical-black regions of Canon files are read from LibRaw's memory at fixed offsets, because version 1.1.1 of the package [libraw-wasm](https://github.com/colorhythm/libraw-wasm) decodes these fields wrongly. They are used only if the sensor size stored beside them matches the image.

## Histogram

A 32-bit float is stored as an exponent and a mantissa. The exponent gives the stop, and the first ten bits of the mantissa give one of 1,024 bins inside it. No logarithm has to be calculated for a pixel. The bins cover the whole range of 32-bit floats.

Running totals of the bins make the count between any two values a single subtraction, so drawing takes the same time at every zoom. The bins are only used for storage. The window, the marks and the pixels highlighted are compared as values.

## Display

The pixels are kept as 32-bit floats in a WebGL texture. One [fragment shader](https://developer.mozilla.org/en-US/docs/Web/API/WebGL_API) reads them without filtering and applies the window, the conversion and the marks. Moving the window or changing the display mode therefore only draws the image again. The levels and the color conversion of RAW files are different: they change the values, so the image is calculated anew.
