'use strict';

/* Everything here runs in the browser. Photos and PDFs are held in memory only and are gone when the tab closes. */

const $ = id => document.getElementById(id);
const A4 = { w: 210, h: 297 };
const CARD = { w: 85.6, h: 54 };          // real size of an Aadhaar or PAN card, in mm
const MARGIN = 10;                        // usual border on A4, in mm
const MAX_SIDE = 2800;                    // px kept from each photo; keeps phone memory in check
const QUALITY = {
  high:   { dpi: 300, jpeg: 0.92 },
  medium: { dpi: 200, jpeg: 0.8 },
  low:    { dpi: 120, jpeg: 0.6 },
};
const PDFJS = new URL('vendor/pdfjs-6.5.438/', document.baseURI).href;
const FULL = () => [[0, 0], [1, 0], [1, 1], [0, 1]];

/* page: { id, combo, stacked, realSize, border: mm or null, photos: [photo|null, ...] }
   A page of an uploaded PDF is a photo with sheet: true.
   photo: { src: Blob, rot: 0..3, quad: 4 corners (0..1, on the rotated photo), free,
            look: { mode, level }, out: { url, w, h } } */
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
  // PDF pages are usually clean already, so they keep their look unless one was chosen for all pages.
  const look = sheet && !lookChosen ? { mode: 'none', level: 0 } : { ...lookForAll };
  const shown = light(canvas, look) ? await toBlob(canvas, 0.94) : src;
  const out = { url: URL.createObjectURL(shown), w: canvas.width, h: canvas.height };
  return { src, rot: 0, quad: FULL(), free: false, sheet, look, out };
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
  light(cut, photo.look);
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

// ---------- light ----------

let lookForAll = { mode: 'auto', level: 0 };   // new photos get this
let lookChosen = false;                        // true once the person has set it

/* How bright the paper is across the photo, as a coarse grid of luminance (0..255). Each cell takes its bright
   pixels; dark areas smaller than about a third of the photo, such as a portrait, do not count as shadow. */
function paperLight(d, W, H) {
  const cell = Math.max(W, H) / 24;
  const gw = Math.max(2, Math.round(W / cell)), gh = Math.max(2, Math.round(H / cell));
  const step = Math.max(1, Math.round(cell / 24));
  const hist = new Uint32Array(gw * gh * 256), total = new Uint32Array(gw * gh);
  for (let y = 0; y < H; y += step) {
    const gy = Math.min(gh - 1, y * gh / H | 0);
    for (let x = 0; x < W; x += step) {
      const p = (y * W + x) * 4, c = gy * gw + Math.min(gw - 1, x * gw / W | 0);
      hist[c * 256 + (d[p] * 77 + d[p + 1] * 150 + d[p + 2] * 29 >> 8)]++;
      total[c]++;
    }
  }
  let grid = Float32Array.from(total, (n, c) => {
    let v = 255;
    for (let left = n * 0.1; v > 0 && (left -= hist[c * 256 + v]) > 0;) v--;
    return v;
  });
  const spread = (r, fn) => {
    grid = grid.map((_, c) => {
      const cx = c % gw, cy = c / gw | 0, near = [];
      for (let y = Math.max(0, cy - r); y <= Math.min(gh - 1, cy + r); y++) {
        for (let x = Math.max(0, cx - r); x <= Math.min(gw - 1, cx + r); x++) near.push(grid[y * gw + x]);
      }
      return fn(near);
    });
  };
  const mean = a => a.reduce((n, v) => n + v, 0) / a.length;
  // Widen the bright cells, then shrink them back: text and pictures get covered, shadow edges stay in place.
  spread(3, a => Math.max(...a));
  spread(3, a => Math.min(...a));
  spread(1, mean);
  spread(1, mean);
  // The average colour of the pixels that are about as bright as the paper around them.
  const sum = [0, 0, 0];
  for (let y = 0; y < H; y += step) {
    for (let x = 0; x < W; x += step) {
      const p = (y * W + x) * 4, paper = grid[(y * gh / H | 0) * gw + (x * gw / W | 0)];
      if (d[p] * 77 + d[p + 1] * 150 + d[p + 2] * 29 > 0.9 * 256 * paper) for (const k of [0, 1, 2]) sum[k] += d[p + k];
    }
  }
  // Corrects yellow indoor light well, but blue only a little, since cards such as PAN really are blue.
  const grey = (sum[0] + sum[1] + sum[2]) / 3;
  const tint = sum.map((v, k) => Math.min(k === 2 ? 1.25 : 1.06, Math.max(0.9, v ? grey / v : 1)));
  return { grid, gw, gh, tint };
}

