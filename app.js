'use strict';

/* Everything here runs in the browser. Photos and PDFs are held in memory only and are gone when the tab closes. */

const $ = id => document.getElementById(id);
const A4 = { w: 210, h: 297 };
const CARD = { w: 85.6, h: 54 };          // real size of an Aadhaar or PAN card, in mm
const MARGIN = 10, GAP = 8;               // mm
const MAX_SIDE = 2800;                    // px kept from each photo; keeps phone memory in check
const QUALITY = {
  high:   { dpi: 300, jpeg: 0.92 },
  medium: { dpi: 200, jpeg: 0.8 },
  low:    { dpi: 120, jpeg: 0.6 },
};
const PDFJS = new URL('vendor/pdfjs-6.5.438/', document.baseURI).href;
const FULL = () => [[0, 0], [1, 0], [1, 1], [0, 1]];

/* page: { id, combo, stacked, realSize, photos: [photo|null, ...] }
   A page of an uploaded PDF is a photo with sheet: true.
   photo: { src: Blob, rot: 0..3, quad: 4 corners (0..1, on the rotated photo), free, out: { url, w, h } } */
let pages = [];
let nextId = 1;
let busy = false;

// ---------- images ----------

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

const toBlob = (canvas, q) => new Promise((ok, fail) =>
  canvas.toBlob(b => b ? ok(b) : fail(new Error('encode failed')), 'image/jpeg', q));

async function loadImage(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Bakes in the camera's EXIF rotation, limits the size and puts transparent images on white.
async function importPhoto(file) {
  const img = await loadImage(file);
  const k = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
  const c = makeCanvas(img.naturalWidth * k, img.naturalHeight * k);
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, 0, 0, c.width, c.height);
  return photoFrom(c);
}

async function photoFrom(canvas, sheet = false) {
  const src = await toBlob(canvas, 0.94);
  const out = { url: URL.createObjectURL(src), w: canvas.width, h: canvas.height };
  return { src, rot: 0, quad: FULL(), free: false, sheet, out };
}

const isWhole = photo => photo.quad.flat().join() === FULL().flat().join();

async function rotatedCanvas(photo) {
  const img = await loadImage(photo.src);
  const { naturalWidth: w, naturalHeight: h } = img;
  const c = photo.rot % 2 ? makeCanvas(h, w) : makeCanvas(w, h);
  const g = c.getContext('2d', { willReadFrequently: photo.free });
  g.translate(c.width / 2, c.height / 2);
  g.rotate(photo.rot * Math.PI / 2);
  g.drawImage(img, -w / 2, -h / 2);
  return c;
}

// A clockwise quarter turn moves (x, y) to (1 - y, x); the old bottom-left corner becomes the top-left.
const turnQuad = q => [q[3], q[0], q[1], q[2]].map(([x, y]) => [1 - y, x]);

async function renderPhoto(photo) {
  const base = await rotatedCanvas(photo);
  const px = photo.quad.map(([x, y]) => [x * base.width, y * base.height]);
  const cut = photo.free ? straighten(base, px) : cutRect(base, px);
  const url = URL.createObjectURL(await toBlob(cut, 0.94));
  if (photo.out) URL.revokeObjectURL(photo.out.url);
  photo.out = { url, w: cut.width, h: cut.height };
}

function cutRect(base, [[x0, y0], , [x1, y1]]) {
  const c = makeCanvas(x1 - x0, y1 - y0);
  c.getContext('2d').drawImage(base, x0, y0, x1 - x0, y1 - y0, 0, 0, c.width, c.height);
  return c;
}

