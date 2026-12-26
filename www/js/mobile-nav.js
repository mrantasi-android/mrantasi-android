/**
 * MRANTASI Mobile Bottom Navigation + Floating Center Map FAB + 3-Column Grid Submenu
 * Aktif otomatis pada layar HP (max-width: 1024px) di seluruh Dashboard (Lembaga, Anggota, Admin, Pimpinan)
 * Tanpa mengubah tampilan sidebar di desktop.
 */
(function(global) {
  if (global.__MRANTASI_MOBILE_NAV_INIT__) return;
  global.__MRANTASI_MOBILE_NAV_INIT__ = true;

  var navState = {
    sidebar: null,
    items: [],
    slots: { left1: null, left2: null, center: null, right1: null },
    observer: null,
    syncTimer: null
  };

  var ICON_TONES = {
    profil:     { bg: '#eff6ff', fg: '#2563eb' },
    overview:   { bg: '#eff6ff', fg: '#2563eb' },
    kesiapan:   { bg: '#ecfdf5', fg: '#059669' },
    siaga:      { bg: '#ecfdf5', fg: '#059669' },
    tugas:      { bg: '#fef2f2', fg: '#dc2626' },
    laporan:    { bg: '#fef2f2', fg: '#dc2626' },
    assessment: { bg: '#f5f3ff', fg: '#7c3aed' },
    kaji:       { bg: '#f5f3ff', fg: '#7c3aed' },
    peta:       { bg: '#fff7ed', fg: '#ea580c' },
    anggota:    { bg: '#f0fdfa', fg: '#0d9488' },
    lembaga:    { bg: '#f0fdfa', fg: '#0d9488' },
    kompetensi: { bg: '#fefce8', fg: '#ca8a04' },
    logistik:   { bg: '#fffbeb', fg: '#d97706' },
    peralatan:  { bg: '#f0f9ff', fg: '#0284c7' },
    pengaturan: { bg: '#f1f5f9', fg: '#475569' },
    akun:       { bg: '#f1f5f9', fg: '#475569' },
    users:      { bg: '#eef2ff', fg: '#4f46e5' },
    master:     { bg: '#fdf4ff', fg: '#a21caf' },
    notifikasi: { bg: '#fff1f2', fg: '#e11d48' }
  };

  function escHtml(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
  }

  function injectStyles() {
    if (document.getElementById('mrMobileNavStyle')) return;
    var css = `
      .mr-bnav,
      .mr-grid-backdrop { display: none; }

      @media (max-width: 1024px) {
        /* Sembunyikan tombol hamburger & drawer sidebar di HP */
        .dash-menu-btn,
        .ang-menu-btn,
        .menu-toggle,
        .dash-sidebar,
        .ang-sidebar,
        .dash-side-overlay,
        .ang-side-overlay {
          display: none !important;
        }

        /* Beri ruang aman di bawah halaman agar konten tidak tertutup Bottom Bar */
        .dash-main,
        .ang-main,
        .main-content,
        main {
          padding-bottom: calc(92px + env(safe-area-inset-bottom, 0px)) !important;
        }

        /* Angkat banner/toast bawah di atas Bottom Bar */
        #mrantasiOfflineBanner,
        #mrantasiNativeToast,
        #mrantasiBgPermBanner {
          bottom: calc(82px + env(safe-area-inset-bottom, 0px)) !important;
        }

        /* Sembunyikan Bottom Bar saat Peta masuk Mode Layar Penuh */
        html.ang-fs-lock .mr-bnav,
        body.ang-fs-lock .mr-bnav,
        html.dash-fs-lock .mr-bnav,
        body.dash-fs-lock .mr-bnav,
        body.mrantasi-map-fs-active .mr-bnav,
        html.ang-fs-lock .mr-grid-backdrop,
        body.ang-fs-lock .mr-grid-backdrop,
        html.dash-fs-lock .mr-grid-backdrop,
        body.dash-fs-lock .mr-grid-backdrop {
          display: none !important;
        }

        /* ==========================================
           BOTTOM NAVIGATION BAR (5 SLOT + FAB PETA)
           ========================================== */
        .mr-bnav {
          display: grid;
          grid-template-columns: repeat(5, minmax(0, 1fr));
          align-items: end;
          position: fixed;
          left: 0;
          right: 0;
          bottom: 0;
          z-index: 1300;
          background: rgba(255, 255, 255, 0.98);
          backdrop-filter: blur(12px);
          -webkit-backdrop-filter: blur(12px);
          border-top: 1px solid #e2e8f0;
          box-shadow: 0 -6px 24px rgba(15, 23, 42, 0.1);
          padding: 6px 4px calc(8px + env(safe-area-inset-bottom, 0px)) 4px;
          min-height: calc(64px + env(safe-area-inset-bottom, 0px));
          font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
        }

        .mr-bnav-item {
          position: relative;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: 3px;
          padding: 4px 2px 2px;
          border: none;
          background: transparent;
          color: #64748b;
          font-family: inherit;
          cursor: pointer;
          -webkit-tap-highlight-color: transparent;
          transition: color 0.16s ease, transform 0.12s ease;
        }
        .mr-bnav-item:active { transform: scale(0.94); }
        .mr-bnav-item .material-icons {
          font-size: 22px;
          line-height: 1;
          transition: transform 0.16s ease;
        }
        .mr-bnav-lbl {
          font-size: 10.5px;
          font-weight: 700;
          line-height: 1.15;
          max-width: 100%;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .mr-bnav-item.active {
          color: #ea580c;
        }
        .mr-bnav-item.active .material-icons {
          transform: translateY(-1px);
        }
        .mr-bnav-item.active::after {
          content: '';
          position: absolute;
          top: -6px;
          width: 24px;
          height: 3px;
          border-radius: 0 0 4px 4px;
          background: linear-gradient(90deg, #f97316, #ea580c);
        }

        /* Badge angka pada tombol Bottom Bar */
        .mr-bnav-badge {
          position: absolute;
          top: 0;
          right: calc(50% - 20px);
          min-width: 17px;
          height: 17px;
          padding: 0 4px;
          border-radius: 999px;
          background: #ef4444;
          color: #ffffff;
          border: 1.5px solid #ffffff;
          font-size: 9.5px;
          font-weight: 800;
          line-height: 14px;
          text-align: center;
          font-variant-numeric: tabular-nums;
          box-shadow: 0 2px 5px rgba(239, 68, 68, 0.35);
        }
        .mr-bnav-badge.muted {
          background: #0f172a;
          box-shadow: 0 2px 5px rgba(15, 23, 42, 0.25);
        }

        /* TOMBOL TENGAH MENONJOL (PETA) */
        .mr-bnav-center {
          position: relative;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: flex-end;
          border: none;
          background: transparent;
          padding: 0 2px 2px;
          cursor: pointer;
          font-family: inherit;
          color: #475569;
          -webkit-tap-highlight-color: transparent;
        }
        .mr-bnav-fab {
          width: 54px;
          height: 54px;
          margin-top: -26px;
          margin-bottom: 3px;
          border-radius: 50%;
          background: linear-gradient(135deg, #f97316 0%, #ea580c 55%, #dc2626 100%);
          color: #ffffff;
          border: 4px solid #ffffff;
          box-shadow: 0 8px 20px rgba(234, 88, 12, 0.42), 0 2px 6px rgba(15, 23, 42, 0.18);
          display: flex;
          align-items: center;
          justify-content: center;
          transition: transform 0.16s ease, box-shadow 0.16s ease;
        }
        .mr-bnav-fab .material-icons {
          font-size: 26px;
          color: #ffffff;
        }
        .mr-bnav-center:active .mr-bnav-fab {
          transform: scale(0.93);
        }
        .mr-bnav-center.active {
          color: #ea580c;
        }
        .mr-bnav-center.active .mr-bnav-fab {
          background: linear-gradient(135deg, #0f172a 0%, #1e3a5f 60%, #ea580c 145%);
          box-shadow: 0 0 0 3px rgba(249, 115, 22, 0.35), 0 10px 24px rgba(15, 23, 42, 0.35);
          transform: translateY(-2px);
        }

        /* ==========================================
           SUBMENU GRID SHEET (3 KOLOM)
           ========================================== */
        .mr-grid-backdrop {
          display: none;
          position: fixed;
          inset: 0;
          z-index: 1450;
          background: rgba(9, 19, 34, 0.56);
          backdrop-filter: blur(4px);
          -webkit-backdrop-filter: blur(4px);
          align-items: flex-end;
          justify-content: center;
        }
        .mr-grid-backdrop.active {
          display: flex;
          animation: mrFadeIn 0.18s ease;
        }
        @keyframes mrFadeIn {
          from { opacity: 0; }
          to { opacity: 1; }
        }
        @keyframes mrSlideUp {
          from { transform: translateY(24px); opacity: 0.9; }
          to { transform: translateY(0); opacity: 1; }
        }

        .mr-grid-sheet {
          width: 100%;
          max-width: 540px;
          max-height: 82dvh;
          background: #ffffff;
          border-radius: 22px 22px 0 0;
          box-shadow: 0 -14px 40px rgba(15, 23, 42, 0.28);
          display: flex;
          flex-direction: column;
          overflow: hidden;
          animation: mrSlideUp 0.2s cubic-bezier(0.22, 1, 0.36, 1);
          font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
        }
        .mr-grid-handle {
          width: 40px;
          height: 4px;
          border-radius: 999px;
          background: #cbd5e1;
          margin: 10px auto 4px;
          flex-shrink: 0;
        }
        .mr-grid-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 10px;
          padding: 8px 16px 12px;
          border-bottom: 1px solid #f1f5f9;
          flex-shrink: 0;
        }
        .mr-grid-user {
          display: flex;
          align-items: center;
          gap: 10px;
          min-width: 0;
          flex: 1;
        }
        .mr-grid-ava {
          width: 38px;
          height: 38px;
          border-radius: 50%;
          background: linear-gradient(135deg, #f97316, #dc2626);
          color: #ffffff;
          font-weight: 800;
          font-size: 15px;
          display: flex;
          align-items: center;
          justify-content: center;
          flex-shrink: 0;
          overflow: hidden;
        }
        .mr-grid-ava img { width: 100%; height: 100%; object-fit: cover; display: block; }
        .mr-grid-uname {
          font-size: 13.5px;
          font-weight: 800;
          color: #0f172a;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .mr-grid-usub {
          font-size: 11px;
          color: #64748b;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .mr-grid-close {
          width: 34px;
          height: 34px;
          border-radius: 10px;
          border: none;
          background: #f1f5f9;
          color: #475569;
          display: flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
          flex-shrink: 0;
        }
        .mr-grid-body {
          padding: 14px 14px 10px;
          overflow-y: auto;
          -webkit-overflow-scrolling: touch;
        }
        .mr-grid-title {
          font-size: 11px;
          font-weight: 800;
          color: #64748b;
          text-transform: uppercase;
          letter-spacing: 0.06em;
          margin: 0 0 10px 2px;
        }
        .mr-grid-tiles {
          display: grid;
          grid-template-columns: repeat(3, minmax(0, 1fr));
          gap: 10px;
        }
        .mr-grid-tile {
          position: relative;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: 7px;
          padding: 13px 6px 11px;
          border-radius: 14px;
          border: 1.5px solid #e2e8f0;
          background: #f8fafc;
          color: #1e293b;
          font-family: inherit;
          cursor: pointer;
          text-align: center;
          transition: transform 0.12s ease, border-color 0.15s ease, background 0.15s ease;
        }
        .mr-grid-tile:active { transform: scale(0.95); }
        .mr-grid-tile.active {
          border-color: #f97316;
          background: #fff7ed;
          box-shadow: 0 4px 12px rgba(249, 115, 22, 0.14);
        }
        .mr-grid-icon-box {
          width: 44px;
          height: 44px;
          border-radius: 13px;
          display: flex;
          align-items: center;
          justify-content: center;
        }
        .mr-grid-icon-box .material-icons {
          font-size: 23px;
        }
        .mr-grid-tile-lbl {
          font-size: 11.5px;
          font-weight: 700;
          line-height: 1.25;
          color: #0f172a;
          display: -webkit-box;
          -webkit-line-clamp: 2;
          -webkit-box-orient: vertical;
          overflow: hidden;
        }
        .mr-grid-tile-badge {
          position: absolute;
          top: 6px;
          right: 6px;
          min-width: 19px;
          height: 19px;
          padding: 0 5px;
          border-radius: 999px;
          background: #0f172a;
          color: #ffffff;
          font-size: 10px;
          font-weight: 800;
          line-height: 19px;
          text-align: center;
          font-variant-numeric: tabular-nums;
        }
        .mr-grid-tile-badge.alert {
          background: #ef4444;
          box-shadow: 0 2px 6px rgba(239, 68, 68, 0.35);
        }
        .mr-grid-foot {
          padding: 10px 14px calc(12px + env(safe-area-inset-bottom, 0px));
          border-top: 1px solid #f1f5f9;
          background: #f8fafc;
          display: flex;
          gap: 8px;
          flex-shrink: 0;
        }
        .mr-grid-logout-btn {
          flex: 1;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 6px;
          height: 40px;
          border-radius: 11px;
          border: 1px solid #fecaca;
          background: #fef2f2;
          color: #dc2626;
          font-family: inherit;
          font-size: 13px;
          font-weight: 700;
          cursor: pointer;
        }
        .mr-grid-logout-btn .material-icons { font-size: 18px; }
      }
    `;
    var st = document.createElement('style');
    st.id = 'mrMobileNavStyle';
    st.textContent = css;
    document.head.appendChild(st);
  }

  function findSidebarAndButtons() {
    var sidebar =
      document.getElementById('dashSidebar') ||
      document.getElementById('angSidebar') ||
      document.querySelector('.dash-sidebar, .ang-sidebar, aside.sidebar, .sidebar');
    if (!sidebar) return null;

    var rawBtns = sidebar.querySelectorAll('.dash-nav-btn, .ang-nav-btn, .nav-item, nav button');
    var items = [];
    for (var i = 0; i < rawBtns.length; i++) {
      var btn = rawBtns[i];
      if (btn.classList.contains('dash-side-logout') || btn.classList.contains('ang-side-logout')) continue;
      var txtEl = btn.querySelector('.dash-nav-text, .ang-nav-text, .nav-text');
      var icEl = btn.querySelector('.material-icons');
      var label = txtEl ? txtEl.textContent.trim() : btn.textContent.replace(icEl ? icEl.textContent : '', '').replace(/\d+/g, '').trim();
      if (!label) continue;

      var dataTab = btn.getAttribute('data-tab') || '';
      var idKey = (btn.id || '').replace(/^tabBtn-/i, '').replace(/^nav-/i, '');
      var onclickAttr = btn.getAttribute('onclick') || '';
      var ocMatch = onclickAttr.match(/['"]([a-zA-Z0-9_-]+)['"]/);
      var key = String(dataTab || idKey || (ocMatch ? ocMatch[1] : label)).trim().toLowerCase();

      items.push({
        el: btn,
        key: key,
        icon: icEl ? icEl.textContent.trim() : 'apps',
        label: label,
        shortLabel: makeShortLabel(key, label)
      });
    }

    if (items.length < 2) return null;
    return { sidebar: sidebar, items: items };
  }

  function makeShortLabel(key, label) {
    var k = String(key || '').toLowerCase();
    var l = String(label || '').toLowerCase();
    if (k.indexOf('peta') > -1 || l.indexOf('peta') > -1) return 'Peta';
    if (k.indexOf('profil') > -1 || l.indexOf('profil') > -1) return 'Profil';
    if (k.indexOf('overview') > -1 || l.indexOf('ringkasan') > -1 || l.indexOf('overview') > -1) return 'Beranda';
    if (k.indexOf('kesiapan') > -1 || l.indexOf('siaga') > -1) return 'Siaga';
    if (k.indexOf('tugas') > -1 || l.indexOf('tugas') > -1) return 'Tugas';
    if (k.indexOf('assessment') > -1 || l.indexOf('kaji') > -1) return 'Kaji Cepat';
    if (k.indexOf('laporan') > -1 || l.indexOf('laporan') > -1) return 'Laporan';
    if (k.indexOf('lembaga') > -1 || l.indexOf('lembaga') > -1) return 'Lembaga';
    if (k.indexOf('anggota') > -1 || l.indexOf('anggota') > -1) return 'Anggota';
    if (k.indexOf('kompetensi') > -1) return 'Kompetensi';
    if (k.indexOf('logistik') > -1) return 'Logistik';
    if (k.indexOf('peralatan') > -1) return 'Peralatan';
    if (k.indexOf('akun') > -1 || k.indexOf('pengaturan') > -1) return 'Akun';
    return label.split(' ')[0];
  }

  function getToneForItem(item) {
    var hay = (item.key + ' ' + item.label).toLowerCase();
    var keys = Object.keys(ICON_TONES);
    for (var i = 0; i < keys.length; i++) {
      if (hay.indexOf(keys[i]) > -1) return ICON_TONES[keys[i]];
    }
    return { bg: '#f1f5f9', fg: '#334155' };
  }

  function readItemBadge(btn) {
    var badges = btn.querySelectorAll('.dash-nav-badge, .ang-nav-badge, .nav-badge, .badge');
    var bestCount = 0;
    var isAlert = false;
    for (var i = 0; i < badges.length; i++) {
      var b = badges[i];
      if (b.style && b.style.display === 'none') continue;
      var num = parseInt((b.textContent || '').trim(), 10);
      if (isNaN(num) || num <= 0) continue;
      var alertCls = b.classList.contains('alert') || (!b.classList.contains('muted') && !b.classList.contains('purple') && b.id && /tugas|pending|laporan/i.test(b.id));
      if (alertCls && !isAlert) {
        bestCount = num;
        isAlert = true;
      } else if (alertCls === isAlert && num > bestCount) {
        bestCount = num;
      }
    }
    return { count: bestCount, isAlert: isAlert };
  }

  function pickSlots(items) {
    var used = [];
    var findMatch = function(regex) {
      for (var i = 0; i < items.length; i++) {
        if (used.indexOf(items[i]) > -1) continue;
        if (regex.test(items[i].key + ' ' + items[i].label.toLowerCase())) {
          used.push(items[i]);
          return items[i];
        }
      }
      return null;
    };
    var pickNext = function() {
      for (var i = 0; i < items.length; i++) {
        if (used.indexOf(items[i]) === -1) {
          used.push(items[i]);
          return items[i];
        }
      }
      return null;
    };

    var center = findMatch(/peta|map|dispatch/) || pickNext();
    var left1 = findMatch(/profil|overview|ringkasan|beranda/) || pickNext();
    var left2 = findMatch(/tugas|laporan|antrean/) || pickNext();
    var right1 = findMatch(/kesiapan|siaga|assessment|kaji|lembaga/) || pickNext();

    return { left1: left1, left2: left2, center: center, right1: right1 };
  }

  function buildDom() {
    if (document.getElementById('mrBottomNav')) return;

    var nav = document.createElement('nav');
    nav.id = 'mrBottomNav';
    nav.className = 'mr-bnav';
    nav.setAttribute('aria-label', 'Navigasi Utama Mobile');
    document.body.appendChild(nav);

    var backdrop = document.createElement('div');
    backdrop.id = 'mrGridSheetBackdrop';
    backdrop.className = 'mr-grid-backdrop modal-overlay';
    backdrop.innerHTML =
      '<div class="mr-grid-sheet" onclick="event.stopPropagation()">' +
        '<div class="mr-grid-handle"></div>' +
        '<div class="mr-grid-head">' +
          '<div class="mr-grid-user">' +
            '<div class="mr-grid-ava" id="mrGridUserAva">R</div>' +
            '<div style="min-width:0;flex:1;">' +
              '<div class="mr-grid-uname" id="mrGridUserName">MRANTASI</div>' +
              '<div class="mr-grid-usub" id="mrGridUserSub">BPBD Kabupaten Bantul</div>' +
            '</div>' +
          '</div>' +
          '<button type="button" class="mr-grid-close" id="mrGridCloseBtn" aria-label="Tutup Menu"><span class="material-icons">close</span></button>' +
        '</div>' +
        '<div class="mr-grid-body">' +
          '<div class="mr-grid-title">Semua Menu &amp; Submenu</div>' +
          '<div class="mr-grid-tiles" id="mrGridTiles"></div>' +
        '</div>' +
        '<div class="mr-grid-foot">' +
          '<button type="button" class="mr-grid-logout-btn" id="mrGridLogoutBtn"><span class="material-icons">logout</span><span>Keluar Akun</span></button>' +
        '</div>' +
      '</div>';

    backdrop.addEventListener('click', function() { toggleGridSheet(false); });
    document.body.appendChild(backdrop);

    document.getElementById('mrGridCloseBtn').addEventListener('click', function() { toggleGridSheet(false); });
    document.getElementById('mrGridLogoutBtn').addEventListener('click', function() {
      toggleGridSheet(false);
      var origLogout = navState.sidebar && navState.sidebar.querySelector('.dash-side-logout, .ang-side-logout, [onclick*="handleLogout"]');
      if (origLogout) origLogout.click();
      else if (typeof global.handleLogout === 'function') global.handleLogout();
    });
  }

  function toggleGridSheet(forceOpen) {
    var bd = document.getElementById('mrGridSheetBackdrop');
    if (!bd) return;
    var open = (typeof forceOpen === 'boolean') ? forceOpen : !bd.classList.contains('active');
    bd.classList.toggle('active', open);
    if (open) syncUserHeaderInSheet();
    var menuBtn = document.getElementById('mrBnavMenuBtn');
    if (menuBtn) menuBtn.classList.toggle('active', open || isNonSlotItemActive());
  }

  function isNonSlotItemActive() {
    var s = navState.slots;
    var direct = [s.left1, s.left2, s.center, s.right1].filter(Boolean);
    for (var i = 0; i < navState.items.length; i++) {
      var it = navState.items[i];
      if (it.el.classList.contains('active') && direct.indexOf(it) === -1) return true;
    }
    return false;
  }

  function syncUserHeaderInSheet() {
    var nameSrc = document.getElementById('userName') || document.getElementById('angSideUserName') || document.querySelector('.user-name');
    var subSrc = document.getElementById('userEmail') || document.getElementById('angSideUserOrg') || document.querySelector('.user-email, .user-role');
    var avaSrc = document.getElementById('userAvatar') || document.getElementById('angSideAvatar') || document.querySelector('.user-avatar');

    var nameEl = document.getElementById('mrGridUserName');
    var subEl = document.getElementById('mrGridUserSub');
    var avaEl = document.getElementById('mrGridUserAva');

    if (nameEl && nameSrc && nameSrc.textContent.trim()) nameEl.textContent = nameSrc.textContent.trim();
    if (subEl && subSrc && subSrc.textContent.trim()) subEl.textContent = subSrc.textContent.trim();
    if (avaEl && avaSrc) avaEl.innerHTML = avaSrc.innerHTML;
  }

  function renderNavAndGrid() {
    var nav = document.getElementById('mrBottomNav');
    var tilesBox = document.getElementById('mrGridTiles');
    if (!nav || !tilesBox) return;

    var s = navState.slots;
    var directList = [s.left1, s.left2, s.center, s.right1].filter(Boolean);

    // Hitung badge alert di luar 4 slot langsung agar tombol "Menu" ikut memberi tanda merah
    var hiddenAlertCount = 0;
    navState.items.forEach(function(it) {
      if (directList.indexOf(it) === -1) {
        var b = readItemBadge(it.el);
        if (b.isAlert && b.count > 0) hiddenAlertCount += b.count;
      }
    });

    var makeRegularSlot = function(it, slotId) {
      if (!it) return '<div></div>';
      var isAct = it.el.classList.contains('active');
      var badge = readItemBadge(it.el);
      var badgeHtml = badge.count > 0
        ? '<span class="mr-bnav-badge' + (badge.isAlert ? '' : ' muted') + '">' + (badge.count > 99 ? '99+' : badge.count) + '</span>'
        : '';
      return (
        '<button type="button" class="mr-bnav-item' + (isAct ? ' active' : '') + '" data-mr-slot="' + slotId + '">' +
          '<span class="material-icons">' + escHtml(it.icon) + '</span>' +
          '<span class="mr-bnav-lbl">' + escHtml(it.shortLabel) + '</span>' +
          badgeHtml +
        '</button>'
      );
    };

    var centerHtml = '';
    if (s.center) {
      var isCenterAct = s.center.el.classList.contains('active');
      centerHtml =
        '<button type="button" class="mr-bnav-center' + (isCenterAct ? ' active' : '') + '" data-mr-slot="center" aria-label="Peta Situasi">' +
          '<span class="mr-bnav-fab"><span class="material-icons">' + escHtml(s.center.icon || 'map') + '</span></span>' +
          '<span class="mr-bnav-lbl">' + escHtml(s.center.shortLabel || 'Peta') + '</span>' +
        '</button>';
    }

    var sheetOpen = !!(document.getElementById('mrGridSheetBackdrop') && document.getElementById('mrGridSheetBackdrop').classList.contains('active'));
    var menuActive = sheetOpen || isNonSlotItemActive();
    var menuBadgeHtml = hiddenAlertCount > 0
      ? '<span class="mr-bnav-badge">' + (hiddenAlertCount > 99 ? '99+' : hiddenAlertCount) + '</span>'
      : '';

    nav.innerHTML =
      makeRegularSlot(s.left1, 'left1') +
      makeRegularSlot(s.left2, 'left2') +
      centerHtml +
      makeRegularSlot(s.right1, 'right1') +
      '<button type="button" id="mrBnavMenuBtn" class="mr-bnav-item' + (menuActive ? ' active' : '') + '" data-mr-slot="menu">' +
        '<span class="material-icons">grid_view</span>' +
        '<span class="mr-bnav-lbl">Menu</span>' +
        menuBadgeHtml +
      '</button>';

    nav.querySelectorAll('[data-mr-slot]').forEach(function(btn) {
      btn.addEventListener('click', function() {
        var slot = btn.getAttribute('data-mr-slot');
        if (slot === 'menu') {
          toggleGridSheet();
          return;
        }
        toggleGridSheet(false);
        var target = navState.slots[slot];
        if (target && target.el) target.el.click();
      });
    });

    // Render seluruh menu & submenu sebagai Grid 3 kolom di Sheet
    tilesBox.innerHTML = navState.items.map(function(it, idx) {
      var isAct = it.el.classList.contains('active');
      var tone = getToneForItem(it);
      var badge = readItemBadge(it.el);
      var badgeHtml = badge.count > 0
        ? '<span class="mr-grid-tile-badge' + (badge.isAlert ? ' alert' : '') + '">' + (badge.count > 99 ? '99+' : badge.count) + '</span>'
        : '';
      return (
        '<button type="button" class="mr-grid-tile' + (isAct ? ' active' : '') + '" data-mr-idx="' + idx + '">' +
          badgeHtml +
          '<span class="mr-grid-icon-box" style="background:' + tone.bg + ';color:' + tone.fg + ';">' +
            '<span class="material-icons">' + escHtml(it.icon) + '</span>' +
          '</span>' +
          '<span class="mr-grid-tile-lbl">' + escHtml(it.label) + '</span>' +
        '</button>'
      );
    }).join('');

    tilesBox.querySelectorAll('[data-mr-idx]').forEach(function(tile) {
      tile.addEventListener('click', function() {
        var idx = parseInt(tile.getAttribute('data-mr-idx'), 10);
        var target = navState.items[idx];
        toggleGridSheet(false);
        if (target && target.el) target.el.click();
      });
    });

    syncUserHeaderInSheet();
  }

  function scheduleSync() {
    if (navState.syncTimer) clearTimeout(navState.syncTimer);
    navState.syncTimer = setTimeout(renderNavAndGrid, 90);
  }

  function init() {
    var found = findSidebarAndButtons();
    if (!found) return;

    navState.sidebar = found.sidebar;
    navState.items = found.items;
    navState.slots = pickSlots(found.items);

    injectStyles();
    buildDom();
    renderNavAndGrid();

    if (typeof MutationObserver === 'function') {
      navState.observer = new MutationObserver(scheduleSync);
      navState.observer.observe(navState.sidebar, {
        attributes: true,
        attributeFilter: ['class', 'style'],
        childList: true,
        characterData: true,
        subtree: true
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function() { setTimeout(init, 120); });
  } else {
    setTimeout(init, 120);
  }
// ============================================
  // FIX GLOBAL: ANTI BAYANGAN KOTAK TOMBOL OVAL + BANNER NOTIFIKASI BERTOMBOL [X] ANTI-TUMPUK HEADER
  // ============================================
  function injectGlobalUxPatches() {
    if (document.getElementById('mrGlobalUxPatchStyle')) return;
    var st = document.createElement('style');
    st.id = 'mrGlobalUxPatchStyle';
    st.textContent = `
      /* 1. Hapus bayangan kotak default Android WebView pada tombol oval/bulat */
      *, *::before, *::after, button, a, input, select, textarea, label, [role="button"], [onclick] {
        -webkit-tap-highlight-color: transparent !important;
      }
      button:focus, a:focus, [role="button"]:focus {
        outline: none !important;
      }
      button:focus-visible, a:focus-visible {
        outline: none !important;
        box-shadow: 0 0 0 3px rgba(249, 115, 22, 0.35);
      }

      /* 2. Banner Notifikasi Laporan (#alarmBanner) tidak menutupi header & bisa ditutup [X] */
      #alarmBanner {
        position: fixed !important;
        top: calc(env(safe-area-inset-top, 0px) + 8px) !important;
        left: 10px !important;
        right: 10px !important;
        border-radius: 12px !important;
        padding: 0.58rem 2.6rem 0.58rem 0.85rem !important;
        z-index: 99920 !important;
        box-shadow: 0 10px 28px rgba(15, 23, 42, 0.32) !important;
      }
      #alarmBanner .alarm-banner-inner {
        justify-content: flex-start !important;
        text-align: left !important;
        gap: 0.45rem !important;
      }
      #alarmBanner .mr-alarm-close-btn {
        position: absolute !important;
        top: 50% !important;
        right: 8px !important;
        transform: translateY(-50%) !important;
        width: 28px !important;
        height: 28px !important;
        border-radius: 50% !important;
        border: 1px solid rgba(255, 255, 255, 0.35) !important;
        background: rgba(15, 23, 42, 0.32) !important;
        color: #ffffff !important;
        display: inline-flex !important;
        align-items: center !important;
        justify-content: center !important;
        font-size: 16px !important;
        font-weight: 800 !important;
        line-height: 1 !important;
        cursor: pointer !important;
        padding: 0 !important;
      }
      body.mr-alarm-offset .dash-main,
      body.mr-alarm-offset .ang-main,
      body.mr-alarm-offset .main-content,
      body.mr-alarm-offset main {
        padding-top: calc(var(--mr-alarm-h, 64px) + 14px) !important;
        transition: padding-top 0.18s ease !important;
      }
    `;
    document.head.appendChild(st);
  }

  function enhanceAlarmBanner() {
    var banner = document.getElementById('alarmBanner');
    if (!banner) return;

    if (!banner.querySelector('.mr-alarm-close-btn')) {
      var closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'mr-alarm-close-btn';
      closeBtn.setAttribute('aria-label', 'Tutup notifikasi');
      closeBtn.title = 'Tutup banner notifikasi';
      closeBtn.textContent = '✕';
      closeBtn.addEventListener('click', function(ev) {
        ev.stopPropagation();
        if (typeof global.stopAlarm === 'function') {
          try { global.stopAlarm(); } catch (e) {}
        }
        try { global.isAlarmMutedByUser = true; } catch (e) {}
        banner.style.display = 'none';
        syncAlarmHeaderOffset();
      });
      banner.appendChild(closeBtn);
    }

    var syncAlarmHeaderOffset = function() {
      var cs = window.getComputedStyle(banner);
      var visible = cs && cs.display !== 'none' && cs.visibility !== 'hidden' && banner.offsetHeight > 0;
      if (visible) {
        document.documentElement.style.setProperty('--mr-alarm-h', (banner.offsetHeight + 10) + 'px');
        document.body.classList.add('mr-alarm-offset');
      } else {
        document.body.classList.remove('mr-alarm-offset');
      }
    };

    syncAlarmHeaderOffset();
    if (typeof MutationObserver === 'function' && !banner.dataset.mrAlarmObs) {
      banner.dataset.mrAlarmObs = '1';
      var obs = new MutationObserver(syncAlarmHeaderOffset);
      obs.observe(banner, { attributes: true, attributeFilter: ['style', 'class'], childList: true, subtree: true });
      window.addEventListener('resize', syncAlarmHeaderOffset);
    }
  }

  injectGlobalUxPatches();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function() { setTimeout(enhanceAlarmBanner, 150); });
  } else {
    setTimeout(enhanceAlarmBanner, 150);
  }
// ============================================
  // FIX ANDROID: POPUP PETA ANTI-TERPOTONG + TOMBOL RAPI + DROPDOWN KAJI CEPAT 1-BARIS & TERKELOMPOK A-Z
  // ============================================
  function injectPopupAndDropdownFixes() {
    if (document.getElementById('mrPopupDropdownFixStyle')) return;
    var st = document.createElement('style');
    st.id = 'mrPopupDropdownFixStyle';
    st.textContent = `
      /* 1. Popup Leaflet anti-terpotong sisi kanan & tombol close [X] selalu utuh */
      .leaflet-popup {
        max-width: calc(100vw - 28px) !important;
      }
      .leaflet-popup-content-wrapper {
        max-width: min(312px, calc(100vw - 32px)) !important;
        padding: 0 !important;
        overflow: hidden !important;
        border-radius: 14px !important;
        box-sizing: border-box !important;
      }
      .leaflet-popup-content {
        margin: 0 !important;
        width: min(304px, calc(100vw - 36px)) !important;
        max-width: 100% !important;
        box-sizing: border-box !important;
      }
      .leaflet-container a.leaflet-popup-close-button {
        top: 8px !important;
        right: 8px !important;
        width: 28px !important;
        height: 28px !important;
        padding: 0 !important;
        border-radius: 50% !important;
        background: rgba(15, 23, 42, 0.55) !important;
        color: #ffffff !important;
        font-size: 18px !important;
        font-weight: 700 !important;
        line-height: 28px !important;
        text-align: center !important;
        z-index: 30 !important;
      }
      .mp2-card {
        width: 100% !important;
        min-width: 0 !important;
        max-width: 100% !important;
        box-sizing: border-box !important;
        overflow: hidden !important;
      }
      .mp2-header {
        padding: 11px 42px 10px 12px !important;
        box-sizing: border-box !important;
      }
      .mp2-title {
        word-break: break-word !important;
        overflow-wrap: anywhere !important;
        line-height: 1.25 !important;
      }
      .mp2-body {
        padding: 10px 12px !important;
        max-height: 40vh !important;
        overflow-y: auto !important;
        overflow-x: hidden !important;
        box-sizing: border-box !important;
      }
      .mp2-footer {
        padding: 8px 10px 10px !important;
        box-sizing: border-box !important;
      }
      .mp2-btn-primary-row,
      .mp2-btn-util-row {
        display: flex !important;
        flex-wrap: wrap !important;
        gap: 6px !important;
        width: 100% !important;
        box-sizing: border-box !important;
      }
      .mp2-btn {
        flex: 1 1 0 !important;
        min-width: 0 !important;
        max-width: 100% !important;
        height: auto !important;
        min-height: 36px !important;
        padding: 7px 9px !important;
        font-size: 12px !important;
        line-height: 1.25 !important;
        white-space: normal !important;
        word-break: break-word !important;
        text-align: center !important;
        display: inline-flex !important;
        align-items: center !important;
        justify-content: center !important;
        gap: 5px !important;
        box-sizing: border-box !important;
        overflow: hidden !important;
      }
      .mp2-btn .material-icons {
        font-size: 15px !important;
        flex-shrink: 0 !important;
      }

      /* 2. Dropdown Jenis Kejadian Kaji Cepat: huruf proporsional 1 baris rapi */
      #assessmentModalBackdrop select,
      .asm-modal-overlay select {
        font-size: 13px !important;
        line-height: 1.3 !important;
        padding-right: 26px !important;
        text-overflow: ellipsis !important;
        white-space: nowrap !important;
        overflow: hidden !important;
      }
      #assessmentModalBackdrop select option,
      #assessmentModalBackdrop select optgroup,
      .asm-modal-overlay select option,
      .asm-modal-overlay select optgroup {
        font-size: 13px !important;
      }

      /* 3. Gaya tombol Kaji Cepat terkunci sebelum Selesai */
      .btn-kaji-locked {
        opacity: 0.58 !important;
        background: #f1f5f9 !important;
        color: #64748b !important;
        border: 1px dashed #cbd5e1 !important;
        box-shadow: none !important;
        cursor: not-allowed !important;
      }
    `;
    document.head.appendChild(st);
  }

  function classifyKejadianOption(label, parentGroupLabel) {
    var pg = String(parentGroupLabel || '').toLowerCase();
    var txt = String(label || '').toLowerCase();

    if (/non[\s\-]?bencana|rescue|evakuasi\s+(ular|tawon|biawak|kucing|hewan)|pelepasan\s+cincin|terjebak|terkunci|pelayanan\s+umum|kejadian\s+lain|pohon\s+tumbang/.test(txt) || pg.indexOf('non bencana') > -1 || pg.indexOf('rescue') > -1) {
      return 'Non Bencana';
    }
    if (/konflik\s+sosial|kerusuhan|teror/.test(txt) || pg.indexOf('sosial') > -1) {
      return 'Bencana Sosial';
    }
    if (/kebakaran\s+gedung|pemukiman|permukiman|epidemi|wabah|gagal\s+teknologi|kecelakaan\s+industri/.test(txt) || pg.indexOf('non alam') > -1 || pg.indexOf('nonalam') > -1) {
      return 'Bencana Non Alam';
    }
    return 'Bencana Alam';
  }

  function shortenKejadianLabel(rawText) {
    var s = String(rawText || '').trim();
    // Hapus prefix grup berulang & keterangan panjang di dalam kurung agar selalu 1 baris
    s = s.replace(/^Non-Bencana\s*[-—–]\s*/i, '');
    s = s.replace(/\s*\([^)]{14,}\)\s*$/g, '').trim();
    if (s.length > 38) s = s.substring(0, 36).trim() + '…';
    return s;
  }

  function organizeKajiCepatJenisDropdown() {
    var modalRoot = document.getElementById('assessmentModalBackdrop') || document.querySelector('.asm-modal-overlay');
    if (!modalRoot) return;

    var selects = modalRoot.querySelectorAll('select');
    var GROUP_ORDER = ['Bencana Alam', 'Bencana Non Alam', 'Bencana Sosial', 'Non Bencana'];

    for (var i = 0; i < selects.length; i++) {
      var sel = selects[i];
      var idLow = String(sel.id || sel.name || '').toLowerCase();
      var isJenisSelect = /jenis|klasifikasi|hazard|preset/.test(idLow);
      if (!isJenisSelect) continue;

      var allOpts = sel.querySelectorAll('option');
      if (allOpts.length < 4) continue;

      // Pastikan dropdown ini memang berisi daftar jenis bencana (bukan dropdown tingkat kerusakan / status)
      var joined = '';
      for (var k = 0; k < allOpts.length; k++) joined += ' ' + (allOpts[k].textContent || '');
      if (!/banjir|gempa|cuaca|longsor|gerakan tanah|kebakaran/i.test(joined)) continue;

      var sig = Array.prototype.map.call(allOpts, function(o) { return o.value + ':' + o.textContent; }).join('|');
      if (sel.dataset.mrSortedSig === sig) continue;

      var selectedVal = sel.value;
      var placeholderOpt = null;
      var buckets = { 'Bencana Alam': [], 'Bencana Non Alam': [], 'Bencana Sosial': [], 'Non Bencana': [] };

      for (var j = 0; j < allOpts.length; j++) {
        var opt = allOpts[j];
        var val = String(opt.value || '').trim();
        var rawTxt = String(opt.textContent || '').trim();
        if (!val || /^--|^pilih/i.test(rawTxt)) {
          if (!placeholderOpt) placeholderOpt = opt.cloneNode(true);
          continue;
        }
        var pGroup = (opt.parentElement && opt.parentElement.tagName === 'OPTGROUP') ? opt.parentElement.label : '';
        var grp = classifyKejadianOption(rawTxt, pGroup);
        var cloned = opt.cloneNode(true);
        cloned.textContent = shortenKejadianLabel(rawTxt);
        cloned.title = rawTxt;
        buckets[grp].push(cloned);
      }

      sel.innerHTML = '';
      if (placeholderOpt) sel.appendChild(placeholderOpt);

      GROUP_ORDER.forEach(function(gName) {
        var items = buckets[gName];
        if (!items || items.length === 0) return;
        items.sort(function(a, b) {
          return String(a.textContent || '').localeCompare(String(b.textContent || ''), 'id', { sensitivity: 'base' });
        });
        var og = document.createElement('optgroup');
        og.label = gName;
        items.forEach(function(o) { og.appendChild(o); });
        sel.appendChild(og);
      });

      if (selectedVal) sel.value = selectedVal;
      var newOpts = sel.querySelectorAll('option');
      sel.dataset.mrSortedSig = Array.prototype.map.call(newOpts, function(o) { return o.value + ':' + o.textContent; }).join('|');
    }
  }

  injectPopupAndDropdownFixes();

  var startAsmSelectObserver = function() {
    organizeKajiCepatJenisDropdown();
    if (typeof MutationObserver === 'function' && document.body) {
      var tmr = null;
      var obs = new MutationObserver(function() {
        if (tmr) clearTimeout(tmr);
        tmr = setTimeout(organizeKajiCepatJenisDropdown, 120);
      });
      obs.observe(document.body, { childList: true, subtree: true });
    }
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startAsmSelectObserver);
  } else {
    startAsmSelectObserver();
  }
})(window);