// Evens out shadows and brightens the paper, in place. Returns false when there is nothing to change.
function light(canvas, { mode, level }) {
  if (mode === 'none' && !level) return false;
  const W = canvas.width, H = canvas.height;
  const g = canvas.getContext('2d'), image = g.getImageData(0, 0, W, H), d = image.data;
  const gamma = 2 ** (-level / 50);
  if (mode === 'none') {
    const curve = Uint8ClampedArray.from({ length: 256 }, (_, v) => 255 * (v / 255) ** gamma + 0.5);
    for (let p = 0; p < d.length; p += 4) for (let k = 0; k < 3; k++) d[p + k] = curve[d[p + k]];
    g.putImageData(image, 0, 0);
    return true;
  }

  const { grid, gw, gh, tint } = paperLight(d, W, H);
  // Output tone for a pixel, by its share of the paper's brightness (0..1.5 in 1/1000 steps).
  const [lo, hi] = mode === 'bw' ? [0.5, 0.82] : [0.1, 0.94];
  const tone = Uint8ClampedArray.from({ length: 1501 }, (_, i) => {
    const t = Math.min(1, Math.max(0, (i / 1000 - lo) / (hi - lo)));
    const s = t * t * (3 - 2 * t);
    return 255 * (mode === 'bw' ? s : 0.65 * t + 0.35 * s) ** gamma + 0.5;
  });
  for (let y = 0, p = 0; y < H; y++) {
    const fy = Math.min(gh - 1, Math.max(0, (y + 0.5) * gh / H - 0.5)), y0 = fy | 0, y1 = Math.min(gh - 1, y0 + 1);
    const ty = fy - y0;
    for (let x = 0; x < W; x++, p += 4) {
      const fx = Math.min(gw - 1, Math.max(0, (x + 0.5) * gw / W - 0.5)), x0 = fx | 0, x1 = Math.min(gw - 1, x0 + 1);
      const tx = fx - x0;
      const top = grid[y0 * gw + x0] * (1 - tx) + grid[y0 * gw + x1] * tx;
      const low = grid[y1 * gw + x0] * (1 - tx) + grid[y1 * gw + x1] * tx;
      const k = 1000 / Math.max(45, top * (1 - ty) + low * ty);   // very dark areas are not pushed to white
      if (mode === 'auto') {
        // The same gain across the colours keeps stamps, photos and coloured cards true to life.
        d[p] = tone[Math.min(1500, d[p] * k * tint[0] | 0)];
        d[p + 1] = tone[Math.min(1500, d[p + 1] * k * tint[1] | 0)];
        d[p + 2] = tone[Math.min(1500, d[p + 2] * k * tint[2] | 0)];
      } else {
        const v = (d[p] * 77 + d[p + 1] * 150 + d[p + 2] * 29) / 256;
        d[p] = d[p + 1] = d[p + 2] = tone[Math.min(1500, v * k | 0)];
      }
    }
  }
  g.putImageData(image, 0, 0);
  return true;
}

// Gives the photos a new look, one at a time so that phones do not run out of memory.
const relight = (photos, look) => work(async () => {
  for (const [i, photo] of photos.entries()) {
    if (photos.length > 1) toast(`Changing light ${i + 1} of ${photos.length}…`);
    const before = photo.look;
    photo.look = { ...before, ...look };
    try {
      await renderPhoto(photo);
    } catch (e) {
      photo.look = before;
      throw e;
    }
  }
  if (photos.length > 1) toast('Light changed');
});

// ---------- layout, shared by the on-screen preview and the PDF (all in mm) ----------

// The centred part of the photo that is seen when it covers an area of w by h.
function visiblePart({ out }, w, h) {
  const pw = Math.min(out.w, out.h * w / h), ph = Math.min(out.h, out.w * h / w);
  return { x: (out.w - pw) / 2, y: (out.h - ph) / 2, w: pw, h: ph };
}

// Border thickness in mm. A page follows the setting for all pages until its own slider is moved.
let borderForAll = null;

function borderOf(page) {
  if (page && page.border !== null) return page.border;
  if (borderForAll !== null) return borderForAll;
  // An uncropped PDF page already has its own margins.
  const ownMargins = page && !page.combo && page.photos[0].sheet && isWhole(page.photos[0]);
  return $('pageSize').value === 'a4' && !ownMargins ? MARGIN : 0;
}

