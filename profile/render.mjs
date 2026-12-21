// Draws every profile card as an animated SVG (light + dark) into profile/cards/ and writes README.md.
// Edit profile/config.json, not this file, to change what the cards say.
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import sharp from 'sharp';
import * as simpleIcons from 'simple-icons';
import subsetFont from 'subset-font';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(DIR, '..');
const OUT = path.join(DIR, 'cards');
const cfg = JSON.parse(await readFile(path.join(DIR, 'config.json'), 'utf8'));
const dataFile = path.join(DIR, 'data', 'github.json');
const real = existsSync(dataFile) ? JSON.parse(await readFile(dataFile, 'utf8')) : null;
const SAMPLE = !real;
const data = real ?? sampleData();
const MODES = ['light', 'dark'];

/* ------------------------------------------------------------------ helpers */

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const r1 = (n) => Math.round(n * 10) / 10;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const CH = 0.6; // JetBrains Mono advance width, in em
const textWidth = (s, size) => [...String(s)].length * size * CH;
const hash7 = (s) => createHash('sha1').update(s).digest('hex').slice(0, 7);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const utc = (d) => new Date(d + 'T00:00:00Z');
const fmtDay = (d) => `${MONTHS[utc(d).getUTCMonth()]} ${utc(d).getUTCDate()}`;
const fmtNum = (n) => (n >= 10000 ? `${r1(n / 1000)}k` : n.toLocaleString('en-US'));

