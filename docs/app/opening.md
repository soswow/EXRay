# Opening files

```{figure} ../img/empty.webp
:alt: EXRay before a file is opened
:width: 100%

EXRay without a file.
```

## From your computer

Press the folder button, press `O`, or drop a file anywhere on the page. EXRay works with one file at a time, so a new file replaces the one before it.

The file stays on your computer. It is decoded by a [background worker](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API) in the browser, and the page has no server to send it to.

## From a web address

Add `?url=` and the address of an image to the address of EXRay:

```text
https://soswow.github.io/EXRay/?url=https://example.com/render.exr
```

You can send such a link to somebody else, or use it in your own documentation. If the address has a `?`, `&`, `#` or `%` in it, [percent-encode](https://developer.mozilla.org/en-US/docs/Glossary/Percent-encoding) it first.

The other server has to allow this with a [CORS header](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS). GitHub does for the raw files of public repositories. If a server doesn't, the browser blocks the download, and EXRay reports that it couldn't open the file. Download the image and open it from your computer instead.

## What can be opened

- **OpenEXR** images with scan lines or tiles, one or several parts, and any channel names.
- **Camera RAW** files that [LibRaw supports](https://www.libraw.org/supported-cameras), among them CR2, CR3, NEF, ARW, DNG, RAF, ORF, RW2, PEF and X3F.

[Supported formats and limits](../background/formats.md) has the details. EXRay looks at the content of a file rather than its name. Anything that isn't an EXR is handed to LibRaw.

JPEG, PNG and TIFF pictures can't be opened, and neither can Radiance HDR files.

## The first RAW file takes longer

LibRaw is a separate program module that EXRay downloads when you open a RAW file for the first time. A large RAW file also needs memory, as much as 16 bytes for each pixel while it is on screen, or about 400 MB for 24 megapixels. If highlights are [rebuilt](../raw/highlights.md), EXRay keeps 5 more bytes per pixel, about 120 MB, so that other settings can use them again.
