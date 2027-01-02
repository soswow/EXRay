# Moving around, channels and layers

## Zoom and pan

| Action | Result |
| --- | --- |
| Mouse wheel or pinch | Zoom in or out around the cursor |
| Drag | Pan |
| Double-click, or `F` | Fit the image to the window |
| `0` | Show one image pixel per screen pixel |
| Drag with the middle button, or with the space bar held | Pan, also when a plain drag does something else |

Pixels are never blended when you zoom in. Each one is a square of a single color, and a thin grid appears between them at high zoom.

When an image is shown smaller than its size, each pixel of the screen shows the one image pixel at that place, and the others are skipped. A single bright pixel can therefore be invisible until you zoom in. The histogram and the counts in the info panel always cover all pixels.

## Channels

The menu with the three colored circles in the toolbar selects what is shown: **RGB**, **Luminance (Y)**, **Red**, **Green**, **Blue** or **Alpha**. Its button shows the letter of the channel while you look at a single one. A single channel is displayed as gray, or in the chosen colormap in false color.

```{figure} ../img/channels.webp
:alt: A photo in color, and its red, green and blue channels in gray
:width: 100%

RGB, R, G and B. The blue channel of the carrots is dark because they reflect little blue light.
```

The menu lists only channels that exist. For a layer with a single channel it has the name of that channel, such as **Z**, in place of the luminance. A single channel named `Y` is taken as luminance. Layers of [data](../guides/layers.md#data-is-treated-differently-from-light) have no luminance.

In the RGB view, colors are converted from the file's primaries to those of the screen. Single channels are shown as they are in the file.

(parts-and-layers)=
## Parts and layers

When a file has several parts or layers, menus for them appear next to the file name. Choosing another one keeps the zoom, the position and the window if possible, so that you can compare layers directly.

The window stays inside the range of the values that exist. If the new layer has very different values, press `A` for the automatic window.

[What else is in the file?](../guides/layers.md) shows how to work with them.