function rng(seed) {
  let h = 1779033703 ^ seed.length;
  for (const c of seed) {
    h = Math.imul(h ^ c.charCodeAt(0), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hexToRgb(h) {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const rgbToHex = (c) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase();
// n colours spread evenly along a list of stops
function ramp(stops, n) {
  const rgb = stops.map(hexToRgb);
  return Array.from({ length: n }, (_, i) => {
    const t = (i / (n - 1)) * (rgb.length - 1);
    const k = Math.min(Math.floor(t), rgb.length - 2);
    const f = t - k;
    return rgbToHex(rgb[k].map((v, j) => v + (rgb[k + 1][j] - v) * f));
  });
}

/* --------------------------------------------------------------- animation */

// Every card loops: build (delays), hold, clear (all together), build again.
const HOLD_END = 90; // % of the loop where the clear starts
const GONE = 95; // % where everything is cleared
const ORIGIN = { pop: 'oc', flip: 'oc', grow: 'ot', type: 'or', drop: '', fade: '', sweep: '', glow: 'oc' };

function keyframes(type, a, b, param) {
  const m = (f) => r1(a + (b - a) * f);
  const hold = `${b}%,${HOLD_END}%`;
  const end = `${GONE}%,100%`;
  switch (type) {
    case 'pop':
      return `0%,${a}%{opacity:0;transform:scale(.2)}${m(0.65)}%{opacity:1;transform:scale(1.18)}${hold}{opacity:1;transform:scale(1)}${end}{opacity:0;transform:scale(.2)}`;
    case 'fade':
      return `0%,${a}%{opacity:0;transform:translateY(8px)}${hold}{opacity:1;transform:translateY(0)}${end}{opacity:0;transform:translateY(0)}`;
    case 'drop':
      return `0%,${a}%{opacity:0;transform:translateY(-110px)}${m(0.75)}%{opacity:1;transform:translateY(3px)}${hold}{opacity:1;transform:translateY(0)}${end}{opacity:0;transform:translateY(0)}`;
    case 'flip':
      return `0%,${a}%{opacity:0;transform:scaleX(0)}${m(0.5)}%{opacity:1}${hold}{opacity:1;transform:scaleX(1)}${end}{opacity:0;transform:scaleX(0)}`;
    case 'grow':
      return `0%,${a}%{transform:scaleY(0)}${hold}{transform:scaleY(1)}${end}{transform:scaleY(0)}`;
    case 'type': // a cover that shrinks in steps, so text appears letter by letter
      return `0%,${a}%{transform:scaleX(1);animation-timing-function:steps(${param},end)}${hold}{transform:scaleX(0)}${end}{transform:scaleX(1)}`;
    case 'sweep':
      return `0%,${a}%{opacity:0;transform:translateX(0)}${m(0.1)}%{opacity:1}${m(0.9)}%{opacity:1}${b}%,100%{opacity:0;transform:translateX(${param}px)}`;
    case 'glow': // lights up, then gently pulses while it holds
      return `0%,${a}%{opacity:0;transform:scale(.4)}${m(0.6)}%{opacity:1;transform:scale(1.3)}${b}%{opacity:1;transform:scale(1)}${r1((b + HOLD_END) / 2)}%{opacity:.75}${HOLD_END}%{opacity:1;transform:scale(1)}${end}{opacity:0;transform:scale(.4)}`;
  }
  throw new Error(`unknown animation ${type}`);
}

/* -------------------------------------------------------------------- card */

class Card {
  constructor(name, w, h, { period = 12, alt = name } = {}) {
    Object.assign(this, { name, w, h, period, alt });
    this.parts = [];
    this.defs = [];
    this.chars = new Set(' ');
    this.weights = new Set([400]);
    this.anims = new Map();
  }
  add(s) {
    this.parts.push(s);
  }
  // Returns the classes that run an animation starting after `delay` seconds and lasting `dur`.
  anim(type, delay, dur = 0.4, param = '') {
    const T = this.period;
    delay = Math.round(delay * 20) / 20;
    const a = r1(clamp((delay / T) * 100, 0, HOLD_END - 2));
    const b = r1(clamp(((delay + dur) / T) * 100, a + 0.1, HOLD_END - 1));
    const name = `${type}${Math.round(a * 10)}_${Math.round(b * 10)}${param === '' ? '' : '_' + String(param).replace(/\W/g, '')}`;
    if (!this.anims.has(name)) this.anims.set(name, keyframes(type, a, b, param));
    return [ORIGIN[type], name].filter(Boolean).join(' ');
  }
  // segments: string, or [[text, class, weight], ...]
  text(x, y, segments, { size = 16, weight = 400, cls = 't', anchor, anim, attrs = '' } = {}) {
    const segs = typeof segments === 'string' ? [[segments, cls, weight]] : segments;
    let inner = '';
    for (const [str, c = cls, w = weight] of segs) {
      for (const ch of String(str)) this.chars.add(ch);
      this.weights.add(w);
      inner +=
        segs.length === 1 && c === cls && w === weight
          ? esc(str)
          : `<tspan class="${c}"${w !== weight ? ` font-weight="${w}"` : ''}>${esc(str)}</tspan>`;
    }
    this.weights.add(weight);
    const at = [
      `x="${r1(x)}"`,
      `y="${r1(y)}"`,
      `font-size="${size}"`,
      weight !== 400 ? `font-weight="${weight}"` : '',
      anchor ? `text-anchor="${anchor}"` : '',
      `class="${[cls, anim].filter(Boolean).join(' ')}"`,
      attrs,
    ].filter(Boolean);
    this.add(`<text ${at.join(' ')} xml:space="preserve">${inner}</text>`);
  }
  rect(x, y, w, h, cls, { rx = 0, anim = '', attrs = '' } = {}) {
    const c = [cls, anim].filter(Boolean).join(' ');
    this.add(
      `<rect x="${r1(x)}" y="${r1(y)}" width="${r1(w)}" height="${r1(h)}"${rx ? ` rx="${rx}"` : ''}${c ? ` class="${c}"` : ''}${attrs ? ' ' + attrs : ''}/>`,
    );
  }
  frame() {
    this.rect(0.5, 0.5, this.w - 1, this.h - 1, 'bg bd', { rx: 14, attrs: 'stroke-width="1"' });
  }
  // the small "terminal" line at the top of a card
  label(cmd, { x = 28, y = 36 } = {}) {
    [2, 3, 4].forEach((lv, i) => this.rect(x + i * 15, y - 11, 10, 10, `q${lv}`, { rx: 2, anim: this.anim('pop', 0.05 + i * 0.08, 0.3) }));
    this.text(x + 58, y, [['$ ', 'a', 700], [cmd, 'm', 400]], { size: 14, cls: 'm', anim: this.anim('fade', 0.2, 0.4) });
  }
  sampleChip(show = SAMPLE) {
    if (!show) return;
    const t = 'Sample data';
    const w = textWidth(t, 12) + 18;
    const x = this.w - 24 - w;
    this.rect(x, 20, w, 24, 'none sa', { rx: 6, attrs: 'stroke-width="1.2" stroke-dasharray="3 3"' });
    this.text(x + w / 2, 36, t, { size: 12, cls: 'a', anchor: 'middle' });
  }
  async render(mode) {
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${this.w}" height="${this.h}" viewBox="0 0 ${this.w} ${this.h}" role="img" aria-label="${esc(this.alt)}">`,
      `<title>${esc(this.alt)}</title>`,
      `<style>${await this.css(mode)}</style>`,
      this.defs.length ? `<defs>${this.defs.join('')}</defs>` : '',
      ...this.parts,
      '</svg>',
    ].join('\n');
  }
  async css(mode) {
    const c = cfg.colors[mode];
    const q = c.squares;
    // 7 face shades from faint to full; in dark mode they flip so light skin glows and dark hair recedes
    const shades = ramp(q.slice(1), 7);
    const lang = LANG_COLORS[mode];
    const rules = [
      await fontCss(this.chars, this.weights),
      `text{font-family:JBM,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;dominant-baseline:auto}`,
      `.bg{fill:${c.card}}.bd{stroke:${c.border}}.sb{stroke:${c.border};fill:none}.none{fill:none}`,
      `.nm{fill:${mode === 'light' ? q[3] : q[4]}}.t{fill:${c.text}}.m{fill:${c.muted}}.a{fill:${q[3]}}.a4{fill:${q[4]}}.sa{stroke:${q[3]}}.st{stroke:${c.text}}.sm{stroke:${c.muted}}`,
      q.map((v, i) => `.q${i}{fill:${v}}`).join(''),
      shades.map((v, i) => `.f${mode === 'light' ? i + 1 : 7 - i}{fill:${v}}`).join(''),
      lang.map((v, i) => `.g${i}{fill:${v}}`).join(''),
      `.oc{transform-box:fill-box;transform-origin:50% 50%}.ot{transform-box:fill-box;transform-origin:50% 0}.or{transform-box:fill-box;transform-origin:100% 50%}`,
      `.sw{opacity:0}.cv{transform:scaleX(0)}`, // resting state: no sweep, no cover
      ...[...this.anims].map(([n, kf]) => `@keyframes ${n}{${kf}}.${n}{animation:${n} ${this.period}s cubic-bezier(.3,.7,.4,1) infinite both}`),
      `@media (prefers-reduced-motion:reduce){*{animation:none!important}}`,
    ];
    return rules.join('\n');
  }
}

const LANG_COLORS = {
  light: ['#E1141A', '#9A0B10', '#F08A80', '#7A5E5A', '#F7C6BF', '#D9C2BC'],
  dark: ['#E1141A', '#FF5A5E', '#9A1218', '#A98F8B', '#5A0D12', '#4A3436'],
};
if (cfg.colors?.languages) Object.assign(LANG_COLORS, cfg.colors.languages);

/* -------------------------------------------------------------------- font */

const FONT_FILES = {
  400: 'jetbrains-mono-latin-400-normal.woff2',
  700: 'jetbrains-mono-latin-700-normal.woff2',
};
const fontBuffers = {};
async function fontCss(chars, weights) {
  const text = [...chars].join('');
  const out = [];
  for (const w of [...weights].sort()) {
    const file = FONT_FILES[w] ?? FONT_FILES[700];
    fontBuffers[file] ??= await readFile(path.join(ROOT, 'node_modules', '@fontsource', 'jetbrains-mono', 'files', file));
    const sub = await subsetFont(fontBuffers[file], text, { targetFormat: 'woff2' });
    out.push(`@font-face{font-family:JBM;font-weight:${w};src:url(data:font/woff2;base64,${sub.toString('base64')}) format('woff2')}`);
  }
  return out.join('\n');
}

/* ------------------------------------------------------------------- icons */

function iconFor(item) {
  if (!item.icon) return null;
  const key = 'si' + item.icon.charAt(0).toUpperCase() + item.icon.slice(1).toLowerCase();
  return simpleIcons[key] ?? null;
}
// Draws a logo (or a simple line icon) of size s centred on (cx, cy).
function drawIcon(card, item, cx, cy, s, anim) {
  const icon = iconFor(item);
  if (icon) {
    const k = s / 24;
    card.add(`<g class="${anim}"><path class="t" transform="translate(${r1(cx - s / 2)} ${r1(cy - s / 2)}) scale(${r1(k * 1000) / 1000})" d="${icon.path}"/></g>`);
    return;
  }
  const abbr = item.abbr ?? item.name?.slice(0, 2) ?? item.label?.slice(0, 2) ?? '?';
  const fs = abbr.length > 2 ? s * 0.32 : s * 0.42;
  card.add(`<g class="${anim}">`);
  card.rect(cx - s / 2 + 1.5, cy - s / 2 + 1.5, s - 3, s - 3, 'none st', { rx: s * 0.2, attrs: 'stroke-width="2.5"' });
  card.text(cx, cy + fs * 0.36, abbr, { size: r1(fs), weight: 700, anchor: 'middle' });
  card.add('</g>');
}

/* --------------------------------------------------------------- 5x7 font */

const PIXEL_FONT = {
  A: '.###.#...##...#######...##...##...#', B: '####.#...##...#####.#...##...#####.', C: '.###.#...##....#....#....#...#.###.',
  D: '####.#...##...##...##...##...#####.', E: '######....#....####.#....#....#####', F: '######....#....####.#....#....#....',
  G: '.###.#...##....#.####...##...#.###.', H: '#...##...##...#######...##...##...#', I: '.###...#....#....#....#....#...###.',
  J: '..###...#....#....#.#..#.#..#..##..', K: '#...##..#.#.#..##...#.#..#..#.#...#', L: '#....#....#....#....#....#....#####',
  M: '#...###.###.#.##.#.##...##...##...#', N: '#...##...###..##.#.##..###...##...#', O: '.###.#...##...##...##...##...#.###.',
  P: '####.#...##...#####.#....#....#....', Q: '.###.#...##...##...##.#.##..#..##.#', R: '####.#...##...#####.#.#..#..#.#...#',
  S: '.#####....#.....###.....#....#####.', T: '#####..#....#....#....#....#....#..', U: '#...##...##...##...##...##...#.###.',
  V: '#...##...##...##...##...#.#.#...#..', W: '#...##...##...##.#.##.#.##.#.#.#.#.', X: '#...##...#.#.#...#...#.#.#...##...#',
  Y: '#...##...#.#.#...#....#....#....#..', Z: '#####....#...#...#...#...#....#####',
  0: '.###.#...##..###.#.###..##...#.###.', 1: '..#...##....#....#....#....#...###.', 2: '.###.#...#....#...#...#...#...#####',
  3: '####.....#....#.###.....#....#####.', 4: '...#...##..#.#.#..#.#####...#....#.', 5: '######....####.....#....##...#.###.',
  6: '.###.#....#....####.#...##...#.###.', 7: '#####....#...#...#...#....#....#...', 8: '.###.#...##...#.###.#...##...#.###.',
  9: '.###.#...##...#.####....#....#.###.', '-': '...............###...............', '.': '..............................#..',
  ' ': '...................................', '!': '..#....#....#....#....#.........#..', _: '..............................#####',
};
function pixelText(str) {
  const cols = [];
  [...str.toUpperCase()].forEach((ch, i) => {
    const g = PIXEL_FONT[ch] ?? PIXEL_FONT[' '];
    for (let x = 0; x < 5; x++) cols.push(Array.from({ length: 7 }, (_, y) => g[y * 5 + x] === '#'));
    if (i < str.length - 1) cols.push(Array(7).fill(false));
  });
  return cols; // cols[x][y]
}

/* -------------------------------------------------------------- face grid */

async function faceLevels(N = 40) {
  const av = cfg.avatar ?? {};
  const file = path.join(DIR, av.file ?? 'avatar.jpg');
  if (!existsSync(file)) return null;
  const base = await sharp(file).rotate().toBuffer();
  const meta = await sharp(base).metadata();
  const c = { x: 0, y: 0, size: 1, ...(av.crop ?? {}) };
  const side = Math.round(Math.min(meta.width, meta.height) * c.size);
  const left = clamp(Math.round(meta.width * c.x), 0, meta.width - side);
  const top = clamp(Math.round(meta.height * c.y), 0, meta.height - side);
  // Work at 4x the grid size, so the edge of the head is decided on fine detail.
  const M = 4, H = N * M;
  const px = await sharp(base).extract({ left, top, width: side, height: side }).resize(H, H, { kernel: 'lanczos3' }).removeAlpha().raw().toBuffer();
  const L = new Float32Array(H * H), S = new Float32Array(H * H);
  for (let i = 0; i < H * H; i++) {
    const r = px[i * 3], g = px[i * 3 + 1], b = px[i * 3 + 2];
    L[i] = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    const mx = Math.max(r, g, b);
    S[i] = mx ? (mx - Math.min(r, g, b)) / mx : 0;
  }
  // The plain background: light, colourless pixels connected to the edge of the photo (skin is never colourless).
  const minL = av.backgroundThreshold ?? 0.45;
  const maxS = av.backgroundMaxSaturation ?? 0.13;
  const isBg = (p) => L[p] >= minL && S[p] <= maxS;
  const bgH = new Uint8Array(H * H);
  const queue = [];
  for (let i = 0; i < H; i++) for (const p of [i, (H - 1) * H + i, i * H, i * H + H - 1]) if (isBg(p) && !bgH[p]) (bgH[p] = 1), queue.push(p);
  while (queue.length) {
    const p = queue.pop();
    const x = p % H, y = (p / H) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= H || ny >= H) continue;
      const q = ny * H + nx;
      if (!bgH[q] && isBg(q)) (bgH[q] = 1), queue.push(q);
    }
  }
  // Head-and-shoulders silhouette: an oval head on a neck that widens into shoulders.
  // Everything outside it is background, which hides busy things behind the person.
  const sil = av.silhouette === false ? null : { x: 0.5, y: 0.42, rx: 0.33, ry: 0.42, neck: 0.74, neckWidth: 0.13, shoulderSlope: 1.3, ...(av.silhouette ?? {}) };
  const inside = (fx, fy) =>
    !sil ||
    ((fx - sil.x) / sil.rx) ** 2 + ((fy - sil.y) / sil.ry) ** 2 <= 1 ||
    (fy >= sil.neck && Math.abs(fx - sil.x) <= sil.neckWidth + (fy - sil.neck) * sil.shoulderSlope);
  // Each square: background if most of its pixels are, otherwise the mean brightness of its person pixels.
  const val = new Float32Array(N * N), bg = new Uint8Array(N * N);
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      let n = 0, sum = 0;
      for (let j = 0; j < M; j++)
        for (let i = 0; i < M; i++) {
          const p = (y * M + j) * H + x * M + i;
          if (!bgH[p]) n++, (sum += L[p]);
        }
      const k = y * N + x;
      if (n < M * M * 0.5 || !inside((x + 0.5) / N, (y + 0.5) / N)) bg[k] = 1;
      else val[k] = sum / n;
    }
  // Spread the shades evenly over the person (histogram equalisation), so hair, eyes, skin and beard all separate.
  const fg = [...val].filter((_, i) => !bg[i]).sort((a, b) => a - b);
  const rank = (v) => {
    let lo = 0, hi = fg.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (fg[m] < v) lo = m + 1;
      else hi = m;
    }
    return lo / (fg.length || 1);
  };
  // 1 = lightest .. 7 = darkest
  return [...val].map((v, i) => (bg[i] ? 0 : 1 + Math.min(6, Math.floor((1 - rank(v)) * 7))));
}

