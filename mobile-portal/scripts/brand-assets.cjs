// Builds the source images @capacitor/assets turns into every Android icon size, plus
// the intro logo, the notification picture and the offline-page logo.
// Input: assets/logo-source.png (the OmniX logo on a clear background). The logo is never recoloured.
const sharp = require('sharp');
const LOGO = 'assets/logo-source.png';
const RES = 'android/app/src/main/res/drawable-nodpi';
const CLEAR = { r: 0, g: 0, b: 0, alpha: 0 };

/** The app's night sky: deep blue in the middle fading to near-black. */
function night(size, round = false) {
  const shape = round
    ? `<circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="url(#g)"/>`
    : `<rect width="${size}" height="${size}" fill="url(#g)"/>`;
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">
      <defs><radialGradient id="g" cx="50%" cy="46%" r="70%">
        <stop offset="0" stop-color="#1B2A63"/><stop offset="0.45" stop-color="#0A1030"/><stop offset="1" stop-color="#05070F"/>
      </radialGradient>
      <radialGradient id="h" cx="50%" cy="46%" r="42%">
        <stop offset="0" stop-color="#F5B82E" stop-opacity="0.32"/><stop offset="0.6" stop-color="#22D3EE" stop-opacity="0.10"/><stop offset="1" stop-color="#000" stop-opacity="0"/>
      </radialGradient></defs>
      ${shape}
      <circle cx="${size / 2}" cy="${size * 0.46}" r="${size * 0.42}" fill="url(#h)"/>
    </svg>`,
  );
}

async function logo(inner) {
  const trimmed = await sharp(LOGO).trim().toBuffer();
  return sharp(trimmed).resize(inner, inner, { fit: 'contain', background: CLEAR }).toBuffer();
}

async function onNight(out, size, inner, round = false) {
  await sharp(night(size, round))
    .composite([{ input: await logo(inner), gravity: 'center' }])
    .png()
    .toFile(out);
}

(async () => {
  require('fs').mkdirSync(RES, { recursive: true });
  await onNight('assets/icon-only.png', 1024, 860);
  // @capacitor/assets insets the adaptive foreground to the visible 66%, so the logo can fill most of it.
  await sharp({ create: { width: 1024, height: 1024, channels: 4, background: CLEAR } })
    .composite([{ input: await logo(820), gravity: 'center' }])
    .png()
    .toFile('assets/icon-foreground.png');
  await sharp(night(1024)).png().toFile('assets/icon-background.png');
  await sharp(await logo(720)).png({ compressionLevel: 9 }).toFile(`${RES}/intro_logo.png`);
  await onNight(`${RES}/notify_large.png`, 256, 210, true);
  await sharp(await logo(420)).png({ compressionLevel: 9 }).toFile('www/logo.png');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