// The page takes the shape of the photos, plus an even border around and between them.
function tightLayout(page, b) {
  const size = page.photos.map(p => p ? p.out : CARD);
  if (!page.combo) {
    const k = (A4.w - 2 * b) / Math.max(size[0].w, size[0].h), w = size[0].w * k, h = size[0].h * k;
    return { w: w + 2 * b, h: h + 2 * b, boxes: [{ x: b, y: b, w, h }] };
  }
  if (page.stacked) {
    const w = page.realSize ? CARD.w : A4.w - 2 * b;
    const [h0, h1] = size.map(s => s.h * w / s.w);
    return { w: w + 2 * b, h: h0 + h1 + 3 * b, boxes: [{ x: b, y: b, w, h: h0 }, { x: b, y: h0 + 2 * b, w, h: h1 }] };
  }
  const w = page.realSize ? 2 * CARD.w : A4.w - 3 * b;   // both photos together
  const [r0, r1] = size.map(s => s.w / s.h), h = w / (r0 + r1);
  return { w: w + 3 * b, h: h + 2 * b,
    boxes: [{ x: b, y: b, w: r0 * h, h }, { x: r0 * h + 2 * b, y: b, w: r1 * h, h }] };
}

function layout(page) {
  const only = page.photos[0], mode = $('pageSize').value, b = borderOf(page);
  if (mode === 'photo') return tightLayout(page, b);

  // Photos filling a sheet, and uncropped PDF pages, may turn the A4 sheet sideways.
  const turns = !page.combo && (mode === 'fill' || only.sheet && isWhole(only)) && only.out.w > only.out.h;
  const W = turns ? A4.h : A4.w, H = turns ? A4.w : A4.h;
  const iw = W - 2 * b, ih = H - 2 * b;
  const cells = [];
  if (!page.combo) {
    cells.push({ x: b, y: b, w: iw, h: ih });
    // The photo covers the sheet inside the border; what does not fit the shape is cut off evenly.
    if (mode === 'fill') return { w: W, h: H, boxes: cells };
  } else {
    const cw = page.realSize ? CARD.w : page.stacked ? iw : (iw - b) / 2;
    const ch = page.realSize ? CARD.h : page.stacked ? (ih - b) / 2 : ih;
    const x = (W - (page.stacked ? cw : 2 * cw + b)) / 2;
    const y = (H - (page.stacked ? 2 * ch + b : ch)) / 2;
    for (const i of [0, 1]) {
      cells.push(page.stacked ? { x, y: y + i * (ch + b), w: cw, h: ch }
                              : { x: x + i * (cw + b), y, w: cw, h: ch });
    }
  }
  const boxes = cells.map((cell, i) => {
    const photo = page.photos[i];
    if (!photo) return cell;
    const k = Math.min(cell.w / photo.out.w, cell.h / photo.out.h);
    const w = photo.out.w * k, h = photo.out.h * k;
    return { x: cell.x + (cell.w - w) / 2, y: cell.y + (cell.h - h) / 2, w, h };
  });
  return { w: W, h: H, boxes };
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
  if (showText) b.append(showText === true ? label : showText);   // a string is a shorter visible name
  return b;
}

const SIDE = ['Front', 'Back'];

function drawPages() {
  const focused = document.activeElement?.dataset?.key;
  $('pages').replaceChildren(...pages.map(pageCard));
  syncSettings();
  if (focused) $('pages').querySelector(`[data-key="${focused}"]`)?.focus({ preventScroll: true });
  const ready = pages.filter(p => p.photos.some(Boolean)).length;
  $('openOrder').hidden = pages.length < 2;
  $('empty').hidden = pages.length > 0;
  $('count').textContent = ready ? count(ready, 'page') : 'No pages';
  $('download').disabled = $('downloadImages').disabled = !ready || busy;
}

function placeBoxes(sheet, page) {
  const { w, h, boxes } = layout(page);
  sheet.style.aspectRatio = `${w} / ${h}`;
  boxes.forEach((box, i) => Object.assign(sheet.children[i].style, {
    left: box.x / w * 100 + '%', top: box.y / h * 100 + '%',
    width: box.w / w * 100 + '%', height: box.h / h * 100 + '%',
  }));
}

const levelText = v => v > 0 ? `+${v}` : String(v);