// A logo redrawn as squares in its own colours: [{x, y, fill}] in grid cells.
async function logoCells(logo) {
  const file = path.join(DIR, logo.file);
  if (!existsSync(file)) return [];
  const meta = await sharp(file).metadata();
  const cols = logo.rows ? Math.round((logo.rows * meta.width) / meta.height) : (logo.cols ?? 10);
  const rows = logo.rows ?? Math.round((cols * meta.height) / meta.width);
  const M = 6;
  const px = await sharp(file).ensureAlpha().resize(cols * M, rows * M, { fit: 'fill' }).raw().toBuffer();
  const W = cols * M, cells = [];
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++) {
      let a = 0, r = 0, g = 0, b = 0;
      for (let j = 0; j < M; j++)
        for (let i = 0; i < M; i++) {
          const p = ((y * M + j) * W + x * M + i) * 4;
          const al = px[p + 3] / 255;
          a += al, (r += px[p] * al), (g += px[p + 1] * al), (b += px[p + 2] * al);
        }
      if (a / (M * M) < (logo.coverage ?? 0.4)) continue;
      cells.push({ x, y, fill: rgbToHex([r / a, g / a, b / a]) });
    }
  return cells;
}

/* ------------------------------------------------------------------- cards */

const cards = [];

// 1. Header
async function header() {
  const card = new Card('header', 1280, 420, { period: 12, alt: `${cfg.fullName ?? cfg.name}: ${cfg.role}, ${cfg.location}` });
  card.frame();
  // face
  const N = 40, cell = 9, fx = 40, fy = 30;
  // "portrait": "logo" shows only the logo, filling the grid; otherwise the photo, with the logo in a corner
  const logoOnly = cfg.portrait === 'logo';
  const lv = logoOnly
    ? Array(N * N).fill(0)
    : ((await faceLevels(N)) ?? Array.from({ length: N * N }, (_, i) => Math.floor(rng('face' + i)() * 4)));
  const R = rng(cfg.username + 'face');
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const l = lv[y * N + x];
      const d = Math.hypot(x - N / 2, y - N / 2.4) / (N * 0.72);
      card.rect(fx + x * cell, fy + y * cell, cell - 1.5, cell - 1.5, l ? `f${l}` : 'q0', { rx: 1.6, anim: card.anim('pop', 0.15 + d * 2.1 + R() * 0.18, 0.35) });
    }
  // logo, drawn in squares in a corner of the portrait
  if (cfg.logo?.file) {
    const logo = logoOnly ? { ...cfg.logo, rows: N - 2 } : cfg.logo;
    const cells = await logoCells(logo);
    const w = Math.max(...cells.map((c) => c.x)) + 1, h = Math.max(...cells.map((c) => c.y)) + 1;
    const col = logoOnly ? Math.floor((N - w) / 2) : (cfg.logo.col ?? 29);
    const row = logoOnly ? Math.floor((N - h) / 2) : (cfg.logo.row ?? 1);
    for (const { x, y, fill } of cells) {
      const d = logoOnly ? 0.3 + (Math.hypot(col + x - N / 2, row + y - N / 2) / (N * 0.72)) * 2.1 : 2.5 + (x + y) * 0.05;
      card.rect(fx + (col + x) * cell, fy + (row + y) * cell, cell - 1.5, cell - 1.5, '', {
        rx: 1.6,
        anim: card.anim('pop', d, 0.35),
        attrs: `fill="${fill}"`,
      });
    }
  }
  // name grid
  const left = 440, width = 800;
  const name = pixelText(cfg.name.slice(0, 8));
  const cols = Math.max(40, name.length + 4);
  const g = width / cols;
  const rows = 11, gy = 74;
  const off = Math.floor((cols - name.length) / 2);
  const Rg = rng(cfg.username + 'grid');
  const lit = [];
  for (let x = 0; x < cols; x++)
    for (let y = 0; y < rows; y++) {
      const r = Rg();
      const base = r < 0.62 ? 0 : r < 0.92 ? 1 : 2;
      const px = left + x * g, py = gy + y * g;
      card.rect(px, py, g - 4, g - 4, `q${base}`, { rx: 3, anim: card.anim('pop', 0.1 + x * 0.025 + y * 0.012, 0.3) });
      const on = name[x - off]?.[y - 2];
      if (on) lit.push([px, py, x - off]);
    }
  for (const [px, py, nx] of lit)
    card.rect(px, py, g - 4, g - 4, 'nm', { rx: 3, anim: card.anim('pop', 1.4 + nx * 0.07, 0.35) });
  // soft light sweeping across the name
  card.defs.push(`<clipPath id="nm">${lit.map(([px, py]) => `<rect x="${r1(px)}" y="${r1(py)}" width="${r1(g - 4)}" height="${r1(g - 4)}" rx="3"/>`).join('')}</clipPath>`);
  card.defs.push(`<linearGradient id="sh" x1="0" x2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".6"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>`);
  const sweepStart = 1.4 + name.length * 0.07 + 0.6;
  card.add(`<g clip-path="url(#nm)"><rect x="${left - 180}" y="${gy}" width="160" height="${rows * g}" fill="url(#sh)" class="sw ${card.anim('sweep', sweepStart, 1.5, width + 200)}"/></g>`);
  card.text(left, 52, [['$ ', 'a', 700], ['whoami', 'm']], { size: 15, cls: 'm', anim: card.anim('fade', 0.1, 0.4) });
  card.text(left + width - 4, 52, `@${cfg.username}`, { size: 15, cls: 'm', anchor: 'end', anim: card.anim('fade', 0.2, 0.4) });
  card.text(left, gy + rows * g + 44, cfg.role, { size: 22, weight: 700, anim: card.anim('fade', 0.9, 0.5) });
  card.rect(left, gy + rows * g + 64, 12, 12, 'q3', { rx: 2, anim: card.anim('pop', 1.1, 0.3) });
  card.text(left + 22, gy + rows * g + 75, cfg.location, { size: 16, cls: 'm', anim: card.anim('fade', 1.1, 0.5) });
  return card;
}