// Perspective correction: maps every output pixel back into the four-cornered area of the photo.
function straighten(base, [a, b, c, d]) {
  const len = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  const W = Math.max(1, Math.round(Math.max(len(a, b), len(d, c))));
  const H = Math.max(1, Math.round(Math.max(len(a, d), len(b, c))));

  // Homography from the unit square to the quad.
  const sx = a[0] - b[0] + c[0] - d[0], sy = a[1] - b[1] + c[1] - d[1];
  const dx1 = b[0] - c[0], dx2 = d[0] - c[0], dy1 = b[1] - c[1], dy2 = d[1] - c[1];
  const det = dx1 * dy2 - dx2 * dy1;
  const g = (sx * dy2 - dx2 * sy) / det, h = (dx1 * sy - sx * dy1) / det;
  const m = [b[0] - a[0] + g * b[0], d[0] - a[0] + h * d[0], a[0],
             b[1] - a[1] + g * b[1], d[1] - a[1] + h * d[1], a[1]];

  const bw = base.width, bh = base.height;
  const src = base.getContext('2d').getImageData(0, 0, bw, bh).data;
  const out = makeCanvas(W, H), og = out.getContext('2d');
  const image = og.createImageData(W, H), dst = image.data;
  let o = 0;
  for (let y = 0; y < H; y++) {
    const v = (y + 0.5) / H;
    for (let x = 0; x < W; x++, o += 4) {
      const u = (x + 0.5) / W, z = g * u + h * v + 1;
      const fx = Math.min(bw - 1, Math.max(0, (m[0] * u + m[1] * v + m[2]) / z - 0.5));
      const fy = Math.min(bh - 1, Math.max(0, (m[3] * u + m[4] * v + m[5]) / z - 0.5));
      const ix = fx | 0, iy = fy | 0, tx = fx - ix, ty = fy - iy;
      const p = (iy * bw + ix) * 4;
      const r = ix < bw - 1 ? 4 : 0, n = iy < bh - 1 ? bw * 4 : 0;
      for (let k = 0; k < 3; k++) {
        const top = src[p + k] + (src[p + r + k] - src[p + k]) * tx;
        const low = src[p + n + k] + (src[p + n + r + k] - src[p + n + k]) * tx;
        dst[o + k] = top + (low - top) * ty;
      }
      dst[o + 3] = 255;
    }
  }
  og.putImageData(image, 0, 0);
  return out;
}

// ---------- layout, shared by the on-screen preview and the PDF (all in mm) ----------

function layout(page) {
  const only = page.photos[0];
  if (!page.combo && $('pageSize').value === 'photo') {
    const k = A4.w / Math.max(only.out.w, only.out.h);
    const w = only.out.w * k, h = only.out.h * k;
    return { w, h, boxes: [{ x: 0, y: 0, w, h }] };
  }
  if (!page.combo && only.sheet && isWhole(only)) {
    // An uncropped PDF page already has its own margins, so it fills the A4 sheet.
    const W = only.out.w > only.out.h ? A4.h : A4.w, H = A4.w + A4.h - W;
    const k = Math.min(W / only.out.w, H / only.out.h), w = only.out.w * k, h = only.out.h * k;
    return { w: W, h: H, boxes: [{ x: (W - w) / 2, y: (H - h) / 2, w, h }] };
  }
  const cells = [];
  const iw = A4.w - 2 * MARGIN, ih = A4.h - 2 * MARGIN;
  if (!page.combo) {
    cells.push({ x: MARGIN, y: MARGIN, w: iw, h: ih });
  } else {
    const cw = page.realSize ? CARD.w : page.stacked ? iw : (iw - GAP) / 2;
    const ch = page.realSize ? CARD.h : page.stacked ? (ih - GAP) / 2 : ih;
    const x = (A4.w - (page.stacked ? cw : 2 * cw + GAP)) / 2;
    const y = (A4.h - (page.stacked ? 2 * ch + GAP : ch)) / 2;
    for (const i of [0, 1]) {
      cells.push(page.stacked ? { x, y: y + i * (ch + GAP), w: cw, h: ch }
                              : { x: x + i * (cw + GAP), y, w: cw, h: ch });
    }
  }
  const boxes = cells.map((cell, i) => {
    const photo = page.photos[i];
    if (!photo) return cell;
    const k = Math.min(cell.w / photo.out.w, cell.h / photo.out.h);
    const w = photo.out.w * k, h = photo.out.h * k;
    return { x: cell.x + (cell.w - w) / 2, y: cell.y + (cell.h - h) / 2, w, h };
  });
  return { ...A4, boxes };
}