// A labelled slider. oninput runs while it moves, onchange once it is let go.
function slider(key, label, { min, max, value, text, oninput, onchange }) {
  const out = el('output', {}, text(value));
  const input = el('input', { type: 'range', key, min, max, step: 1, value,
    oninput() { out.textContent = text(+input.value); oninput?.(+input.value); },
    onchange() { onchange(+input.value); } });
  return el('label', { className: 'ctl' }, el('span', {}, label), input, out);
}

// The border and light controls on each page.
function pageControls(page, sheet) {
  const photos = page.photos.filter(Boolean), key = name => `${page.id}-${name}`;
  const box = el('div', { className: 'controls' }, slider(key('border'), 'Border', {
    min: 0, max: 40, value: borderOf(page), text: v => `${v} mm`,
    oninput(v) { page.border = v; placeBoxes(sheet, page); },
    onchange: drawPages,
  }));
  if (photos.length) {
    const { mode, level } = photos[0].look;
    const select = el('select', { key: key('light'), onchange: () => relight(photos, { mode: select.value }) },
      ...[...$('allLight').options].map(o => el('option', { value: o.value }, o.textContent)));
    select.value = mode;
    box.append(
      el('label', { className: 'ctl' }, el('span', {}, 'Light'), select),
      slider(key('level'), 'Brightness', { min: -50, max: 50, value: level, text: levelText,
        onchange: v => relight(photos, { level: v }) }));
  }
  return box;
}

function pageCard(page, i) {
  const { w, h, boxes } = layout(page);
  const sheet = el('div', { className: 'sheet' });
  boxes.forEach((_, s) => {
    const photo = page.photos[s];
    const side = page.combo ? SIDE[s].toLowerCase() + ' ' : '';
    let node;
    if (photo) {
      node = button(`${page.id}-photo${s}`, () => openCrop(photo), `Crop ${side}photo`, null, false);
      node.className = 'photo';
      node.append(el('img', { src: photo.out.url, alt: '', draggable: false }));
    } else {
      node = el('div', { className: 'slot' }, SIDE[s], el('div', {},
        button(`${page.id}-pick${s}`, () => pickFor(page, s, false), `Choose ${side}photo`, 'photo', false),
        button(`${page.id}-cam${s}`, () => pickFor(page, s, true), `Take ${side}photo`, 'camera', false)));
    }
    sheet.append(node);
  });
  placeBoxes(sheet, page);

  const key = name => `${page.id}-${name}`;
  const move = d => () => { pages.splice(i, 1); pages.splice(i + d, 0, page); drawPages(); };
  const prev = button(key('prev'), move(-1), 'Move page up', 'up', false);
  const next = button(key('next'), move(1), 'Move page down', 'dn', false);
  prev.disabled = i === 0;
  next.disabled = i === pages.length - 1;

  const act = el('div', { className: 'act' });
  if (page.combo) {
    page.photos.forEach((photo, s) => {
      if (!photo) return;
      const name = SIDE[s].toLowerCase();
      act.append(el('div', { className: 'side' }, el('b', {}, SIDE[s]),
        button(key('crop' + s), () => openCrop(photo), `Crop ${name} photo`, null, 'Crop'),
        button(key('change' + s), () => changePhoto(photo), `Change ${name} photo`, null, 'Change'),
        button(key('remove' + s), () => removePhoto(page, s), `Remove ${name} photo`, null, 'Remove')));
    });
    if (page.photos.some(Boolean)) {
      act.append(button(key('swap'), () => { page.photos.reverse(); drawPages(); }, 'Swap front and back', 'order'));
    }
    act.append(
      button(key('stack'), () => { page.stacked = !page.stacked; drawPages(); },
        page.stacked ? 'Place side by side' : 'Place one above the other'));
    if (page.photos.every(Boolean)) {
      act.append(button(key('real'), () => { page.realSize = !page.realSize; drawPages(); },
        page.realSize ? 'Make larger' : 'Use real card size'));
      act.append(button(key('split'), () => {
        pages.splice(i, 1, ...page.photos.map(p => newPage([p])));
        drawPages();
      }, 'Split into two pages'));
    }
  } else {
    act.append(
      button(key('crop0'), () => openCrop(page.photos[0]), 'Crop', 'crop'),
      button(key('turn'), () => work(async () => {
        const p = page.photos[0];
        p.rot = (p.rot + 1) % 4;
        p.quad = turnQuad(p.quad);
        await renderPhoto(p);
      }), 'Rotate', 'rotate'),
      button(key('change0'), () => changePhoto(page.photos[0]), 'Change photo', 'photo', 'Change'),
      button(key('remove0'), () => removePage(page), 'Remove page', 'trash', 'Remove'));
    const after = pages[i + 1];
    if (after && !after.combo) {
      act.append(button(key('join'), () => {
        pages.splice(i, 2, newPage([page.photos[0], after.photos[0]], true));
        drawPages();
      }, 'Combine with next page', 'cards'));
    }
  }

  if (page.photos.some(Boolean)) {
    act.append(button(key('image'), () => saveImage(page), 'Download image', 'down'));
  }
  if (!page.combo) {
    const part = visiblePart(page.photos[0], boxes[0].w, boxes[0].h), { out } = page.photos[0];
    const lost = Math.round(100 * (1 - part.w * part.h / (out.w * out.h)));
    if (lost > 0) act.prepend(el('p', {}, `Note: ${lost}% of the photo is cut off at the edges.`));
  }

  // Whole photos rarely have the shape of A4, so white space can remain even with the border at 0.
  const covered = boxes.reduce((n, b) => n + b.w * b.h, 0) / (w * h);
  if ($('pageSize').value === 'a4' && borderOf(page) === 0 && !page.realSize && page.photos.every(Boolean) && covered < 0.97) {
    act.prepend(el('p', {}, 'White space remains because the photo is not shaped like A4.'),
      button(key('tight'), () => { $('pageSize').value = 'photo'; pageSizeChanged(); }, 'Fit all pages to their photos'));
  }

  return el('li', { page },
    el('div', { className: 'num' }, `Page ${i + 1}`,
      el('div', {}, prev, next, button(key('del'), () => removePage(page), 'Delete page', 'trash', false))),
    sheet, pageControls(page, sheet), act);
}