// 2. About: git log --graph
function about() {
  const items = cfg.about;
  const lh = 48;
  const card = new Card('about', 1280, 92 + items.length * lh, { period: 12, alt: `About ${cfg.name}: ${items.map((i) => i.message).join('; ')}` });
  card.frame();
  card.label('git log --graph --oneline --author=' + cfg.username);
  const x0 = 56, y0 = 92;
  card.rect(x0 - 1.5, y0, 3, (items.length - 1) * lh, 'q2', { anim: card.anim('grow', 0.3, 0.45 * items.length) });
  items.forEach((it, i) => {
    const y = y0 + i * lh;
    const d = 0.35 + i * 0.45;
    card.rect(x0 - 8, y - 8, 16, 16, i === 0 ? 'q4' : 'q3', { rx: 3, anim: card.anim('pop', d, 0.35) });
    const segs = [[hash7(it.message) + ' ', 'a', 700]];
    if (i === 0) segs.push(['(', 'm'], ['HEAD -> ', 'a4', 700], ['main', 'a', 700], [') ', 'm']);
    segs.push([it.message, 't']);
    card.text(x0 + 32, y + 6, segs, { size: 18, anim: card.anim('fade', d + 0.1, 0.4) });
    card.text(1240, y + 6, it.when, { size: 15, cls: 'm', anchor: 'end', anim: card.anim('fade', d + 0.2, 0.4) });
  });
  return card;
}

