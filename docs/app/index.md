# The window at a glance

```{figure} ../img/tour.webp
:alt: The EXRay window with numbered marks on its controls
:width: 100%

EXRay with a RAW file open. Some controls appear only for files that need them.
```

**Toolbar**

1. **Files** shows or hides the [list of files](opening.md#list-of-files), which has the buttons to add files and folders. You can also press `O` or [drop them](opening.md) on the page.
2. For RAW files, the **Values** menu, which sets how sensor values become [RGB](../raw/color.md). Beside it is the [**WB**](../raw/color.md#wb) menu for the white balance. With **Rec.709 from sensor sensitivities**, it is replaced by the [**Light**](../raw/color.md#light) menu. For EXR files, the [Layer](viewing.md#parts-and-layers) menu is here, and the Part menu to its left.
3. RAW only: show the [mosaic](../raw/mosaic.md) or the demosaiced image. If the photo has [clipped highlights](../raw/highlights.md), the **Highlights** menu follows.
4. RAW only: the **Levels** menu at the end of this group, which sets the [black level, white level](../raw/levels.md#change-the-levels) and [sensor area](../raw/areas.md). When you change one of them, the button names it.
5. The menu for the [display mode](display.md): **Log₂** (`1`), **Linear** (`2`) or **False color** (`3`). Its button shows the icon of the current one.
6. The options of the display mode, which change with it, the [Screen](display.md#screen-menu) menu and [HDR](display.md#hdr).
7. The menu for the [channel](viewing.md#channels) shown: all colors, luminance or one channel.
8. **Clipping** and **Isolate**, which [mark or dim](marks.md) pixels outside the window.
9. **Color picker** and **Info** open the sidebar with the [color picker](picker.md) or the [file information](info.md). The last button of the group shows or hides it.
10. **Help**, the question mark, has links to this documentation, the [keyboard and mouse](shortcuts.md) page, [troubleshooting](../help/troubleshooting.md) and the source code. They open in a new tab, so your file stays open. Press `?` to go straight to the keyboard shortcuts.

The toolbar stays on one line. When the window is too narrow for it, the names of the menus disappear first, then the name of the file and finally the text on the menu buttons. Hold the cursor over a button to see its full text. Only a very narrow window gets a second line.

**Image**

11. The legend of the colors used for marks.
12. The zoom, the size of the image and, for RAW files, whether the mosaic or the demosaiced image is shown.
13. The sidebar. Drag its left edge to make it wider, and double-click the edge to reset it.

Hold the cursor over the image and the [pixel probe](probe.md) appears in the lower left corner.

**Histogram**

14. The scale of the [value axis](histogram.md#the-value-axis).
15. The scale of the [count axis](histogram.md#the-count-axis).
16. The curves to show.
17. The [window](window.md) as numbers, with the buttons **Auto** and **Full**. **Fit view** zooms the histogram to the data.
18. The overview of the entire range, with a frame around the part shown below it.
19. The [histogram](histogram.md) itself. Drag its top edge to make it higher.
20. Shows or hides the histogram, to leave more room for the image.

Most controls have a tooltip that explains them. Hold the cursor over a button to read it.

## What EXRay remembers

The display settings, the **Values** mode and the **Highlights** you chose for RAW files, the layout and the last choice between **Auto** and **Full** are kept in the browser's local storage and used the next time. In Chrome and Edge, the [list of files](opening.md#list-of-files) is kept as well, with a small preview and the color samples of each file. The images themselves are never stored. [What is stored](opening.md#what-the-list-stores) has the details.
