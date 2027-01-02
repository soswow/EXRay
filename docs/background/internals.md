# How EXRay works

This page is for readers who want to know what happens between the file and the screen, or who want to change the [source code](https://github.com/soswow/EXRay).

## Decoding

Files are decoded in a [web worker](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API), so the page stays responsive.

- EXRay has its own decoder for NONE, RLE, ZIPS, ZIP, PIZ and PXR24. It handles any channel names and channels with mixed number formats. The browser's own [`DecompressionStream`](https://developer.mozilla.org/en-US/docs/Web/API/DecompressionStream) unpacks ZIP blocks.
- B44, DWA and deep files go to the `EXRLoader` of [three.js](https://threejs.org/). It knows only the channel names R, G, B, A and Y. To show another layer, EXRay renames its channels in a copy of the header.
- RAW files are unpacked by [LibRaw](https://www.libraw.org/), compiled to WebAssembly. EXRay does everything after that itself, except for the [layouts it can't handle](../raw/mosaic.md#when-the-mosaic-isnt-available).

The worker keeps the unpacked RAW file, the last rebuilt highlights and a map of the clipped pixels. When you change a setting, only what depends on it is calculated again. Another choice in the **Highlights** menu leaves the recorded values as they are, and another color space uses the same rebuilt highlights with a different matrix. A new black level, white level or white balance changes the highlights too, so the image is sent first without them.

The sensor areas and optical-black regions of Canon files are read from LibRaw's memory at fixed offsets, because version 1.1.1 of the package [libraw-wasm](https://github.com/colorhythm/libraw-wasm) decodes these fields wrongly. They are used only if the sensor size stored beside them matches the image.

## The list of files

In Chrome and Edge, a dropped file or folder comes with a [handle](https://developer.chrome.com/docs/capabilities/web-apis/file-system-access), a reference that the browser can use to read it again. Handles can't be turned into text, so they can't be in local storage. EXRay keeps them in an [IndexedDB](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API) database named `exray`, with the previews and color samples. It only asks for permission to read. In a test with Chrome 159, a refresh always ended the permission, and the page could ask for it again only after a click.

Safari and Firefox give the page the dropped file itself, which is gone after a refresh.

A preview is made from the values of the decoded image, with at most 16 pixels averaged for each of its own. Its white is the luminance that 97% of these averages stay below. It uses the sRGB curve and doesn't depend on the display settings.

## Histogram

A 32-bit float is stored as an exponent and a mantissa. The exponent gives the stop, and the first ten bits of the mantissa give one of 1,024 bins inside it. No logarithm has to be calculated for a pixel. The bins cover the whole range of 32-bit floats.

Running totals of the bins make the count between any two values a single subtraction, so drawing takes the same time at every zoom. The bins are only used for storage. The window, the marks and the pixels highlighted are compared as values.

## Display

The pixels are kept as 32-bit floats in a WebGL texture. One [fragment shader](https://developer.mozilla.org/en-US/docs/Web/API/WebGL_API) reads them without filtering and applies the window, the conversion and the marks. Moving the window or changing the display mode therefore only draws the image again. The levels and the color conversion of RAW files are different: they change the values, so the image is calculated anew.

[Rebuilt highlights](../raw/highlights.md) are in a second texture, and the shader takes a pixel from it where there is one. The recorded values stay as they are. For the histogram, pixels are counted in three groups: those drawn as recorded, the recorded values of the others, and what is drawn instead of them. The first group plus the second gives the thin line, and the first plus the third gives the curve.

## HDR output

WebGL can't draw brighter than SDR white in current browsers, but [WebGPU](https://www.w3.org/TR/webgpu/#gpucanvastonemappingmode) can. With [HDR](../app/display.md#hdr) on, the same shader draws to 16-bit floats instead of 8-bit integers, and the finished frame is copied to a WebGPU canvas with the tone mapping mode `extended`. There is only one version of the display arithmetic.

Chrome copies the frame on the graphics processor. Safari can't draw floats to a WebGL canvas, so EXRay reads the frame back and uploads it again. This takes longer: about 20 ms instead of 1 ms per frame in a test at 2924 × 1102 pixels in Safari 27 on a Mac.

With HDR off, or in the other display modes, the WebGL canvas is shown directly.