// 3. Stack
function stack() {
  const items = cfg.stack.slice(0, 16);
  const per = 8, gap = 16, x0 = 40, tile = (1200 - gap * (per - 1)) / per;
  const rows = Math.ceil(items.length / per);
  const card = new Card('stack', 1280, 76 + rows * tile + (rows - 1) * gap + 36, { period: 12, alt: `Stack: ${items.map((i) => i.name).join(', ')}` });
  card.frame();
  card.label('ls ~/stack');
  items.forEach((it, i) => {
    const x = x0 + (i % per) * (tile + gap);
    const y = 68 + Math.floor(i / per) * (tile + gap);
    const a = card.anim('flip', 0.3 + i * 0.13, 0.45);
    card.add(`<g class="${a}">`);
    card.rect(x, y, tile, tile, 'q0', { rx: 12 });
    card.rect(x + tile - 18, y + 10, 8, 8, `q${2 + (i % 3)}`, { rx: 1.5 });
    card.add('</g>');
    drawIcon(card, it, x + tile / 2, y + tile / 2 - 12, 44, card.anim('pop', 0.55 + i * 0.13, 0.35));
    const size = textWidth(it.name, 14) > tile - 16 ? 12 : 14;
    card.text(x + tile / 2, y + tile - 22, it.name, { size, anchor: 'middle', anim: card.anim('fade', 0.6 + i * 0.13, 0.35) });
  });
  return card;
}

// 4. Stats
function stats() {
  const s = data.stats;
  const list = [
    ['commits', s.commits],
    ['PRs', s.prs],
    ['issues', s.issues],
    ['stars', s.stars],
    ['repos', s.repos],
  ];
  const card = new Card('stats', 630, 380, { period: 12, alt: `GitHub stats: ${list.map(([k, v]) => `${v} ${k}`).join(', ')}` });
  card.frame();
  card.label('git stats');
  card.sampleChip();
  const maxB = 8, B = 24, gap = 4, ground = 318;
  const maxV = Math.max(...list.map(([, v]) => v), 1);
  const colW = 550 / list.length;
  card.rect(32, ground + 2, 566, 2, 'q1');
  list.forEach(([k, v], t) => {
    const h = v <= 0 ? 0 : clamp(Math.round(1 + ((maxB - 1) * Math.log10(v + 1)) / Math.log10(maxV + 1)), 1, maxB);
    const cx = 40 + colW * t + colW / 2;
    for (let r = 0; r < h; r++)
      for (let c = 0; c < 2; c++) {
        const lvl = r === h - 1 ? 4 : r >= h - 3 ? 3 : 2;
        card.rect(cx - B - gap / 2 + c * (B + gap), ground - (r + 1) * (B + gap) + gap, B, B, `q${lvl}`, {
          rx: 3,
          anim: card.anim('drop', 0.3 + t * 0.3 + r * 0.09 + c * 0.03, 0.45),
        });
      }
    if (h === 0) card.rect(cx - B - gap / 2, ground - B, B * 2 + gap, B, 'none sb', { rx: 3, attrs: 'stroke-dasharray="3 3"' });
    const top = ground - Math.max(h, 1) * (B + gap);
    card.text(cx, top - 8, fmtNum(v), { size: 20, weight: 700, anchor: 'middle', anim: card.anim('fade', 0.5 + t * 0.3 + h * 0.09, 0.4) });
    card.text(cx, ground + 30, k, { size: 14, cls: 'm', anchor: 'middle', anim: card.anim('fade', 0.3 + t * 0.3, 0.4) });
  });
  return card;
}

