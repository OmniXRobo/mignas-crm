// Builds the source images @capacitor/assets turns into every Android/iOS icon and splash size.
// Input: www/logo.png (copy of flydesk/brand/logo-transparent.png). The logo is never recoloured.
const sharp = require('sharp');
const LOGO = 'www/logo.png';
const WHITE = { r: 255, g: 255, b: 255, alpha: 1 };
const DARK = { r: 11, g: 20, b: 26, alpha: 1 };
const CLEAR = { r: 0, g: 0, b: 0, alpha: 0 };

async function place(out, size, bg, inner) {
  const logo = await sharp(LOGO).resize(inner, inner, { fit: 'contain', background: CLEAR }).toBuffer();
  await sharp({ create: { width: size, height: size, channels: 4, background: bg } })
    .composite([{ input: logo, gravity: 'center' }])
    .png()
    .toFile(out);
}

(async () => {
  await place('assets/icon-only.png', 1024, WHITE, 820);
  await place('assets/icon-foreground.png', 1024, CLEAR, 600); // adaptive icon safe zone is the middle 66%
  await sharp({ create: { width: 1024, height: 1024, channels: 4, background: WHITE } }).png().toFile('assets/icon-background.png');
  await place('assets/splash.png', 2732, WHITE, 640);
  await place('assets/splash-dark.png', 2732, DARK, 640);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