// ---------- page list ----------

function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'aria') n.setAttribute('aria-label', v);
    else if (k === 'key') n.dataset.key = v;
    else n[k] = v;
  }
  n.append(...kids);
  return n;
}

function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg'), use = document.createElementNS(ns, 'use');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', '#i-' + name);
  svg.append(use);
  return svg;
}

function button(key, onclick, label, iconName, showText = true) {
  const b = el('button', { type: 'button', key, onclick, aria: label });
  if (iconName) b.append(icon(iconName));
  if (showText) b.append(label);
  return b;
}

const SIDE = ['ફ્રન્ટ', 'બેક'];

function drawPages() {
  const focused = document.activeElement?.dataset?.key;
  $('pages').replaceChildren(...pages.map(pageCard));
  if (focused) $('pages').querySelector(`[data-key="${focused}"]`)?.focus({ preventScroll: true });
  const ready = pages.filter(p => p.photos.some(Boolean)).length;
  $('openOrder').hidden = pages.length < 2;
  $('empty').hidden = pages.length > 0;
  $('count').textContent = ready ? `${ready} પેજ` : 'કોઈ પેજ નથી';
  $('download').disabled = !ready || busy;
}

function pageCard(page, i) {
  const { w, h, boxes } = layout(page);
  const sheet = el('div', { className: 'sheet' });
  sheet.style.aspectRatio = `${w} / ${h}`;
  boxes.forEach((box, s) => {
    const photo = page.photos[s];
    const side = page.combo ? SIDE[s] + ' ' : '';
    let node;
    if (photo) {
      node = button(`${page.id}-photo${s}`, () => openCrop(photo), side + 'ફોટો ક્રોપ કરો', null, false);
      node.className = 'photo';
      node.append(el('img', { src: photo.out.url, alt: '' }));
    } else {
      node = el('div', { className: 'slot' }, SIDE[s], el('div', {},
        button(`${page.id}-pick${s}`, () => pickFor(page, s, false), SIDE[s] + ' ફોટો પસંદ કરો', 'photo', false),
        button(`${page.id}-cam${s}`, () => pickFor(page, s, true), SIDE[s] + ' ફોટો પાડો', 'camera', false)));
    }
    Object.assign(node.style, {
      left: box.x / w * 100 + '%', top: box.y / h * 100 + '%',
      width: box.w / w * 100 + '%', height: box.h / h * 100 + '%',
    });
    sheet.append(node);
  });

  const key = name => `${page.id}-${name}`;
  const move = d => () => { pages.splice(i, 1); pages.splice(i + d, 0, page); drawPages(); };
  const prev = button(key('prev'), move(-1), 'પેજ ઉપર લો', 'up', false);
  const next = button(key('next'), move(1), 'પેજ નીચે લો', 'dn', false);
  prev.disabled = i === 0;
  next.disabled = i === pages.length - 1;

  const act = el('div', { className: 'act' });
  if (page.combo) {
    page.photos.forEach((photo, s) => photo &&
      act.append(button(key('crop' + s), () => openCrop(photo), SIDE[s] + ' ક્રોપ', 'crop')));
    act.append(
      button(key('stack'), () => { page.stacked = !page.stacked; drawPages(); },
        page.stacked ? 'બાજુ-બાજુમાં ગોઠવો' : 'ઉપર-નીચે ગોઠવો'));
    if (page.photos.every(Boolean)) {
      act.append(button(key('real'), () => { page.realSize = !page.realSize; drawPages(); },
        page.realSize ? 'મોટી સાઇઝ કરો' : 'અસલ કાર્ડ સાઇઝ કરો'));
      act.append(button(key('split'), () => {
        pages.splice(i, 1, ...page.photos.map(p => newPage([p])));
        drawPages();
      }, 'અલગ પેજ કરો'));
    }
  } else {
    act.append(
      button(key('crop0'), () => openCrop(page.photos[0]), 'ક્રોપ', 'crop'),
      button(key('turn'), () => work(async () => {
        const p = page.photos[0];
        p.rot = (p.rot + 1) % 4;
        p.quad = turnQuad(p.quad);
        await renderPhoto(p);
      }), 'ફેરવો', 'rotate'));
    const after = pages[i + 1];
    if (after && !after.combo) {
      act.append(button(key('join'), () => {
        pages.splice(i, 2, newPage([page.photos[0], after.photos[0]], true));
        drawPages();
      }, 'પછીના પેજ સાથે જોડો', 'cards'));
    }
  }

  return el('li', {},
    el('div', { className: 'num' }, `પેજ ${i + 1}`,
      el('div', {}, prev, next, button(key('del'), () => removePage(page), 'પેજ કાઢી નાખો', 'trash', false))),
    sheet, act);
}