// 5. Languages
function languages() {
  const entries = Object.entries(data.languages).sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((s, [, v]) => s + v, 0) || 1;
  const top = entries.slice(0, 5);
  const rest = entries.slice(5).reduce((s, [, v]) => s + v, 0);
  if (rest > 0) top.push(['Other', rest]);
  // largest remainder, so the squares add up to exactly 100
  let shares = top.map(([n, v]) => ({ n, exact: (v / total) * 100 }));
  shares.forEach((s) => (s.sq = Math.floor(s.exact)));
  let left = 100 - shares.reduce((s, x) => s + x.sq, 0);
  [...shares].sort((a, b) => (b.exact % 1) - (a.exact % 1)).forEach((s) => {
    if (left > 0) s.sq++, left--;
  });
  shares = shares.filter((s) => s.sq > 0);
  const card = new Card('languages', 630, 380, { period: 12, alt: `Languages: ${shares.map((s) => `${s.n} ${s.sq}%`).join(', ')}` });
  card.frame();
  card.label('linguist --breakdown');
  card.sampleChip();
  const cell = 26, x0 = 36, y0 = 82;
  const seq = shares.flatMap((s, i) => Array(s.sq).fill(i));
  for (let k = 0; k < 100; k++) {
    const x = x0 + (k % 10) * cell, y = y0 + Math.floor(k / 10) * cell;
    card.rect(x, y, cell - 4, cell - 4, 'q0', { rx: 3 });
    if (seq[k] !== undefined) card.rect(x, y, cell - 4, cell - 4, `g${seq[k]}`, { rx: 3, anim: card.anim('pop', 0.3 + k * 0.028, 0.3) });
  }
  const lx = 326;
  shares.forEach((s, i) => {
    const y = 98 + i * 40;
    const first = seq.indexOf(i);
    const d = 0.3 + first * 0.028;
    card.rect(lx, y - 13, 16, 16, `g${i}`, { rx: 3, anim: card.anim('pop', d, 0.3) });
    card.text(lx + 28, y, s.n, { size: 16, anim: card.anim('fade', d + 0.05, 0.4) });
    card.text(598, y, `${s.sq}%`, { size: 16, weight: 700, anchor: 'end', anim: card.anim('fade', d + 0.1, 0.4) });
  });
  card.text(lx, 352, '1 square = 1% of code', { size: 12, cls: 'm', anim: card.anim('fade', 3.2, 0.4) });
  return card;
}

// 6. Streak
function computeStreaks(days) {
  let longest = { start: 0, len: 0 }, run = null;
  days.forEach((d, i) => {
    if (d.count > 0) {
      run ??= { start: i, len: 0 };
      run.len++;
      if (run.len > longest.len) longest = { ...run };
    } else run = null;
  });
  let end = days.length - 1;
  if (days[end]?.count === 0) end--;
  let i = end;
  while (i >= 0 && days[i].count > 0) i--;
  return { longest, current: { start: i + 1, len: end - i } };
}
function streak() {
  const days = data.calendar.days;
  const { longest, current } = computeStreaks(days);
  const total = data.calendar.total ?? days.reduce((s, d) => s + d.count, 0);
  const card = new Card('streak', 1280, 300, {
    period: 14,
    alt: `${total} contributions in the last year. Current streak ${current.len} days, longest streak ${longest.len} days.`,
  });
  card.frame();
  card.label('git log --since="1 year ago" | streak');
  card.sampleChip();
  const max = Math.max(...days.map((d) => d.count), 1);
  const level = (c) => (c <= 0 ? 0 : c >= max * 0.75 ? 4 : c >= max * 0.5 ? 3 : c >= max * 0.25 ? 2 : 1);
  const first = utc(days[0].date).getUTCDay();
  const weeks = Math.ceil((days.length + first) / 7);
  const cell = Math.min(16, 856 / weeks), x0 = 40, y0 = 104;
  const pos = (i) => [x0 + Math.floor((i + first) / 7) * cell, y0 + ((i + first) % 7) * cell];
  const monthCols = [];
  days.forEach((d, i) => {
    const [x, y] = pos(i);
    const col = Math.floor((i + first) / 7);
    card.rect(x, y, cell - 3, cell - 3, `q${level(d.count)}`, { rx: 2.5, anim: card.anim('pop', 0.2 + col * 0.028 + ((i + first) % 7) * 0.012, 0.3) });
    const m = utc(d.date).getUTCMonth();
    if (((i + first) % 7 === 0 || i === 0) && monthCols.at(-1)?.m !== m) monthCols.push({ m, col, x });
  });
  // a month label for each month, dropping a cramped partial first month
  if (monthCols.length > 1 && monthCols[1].col - monthCols[0].col < 3) monthCols.shift();
  for (const { m, col, x } of monthCols)
    if (col < weeks - 2) card.text(x, y0 - 12, MONTHS[m], { size: 12, cls: 'm', anim: card.anim('fade', 0.2 + col * 0.028, 0.3) });
  // the longest streak lights up, one day at a time
  const startLight = 2.0;
  const step = longest.len ? Math.min(0.12, 3.4 / longest.len) : 0;
  for (let k = 0; k < longest.len; k++) {
    const [x, y] = pos(longest.start + k);
    card.rect(x - 1, y - 1, cell - 1, cell - 1, 'a4', { rx: 3, anim: card.anim('glow', startLight + k * step, 0.3), attrs: 'stroke-width="1.5"' });
  }
  // legend
  const lgx = x0 + weeks * cell - 3 - 40;
  card.text(lgx - 5 * 16 - 8, 250, 'Less', { size: 12, cls: 'm', anchor: 'end' });
  [0, 1, 2, 3, 4].forEach((l, i) => card.rect(lgx - (5 - i) * 16, 239, 13, 13, `q${l}`, { rx: 2.5 }));
  card.text(lgx + 6, 250, 'More', { size: 12, cls: 'm' });
  card.text(x0, 250, 'Longest streak lights up day by day', { size: 12, cls: 'm' });
  // numbers
  const sx = 940;
  card.rect(912, 76, 1, 190, 'q1');
  const range = (s, len) => (len ? `${fmtDay(days[s].date)} – ${fmtDay(days[s + len - 1].date)}` : 'no streak yet');
  const rowsN = [
    ['Total contributions', fmtNum(total), `since ${fmtDay(days[0].date)}, ${days[0].date.slice(0, 4)}`, 0.6],
    ['Current streak', `${current.len} ${current.len === 1 ? 'day' : 'days'}`, range(current.start, current.len), 0.9],
    ['Longest streak', `${longest.len} ${longest.len === 1 ? 'day' : 'days'}`, range(longest.start, longest.len), startLight + longest.len * step],
  ];
  rowsN.forEach(([k, v, sub, d], i) => {
    const y = 92 + i * 64;
    card.text(sx, y, k, { size: 13, cls: 'm', anim: card.anim('fade', d, 0.4) });
    card.text(sx, y + 28, v, { size: 26, weight: 700, cls: i === 2 ? 'a' : 't', anim: card.anim('fade', d + 0.1, 0.4) });
    card.text(1240, y + 27, sub, { size: 12, cls: 'm', anchor: 'end', anim: card.anim('fade', d + 0.2, 0.4) });
  });
  return card;
}

