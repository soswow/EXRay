# What else is in the file?

An EXR can hold much more than one picture. Renderers write separate layers for diffuse light, reflections, depth, normals and motion, which compositors call AOVs or render passes. EXRay has two menus for them in the toolbar, and each appears only when there is something to choose.

- The **Part** menu lists the parts of a multi-part file. Each part is an image with its own size and header.
- The **Layer** menu lists the groups of channels in a part, such as `diffuse.R`, `diffuse.G` and `diffuse.B`, as well as single channels.

## Walk through a stereo render

```{admonition} Try it
:class: tip
Open [multipart.0001.exr](try:Beachball/multipart.0001.exr), a beach ball rendered for the left and the right eye.
```

```{figure} ../img/part-menu.webp
:alt: The Part menu with ten entries such as rgba_right, depth_left and disparityL
:width: 100%

This file has ten parts.
```

The names describe the content: `rgba` is the picture, `depth` the distance from the camera, `forward` the motion to the next frame, and `disparity` the shift between the two eyes.

```{figure} ../img/layers.webp
:alt: The beach ball as a picture, as depth in false color, and as a white mask
:width: 100%

The parts `rgba_right`, `depth_right` and `whitebarmask_left`. A part can cover a smaller area than the others, as the mask does.
```

## Data is treated differently from light

A depth of 200 isn't a brightness. When the channel names suggest that a layer holds something other than light, EXRay treats it as data:

- Y isn't calculated, and its button and curve disappear.
- The colors aren't converted, and nothing is marked as out of gamut.
- The range and the automatic window are based on the channel itself. For three channels, they use the values of all three together.

The **Content** row in the info panel says what the layer was taken for.

```{figure} ../img/depth.webp
:alt: A depth layer in stop bands with the sky marked in blue
:width: 100%

The depth part of [composited.exr](try:v2/Stereo/composited.exr). Each band is twice as far away as the one before it. The sky has a depth of 0, which is below the window.
```

EXRay recognizes these kinds by name, also with the prefixes and suffixes that some renderers add, as in `VRayZDepth` or `Pworld`:

| Kind | Examples of names |
| --- | --- |
| Depth | `Z`, `ZBack`, `depth` |
| Normals | `N`, `Ng`, `normal`, `bumpNormals` |
| Positions | `P`, `Pref`, `position` |
| Motion vectors | `motion`, `mv`, `velocity`, `forward`, `backward` |
| Disparity | `disparity`, `disparityL` |
| Texture coordinates | `uv`, `st` |
| IDs | `id`, `objectId`, `crypto…` ([Cryptomatte](https://github.com/Psyop/Cryptomatte)) |
| Alpha and masks | `A`, `mask`, `matte` |

## Tips for data layers

- **Look at one channel at a time in false color.** The RGB view of a layer with three channels shows their weighted sum there, as if they were colors.
- **Signed data needs the Linear mode.** Log₂ and false color can show only the positive values, and mark the negative ones. The histogram has both.
- **For depth**, use false color. Press **Full** if parts of the scene are marked as outside the window.
- **For normals and motion**, negative values are normal, since they are directions. In **Linear** with the [black point](../app/display.md#black-point) on, you can type a window from −1 to 1 and see both signs.
- **For IDs**, read the probe. It shows whole numbers in full. Values above 16,777,216 can't be held exactly by the 32-bit float that EXRay works with, and the info panel warns you when a layer has any.

## A layer that says where pixels came from

Programs can store anything in a layer. The HDRI below was fused from several sets of exposures with [rawfuse](https://soswow.github.io/rawfuse/), which writes a `source` layer with the number of the set that supplied each pixel.

```{figure} ../img/source-layer.webp
:alt: A false-color map in which most pixels have one color and the sun has others
:width: 100%

The window is set to 1 … 4. Set 1 supplied most of the image, and sets 2 and 3 the sun and its surroundings. Red marks the code 65535, which means that several sets were blended.
```
