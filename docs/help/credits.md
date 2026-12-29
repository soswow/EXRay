# Credits

## Example images

Most pictures in this documentation show files from [openexr-images](https://github.com/AcademySoftwareFoundation/openexr-images), the test images of the OpenEXR project. They are used under this license:

```{code-block} text
:class: wrap

Copyright (c) 2004, Industrial Light & Magic, a division of Lucasfilm
Entertainment Company Ltd.  Portions contributed and copyright held by
others as indicated.  All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

    * Redistributions of source code must retain the above
      copyright notice, this list of conditions and the following
      disclaimer.

    * Redistributions in binary form must reproduce the above
      copyright notice, this list of conditions and the following
      disclaimer in the documentation and/or other materials provided with
      the distribution.

    * Neither the name of Industrial Light & Magic nor the names of
      any other contributors to this software may be used to endorse or
      promote products derived from this software without specific prior
      written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS
IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO,
THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR
PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR
CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL,
EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO,
PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR
PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF
LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING
NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

The RAW photos and the HDRI of the veranda are by Aleksandr Motsjonov. The public RAW files that the pages link to are in [OpenImageIO-images](https://github.com/AcademySoftwareFoundation/OpenImageIO-images).

## Camera sensitivities

The matrices of the mode [Rec.709 from sensor sensitivities](../raw/color.md#sensor-sensitivities) are calculated from:

- [rawtoaces-data](https://github.com/AcademySoftwareFoundation/rawtoaces-data): camera sensitivities, reflectances, a light and the list of camera aliases. Copyright Contributors to the rawtoaces Project, [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0).
- [rawtoaces](https://github.com/AcademySoftwareFoundation/rawtoaces): the CIE daylight components. Copyright Contributors to the rawtoaces Project, Apache License 2.0.
- CIE 2019, *Colour-matching functions of CIE 1931 standard colorimetric observer*, International Commission on Illumination (CIE), Vienna, AT, [DOI 10.25039/CIE.DS.xvudnb9b](https://doi.org/10.25039/CIE.DS.xvudnb9b), used under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

EXRay contains results calculated from this data and not the spectra themselves. The info panel names the creator of the sensitivities in use, and the laboratory if the file does. The [full notice](code:public/licenses/camera-fits.txt) is published with the app.

## Software

EXRay is free software under the [GPL 3.0](code:LICENSE). It includes the `EXRLoader` of [three.js](https://threejs.org/) (MIT, with parts from OpenEXR under BSD-3-Clause) and [LibRaw](https://www.libraw.org/) (LGPL 2.1 or CDDL 1.0) through [libraw-wasm](https://github.com/colorhythm/libraw-wasm) (MIT).

This site is made with [Sphinx](https://www.sphinx-doc.org/) and the theme [Furo](https://pradyunsg.me/furo/).