// 7. Projects
function projectsHeading() {
  const card = new Card('projects', 1280, 120, { period: 12, alt: 'Projects' });
  card.frame();
  card.label('ls ~/projects --pinned');
  card.text(40, 88, 'Projects', { size: 30, weight: 700, anim: card.anim('fade', 0.3, 0.4) });
  card.text(222, 88, `${cfg.projects.length} repos · click a card to open it`, { size: 15, cls: 'm', anim: card.anim('fade', 0.5, 0.4) });
  const R = rng(cfg.username + 'strip');
  for (let x = 0; x < 26; x++)
    for (let y = 0; y < 4; y++) {
      const r = R();
      card.rect(824 + x * 16, 30 + y * 16, 13, 13, `q${r < 0.4 ? 0 : r < 0.65 ? 1 : r < 0.82 ? 2 : r < 0.94 ? 3 : 4}`, { rx: 2.5, anim: card.anim('pop', 0.2 + x * 0.05 + y * 0.03, 0.3) });
    }
  return card;
}
function wrap(text, n) {
  const lines = [];
  let line = '';
  for (const w of text.split(/\s+/)) {
    if ((line + ' ' + w).trim().length > n) lines.push(line), (line = w);
    else line = (line + ' ' + w).trim();
  }
  if (line) lines.push(line);
  return lines;
}
function project(p, idx) {
  const card = new Card(`project-${idx + 1}`, 630, 210, { period: 12, alt: `${p.name}: ${p.description}` });
  card.frame();
  const extra = real?.repos?.[p.name.toLowerCase()];
  // identicon made of squares, from the repo name
  const R = rng(p.name);
  const ic = 11, ix = 630 - 32 - 5 * ic, iy = 26;
  for (let y = 0; y < 5; y++)
    for (let x = 0; x < 3; x++) {
      const r = R();
      if (r < 0.45) continue;
      const cls = `q${r < 0.7 ? 2 : r < 0.9 ? 3 : 4}`;
      for (const xx of new Set([x, 4 - x]))
        card.rect(ix + xx * ic, iy + y * ic, ic - 2, ic - 2, cls, { rx: 1.5, anim: card.anim('pop', 0.2 + (y + xx) * 0.06, 0.3) });
    }
  card.rect(32, 30, 14, 14, 'q3', { rx: 3, anim: card.anim('pop', 0.15, 0.3) });
  card.text(56, 44, p.name, { size: 22, weight: 700, anim: card.anim('fade', 0.25, 0.4) });
  if (extra && extra.stars > 0) card.text(ix - 14, 42, `${extra.stars} ${extra.stars === 1 ? 'star' : 'stars'}`, { size: 13, cls: 'm', anchor: 'end', anim: card.anim('fade', 0.4, 0.4) });
  wrap(p.description, 54).slice(0, 3).forEach((l, i) => card.text(32, 84 + i * 24, l, { size: 16, cls: 'm', anim: card.anim('fade', 0.45 + i * 0.12, 0.4) }));
  const lang = p.language ?? extra?.language ?? '';
  let x = 32;
  if (lang) {
    card.rect(x, 168, 12, 12, 'a', { rx: 2, anim: card.anim('pop', 0.9, 0.3) });
    card.text(x + 20, 179, lang, { size: 14, anim: card.anim('fade', 0.9, 0.4) });
    x += 20 + textWidth(lang, 14) + 20;
  }
  (p.tags ?? []).slice(0, 3).forEach((t, i) => {
    const label = '#' + t;
    const w = textWidth(label, 13) + 16;
    const a = card.anim('pop', 1.05 + i * 0.15, 0.3);
    card.add(`<g class="${a}">`);
    card.rect(x, 160, w, 27, 'q0', { rx: 6 });
    card.text(x + 8, 178, label, { size: 13, cls: 'm' });
    card.add('</g>');
    x += w + 8;
  });
  return card;
}