const newPage = (photos, combo = false) => ({ id: nextId++, combo, stacked: true, realSize: false, photos });

function removePage(page) {
  const at = pages.indexOf(page);
  pages.splice(at, 1);
  drawPages();
  toast('પેજ કાઢી નાખ્યું', {
    undo() { pages.splice(Math.min(at, pages.length), 0, page); drawPages(); },
    expire() { page.photos.forEach(p => p && URL.revokeObjectURL(p.out.url)); },
  });
}

// ---------- adding photos ----------

let onPicked = null;

function pick(input, fn) {
  onPicked = fn;
  input.value = '';
  input.click();
}

for (const input of [$('pickMany'), $('pickCamera'), $('pickPdf')]) {
  input.onchange = () => { const files = [...input.files]; if (files.length) onPicked(files); };
}

function addFiles(files, place) {
  return work(async () => {
    let failed = 0;
    for (const [n, file] of files.entries()) {
      if (files.length > 1) toast(`ફોટો ${n + 1} / ${files.length} ઉમેરાય છે…`);
      try {
        place(await importPhoto(file));
        drawPages();
      } catch (e) {
        console.error(e);
        failed++;
      }
    }
    if (failed) toast(`${failed} ફાઇલ ખૂલી નહીં. JPG કે PNG ફોટો પસંદ કરો.`);
    else if (files.length > 1) toast(`${files.length} ફોટા ઉમેરાયા`);
  });
}

const addSingles = files => addFiles(files, photo => pages.push(newPage([photo])));

// If more photos are chosen than there are empty sides, the rest become pages of their own.
const pickFor = (page, side, camera) => pick($(camera ? 'pickCamera' : 'pickMany'), files =>
  addFiles(files, photo => {
    const s = page.photos[side] ? page.photos.indexOf(null) : side;
    if (s >= 0) page.photos[s] = photo;
    else pages.push(newPage([photo]));
  }));

// ---------- uploaded PDFs ----------

let pdfjs = null;

async function loadPdfjs() {
  if (!pdfjs) {
    const lib = await import(PDFJS + 'pdf.min.mjs');
    lib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.mjs';
    pdfjs = lib;
  }
  return pdfjs;
}

// Resolves to the password, or null when the person cancels.
function askPassword(fileName, wrong) {
  const box = $('password'), input = $('passwordInput');
  $('passwordFile').textContent = fileName;
  $('passwordWrong').hidden = !wrong;
  $('passwordShow').checked = false;
  input.type = 'password';
  input.value = '';
  document.body.inert = false;   // a dialog inside an inert body cannot be used
  $('toast').hidden = true;
  box.returnValue = '';
  box.showModal();
  input.focus();
  return new Promise(ok => {
    box.onclose = () => {
      document.body.inert = busy;
      const value = input.value;
      input.value = '';
      ok(box.returnValue === 'ok' ? value : null);
    };
  });
}
$('password').querySelector('form').onsubmit = e => { e.preventDefault(); $('password').close('ok'); };
$('passwordCancel').onclick = () => $('password').close('');
$('passwordShow').onchange = e => { $('passwordInput').type = e.target.checked ? 'text' : 'password'; };