const newPage = (photos, combo = false) => ({ id: nextId++, combo, stacked: true, realSize: false, border: null, photos });

function removePage(page) {
  const at = pages.indexOf(page);
  pages.splice(at, 1);
  drawPages();
  toast('Page deleted', {
    undo() { pages.splice(Math.min(at, pages.length), 0, page); drawPages(); },
    expire() { page.photos.forEach(p => p && URL.revokeObjectURL(p.out.url)); },
  });
}

// ---------- changing and removing one photo ----------

const release = photo => URL.revokeObjectURL(photo.out.url);

function removePhoto(page, s) {
  const photo = page.photos[s];
  page.photos[s] = null;
  page.realSize = false;   // at card size the empty side would be too small to tap
  drawPages();
  toast(`${SIDE[s]} photo removed`, {
    undo() {
      const at = page.photos[s] ? page.photos.indexOf(null) : s;
      if (pages.includes(page) && at >= 0) page.photos[at] = photo;
      else pages.push(newPage([photo]));
      drawPages();
    },
    expire: () => release(photo),
  });
}

// Puts one photo in the place of another, wherever that photo is by now.
function replacePhoto(old, fresh) {
  const page = pages.find(p => p.photos.includes(old));
  if (!page) return false;
  page.photos[page.photos.indexOf(old)] = fresh;
  return true;
}

function changeTo(old, fresh) {
  if (!replacePhoto(old, fresh)) return;
  toast('Photo changed', {
    undo() { if (replacePhoto(fresh, old)) release(fresh); drawPages(); },
    expire: () => release(old),
  });
}

let changing = null;

function changePhoto(photo) {
  changing = photo;
  $('change').showModal();
}

function pickChange(input) {
  const old = changing;
  $('change').close();
  pick(input, ([file]) => work(async () => {
    let fresh;
    try {
      fresh = await importPhoto(file);
    } catch (e) {
      console.error(e);
      toast('That file could not be opened. Choose a JPG or PNG photo.');
      return;
    }
    changeTo(old, fresh);
  }));
}

$('changeGallery').onclick = () => pickChange($('pickOne'));
$('changeCamera').onclick = () => pickChange($('pickCamera'));
$('changeCancel').onclick = () => $('change').close();

// ---------- adding photos ----------

let onPicked = null;

function pick(input, fn) {
  onPicked = fn;
  input.value = '';
  input.click();
}

for (const input of [$('pickMany'), $('pickOne'), $('pickCamera'), $('pickPdf')]) {
  input.onchange = () => { const files = [...input.files]; if (files.length) onPicked(files); };
}

