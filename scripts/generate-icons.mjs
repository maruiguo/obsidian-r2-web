// Build-time PWA icon generation (192/512 PNG + maskable + apple-touch).
//
// Why build-time: the repo push channel only carries UTF-8 text files, so
// binary PNGs cannot be committed. This script draws the same gem as
// public/icon.svg procedurally (supersampled polygons, gradient background)
// and encodes PNG by hand with node:zlib — no image dependency needed.
// The Vite plugin in vite.config.ts emits these into dist/ on every build.
//
// Standalone use (verification): node scripts/generate-icons.mjs <outdir>

import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// ------------------------------------------------------------ PNG encoder
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(width, height, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + width * 4)] = 0; // filter: none
    rgba.copy(raw, y * (1 + width * 4) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ------------------------------------------------------------ drawing
// Geometry in the icon.svg 512x512 coordinate space.
const GEM = [[256, 84], [392, 196], [330, 428], [182, 428], [120, 196]];
const GEM_TOP = [[256, 84], [392, 196], [256, 268], [120, 196]];
const GEM_BOTTOM = [[256, 268], [330, 428], [182, 428]];
const GEM_LEFT = [[120, 196], [256, 268], [182, 428]];
const GEM_RIGHT = [[392, 196], [330, 428], [256, 268]];

function hexColor(hex) {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}
const C = {
  bgTop: hexColor("#2b2b40"),
  bgBottom: hexColor("#16161f"),
  gem: hexColor("#7c6cf0"),
  gemTop: hexColor("#b3a8ff"),
  gemBottom: hexColor("#5a4bd1"),
  gemLeft: hexColor("#6a5ae8"),
  gemRight: hexColor("#4c3fc4"),
  glow: hexColor("#7c6cf0"),
};

function pointInPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function scalePoly(poly, scale) {
  return poly.map(([x, y]) => [256 + (x - 256) * scale, 256 + (y - 256) * scale]);
}

/**
 * Render one icon.
 * variant "any": rounded corners, transparent outside (like icon.svg).
 * variant "maskable": full-bleed background, gem shrunk into the safe zone.
 * variant "apple": full-bleed square (iOS applies its own corner mask).
 */
export function generateIconPng(size, variant = "any") {
  const SS = 4; // supersampling for antialiasing
  const gemScale = variant === "maskable" ? 0.76 : 1;
  const polys = [
    [scalePoly(GEM, gemScale), C.gem],
    [scalePoly(GEM_LEFT, gemScale), C.gemLeft],
    [scalePoly(GEM_RIGHT, gemScale), C.gemRight],
    [scalePoly(GEM_BOTTOM, gemScale), C.gemBottom],
    [scalePoly(GEM_TOP, gemScale), C.gemTop],
  ];
  const radius = 96; // icon.svg rx
  const rgba = Buffer.alloc(size * size * 4);

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          // Sample point in 512-space.
          const x = ((px + (sx + 0.5) / SS) / size) * 512;
          const y = ((py + (sy + 0.5) / SS) / size) * 512;
          if (variant === "any") {
            // Rounded-rect clip.
            const cx = Math.max(radius, Math.min(512 - radius, x));
            const cy = Math.max(radius, Math.min(512 - radius, y));
            if ((x - cx) ** 2 + (y - cy) ** 2 > radius * radius) continue;
          }
          // Background: diagonal gradient + soft radial glow behind the gem.
          const t = (x + y) / 1024;
          let cr = C.bgTop[0] + (C.bgBottom[0] - C.bgTop[0]) * t;
          let cg = C.bgTop[1] + (C.bgBottom[1] - C.bgTop[1]) * t;
          let cb = C.bgTop[2] + (C.bgBottom[2] - C.bgTop[2]) * t;
          const dist = Math.hypot(x - 256, y - 250) / 340;
          const glow = Math.max(0, 1 - dist) ** 2 * 0.35;
          cr += (C.glow[0] - cr) * glow;
          cg += (C.glow[1] - cg) * glow;
          cb += (C.glow[2] - cb) * glow;
          for (const [poly, color] of polys) {
            if (pointInPolygon(x, y, poly)) {
              [cr, cg, cb] = color;
            }
          }
          r += cr; g += cg; b += cb; a += 255;
        }
      }
      const n = SS * SS;
      const idx = (py * size + px) * 4;
      // Un-premultiply-ish: average colour over covered samples only.
      const covered = a / 255;
      rgba[idx] = covered ? Math.round(r / covered) : 0;
      rgba[idx + 1] = covered ? Math.round(g / covered) : 0;
      rgba[idx + 2] = covered ? Math.round(b / covered) : 0;
      rgba[idx + 3] = Math.round(a / n);
    }
  }
  return encodePng(size, size, rgba);
}

export const ICON_FILES = [
  { fileName: "icon-192.png", size: 192, variant: "any" },
  { fileName: "icon-512.png", size: 512, variant: "any" },
  { fileName: "icon-maskable-512.png", size: 512, variant: "maskable" },
  { fileName: "apple-touch-icon.png", size: 180, variant: "apple" },
];

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const outdir = process.argv[2] ?? ".";
  mkdirSync(outdir, { recursive: true });
  for (const { fileName, size, variant } of ICON_FILES) {
    const png = generateIconPng(size, variant);
    writeFileSync(join(outdir, fileName), png);
    console.log(`${fileName}: ${size}x${size} ${variant}, ${png.length} bytes`);
  }
}