async function importPdf(file) {
  const lib = await loadPdfjs();
  const task = lib.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    cMapUrl: PDFJS + 'cmaps/',
    iccUrl: PDFJS + 'iccs/',
    standardFontDataUrl: PDFJS + 'standard_fonts/',
    wasmUrl: PDFJS + 'wasm/',
    disableWorkerRendering: true,
  });
  let cancelled = false;
  task.onPassword = async (retry, reason) => {
    const value = await askPassword(file.name, reason === lib.PasswordResponses.INCORRECT_PASSWORD);
    if (value === null) {
      cancelled = true;
      task.destroy();
    } else {
      toast('PDF ખૂલે છે…');
      retry(value);
    }
  };
  try {
    const doc = await task.promise;
    for (let n = 1; n <= doc.numPages; n++) {
      toast(`PDF પેજ ${n} / ${doc.numPages} ઉમેરાય છે…`);
      const page = await doc.getPage(n);
      const size = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: MAX_SIDE / Math.max(size.width, size.height) });
      const canvas = makeCanvas(viewport.width, viewport.height);
      await page.render({ canvas, viewport, background: '#fff' }).promise;
      pages.push(newPage([await photoFrom(canvas, true)]));
      canvas.width = canvas.height = 0;   // frees the memory at once on iPhones
      page.cleanup();
    }
    return doc.numPages;
  } catch (e) {
    if (cancelled) return 0;
    throw e;
  } finally {
    await task.destroy();
  }
}

const addPdfs = files => work(async () => {
  let added = 0, failed = 0;
  toast('PDF ખૂલે છે…');
  for (const file of files) {
    const before = pages.length;
    try {
      added += await importPdf(file);
    } catch (e) {
      console.error(e);
      failed++;
      added += pages.length - before;
    }
    drawPages();
  }
  const done = added ? `${added} પેજ ઉમેરાયા. ` : '';
  if (failed) toast(`${done}${failed} PDF પૂરી ખૂલી નહીં. ફાઇલ બરાબર છે કે નહીં તે તપાસો.`);
  else toast(done || 'PDF ઉમેરી નથી');
});

async function work(fn) {
  if (busy) return;
  busy = true;
  const key = document.activeElement?.dataset?.key;   // inert drops the focus, so put it back after
  document.body.inert = true;
  $('download').disabled = true;
  try {
    await fn();
  } catch (e) {
    console.error(e);
    toast('કંઈક ખોટું થયું. ફરી પ્રયત્ન કરો.');
  } finally {
    busy = false;
    document.body.inert = false;
    drawPages();
    if (key) $('pages').querySelector(`[data-key="${key}"]`)?.focus({ preventScroll: true });
  }
}

// ---------- PDF ----------

async function buildPdf() {
  const { dpi, jpeg } = QUALITY[$('quality').value];
  const { jsPDF } = window.jspdf;
  let doc = null;
  for (const page of pages.filter(p => p.photos.some(Boolean))) {
    const { w, h, boxes } = layout(page);
    const orientation = w > h ? 'l' : 'p';
    if (doc) doc.addPage([w, h], orientation);
    else doc = new jsPDF({ unit: 'mm', format: [w, h], orientation });
    for (const [i, photo] of page.photos.entries()) {
      if (!photo) continue;
      const box = boxes[i];
      const img = new Image();
      img.src = photo.out.url;
      await img.decode();
      const k = Math.min(1, box.w / 25.4 * dpi / photo.out.w);
      const c = makeCanvas(photo.out.w * k, photo.out.h * k);
      const g = c.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, 0, 0, c.width, c.height);
      const bytes = new Uint8Array(await (await toBlob(c, jpeg)).arrayBuffer());
      doc.addImage(bytes, 'JPEG', box.x, box.y, box.w, box.h);
    }
  }
  return doc.output('blob');
}

const sizeText = n => n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : `${(n / 1e6).toFixed(1)} MB`;

$('download').onclick = () => work(async () => {
  toast('PDF બને છે…');
  const blob = await buildPdf();
  const name = $('fileName').value.trim().replace(/[\\/:*?"<>|]+/g, '-').replace(/\.pdf$/i, '') || 'documents';
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: name + '.pdf' });
  document.body.append(a);
  document.body.inert = false;
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  toast(`${name}.pdf તૈયાર છે (${sizeText(blob.size)})`);
});