function addFiles(files, place) {
  return work(async () => {
    let failed = 0;
    for (const [n, file] of files.entries()) {
      if (files.length > 1) toast(`Adding photo ${n + 1} of ${files.length}…`);
      try {
        place(await importPhoto(file));
        drawPages();
      } catch (e) {
        console.error(e);
        failed++;
      }
    }
    if (failed) toast(`${count(failed, 'file')} could not be opened. Choose JPG or PNG photos.`);
    else if (files.length > 1) toast(`${files.length} photos added`);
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

// ---------- drag and drop from the computer ----------

// What a drop at this spot would do: { node to highlight, hint, page, side }.
function dropTarget(e) {
  const card = e.target.closest?.('#pages li');
  if (!card) return { node: $('pagesArea'), hint: 'Drop to add as new pages' };
  const { page } = card;
  if (!page.combo) return { node: card, page, side: 1, hint: 'Drop to add to this page' };
  // The side nearest to the pointer, so that the whole card accepts a drop.
  const nodes = [...card.querySelector('.sheet').children];
  const far = nodes.map(n => {
    const b = n.getBoundingClientRect();
    return Math.hypot(e.clientX - b.x - b.width / 2, e.clientY - b.y - b.height / 2);
  });
  const side = far[1] < far[0] ? 1 : 0;
  const hint = page.photos[side] ? `Drop to replace the ${SIDE[side].toLowerCase()} photo`
                                 : `Drop to add as the ${SIDE[side].toLowerCase()}`;
  return { node: nodes[side], page, side, hint };
}

function showDrop(target) {
  document.querySelector('.drop')?.classList.remove('drop');
  $('dropHint').hidden = !target;
  if (!target) return;
  target.node.classList.add('drop');
  $('dropHint').textContent = target.hint;
}

const hasFiles = e => e.dataTransfer?.types.includes('Files');
const canDrop = () => !busy && !document.querySelector('dialog[open]');

document.addEventListener('dragover', e => {
  if (!hasFiles(e)) return;
  e.preventDefault();   // also stops the browser from opening the file in place of the app
  e.dataTransfer.dropEffect = canDrop() ? 'copy' : 'none';
  showDrop(canDrop() ? dropTarget(e) : null);
});
document.addEventListener('dragleave', e => { if (!e.relatedTarget) showDrop(null); });
document.addEventListener('drop', async e => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  showDrop(null);
  if (!canDrop()) return;
  const { page, side } = dropTarget(e);
  const files = [...e.dataTransfer.files];
  const isPdf = f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
  const photos = files.filter(f => !isPdf(f)), pdfs = files.filter(isPdf);
  if (photos.length) await (page ? dropOnPage(photos, page, side) : addSingles(photos));
  if (pdfs.length) await addPdfs(pdfs);
});

// The first photo goes where it was dropped; more photos fill an empty side or become new pages.
function dropOnPage(files, page, side) {
  let first = true;
  return addFiles(files, photo => {
    const at = page.photos[side] === null ? side : page.photos.indexOf(null);
    if (first && !page.combo) {
      page.combo = true;
      page.photos.push(photo);
      toast('Photo added to the page', {
        undo() {
          if (!pages.includes(page) || !page.photos.includes(photo)) return;
          page.photos = page.photos.filter(p => p && p !== photo);
          page.combo = false;
          if (!page.photos.length) pages.splice(pages.indexOf(page), 1);
          release(photo);
          drawPages();
        },
      });
    } else if (first && page.photos[side]) {
      changeTo(page.photos[side], photo);
    } else if (at >= 0) {
      page.photos[at] = photo;
    } else {
      pages.push(newPage([photo]));
    }
    first = false;
  });
}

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
      toast('Opening PDF…');
      retry(value);
    }
  };
  try {
    const doc = await task.promise;
    for (let n = 1; n <= doc.numPages; n++) {
      toast(`Adding PDF page ${n} of ${doc.numPages}…`);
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
  toast('Opening PDF…');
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
  const done = added ? `${count(added, 'page')} added. ` : '';
  if (failed) toast(`${done}${count(failed, 'PDF')} could not be fully opened. Check that the file is not damaged.`);
  else toast(done || 'No PDF added');
});

async function work(fn) {
  if (busy) return;
  busy = true;
  const key = document.activeElement?.dataset?.key;   // inert drops the focus, so put it back after
  document.body.inert = true;
  $('download').disabled = $('downloadImages').disabled = true;
  try {
    await fn();
  } catch (e) {
    console.error(e);
    toast('Something went wrong. Please try again.');
  } finally {
    busy = false;
    document.body.inert = false;
    drawPages();
    if (key) $('pages').querySelector(`[data-key="${key}"]`)?.focus({ preventScroll: true });
  }
}

