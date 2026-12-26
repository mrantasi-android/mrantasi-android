const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const ASSETS_DIR = path.join(__dirname, '..', 'assets');
const CUSTOM_LOGO = path.join(ASSETS_DIR, 'logo.png');
const CUSTOM_ICON_ONLY = path.join(ASSETS_DIR, 'icon-only.png');
const NAVY_BG = { r: 11, g: 20, b: 38, alpha: 1 }; // #0B1426
const TRANSPARENT = { r: 0, g: 0, b: 0, alpha: 0 };

const DEFAULT_LOGO_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800" viewBox="0 0 24 24">
  <defs>
    <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#F97316"/>
      <stop offset="100%" stop-color="#DC2626"/>
    </linearGradient>
  </defs>
  <rect x="0" y="0" width="24" height="24" rx="5.5" fill="url(#g)"/>
  <g transform="translate(3.6, 2.9) scale(0.7)">
    <path d="M12 2L3 7V12C3 17.55 6.84 22.74 12 24C17.16 22.74 21 17.55 21 12V7L12 2Z" fill="#FFFFFF"/>
    <path d="M11 7H13V11H17V13H13V17H11V13H7V11H11V7Z" fill="#EA580C"/>
  </g>
</svg>
`;

const SPLASH_BG_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" width="2732" height="2732" viewBox="0 0 2732 2732">
  <defs>
    <radialGradient id="glow1" cx="50%" cy="46%" r="42%">
      <stop offset="0%" stop-color="#F97316" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="#0B1426" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="glow2" cx="25%" cy="80%" r="45%">
      <stop offset="0%" stop-color="#3B82F6" stop-opacity="0.14"/>
      <stop offset="100%" stop-color="#0B1426" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="2732" height="2732" fill="#0B1426"/>
  <rect width="2732" height="2732" fill="url(#glow1)"/>
  <rect width="2732" height="2732" fill="url(#glow2)"/>
</svg>
`;

function hasFile(filePath) {
  return fs.existsSync(filePath) && fs.statSync(filePath).size > 0;
}

/**
 * Pastikan gambar unggahan tepat 1:1 (persegi) tanpa menarik/mengubah rasio logo (anti-oval)
 */
async function ensureExactSquare(filePath, targetSize, bgColor, label) {
  const meta = await sharp(filePath).metadata();
  if (meta.width === targetSize && meta.height === targetSize) {
    console.log(`[ASSETS KEEP] ${label} sudah presisi ${targetSize}x${targetSize}`);
    return;
  }
  const buf = await sharp(filePath)
    .resize(targetSize, targetSize, { fit: 'contain', background: bgColor })
    .png()
    .toBuffer();
  fs.writeFileSync(filePath, buf);
  console.log(`[ASSETS NORMALIZE] ${label} (${meta.width}x${meta.height}) -> ${targetSize}x${targetSize} proporsional`);
}

async function loadLogoBuffer(sizePx) {
  let input = Buffer.from(DEFAULT_LOGO_SVG);
  let label = 'logo vektor bawaan MRANTASI';

  if (hasFile(CUSTOM_LOGO)) {
    input = CUSTOM_LOGO;
    label = 'assets/logo.png';
  } else if (hasFile(CUSTOM_ICON_ONLY)) {
    input = CUSTOM_ICON_ONLY;
    label = 'assets/icon-only.png';
  }

  console.log(`[ASSETS GEN] Sumber: ${label} (${sizePx}px)`);
  return sharp(input)
    .resize(sizePx, sizePx, { fit: 'contain', background: TRANSPARENT })
    .png()
    .toBuffer();
}

async function main() {
  fs.mkdirSync(ASSETS_DIR, { recursive: true });

  const iconBgPath = path.join(ASSETS_DIR, 'icon-background.png');
  const iconFgPath = path.join(ASSETS_DIR, 'icon-foreground.png');
  const iconOnlyPath = path.join(ASSETS_DIR, 'icon-only.png');
  const splashPath = path.join(ASSETS_DIR, 'splash.png');
  const splashDarkPath = path.join(ASSETS_DIR, 'splash-dark.png');

  if (hasFile(iconBgPath)) {
    await ensureExactSquare(iconBgPath, 1024, NAVY_BG, 'assets/icon-background.png');
  } else {
    await sharp({ create: { width: 1024, height: 1024, channels: 4, background: NAVY_BG } })
      .png().toFile(iconBgPath);
  }

  if (hasFile(iconFgPath)) {
    await ensureExactSquare(iconFgPath, 1024, TRANSPARENT, 'assets/icon-foreground.png');
  } else {
    const fgLogo = await loadLogoBuffer(580);
    await sharp({ create: { width: 1024, height: 1024, channels: 4, background: TRANSPARENT } })
      .composite([{ input: fgLogo, gravity: 'center' }]).png().toFile(iconFgPath);
  }

  if (hasFile(iconOnlyPath)) {
    await ensureExactSquare(iconOnlyPath, 1024, NAVY_BG, 'assets/icon-only.png');
  } else {
    const onlyLogo = await loadLogoBuffer(720);
    await sharp({ create: { width: 1024, height: 1024, channels: 4, background: NAVY_BG } })
      .composite([{ input: onlyLogo, gravity: 'center' }]).png().toFile(iconOnlyPath);
  }

  let generatedSplashBuf = null;
  if (hasFile(splashPath)) {
    await ensureExactSquare(splashPath, 2732, NAVY_BG, 'assets/splash.png');
  } else {
    const splashLogo = await loadLogoBuffer(620);
    generatedSplashBuf = await sharp(Buffer.from(SPLASH_BG_SVG))
      .composite([{ input: splashLogo, gravity: 'center' }]).png().toBuffer();
    fs.writeFileSync(splashPath, generatedSplashBuf);
  }

  if (hasFile(splashDarkPath)) {
    await ensureExactSquare(splashDarkPath, 2732, NAVY_BG, 'assets/splash-dark.png');
  } else if (hasFile(splashPath)) {
    fs.copyFileSync(splashPath, splashDarkPath);
    console.log('[ASSETS COPY] Menyalin assets/splash.png -> assets/splash-dark.png');
  } else if (generatedSplashBuf) {
    fs.writeFileSync(splashDarkPath, generatedSplashBuf);
  }

  console.log('[ASSETS OK] Seluruh aset ikon & splash 1:1 presisi siap dirakit.');
}

main().catch((err) => {
  console.error('[ASSETS ERROR]', err);
  process.exit(1);
});