// ---------- crop screen ----------

let crop = null;   // { photo, draft, base, view: {x, y, w, h}, drag }
const MIN = 0.04;  // smallest crop, as a share of the photo's side

async function openCrop(photo) {
  if (busy || crop) return;
  await work(async () => {
    const draft = { src: photo.src, rot: photo.rot, quad: photo.quad.map(p => [...p]), free: photo.free };
    crop = { photo, draft, base: await rotatedCanvas({ ...draft, free: false }), view: null, drag: null };
  });
  if (!crop) return;
  $('crop').showModal();
  history.pushState({ crop: true }, '');   // lets the phone's Back button close this screen
  fitCrop();
}

const closeScreen = () => history.back();

window.addEventListener('popstate', () => {
  crop = null;
  for (const id of ['crop', 'order']) if ($(id).open) $(id).close();
});
for (const id of ['crop', 'order']) {
  $(id).addEventListener('cancel', e => { e.preventDefault(); closeScreen(); });
}

function fitCrop() {
  if (!crop) return;
  const { base } = crop, stage = $('stage').getBoundingClientRect(), pad = 26;
  const k = Math.min((stage.width - 2 * pad) / base.width, (stage.height - 2 * pad) / base.height);
  const w = base.width * k, h = base.height * k;
  crop.view = { x: (stage.width - w) / 2, y: (stage.height - h) / 2, w, h };
  const c = $('cropCanvas'), dpr = Math.min(2, window.devicePixelRatio || 1);
  c.width = w * dpr;
  c.height = h * dpr;
  Object.assign(c.style, { left: crop.view.x + 'px', top: crop.view.y + 'px', width: w + 'px', height: h + 'px' });
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(base, 0, 0, c.width, c.height);
  drawCrop();
}
window.addEventListener('resize', fitCrop);

const toScreen = ([x, y]) => [crop.view.x + x * crop.view.w, crop.view.y + y * crop.view.h];
const mid = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];

// Handles 0-3 are corners; 4-7 are the middles of the top, right, bottom and left edges.
const handleElements = Array.from({ length: 8 }, (_, i) => {
  const make = cls => {
    const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    c.setAttribute('class', cls);
    c.setAttribute('r', cls === 'hit' ? 24 : i < 4 ? 10 : 7);
    if (cls === 'hit') c.dataset.handle = i;
    return c;
  };
  return [make('dot'), make('hit')];
});
// Corners go last, on top, so they win where touch areas overlap on a small crop.
$('handles').append(...handleElements.slice(4).flat(), ...handleElements.slice(0, 4).flat());

