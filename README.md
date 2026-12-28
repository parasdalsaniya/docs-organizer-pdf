# Docs Organizer & PDF

Turn photos of documents (Aadhaar, PAN, certificates, anything) into one PDF, right in the browser.

**Live:** https://parasdalsaniya.github.io/docs-organizer-pdf/

- Every photo becomes one page. Add from the gallery or the camera, reorder, rotate, delete.
- Crop with a plain rectangle, or drag the four corners to straighten a photo taken at an angle.
- **Front + back**: put both sides of a card on one page, stacked or side by side, large or at the real card size (85.6 × 54 mm).
- Join two pages into one, or split them again.
- Choose the page size, quality and file name, then download the PDF.

## Privacy

Photos never leave the device. There is no server, no analytics and no storage, and the page's
Content-Security-Policy (`connect-src 'none'`) stops it from making network requests with your data.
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
- [Mukta Vaani](https://github.com/EkType/Mukta) (SIL Open Font License), in `fonts/`
