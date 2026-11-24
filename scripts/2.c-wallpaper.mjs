// One-off: recompresses design/painting-wallpaper.jpeg into apps/web/public/img/ (at most 200 KB)
// with the pinned headless Chromium canvas, so no image tool is needed.
import { chromium } from '@playwright/test';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(resolve(root, 'design/painting-wallpaper.jpeg')).toString('base64');
const width = Number(process.argv[2] ?? 1600);
const browser = await chromium.launch();
const page = await browser.newPage();
const b64 = await page.evaluate(
  async ({ src, width }) => {
    const img = new Image();
    img.src = `data:image/jpeg;base64,${src}`;
    await img.decode();
    const scale = Math.min(1, width / img.naturalWidth);
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * scale);
    c.height = Math.round(img.naturalHeight * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    for (let q = 0.8; q > 0.1; q -= 0.05) {
      const url = c.toDataURL('image/jpeg', q);
      if (url.length * 0.75 <= 190 * 1024) return url.split(',')[1];
    }
    throw new Error('cannot reach 190 KB');
  },
  { src, width },
);
await browser.close();
mkdirSync(resolve(root, 'apps/web/public/img'), { recursive: true });
const out = resolve(root, 'apps/web/public/img/painting-wallpaper.jpeg');
writeFileSync(out, Buffer.from(b64, 'base64'));
console.log('wrote', out, Buffer.from(b64, 'base64').length, 'bytes');