function drawCrop() {
  const { draft, view, drag } = crop;
  const pts = draft.quad.map(toScreen);
  const all = [...pts, ...pts.map((p, i) => mid(p, pts[(i + 1) % 4]))];
  handleElements.forEach((pair, i) => pair.forEach(c => {
    c.setAttribute('cx', all[i][0]);
    c.setAttribute('cy', all[i][1]);
  }));
  $('quad').setAttribute('points', pts.join(' '));
  $('shade').setAttribute('d', `M${view.x} ${view.y}h${view.w}v${view.h}h${-view.w}zM${pts.join('L')}z`);
  $('modeRect').setAttribute('aria-pressed', !draft.free);
  $('modeQuad').setAttribute('aria-pressed', draft.free);

  const loupe = $('loupe');
  loupe.hidden = !(drag && drag.handle < 4);
  if (!loupe.hidden) {
    // Shows what is under the finger, on the far side of the screen.
    const [x, y] = draft.quad[drag.handle], { base } = crop, g = loupe.getContext('2d');
    const span = 60 * base.width / view.w;
    g.fillStyle = '#000';
    g.fillRect(0, 0, 120, 120);
    g.drawImage(base, x * base.width - span / 2, y * base.height - span / 2, span, span, 0, 0, 120, 120);
    g.strokeStyle = '#c62d1a';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(60, 45); g.lineTo(60, 75); g.moveTo(45, 60); g.lineTo(75, 60);
    g.stroke();
    const onLeft = view.x + x * view.w < $('stage').clientWidth / 2;
    loupe.style.left = onLeft ? 'auto' : '8px';
    loupe.style.right = onLeft ? '8px' : 'auto';
  }
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// True while the corners keep their order and the shape neither folds over nor collapses.
function validQuad(q) {
  return q.every((p, i) => {
    const a = q[(i + 1) % 4], b = q[(i + 2) % 4];
    return (a[0] - p[0]) * (b[1] - a[1]) - (a[1] - p[1]) * (b[0] - a[0]) > MIN * MIN;
  });
}

function dragQuad(start, handle, dx, dy, free) {
  const q = start.map(p => [...p]);
  if (handle === 'all') {
    const xs = q.map(p => p[0]), ys = q.map(p => p[1]);
    dx = clamp(dx, -Math.min(...xs), 1 - Math.max(...xs));
    dy = clamp(dy, -Math.min(...ys), 1 - Math.max(...ys));
    return q.map(([x, y]) => [x + dx, y + dy]);
  }
  if (free) {
    const moved = handle < 4 ? [handle] : [handle - 4, (handle - 3) % 4];
    for (const i of moved) {
      if (handle < 4 || handle % 2) q[i][0] = clamp(q[i][0] + dx, 0, 1);
      if (handle < 4 || handle % 2 === 0) q[i][1] = clamp(q[i][1] + dy, 0, 1);
    }
    return validQuad(q) ? q : null;
  }
  let [x0, y0] = q[0], [x1, y1] = q[2];
  if ([0, 3, 7].includes(handle)) x0 = clamp(x0 + dx, 0, x1 - MIN);
  if ([1, 2, 5].includes(handle)) x1 = clamp(x1 + dx, x0 + MIN, 1);
  if ([0, 1, 4].includes(handle)) y0 = clamp(y0 + dy, 0, y1 - MIN);
  if ([2, 3, 6].includes(handle)) y1 = clamp(y1 + dy, y0 + MIN, 1);
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}

const overlay = $('overlay');
overlay.addEventListener('pointerdown', e => {
  if (!crop || crop.drag) return;
  const h = e.target.dataset.handle;
  if (h === undefined && e.target.id !== 'quad') return;
  overlay.setPointerCapture(e.pointerId);
  crop.drag = {
    id: e.pointerId, handle: h === undefined ? 'all' : Number(h),
    x: e.clientX, y: e.clientY, start: crop.draft.quad,
  };
  drawCrop();
});
overlay.addEventListener('pointermove', e => {
  const d = crop?.drag;
  if (!d || d.id !== e.pointerId) return;
  const q = dragQuad(d.start, d.handle, (e.clientX - d.x) / crop.view.w, (e.clientY - d.y) / crop.view.h, crop.draft.free);
  if (q) crop.draft.quad = q;
  drawCrop();
});
for (const type of ['pointerup', 'pointercancel']) {
  overlay.addEventListener(type, e => {
    if (crop?.drag?.id !== e.pointerId) return;
    crop.drag = null;
    drawCrop();
  });
}

$('modeQuad').onclick = () => { crop.draft.free = true; drawCrop(); };
$('modeRect').onclick = () => {
  const xs = crop.draft.quad.map(p => p[0]), ys = crop.draft.quad.map(p => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  crop.draft.free = false;
  crop.draft.quad = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  drawCrop();
};
$('cropReset').onclick = () => { crop.draft.quad = FULL(); drawCrop(); };
$('cropCancel').onclick = closeScreen;
$('cropRotate').onclick = () => {
  const old = crop.base, c = makeCanvas(old.height, old.width), g = c.getContext('2d');
  g.translate(c.width, 0);
  g.rotate(Math.PI / 2);
  g.drawImage(old, 0, 0);
  crop.base = c;
  crop.draft.rot = (crop.draft.rot + 1) % 4;
  crop.draft.quad = turnQuad(crop.draft.quad);
  fitCrop();
};
$('cropDone').onclick = () => {
  const { photo, draft } = crop;
  closeScreen();
  work(async () => {
    Object.assign(photo, draft);
    await renderPhoto(photo);
  });
};

// ---------- page order screen ----------

function orderRow(page) {
  const thumb = el('div', { className: page.combo ? 'thumb two' : 'thumb' },
    ...page.photos.filter(Boolean).map(p => el('img', { src: p.out.url, alt: '' })));
  const row = el('li', {}, thumb, el('b'));
  const step = d => () => {
    const other = d < 0 ? row.previousElementSibling : row.nextElementSibling;
    if (!other) return;
    // Moving the neighbour, not this row, keeps the focus and any drag on this row alive.
    if (d < 0) row.after(other); else row.before(other);
    saveOrder();
    row.scrollIntoView({ block: 'nearest' });
  };
  const grip = button('', null, 'ખેંચીને ખસેડો', 'grip', false);
  grip.className = 'grip';
  grip.tabIndex = -1;   // keyboard users have the arrows
  grip.onpointerdown = e => startRowDrag(e, row, grip);
  row.append(button('', step(-1), 'ઉપર લો', 'up', false), button('', step(1), 'નીચે લો', 'dn', false), grip);
  row.page = page;
  return row;
}

function saveOrder() {
  const rows = [...$('orderList').children];
  pages = rows.map(r => r.page);
  rows.forEach((r, i) => {
    r.querySelector('b').textContent = `પેજ ${i + 1}`;
    const [up, down] = r.querySelectorAll('button');
    up.disabled = i === 0;
    down.disabled = i === rows.length - 1;
  });
}

function startRowDrag(e, row, grip) {
  if (e.button) return;
  e.preventDefault();
  const list = $('orderList');
  let y = e.clientY, active = true;
  grip.setPointerCapture(e.pointerId);
  row.classList.add('held');
  grip.onpointermove = m => { y = m.clientY; };
  grip.onpointerup = grip.onpointercancel = () => {
    active = false;
    grip.onpointermove = grip.onpointerup = grip.onpointercancel = null;
    row.classList.remove('held');
  };
  const tick = () => {
    const box = list.getBoundingClientRect(), edge = 48;
    if (y < box.top + edge) list.scrollTop -= 8;
    else if (y > box.bottom - edge) list.scrollTop += 8;
    const middle = r => { const b = r.getBoundingClientRect(); return b.top + b.height / 2; };
    let moved = false, other;
    while ((other = row.previousElementSibling) && y < middle(other)) { row.after(other); moved = true; }
    while ((other = row.nextElementSibling) && y > middle(other)) { row.before(other); moved = true; }
    if (moved) saveOrder();
    if (active) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

$('openOrder').onclick = () => {
  if (busy) return;
  $('orderList').replaceChildren(...pages.map(orderRow));
  saveOrder();
  $('order').showModal();
  history.pushState({ order: true }, '');
};
$('orderDone').onclick = closeScreen;
$('order').addEventListener('close', () => { $('orderList').replaceChildren(); drawPages(); });

// ---------- messages ----------

let toastTimer, toastExpire;

function toast(text, { undo, expire } = {}) {
  const box = $('toast'), [label, btn] = box.children;
  clearTimeout(toastTimer);
  toastExpire?.();
  toastExpire = expire;
  label.textContent = text;
  btn.hidden = !undo;
  btn.onclick = () => { toastExpire = null; box.hidden = true; undo(); };
  box.hidden = false;
  toastTimer = setTimeout(() => { box.hidden = true; toastExpire?.(); toastExpire = null; }, 6000);
}

// ---------- start ----------

$('addPhotos').onclick = () => pick($('pickMany'), addSingles);
$('addPdf').onclick = () => pick($('pickPdf'), addPdfs);
$('addCamera').onclick = () => pick($('pickCamera'), addSingles);
$('addCombo').onclick = () => {
  pages.push(newPage([null, null], true));
  drawPages();
  $('pages').lastElementChild.scrollIntoView({ block: 'center' });
};
$('pageSize').onchange = drawPages;
$('settings').onsubmit = e => e.preventDefault();
window.addEventListener('beforeunload', e => { if (pages.some(p => p.photos.some(Boolean))) e.preventDefault(); });
drawPages();
