# The window at a glance

```{figure} ../img/tour.webp
:alt: The EXRay window with numbered marks on its controls
:width: 100%

EXRay with a RAW file open. Some controls appear only for files that need them.
```

**Toolbar**

1. **Open file** (`O`). See [Opening files](opening.md).
2. For RAW files, the **Values** menu, which sets how sensor values become [RGB](../raw/color.md). For EXR files, the [Layer](viewing.md#parts-and-layers) menu is here, and the Part menu to its left.
3. RAW only: show the [mosaic](../raw/mosaic.md) or the demosaiced image.
4. RAW only: the **Levels** menu, which sets the [black level, white level](../raw/levels.md#change-the-levels) and [sensor area](../raw/areas.md). When you change one of them, the button names it.
5. The three [display modes](display.md): **Log₂**, **Linear** and **False color**.
6. The options of the display mode, which change with it, the [Gamut](display.md#screen-gamut) menu and [HDR](display.md#hdr).
7. The [channel](viewing.md#channels) shown: all colors, luminance or one channel.
8. **Clipping** and **Isolate**, which [mark or dim](marks.md) pixels outside the window.
9. **Color picker** and **Info** open the sidebar with the [color picker](picker.md) or the [file information](info.md). The last button shows or hides it.

**Image**

10. The legend of the colors used for marks.
11. The zoom, the size of the image and, for RAW files, whether the mosaic or the demosaiced image is shown.
12. The sidebar. Drag its left edge to make it wider, and double-click the edge to reset it.

Hold the cursor over the image and the [pixel probe](probe.md) appears in the lower left corner.

**Histogram**

13. The scale of the [value axis](histogram.md#the-value-axis).
14. The scale of the [count axis](histogram.md#the-count-axis).
15. The curves to show.
16. The [window](window.md) as numbers, with the buttons **Auto** and **Full**. **Fit view** zooms the histogram to the data.
17. The overview of the entire range, with a frame around the part shown below it.
18. The [histogram](histogram.md) itself. Drag its top edge to make it higher.
19. Shows or hides the histogram, to leave more room for the image.

Most controls have a tooltip that explains them. Hold the cursor over a button to read it.

## What EXRay remembers

The display settings, the layout and the last choice between **Auto** and **Full** are kept in the browser's local storage and used the next time. Color samples are stored there too, by file name. The images themselves are never stored.
