// Renders social avatars and banners from the site's logo symbol: node brand/avatars/make.mjs
import sharp from 'sharp';
import { readFileSync, existsSync, mkdirSync, copyFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';

const d = readFileSync('src/components/Symbol.astro', 'utf8').match(/ d="([^"]+)"/)[1];
const S = 1024;
const symbol = (fill, scale) =>
  `<path fill="${fill}" transform="translate(${S / 2} ${S / 2}) scale(${(S * scale) / 48}) translate(-24 -24)" d="${d}"/>`;

// Same character mist as the landing page, kept clear of the centre; seeded so reruns match.
let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const mist = (accent) => {
  let out = '';
  for (let y = 20; y < S; y += 30)
    for (let x = 12; x < S; x += 22) {
      const r = Math.hypot(x - S / 2, y - S / 2) / (S / 2);
      const ring = Math.exp(-(((r - 0.82) / 0.14) ** 2));
      const ch = '·:+*=~-.'[Math.floor(rnd() * 8)];
      const o = (0.08 + ring * 1.1) * (0.3 + rnd() * 0.7) * (r > 0.66 ? 1 : 0);
      if (o > 0.02) out += `<text x="${x}" y="${y}" fill="${rnd() < ring * 0.8 ? accent : '#96928a'}" opacity="${o.toFixed(2)}">${ch}</text>`;
    }
  return `<g font-family="Menlo, monospace" font-size="28" font-weight="bold" text-anchor="middle">${out}</g>`;
};

const variants = {
  'ink': ['#141210', symbol('#ffffff', 0.66)],
  'white': ['#ffffff', symbol('#141210', 0.66)],
  'ripple': ['#141210', mist('#8b5cf6') + symbol('#ffffff', 0.6)],
};

for (const [name, [bg, body]] of Object.entries(variants)) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}"><rect width="${S}" height="${S}" fill="${bg}"/>${body}</svg>`;
  await sharp(Buffer.from(svg)).png().toFile(`brand/avatars/avatar-${name}.png`);
}

// Contact sheet: circle crops at large and small sizes, for checking only.
const tiles = [];
for (const [i, name] of Object.keys(variants).entries())
  for (const [size, top] of [[320, 20], [48, 370]]) {
    const mask = Buffer.from(`<svg width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}"/></svg>`);
    const input = await sharp(`brand/avatars/avatar-${name}.png`).resize(size).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
    tiles.push({ input, left: 20 + i * 340 + (320 - size) / 2, top });
  }
await sharp({ create: { width: 1040, height: 440, channels: 4, background: '#777777' } }).composite(tiles).png().toFile(process.argv[2] ?? '/dev/null');

// Banners go through headless Chrome, which can load the woff2 wordmark font.
const banners = { 'linkedin-company': [1128, 191, 2], 'linkedin-personal': [1584, 396, 1], 'bluesky': [1500, 500, 2] };
const font = readFileSync('public/fonts/iAWriterQuattroV.woff2').toString('base64');
const tmp = mkdtempSync(`${tmpdir()}/banner-`);
for (const [name, [w, h, scale]] of Object.entries(banners)) {
  seed = 7;
  let chars = '';
  for (let y = 12; y < h + 10; y += 17)
    for (let x = 8; x < w; x += 13) {
      const r = Math.hypot((x - w / 2) / (w / 2), (y - h / 2) / h);
      const ring = Math.exp(-(((r - 0.82) / 0.16) ** 2));
      const ch = '·:+*=~-.'[Math.floor(rnd() * 8)];
      const o = r > 0.6 ? (0.1 + ring * 0.8) * (0.3 + rnd() * 0.7) : 0;
      if (o > 0.02) chars += `<text x="${x}" y="${y}" fill="${rnd() < ring * 0.8 ? '#8b5cf6' : '#96928a'}" opacity="${o.toFixed(2)}">${ch}</text>`;
    }
  const size = Math.min(h * 0.24, 84);
  writeFileSync(`${tmp}/b.html`, `<style>
@font-face{font-family:Q;src:url(data:font/woff2;base64,${font}) format('woff2');font-weight:400 700}
body{margin:0;width:${w}px;height:${h}px;background:#141210;overflow:hidden}
svg.bg{position:absolute;font:bold 14px Menlo,monospace;text-anchor:middle}
div{position:absolute;width:${w}px;height:${h}px;display:flex;align-items:center;justify-content:center;gap:${size * 0.5}px;
font:${size}px Q;letter-spacing:-.045em;word-spacing:-.18em;color:#fff;white-space:nowrap}
</style><svg class="bg" width="${w}" height="${h}">${chars}</svg>
<div><svg width="${size * 1.9}" height="${size * 1.9}" viewBox="0 0 48 48"><path fill="#fff" d="${d}"/></svg><span>tiny <span style="font-weight:550">big</span> <b>labs</b></span></div>`);
  execFileSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless', '--hide-scrollbars',
    `--window-size=${w},${h}`, `--force-device-scale-factor=${scale}`, `--screenshot=${process.cwd()}/brand/avatars/banner-${name}.png`,
    `file://${tmp}/b.html`], { stdio: 'ignore' });
}
rmSync(tmp, { recursive: true });

// iCloud Drive doesn't upload what a symlink points to, so copy real files there.
const icloud = `${process.env.HOME}/Library/Mobile Documents/com~apple~CloudDocs/Tiny Big Labs`;
if (existsSync(icloud)) {
  const dest = `${icloud}/Marketing/Avatars`;
  mkdirSync(dest, { recursive: true });
  const files = [...Object.keys(variants).map((n) => `avatar-${n}.png`), ...Object.keys(banners).map((n) => `banner-${n}.png`)];
  for (const f of files) copyFileSync(`brand/avatars/${f}`, `${dest}/${f}`);
}