// ---------- PDF ----------

const filled = () => pages.filter(p => p.photos.some(Boolean));

// Draws the photo so that it covers the given area of the canvas.
async function drawPhoto(g, photo, x, y, w, h) {
  const img = new Image();
  img.src = photo.out.url;
  await img.decode();
  const part = visiblePart(photo, w, h);
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, part.x, part.y, part.w, part.h, x, y, w, h);
}

async function buildPdf() {
  const { dpi, jpeg } = QUALITY[$('quality').value];
  const { jsPDF } = window.jspdf;
  let doc = null;
  for (const page of filled()) {
    const { w, h, boxes } = layout(page);
    const orientation = w > h ? 'l' : 'p';
    if (doc) doc.addPage([w, h], orientation);
    else doc = new jsPDF({ unit: 'mm', format: [w, h], orientation });
    for (const [i, photo] of page.photos.entries()) {
      if (!photo) continue;
      const box = boxes[i];
      const px = Math.min(box.w / 25.4 * dpi, visiblePart(photo, box.w, box.h).w);
      const c = makeCanvas(px, px * box.h / box.w);
      await drawPhoto(c.getContext('2d'), photo, 0, 0, c.width, c.height);
      const bytes = new Uint8Array(await (await toBlob(c, jpeg)).arrayBuffer());
      doc.addImage(bytes, 'JPEG', box.x, box.y, box.w, box.h);
    }
  }
  return doc.output('blob');
}

// The whole page as one JPG, looking just as it does in the PDF.
async function buildImage(page) {
  const { dpi, jpeg } = QUALITY[$('quality').value];
  const { w, h, boxes } = layout(page);
  const k = dpi / 25.4;
  const c = makeCanvas(w * k, h * k), g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  for (const [i, photo] of page.photos.entries()) {
    const b = boxes[i];
    if (photo) await drawPhoto(g, photo, b.x * k, b.y * k, b.w * k, b.h * k);
  }
  const blob = await toBlob(c, jpeg);
  c.width = c.height = 0;
  return blob;
}

const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const sizeText = n => n < 1e6 ? `${Math.max(1, Math.round(n / 1e3))} KB` : `${(n / 1e6).toFixed(1)} MB`;

