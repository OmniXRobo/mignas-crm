// Builds the web logo, favicons and home-screen icons from the original in brand/.
// Run after changing the logo: `pnpm icons`. Outputs are committed; the original is never altered.
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const logo = join(root, 'brand', 'logo-transparent.png');
const pub = join(root, 'apps/web/public');
const app = join(root, 'apps/web/src/app');
await mkdir(join(pub, 'brand'), { recursive: true });
await mkdir(join(pub, 'icons'), { recursive: true });

const WHITE = { r: 255, g: 255, b: 255, alpha: 1 };
/** The logo centred on a white square, at `scale` of its width (for icons that cannot be clear). */
const onWhite = async (size, scale) => {
  const inner = Math.round(size * scale);
  const art = await sharp(logo).resize(inner, inner).png().toBuffer();
  return sharp({ create: { width: size, height: size, channels: 4, background: WHITE } })
    .composite([{ input: art, gravity: 'centre' }])
    .png({ palette: true, quality: 90, effort: 10 });
};

const jobs = [
  // 2x the largest display size (login 160 px).
  sharp(logo)
    .resize(320, 320)
    .png({ palette: true, quality: 90, effort: 10 })
    .toFile(join(pub, 'brand', 'logo.png')),
  sharp(logo).resize(64, 64).png({ palette: true, quality: 90 }).toFile(join(app, 'icon.png')),
  // iOS fills clear areas with black, so its home-screen icon sits on white.
  onWhite(180, 0.9).then((s) => s.toFile(join(app, 'apple-icon.png'))),
];
for (const size of [192, 512]) {
  // Android home screen: the clear logo as it is, and a version with room for the launcher's mask.
  jobs.push(
    sharp(logo)
      .resize(size, size)
      .png({ palette: true, quality: 90, effort: 10 })
      .toFile(join(pub, 'icons', `icon-${size}.png`)),
    onWhite(size, 0.72).then((s) => s.toFile(join(pub, 'icons', `icon-maskable-${size}.png`))),
  );
}
await Promise.all(jobs);
console.log('icons written');
