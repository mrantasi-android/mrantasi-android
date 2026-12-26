const fs = require('fs');
const path = require('path');

const SRC_DIR = path.join(__dirname, '..', 'src');
const WWW_DIR = path.join(__dirname, '..', 'www');
const VENDOR_DIR = path.join(WWW_DIR, 'vendor');

const PAGE_MAP = {
  'Login.html': 'index.html',
  'Laporan.html': 'laporan.html',
  'Dashboard.html': 'dashboard.html',
  'AnggotaDashboard.html': 'anggota-dashboard.html',
  'Admin.html': 'admin.html',
  'Pimpinan.html': 'pimpinan.html',
  'ForgotPassword.html': 'forgot-password.html',
  'ResetPassword.html': 'reset-password.html',
  'Triage.html': 'triage.html'
};

const VENDOR_ASSETS = [
  { url: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css', file: 'leaflet.css' },
  { url: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js', file: 'leaflet.js' },
  { url: 'https://unpkg.com/leaflet.markercluster@1.5.3/dist/MarkerCluster.css', file: 'MarkerCluster.css' },
  { url: 'https://unpkg.com/leaflet.markercluster@1.5.3/dist/MarkerCluster.Default.css', file: 'MarkerCluster.Default.css' },
  { url: 'https://unpkg.com/leaflet.markercluster@1.5.3/dist/leaflet.markercluster.js', file: 'leaflet.markercluster.js' },
  { url: 'https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js', file: 'chart.umd.min.js' }
];

async function downloadVendorAssets() {
  fs.mkdirSync(VENDOR_DIR, { recursive: true });
  const downloaded = new Map();
  for (const item of VENDOR_ASSETS) {
    try {
      const res = await fetch(item.url);
      if (res.ok) {
        const text = await res.text();
        fs.writeFileSync(path.join(VENDOR_DIR, item.file), text, 'utf8');
        downloaded.set(item.url, `vendor/${item.file}`);
        console.log(`[VENDOR OK] ${item.file}`);
      }
    } catch (e) {
      console.warn(`[VENDOR SKIP] Gagal unduh ${item.file}, tetap pakai CDN.`);
    }
  }
  return downloaded;
}

const BUILD_VER = Date.now();

function readPartial(name, stack = new Set()) {
  if (name === 'ApiClient') {
    return `<script src="js/config.js?v=${BUILD_VER}"></script>\n<script src="js/api-client.js?v=${BUILD_VER}"></script>\n<script src="js/native-bridge.js?v=${BUILD_VER}"></script>\n<script src="js/mobile-nav.js?v=${BUILD_VER}"></script>`;
  }
  const filePath = path.join(SRC_DIR, `${name}.html`);
  if (!fs.existsSync(filePath)) {
    console.warn(`[WARN] Partial tidak ditemukan: src/${name}.html`);
    return '';
  }
  if (stack.has(name)) return '';
  const next = new Set(stack);
  next.add(name);
  return resolveTemplates(fs.readFileSync(filePath, 'utf8'), next);
}

function resolveTemplates(html, stack = new Set()) {
  let out = html.replace(/<\?!=\s*include\(\s*['"]([^'"]+)['"]\s*\)\s*;?\s*\?>/g, (_, n) => readPartial(n.trim(), stack));
  out = out.replace(/<base\s+target=["']_top["']\s*\/?>/gi, '');
  out = out.replace(/<\?=\s*webAppUrl\s*\?>/g, 'https://mrantasi.my.id');
  out = out.replace(/<\?=\s*typeof\s+initialTicket[\s\S]*?\?>/g, '');
  out = out.replace(/<\?=\s*[^?]*\?>/g, '');
  return out;
}

async function main() {
  fs.mkdirSync(WWW_DIR, { recursive: true });
  const vendorMap = await downloadVendorAssets();

  for (const srcName of Object.keys(PAGE_MAP)) {
    const srcPath = path.join(SRC_DIR, srcName);
    if (!fs.existsSync(srcPath)) {
      console.warn(`[SKIP] src/${srcName} belum diunggah.`);
      continue;
    }
    let compiled = resolveTemplates(fs.readFileSync(srcPath, 'utf8'));
    for (const [cdnUrl, localRel] of vendorMap.entries()) {
      compiled = compiled.split(cdnUrl).join(localRel);
    }
    const outName = PAGE_MAP[srcName];
    fs.writeFileSync(path.join(WWW_DIR, outName), compiled, 'utf8');
    console.log(`[OK] src/${srcName} -> www/${outName}`);
    if (srcName === 'Login.html') {
      fs.writeFileSync(path.join(WWW_DIR, 'login.html'), compiled, 'utf8');
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
