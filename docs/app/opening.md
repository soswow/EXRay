# Opening files

```{figure} ../img/empty.webp
:alt: EXRay before a file is opened
:width: 100%

EXRay without a file.
```

## From your computer

Drop files and folders anywhere on the page, or press `O` to choose files. If there are several files, EXRay adds them all to the [list of files](#list-of-files) and opens the first. It shows one file at a time.

Your files stay on your computer. They are decoded by a [background worker](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API) in the browser, and the page has no server to send them to.

(list-of-files)=
## The list of files

```{figure} ../img/files.webp
:alt: The list of files with two single files and an open folder, beside a picture from that folder
:width: 100%

Two single files, and a folder with more. Files that you opened have a small preview.
```

Everything you open from your computer appears in a list on the left, so that you can return to it with a click. The button at the left end of the toolbar shows or hides the list. Drag its right edge to make it wider, and double-click the edge to reset it.

- **Files** can also be added with the button that shows a page with a plus. They keep their place in the list, wherever they are on your disk. EXRay reads a file again each time you click it, so you see its latest version.
- **Folders** show their subfolders and the files that EXRay can open, judged by the end of the name. New files appear when you return to the browser window. To add one, drop it or press the folder with the plus. Safari and Firefox don't have that button.
- The up and down arrow keys move through the list, and `Enter` opens a file or folder.
- The × beside an entry removes it from the list, and the trash button removes all of them. Previews and color samples of these files are deleted too. Your files aren't touched, because EXRay never writes to your disk.

A file that was moved, renamed or deleted is crossed out when you click it. Drop it again from its new place.

### After a refresh

Chrome and Edge remember the list. They don't let a page read your disk again just like that, though: after each refresh, the browser asks for permission when you first click a file or folder. To return to the file you had open, press **Reopen**.

Chrome's question says "View and edit files", but EXRay asks only to read them. Chrome [shows the same text](https://github.com/chromium/chromium/blob/main/chrome/browser/ui/views/file_system_access/file_system_access_restore_permission_bubble_view.cc) whichever access a page had before. In a test with Chrome 159, a dropped file or folder could be read, and the browser would have had to ask again before any change to it.

If the browser offers [**Allow on every visit**](https://developer.chrome.com/blog/persistent-permissions-for-the-file-system-access-api) and you choose it, it stops asking, and the last file opens by itself after a refresh. You can take the permission back in the browser's settings for the site.

Safari and Firefox [can't remember files](https://caniuse.com/mdn-api_datatransferitem_getasfilesystemhandle), so the list is empty after a refresh.

(what-the-list-stores)=
### What is stored

For each entry, the browser's database on your computer keeps a reference to the file or folder, which is only useful in this browser. For each file you opened, it also keeps a preview of at most 128 pixels and your [color samples](picker.md#keep-and-remove-samples). The image itself is never stored. Use the trash button to delete all of this.

Browsers separate websites by domain, not by folder. Other pages on `soswow.github.io`, which are projects by the author of EXRay, could therefore technically read this database, and also the files and folders while the permission lasts. If you don't want that, don't choose **Allow on every visit**, and clear the list when you are done.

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