const baseName = () =>
  $('fileName').value.trim().replace(/[\\/:*?"<>|]+/g, '-').replace(/\.pdf$/i, '') || 'documents';

// Page numbers match the ones on screen, padded so that files sort in order.
const imageName = page =>
  `${baseName()}-${String(pages.indexOf(page) + 1).padStart(String(pages.length).length, '0')}.jpg`;

function save(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: name });
  document.body.append(a);
  document.body.inert = false;
  a.click();
  document.body.inert = busy;
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

$('download').onclick = () => work(async () => {
  toast('Making the PDF…');
  const blob = await buildPdf(), name = baseName() + '.pdf';
  save(blob, name);
  toast(`${name} is ready (${sizeText(blob.size)})`);
});

const saveImage = page => work(async () => {
  toast('Making the image…');
  const blob = await buildImage(page), name = imageName(page);
  save(blob, name);
  toast(`${name} is ready (${sizeText(blob.size)})`);
});

$('downloadImages').onclick = () => {
  const ready = filled();
  if (ready.length === 1) saveImage(ready[0]);
  else $('images').showModal();
};
$('imagesCancel').onclick = () => $('images').close();

$('imagesEach').onclick = () => {
  $('images').close();
  work(async () => {
    const ready = filled();
    for (const [i, page] of ready.entries()) {
      toast(`Downloading image ${i + 1} of ${ready.length}…`);
      save(await buildImage(page), imageName(page));
      await new Promise(ok => setTimeout(ok, 500));   // browsers drop downloads that start all at once
    }
    toast(`${ready.length} images downloaded`);
  });
};

$('imagesZip').onclick = () => {
  $('images').close();
  work(async () => {
    const ready = filled(), files = [];
    for (const [i, page] of ready.entries()) {
      toast(`Making image ${i + 1} of ${ready.length}…`);
      files.push({ name: imageName(page), blob: await buildImage(page) });
    }
    const blob = await makeZip(files), name = baseName() + '.zip';
    save(blob, name);
    toast(`${name} is ready (${sizeText(blob.size)})`);
  });
};

// A plain ZIP without compression, since JPGs do not shrink any further.
async function makeZip(files) {
  const parts = [], index = [];
  let offset = 0;
  const now = new Date();
  const time = now.getHours() << 11 | now.getMinutes() << 5 | now.getSeconds() >> 1;
  const date = now.getFullYear() - 1980 << 9 | now.getMonth() + 1 << 5 | now.getDate();
  // Each field is [bytes, value].
  const pack = fields => {
    const v = new DataView(new ArrayBuffer(fields.reduce((n, f) => n + f[0], 0)));
    let at = 0;
    for (const [bytes, value] of fields) {
      if (bytes === 2) v.setUint16(at, value, true); else v.setUint32(at, value, true);
      at += bytes;
    }
    return v.buffer;
  };
  for (const { name, blob } of files) {
    const label = new TextEncoder().encode(name);
    const crc = crc32(new Uint8Array(await blob.arrayBuffer()));
    // Version 2.0, UTF-8 names (0x800), stored; then time, checksum, sizes and lengths.
    const common = [[2, 20], [2, 0x800], [2, 0], [2, time], [2, date], [4, crc],
      [4, blob.size], [4, blob.size], [2, label.length], [2, 0]];
    parts.push(pack([[4, 0x04034b50], ...common]), label, blob);
    index.push(pack([[4, 0x02014b50], [2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]), label);
    offset += 30 + label.length + blob.size;
  }
  const indexSize = index.reduce((n, p) => n + p.byteLength, 0);
  const end = pack([[4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length],
    [4, indexSize], [4, offset], [2, 0]]);
  return new Blob([...parts, ...index, end], { type: 'application/zip' });
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ n >>> 1 : n >>> 1;
  return n;
});

function crc32(bytes) {
  let c = ~0;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ c >>> 8;
  return ~c >>> 0;
}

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
  const grip = button('', null, 'Drag to move', 'grip', false);
  grip.className = 'grip';
  grip.tabIndex = -1;   // keyboard users have the arrows
  grip.onpointerdown = e => startRowDrag(e, row, grip);
  row.append(button('', step(-1), 'Move up', 'up', false), button('', step(1), 'Move down', 'dn', false), grip);
  row.page = page;
  return row;
}

function saveOrder() {
  const rows = [...$('orderList').children];
  pages = rows.map(r => r.page);
  rows.forEach((r, i) => {
    r.querySelector('b').textContent = `Page ${i + 1}`;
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
const PAGE_HELP = {
  a4: 'The whole photo is shown. White space can remain where its shape differs from A4.',
  fill: 'The photo fills the A4 page up to the border, so its edges may be cut a little. Front + back is never cut, so some white space may remain.',
  photo: 'Only the border you choose is added and nothing is cut, but the page is no longer A4.',
};
function pageSizeChanged() {
  $('pageSizeHelp').textContent = PAGE_HELP[$('pageSize').value];
  drawPages();
}
$('pageSize').onchange = pageSizeChanged;

// ---------- settings for all pages ----------

const allPhotos = () => pages.flatMap(p => p.photos.filter(Boolean));

function syncSettings() {
  $('allBorder').value = borderOf(null);
  $('allBorderOut').textContent = `${borderOf(null)} mm`;
  $('allLight').value = lookForAll.mode;
  $('allLevel').value = lookForAll.level;
  $('allLevelOut').textContent = levelText(lookForAll.level);
}

$('allBorder').oninput = () => {
  borderForAll = +$('allBorder').value;
  $('allBorderOut').textContent = `${borderForAll} mm`;
  for (const page of pages) page.border = null;
  [...$('pages').children].forEach(li => placeBoxes(li.querySelector('.sheet'), li.page));
};
$('allBorder').onchange = drawPages;

function lightAll(look) {
  lookForAll = { ...lookForAll, ...look };
  lookChosen = true;
  relight(allPhotos(), lookForAll);
}
$('allLight').onchange = () => lightAll({ mode: $('allLight').value });
$('allLevel').oninput = () => { $('allLevelOut').textContent = levelText(+$('allLevel').value); };
$('allLevel').onchange = () => lightAll({ level: +$('allLevel').value });
$('settings').onsubmit = e => e.preventDefault();
$('pageSizeHelp').textContent = PAGE_HELP[$('pageSize').value];
window.addEventListener('beforeunload', e => { if (pages.some(p => p.photos.some(Boolean))) e.preventDefault(); });
drawPages();
