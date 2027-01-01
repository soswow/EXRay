# Supported formats and limits

## OpenEXR

| Feature | Support |
| --- | --- |
| Number formats | `half`, `float` and `uint`, also mixed in one file |
| Channels | Any names, in layers or as single channels |
| Parts | Any number |
| Storage | Scan lines and tiles. For mipmaps and ripmaps, only the full size is shown |
| Compression | NONE, RLE, ZIPS, ZIP, PIZ, PXR24, B44, B44A, DWAA, DWAB |
| Deep images | Flattened: the samples of a pixel are composited from front to back |
| Pixel aspect ratio | Reported, but shown with square pixels |

These can't be opened yet:

- HTJ2K compression
- Files with color channels at reduced resolution (luminance/chroma), except with B44 compression
- Deep images whose channels have different number formats
- Ripmaps and channels with mixed number formats, in combination with B44 or DWA compression

EXRay has its own decoder for the lossless methods and PXR24. The others and deep images are decoded with [three.js](https://threejs.org/). [How OpenEXR interprets deep pixels](https://openexr.com/en/latest/InterpretingDeepPixels.html) describes the flattening.

## Camera RAW

EXRay opens files that the bundled version of [LibRaw](https://www.libraw.org/supported-cameras) can unpack. They have different levels of detail:

| | Canon | Other makers |
| --- | --- | --- |
| Raw integers and mosaic | yes | yes |
| Black and white from LibRaw | yes | yes |
| Black and white from the camera's metadata | yes | only LibRaw's linear_max, if present |
| Camera's own crop | yes | if the file states it, otherwise LibRaw's visible area is shown |
| Noise from the masked border | if the border is usable | if the file has a usable border |

Some cameras have photosites that aren't square, such as the Nikon D1X. EXRay shows them as squares, so the picture looks too wide or too narrow. The info panel gives the true ratio.

These RAW files can't be opened yet:

- Nikon's High Efficiency compression (HE and HE*)
- DNG files with JPEG XL compression

[The mosaic](../raw/mosaic.md#when-the-mosaic-isnt-available) lists the files that have no mosaic.

## Size

The graphics processor limits the width and height of an image, often to 16,384 pixels. A larger image is refused with a message that states the limit.

The decoded image takes 16 bytes per pixel. An image of 8192 × 4096 pixels needs about 540 MB, and more for a moment while it is opened.

## Display

- The picture is drawn in sRGB or [Display P3](../app/display.md#screen-gamut). On HDR screens, the Linear mode can go [above SDR white](../app/display.md#hdr).
- There are no view transforms, OCIO configurations or lookup tables.
- Zoomed out, pixels are skipped and not averaged.

## Browser

EXRay needs [WebGL 2](https://get.webgl.org/webgl2/), WebAssembly and web workers, which current versions of Chrome, Edge, Firefox and Safari have. [HDR](../app/display.md#when-the-button-is-disabled) also needs WebGPU with extended brightness, and is disabled without it.