// 8. Links
function link(l, idx) {
  const card = new Card(`link-${idx + 1}`, 300, 84, { period: 10, alt: l.label });
  card.frame();
  drawIcon(card, l, 46, 42, 30, card.anim('pop', 0.2 + idx * 0.15, 0.35));
  card.text(80, 49, l.label, { size: 19, weight: 700, anim: card.anim('fade', 0.35 + idx * 0.15, 0.4) });
  [2, 3, 4].forEach((lv, i) => card.rect(236 + i * 14, 36, 10, 10, `q${lv}`, { rx: 2, anim: card.anim('pop', 0.6 + idx * 0.15 + i * 0.12, 0.3) }));
  return card;
}

// 9. Footer
function footer() {
  const card = new Card('footer', 1280, 176, { period: 12, alt: 'git push origin main: Everything up-to-date' });
  card.frame();
  const cmd = 'git push origin main';
  card.text(40, 52, [['$ ', 'a', 700], [cmd, 't']], { size: 18 });
  // a cover that steps back to type the command one letter at a time
  card.rect(40 + textWidth('$ ', 18), 32, textWidth(cmd, 18) + 4, 28, 'bg cv', { anim: card.anim('type', 0.3, cmd.length * 0.07, cmd.length) });
  const n = 40, bx = 230, cell = 18;
  card.text(40, 101, 'Writing objects:', { size: 15, cls: 'm', anim: card.anim('fade', 1.9, 0.3) });
  for (let i = 0; i < n; i++)
    card.rect(bx + i * cell, 88, cell - 4, cell - 4, i % 9 === 8 ? 'q4' : 'q3', { rx: 2.5, anim: card.anim('pop', 2.1 + i * 0.055, 0.25) });
  for (let i = 0; i < n; i++) card.rect(bx + i * cell, 88, cell - 4, cell - 4, 'none sb', { rx: 2.5 });
  card.text(bx + n * cell + 12, 101, '100%, done.', { size: 15, cls: 'm', anim: card.anim('fade', 2.1 + n * 0.055, 0.3) });
  card.text(40, 146, 'Everything up-to-date', { size: 18, weight: 700, cls: 'a', anim: card.anim('fade', 2.5 + n * 0.055, 0.4) });
  card.text(1240, 146, `github.com/${cfg.username}`, { size: 13, cls: 'm', anchor: 'end', anim: card.anim('fade', 2.7 + n * 0.055, 0.4) });
  return card;
}

/* ------------------------------------------------------------ sample data */

function sampleData() {
  const R = rng((cfg.username ?? 'me') + 'sample');
  const today = new Date();
  const end = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const startDay = end - (52 * 7 + new Date(end).getUTCDay()) * 864e5;
  const days = [];
  for (let t = startDay; t <= end; t += 864e5) {
    const dow = new Date(t).getUTCDay();
    const busy = R() < (dow === 0 || dow === 6 ? 0.35 : 0.7);
    days.push({ date: new Date(t).toISOString().slice(0, 10), count: busy ? Math.floor(R() * R() * 14) + 1 : 0 });
  }
  for (let k = 0; k < 23; k++) days[200 + k].count ||= 1 + Math.floor(R() * 5);
  for (let k = 0; k < 6; k++) days[days.length - 1 - k].count ||= 2;
  return {
    stats: { commits: 1240, prs: 38, issues: 17, stars: 46, repos: 30 },
    languages: { TypeScript: 41, PHP: 22, 'C#': 15, JavaScript: 10, Blade: 6, Lua: 3, HTML: 3 },
    calendar: { days, total: days.reduce((s, d) => s + d.count, 0) },
  };
}

/* ------------------------------------------------------------------ output */

cards.push(await header(), about(), stack(), stats(), languages(), streak(), projectsHeading());
cfg.projects.slice(0, 4).forEach((p, i) => cards.push(project(p, i)));
cfg.links.slice(0, 4).forEach((l, i) => cards.push(link(l, i)));
cards.push(footer());

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });
let bytes = 0;
const files = {};
for (const card of cards)
  for (const mode of MODES) {
    const svg = await card.render(mode);
    bytes += svg.length;
    // the content hash in the name changes the image URL whenever the card changes, so no old cached copy is shown
    const file = `${card.name}-${mode}-${createHash('sha1').update(svg).digest('hex').slice(0, 8)}.svg`;
    files[`${card.name}-${mode}`] = file;
    await writeFile(path.join(OUT, file), svg);
  }

const pic = (name, alt, width) =>
  `<picture><source media="(prefers-color-scheme: dark)" srcset="profile/cards/${files[name + '-dark']}"><source media="(prefers-color-scheme: light)" srcset="profile/cards/${files[name + '-light']}"><img alt="${esc(alt)}" src="profile/cards/${files[name + '-dark']}" width="${width}"></picture>`;
const byName = Object.fromEntries(cards.map((c) => [c.name, c]));
const full = (n) => `<p align="center">\n  ${pic(n, byName[n].alt, '100%')}\n</p>`;
const projectCards = cfg.projects.slice(0, 4).map((p, i) => `<a href="${esc(p.url)}">${pic(`project-${i + 1}`, byName[`project-${i + 1}`].alt, '49%')}</a>`);
const linkCards = cfg.links.slice(0, 4).map((l, i) => `<a href="${esc(l.url)}">${pic(`link-${i + 1}`, l.label, '23%')}</a>`);

const readme = [
  `<!-- Made by profile/render.mjs. Edit profile/config.json instead of this file: it is rewritten on every build. -->`,
  full('header'),
  full('about'),
  full('stack'),
  `<p align="center">\n  ${pic('stats', byName.stats.alt, '49%')}\n  ${pic('languages', byName.languages.alt, '49%')}\n</p>`,
  full('streak'),
  full('projects'),
  ...[0, 2].filter((i) => projectCards[i]).map((i) => `<p align="center">\n  ${projectCards.slice(i, i + 2).join('\n  ')}\n</p>`),
  `<p align="center">\n  ${linkCards.join('\n  ')}\n</p>`,
  full('footer'),
  '',
].join('\n\n');
await writeFile(path.join(ROOT, 'README.md'), readme);

console.log(`render: ${cards.length} cards x 2 modes (${Math.round(bytes / 1024)} KB) ${SAMPLE ? 'with SAMPLE data' : 'with real data'}. README.md written.`);
