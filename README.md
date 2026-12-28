# Docs Organizer & PDF

Turn photos of documents (Aadhaar, PAN, certificates, anything) into one PDF, right in the browser.

**Live:** https://parasdalsaniya.github.io/docs-organizer-pdf/

- Every photo becomes one page. Add from the gallery or the camera, reorder, rotate, delete.
- **Open an existing PDF** (password-protected ones too): its pages join the list, where you can crop, rotate,
  delete, reorder or combine them with photos. PDF pages become images, so their text can no longer be selected.
- Change the page order by dragging, or with the up and down arrows.
- Crop with a plain rectangle, or drag the four corners to straighten a photo taken at an angle.
- **Front + back**: put both sides of a card on one page, stacked or side by side, large or at the real card size (85.6 × 54 mm).
- On a computer, drag files in: drop a photo on a page to put it on that page, or elsewhere to add new pages.
- Change or remove any photo, and swap the front and back of a card.
- Join two pages into one, or split them again.
- **Border slider**, 0 to 40 mm, for one page or all of them. With two photos on a page it sets the space around both.
- **Light**: new photos get Auto light, which evens out shadows and whitens the paper. Each page, or all pages, can
  also use the original, grayscale or black and white, with a brightness slider.
- Choose A4 with the whole photo, A4 filled by the photo (its edges may be cut), or a page shaped like the photo.
- Choose the quality and file name, then download the PDF.
- Download pages as JPG images that look just like the PDF pages: one page, all of them separately, or in one ZIP.

## Privacy

Photos and PDFs never leave the device. There is no server, no analytics and no storage, and the page's
Content-Security-Policy (`connect-src 'self'`) stops it from contacting any other site; it only loads its own files.
Reloading or closing the tab clears everything.

**Never commit real ID documents to this repository.**

## Run it locally

Plain HTML, CSS and JavaScript with no build step:

```sh
python3 -m http.server 8000
```

Then open http://localhost:8000.

## Third-party files

- [jsPDF](https://github.com/parallax/jsPDF) 4.2.1 (MIT), in `vendor/`
- [PDF.js](https://github.com/mozilla/pdf.js) 6.5.438 (Apache 2.0), in `vendor/`
- [Mukta Vaani](https://github.com/EkType/Mukta) (SIL Open Font License), in `fonts/`
