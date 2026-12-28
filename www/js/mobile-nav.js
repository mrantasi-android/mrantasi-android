/**
 * MRANTASI Mobile Bottom Navigation + Floating Center Map FAB + 3-Column Grid Submenu
 * + Global UX Fixes (Anti-Tap-Box, Alarm Banner Close [X], Popup Peta Anti-Terpotong)
 * + Custom Picker Jenis Kejadian 1-Baris (4 Grup Berikon, Berwarna, Ber-Pembatas & Urut A-Z)
 */
(function(global) {
  if (global.__MRANTASI_MOBILE_NAV_INIT__) return;
  global.__MRANTASI_MOBILE_NAV_INIT__ = true;

  var navState = {
    sidebar: null,
    items: [],
    slots: { left1: null, left2: null, center: null, right1: null },
    observer: null,
    syncTimer: null,
    retries: 0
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
        .dash-menu-btn,
        .ang-menu-btn,
        .menu-toggle,
        .dash-sidebar,
        .ang-sidebar,
        .dash-side-overlay,
        .ang-side-overlay {
          display: none !important;
        }

        .dash-main,
        .ang-main,
        .main-content,
        main {
          padding-bottom: calc(92px + env(safe-area-inset-bottom, 0px)) !important;
        }

        #mrantasiOfflineBanner,
        #mrantasiNativeToast,
        #mrantasiBgPermBanner {
          bottom: calc(82px + env(safe-area-inset-bottom, 0px)) !important;
        }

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
        .mr-bnav-item.active { color: #ea580c; }
        .mr-bnav-item.active .material-icons { transform: translateY(-1px); }
        .mr-bnav-item.active::after {
          content: '';
          position: absolute;
          top: -6px;
          width: 24px;
          height: 3px;
          border-radius: 0 0 4px 4px;
          background: linear-gradient(90deg, #f97316, #ea580c);
        }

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
        .mr-bnav-fab .material-icons { font-size: 26px; color: #ffffff; }
        .mr-bnav-center:active .mr-bnav-fab { transform: scale(0.93); }
        .mr-bnav-center.active { color: #ea580c; }
        .mr-bnav-center.active .mr-bnav-fab {
          background: linear-gradient(135deg, #0f172a 0%, #1e3a5f 60%, #ea580c 145%);
          box-shadow: 0 0 0 3px rgba(249, 115, 22, 0.35), 0 10px 24px rgba(15, 23, 42, 0.35);
          transform: translateY(-2px);
        }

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
        @keyframes mrFadeIn { from { opacity: 0; } to { opacity: 1; } }
        @keyframes mrSlideUp { from { transform: translateY(24px); opacity: 0.9; } to { transform: translateY(0); opacity: 1; } }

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
          width: 40px; height: 4px; border-radius: 999px;
          background: #cbd5e1; margin: 10px auto 4px; flex-shrink: 0;
        }
        .mr-grid-head {
          display: flex; align-items: center; justify-content: space-between; gap: 10px;
          padding: 8px 16px 12px; border-bottom: 1px solid #f1f5f9; flex-shrink: 0;
        }
        .mr-grid-user { display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1; }
        .mr-grid-ava {
          width: 38px; height: 38px; border-radius: 50%;
          background: linear-gradient(135deg, #f97316, #dc2626);
          color: #ffffff; font-weight: 800; font-size: 15px;
          display: flex; align-items: center; justify-content: center; flex-shrink: 0; overflow: hidden;
        }
        .mr-grid-ava img { width: 100%; height: 100%; object-fit: cover; display: block; }
        .mr-grid-uname { font-size: 13.5px; font-weight: 800; color: #0f172a; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .mr-grid-usub { font-size: 11px; color: #64748b; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .mr-grid-close {
          width: 34px; height: 34px; border-radius: 10px; border: none;
          background: #f1f5f9; color: #475569;
          display: flex; align-items: center; justify-content: center; cursor: pointer; flex-shrink: 0;
        }
        .mr-grid-body { padding: 14px 14px 10px; overflow-y: auto; -webkit-overflow-scrolling: touch; }
        .mr-grid-title {
          font-size: 11px; font-weight: 800; color: #64748b;
          text-transform: uppercase; letter-spacing: 0.06em; margin: 0 0 10px 2px;
        }
        .mr-grid-tiles { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
        .mr-grid-tile {
          position: relative; display: flex; flex-direction: column; align-items: center; justify-content: center;
          gap: 7px; padding: 13px 6px 11px; border-radius: 14px;
          border: 1.5px solid #e2e8f0; background: #f8fafc; color: #1e293b;
          font-family: inherit; cursor: pointer; text-align: center;
          transition: transform 0.12s ease, border-color 0.15s ease, background 0.15s ease;
        }
        .mr-grid-tile:active { transform: scale(0.95); }
        .mr-grid-tile.active {
          border-color: #f97316; background: #fff7ed;
          box-shadow: 0 4px 12px rgba(249, 115, 22, 0.14);
        }
        .mr-grid-icon-box {
          width: 44px; height: 44px; border-radius: 13px;
          display: flex; align-items: center; justify-content: center;
        }
        .mr-grid-icon-box .material-icons { font-size: 23px; }
        .mr-grid-tile-lbl {
          font-size: 11.5px; font-weight: 700; line-height: 1.25; color: #0f172a;
          display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
        }
        .mr-grid-tile-badge {
          position: absolute; top: 6px; right: 6px; min-width: 19px; height: 19px; padding: 0 5px;
          border-radius: 999px; background: #0f172a; color: #ffffff;
          font-size: 10px; font-weight: 800; line-height: 19px; text-align: center; font-variant-numeric: tabular-nums;
        }
        .mr-grid-tile-badge.alert { background: #ef4444; box-shadow: 0 2px 6px rgba(239, 68, 68, 0.35); }
        .mr-grid-foot {
          padding: 10px 14px calc(12px + env(safe-area-inset-bottom, 0px));
          border-top: 1px solid #f1f5f9; background: #f8fafc; display: flex; gap: 8px; flex-shrink: 0;
        }
        .mr-grid-logout-btn {
          flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 6px;
          height: 40px; border-radius: 11px; border: 1px solid #fecaca;
          background: #fef2f2; color: #dc2626; font-family: inherit; font-size: 13px; font-weight: 700; cursor: pointer;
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
    if (!found) {
      if (navState.retries < 3) {
        navState.retries++;
        setTimeout(init, 350);
      }
      return;
    }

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
  // FIX GLOBAL: ANTI BAYANGAN KOTAK TOMBOL OVAL + BANNER NOTIFIKASI BERTOMBOL [X]
  // ============================================
  function injectGlobalUxPatches() {
    if (document.getElementById('mrGlobalUxPatchStyle')) return;
    var st = document.createElement('style');
    st.id = 'mrGlobalUxPatchStyle';
    st.textContent = `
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
  // FIX ANDROID: POPUP PETA ANTI-TERPOTONG + CUSTOM PICKER JENIS KEJADIAN (4 GRUP BERIKON & A-Z)
  // ============================================
  (function initMrantasiPopupAndJenisPicker() {
    if (window.__MR_POPUP_JENIS_PICKER_V3__) return;
    window.__MR_POPUP_JENIS_PICKER_V3__ = true;

    var GROUP_META = {
      'Bencana Alam': {
        order: 1, icon: '🌋', optgroupLabel: '━━ 🌋 BENCANA ALAM ━━',
        color: '#0369a1', bg: '#f0f9ff', border: '#bae6fd', badgeBg: '#e0f2fe'
      },
      'Bencana Non Alam': {
        order: 2, icon: '🔥', optgroupLabel: '━━ 🔥 BENCANA NON ALAM ━━',
        color: '#c2410c', bg: '#fff7ed', border: '#fed7aa', badgeBg: '#ffedd5'
      },
      'Bencana Sosial': {
        order: 3, icon: '👥', optgroupLabel: '━━ 👥 BENCANA SOSIAL ━━',
        color: '#6d28d9', bg: '#f5f3ff', border: '#ddd6fe', badgeBg: '#ede9fe'
      },
      'Non Bencana': {
        order: 4, icon: '🛟', optgroupLabel: '━━ 🛟 NON BENCANA ━━',
        color: '#047857', bg: '#ecfdf5', border: '#a7f3d0', badgeBg: '#d1fae5'
      }
    };
    var GROUP_ORDER = ['Bencana Alam', 'Bencana Non Alam', 'Bencana Sosial', 'Non Bencana'];

    function localEsc(s) {
      return String(s === null || s === undefined ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
    }

    function injectPopupPickerStyles() {
      if (document.getElementById('mrPopupDropdownFixStyle')) return;
      var st = document.createElement('style');
      st.id = 'mrPopupDropdownFixStyle';
      st.textContent = `
        /* 1. Popup Leaflet anti-terpotong sisi kanan & tombol close [X] selalu utuh */
        .leaflet-popup { max-width: calc(100vw - 28px) !important; }
        .leaflet-popup-content-wrapper {
          max-width: min(312px, calc(100vw - 32px)) !important;
          padding: 0 !important; overflow: hidden !important;
          border-radius: 14px !important; box-sizing: border-box !important;
        }
        .leaflet-popup-content {
          margin: 0 !important; width: min(304px, calc(100vw - 36px)) !important;
          max-width: 100% !important; box-sizing: border-box !important;
        }
        .leaflet-container a.leaflet-popup-close-button {
          top: 8px !important; right: 8px !important; width: 28px !important; height: 28px !important;
          padding: 0 !important; border-radius: 50% !important;
          background: rgba(15, 23, 42, 0.55) !important; color: #ffffff !important;
          font-size: 18px !important; font-weight: 700 !important; line-height: 28px !important;
          text-align: center !important; z-index: 30 !important;
        }
        .mp2-card { width: 100% !important; min-width: 0 !important; max-width: 100% !important; box-sizing: border-box !important; overflow: hidden !important; }
        .mp2-header { padding: 11px 42px 10px 12px !important; box-sizing: border-box !important; }
        .mp2-title { word-break: break-word !important; overflow-wrap: anywhere !important; line-height: 1.25 !important; }
        .mp2-body { padding: 10px 12px !important; max-height: 40vh !important; overflow-y: auto !important; overflow-x: hidden !important; box-sizing: border-box !important; }
        .mp2-footer { padding: 8px 10px 10px !important; box-sizing: border-box !important; }
        .mp2-btn-primary-row, .mp2-btn-util-row { display: flex !important; flex-wrap: wrap !important; gap: 6px !important; width: 100% !important; box-sizing: border-box !important; }
        .mp2-btn {
          flex: 1 1 0 !important; min-width: 0 !important; max-width: 100% !important;
          height: auto !important; min-height: 36px !important; padding: 7px 9px !important;
          font-size: 12px !important; line-height: 1.25 !important;
          white-space: normal !important; word-break: break-word !important; text-align: center !important;
          display: inline-flex !important; align-items: center !important; justify-content: center !important;
          gap: 5px !important; box-sizing: border-box !important; overflow: hidden !important;
        }
        .mp2-btn .material-icons { font-size: 15px !important; flex-shrink: 0 !important; }

        /* 2. Gaya tombol Kaji Cepat terkunci sebelum Selesai */
        .btn-kaji-locked {
          opacity: 0.58 !important; background: #f1f5f9 !important; color: #64748b !important;
          border: 1px dashed #cbd5e1 !important; box-shadow: none !important; cursor: not-allowed !important;
        }

        /* 3. Custom Picker Jenis Kejadian (1 baris rapi, berikon & ber-pembatas 4 kelompok) */
        select.mr-jenis-native-hidden {
          position: absolute !important; width: 1px !important; height: 1px !important;
          padding: 0 !important; margin: -1px !important; overflow: hidden !important;
          clip: rect(0, 0, 0, 0) !important; white-space: nowrap !important;
          border: 0 !important; opacity: 0 !important; pointer-events: none !important;
        }
        .mr-jenis-trigger {
          width: 100%; min-height: 40px; padding: 7px 10px 7px 11px;
          border: 1.5px solid #cbd5e1; border-radius: 9px; background: #f8fafc;
          color: #0f172a; font-family: inherit; font-size: 13.5px !important; font-weight: 600;
          display: flex; align-items: center; justify-content: space-between; gap: 8px;
          cursor: pointer; text-align: left; box-sizing: border-box;
          transition: border-color 0.15s ease, background 0.15s ease;
        }
        .mr-jenis-trigger:hover:not(:disabled) { background: #ffffff; border-color: #f97316; }
        .mr-jenis-trigger:disabled { opacity: 0.65; background: #f1f5f9; cursor: not-allowed; }
        .mr-jenis-trigger-left { display: flex; align-items: center; gap: 7px; min-width: 0; flex: 1; }
        .mr-jenis-trigger-ico { font-size: 16px; line-height: 1; flex-shrink: 0; }
        .mr-jenis-trigger-txt { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; line-height: 1.3; }
        .mr-jenis-trigger-txt.is-placeholder { color: #64748b; font-weight: 500; }
        .mr-jenis-trigger-chev { font-size: 20px !important; color: #64748b; flex-shrink: 0; }

        .mr-jenis-sheet-backdrop {
          display: none; position: fixed; inset: 0; z-index: 200000 !important;
          background: rgba(9, 19, 34, 0.62); backdrop-filter: blur(4px);
          -webkit-backdrop-filter: blur(4px);
          align-items: flex-end; justify-content: center; padding: 0;
          font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
        }
        .mr-jenis-sheet-backdrop.open { display: flex; }
        @media (min-width: 640px) {
          .mr-jenis-sheet-backdrop { align-items: center; padding: 16px; }
        }
        .mr-jenis-sheet {
          width: 100%; max-width: 460px; max-height: 82dvh;
          background: #ffffff; border-radius: 20px 20px 0 0;
          box-shadow: 0 -14px 36px rgba(15, 23, 42, 0.32);
          display: flex; flex-direction: column; overflow: hidden;
        }
        @media (min-width: 640px) {
          .mr-jenis-sheet { border-radius: 16px; max-height: 78vh; }
        }
        .mr-jenis-sheet-handle {
          width: 38px; height: 4px; border-radius: 999px; background: #cbd5e1;
          margin: 9px auto 2px; flex-shrink: 0;
        }
        @media (min-width: 640px) { .mr-jenis-sheet-handle { display: none; } }
        .mr-jenis-sheet-head {
          display: flex; align-items: center; justify-content: space-between; gap: 8px;
          padding: 10px 14px 8px; border-bottom: 1px solid #f1f5f9; flex-shrink: 0;
        }
        .mr-jenis-sheet-title {
          margin: 0; font-size: 14.5px; font-weight: 800; color: #0f172a;
          display: flex; align-items: center; gap: 6px;
        }
        .mr-jenis-sheet-close {
          width: 32px; height: 32px; border-radius: 9px; border: none;
          background: #f1f5f9; color: #475569; font-size: 18px; font-weight: 700;
          display: inline-flex; align-items: center; justify-content: center; cursor: pointer;
        }
        .mr-jenis-sheet-search {
          padding: 8px 14px; border-bottom: 1px solid #f1f5f9; background: #f8fafc; flex-shrink: 0;
        }
        .mr-jenis-sheet-search input {
          width: 100%; height: 36px; padding: 0 12px; border: 1.5px solid #cbd5e1;
          border-radius: 9px; background: #ffffff; color: #0f172a;
          font-family: inherit; font-size: 14px !important; outline: none; box-sizing: border-box;
        }
        .mr-jenis-sheet-search input:focus { border-color: #f97316; }
        .mr-jenis-sheet-body {
          padding: 8px 12px calc(16px + env(safe-area-inset-bottom, 0px));
          overflow-y: auto; -webkit-overflow-scrolling: touch; flex: 1;
        }
        .mr-jenis-grp {
          margin-top: 12px; padding-top: 12px; border-top: 2px solid #cbd5e1;
        }
        .mr-jenis-grp:first-child { margin-top: 0; padding-top: 0; border-top: none; }
        .mr-jenis-grp-head {
          display: flex; align-items: center; justify-content: space-between; gap: 8px;
          padding: 7px 10px; margin-bottom: 7px; border-radius: 9px;
          border: 1.5px solid var(--grp-border, #e2e8f0);
          background: var(--grp-bg, #f8fafc); color: var(--grp-color, #334155);
          font-size: 11.5px; font-weight: 800; letter-spacing: 0.04em; text-transform: uppercase;
        }
        .mr-jenis-grp-head-left { display: flex; align-items: center; gap: 6px; }
        .mr-jenis-grp-count {
          padding: 1px 7px; border-radius: 999px; background: var(--grp-badge, #e2e8f0);
          font-size: 10.5px; font-weight: 800;
        }
        .mr-jenis-grp-items { display: flex; flex-direction: column; gap: 4px; }
        .mr-jenis-opt-btn {
          width: 100%; min-height: 38px; padding: 7px 10px; border-radius: 9px;
          border: 1px solid #f1f5f9; background: #ffffff; color: #1e293b;
          font-family: inherit; font-size: 13px !important; font-weight: 600;
          display: flex; align-items: center; gap: 8px; cursor: pointer;
          text-align: left; box-sizing: border-box;
          transition: background 0.12s ease, border-color 0.15s ease;
        }
        .mr-jenis-opt-btn:hover { background: #f8fafc; border-color: #cbd5e1; }
        .mr-jenis-opt-btn.selected {
          background: #fff7ed; border-color: #fb923c; color: #9a3412; font-weight: 700;
        }
        .mr-jenis-opt-ico { width: 22px; text-align: center; font-size: 15px; line-height: 1; flex-shrink: 0; }
        .mr-jenis-opt-lbl {
          flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; line-height: 1.25;
        }
        .mr-jenis-opt-chk { color: #ea580c; font-size: 16px; font-weight: 800; flex-shrink: 0; }
        .mr-jenis-empty { text-align: center; padding: 24px 12px; color: #64748b; font-size: 13px; }
      `;
      document.head.appendChild(st);
    }

    function stripLeadingEmoji(str) {
      return String(str || '').replace(/^[\u{1F300}-\u{1FAFF}\u2600-\u27BF\uFE0F\u200D\s━─—-]+/u, '').trim();
    }

    function classifyKejadianOption(rawLabel, parentGroupLabel, dataKlas) {
      var dk = String(dataKlas || '').trim().toLowerCase().replace(/[\s_-]+/g, ' ');
      if (dk) {
        if (dk.indexOf('non bencana') > -1 || dk.indexOf('nonbencana') > -1) return 'Non Bencana';
        if (dk.indexOf('non alam') > -1 || dk.indexOf('nonalam') > -1) return 'Bencana Non Alam';
        if (dk.indexOf('sosial') > -1) return 'Bencana Sosial';
        if (dk.indexOf('alam') > -1) return 'Bencana Alam';
      }
      var pg = String(parentGroupLabel || '').toLowerCase();
      var txt = stripLeadingEmoji(rawLabel).toLowerCase();

      if (/non[\s\-]?bencana|rescue|evakuasi\s+(ular|tawon|biawak|kucing|hewan)|pelepasan\s+cincin|terjebak|terkunci|kecelakaan|pencarian|pelayanan\s+umum|kejadian\s+lain|pohon\s+tumbang/.test(txt) || pg.indexOf('non bencana') > -1 || pg.indexOf('rescue') > -1) {
        return 'Non Bencana';
      }
      if (/konflik\s+sosial|kerusuhan|teror/.test(txt) || pg.indexOf('sosial') > -1) {
        return 'Bencana Sosial';
      }
      if (/kebakaran\s+(gedung|pemukiman|permukiman|rumah|bangunan)|epidemi|wabah|gagal\s+teknologi|kecelakaan\s+industri/.test(txt) || pg.indexOf('non alam') > -1 || pg.indexOf('nonalam') > -1) {
        return 'Bencana Non Alam';
      }
      if (/^kebakaran$/.test(txt)) return 'Bencana Non Alam';
      return 'Bencana Alam';
    }

    function getItemEmoji(label, grpName) {
      var t = String(label || '').toLowerCase();
      if (t.indexOf('banjir') > -1) return '🌊';
      if (t.indexOf('tsunami') > -1 || t.indexOf('gelombang') > -1 || t.indexOf('abrasi') > -1) return '🌊';
      if (t.indexOf('cuaca') > -1 || t.indexOf('angin') > -1 || t.indexOf('puting') > -1) return '🌪️';
      if (t.indexOf('erupsi') > -1 || t.indexOf('gunung') > -1) return '🌋';
      if (t.indexOf('gempa') > -1) return '🌎';
      if (t.indexOf('gerakan tanah') > -1 || t.indexOf('longsor') > -1) return '⛰️';
      if (t.indexOf('likuifaksi') > -1 || t.indexOf('likufaksi') > -1) return '🪨';
      if (t.indexOf('kering') > -1) return '☀️';
      if (t.indexOf('hutan') > -1 || t.indexOf('karhutla') > -1) return '🔥';
      if (t.indexOf('kebakaran') > -1) return '🚒';
      if (t.indexOf('epidemi') > -1 || t.indexOf('wabah') > -1) return '🦠';
      if (t.indexOf('teknologi') > -1 || t.indexOf('industri') > -1) return '⚙️';
      if (t.indexOf('konflik') > -1 || t.indexOf('sosial') > -1) return '👥';
      if (t.indexOf('ular') > -1) return '🐍';
      if (t.indexOf('tawon') > -1) return '🐝';
      if (t.indexOf('biawak') > -1) return '🦎';
      if (t.indexOf('kucing') > -1 || t.indexOf('hewan') > -1 || t.indexOf('animal') > -1) return '🐾';
      if (t.indexOf('cincin') > -1) return '💍';
      if (t.indexOf('terjebak') > -1 || t.indexOf('terkunci') > -1) return '🚪';
      if (t.indexOf('kecelakaan') > -1 || t.indexOf('korban') > -1) return '🚑';
      if (t.indexOf('pencarian') > -1 || t.indexOf('sar') > -1 || t.indexOf('human') > -1) return '🧭';
      if (t.indexOf('pohon') > -1) return '🌳';
      if (t.indexOf('lain') > -1) return '🛠️';
      return (GROUP_META[grpName] && GROUP_META[grpName].icon) || '📌';
    }

    function formatShortLabel(rawText) {
      var s = stripLeadingEmoji(rawText);
      s = s.replace(/^Non-Bencana\s*[-—–]\s*/i, '');
      s = s.replace(/\s*\([^)]{10,}\)\s*$/g, '').trim();
      var shortMap = [
        [/^Evakuasi Kucing\s*\/\s*Hewan Peliharaan$/i, 'Evakuasi Kucing / Hewan'],
        [/^Kebakaran Gedung\s*(&|dan)\s*Pemukiman$/i, 'Kebakaran Gedung & Pemukiman'],
        [/^Kebakaran Hutan\s*(&|dan)\s*Lahan$/i, 'Kebakaran Hutan & Lahan'],
        [/^Gelombang Pasang\s*(&|dan)\s*Abrasi$/i, 'Gelombang Pasang & Abrasi'],
        [/^Layanan Non-Bencana Lainnya$/i, 'Layanan Non-Bencana Lain'],
        [/^Pencarian\s*(&|dan)\s*Penyelamatan\s*(\(SAR\))?$/i, 'Pencarian & Penyelamatan (SAR)']
      ];
      for (var i = 0; i < shortMap.length; i++) {
        if (shortMap[i][0].test(s)) { s = shortMap[i][1]; break; }
      }
      return s;
    }

    var activePickerSelect = null;

    function ensurePickerSheet() {
      var bd = document.getElementById('mrJenisPickerBackdrop');
      if (bd) return bd;
      bd = document.createElement('div');
      bd.id = 'mrJenisPickerBackdrop';
      bd.className = 'mr-jenis-sheet-backdrop';
      bd.innerHTML =
        '<div class="mr-jenis-sheet" onclick="event.stopPropagation()">' +
          '<div class="mr-jenis-sheet-handle"></div>' +
          '<div class="mr-jenis-sheet-head">' +
            '<h4 class="mr-jenis-sheet-title"><span class="material-icons" style="font-size:19px;color:#ea580c;">category</span><span>Pilih Jenis Kejadian</span></h4>' +
            '<button type="button" class="mr-jenis-sheet-close" id="mrJenisSheetClose" aria-label="Tutup">✕</button>' +
          '</div>' +
          '<div class="mr-jenis-sheet-search">' +
            '<input type="search" id="mrJenisSheetSearch" placeholder="Cari jenis kejadian (mis. banjir, angin, ular)..." autocomplete="off" />' +
          '</div>' +
          '<div class="mr-jenis-sheet-body" id="mrJenisSheetBody"></div>' +
        '</div>';

      bd.addEventListener('click', closeJenisPickerSheet);
      document.body.appendChild(bd);

      document.getElementById('mrJenisSheetClose').addEventListener('click', closeJenisPickerSheet);
      document.getElementById('mrJenisSheetSearch').addEventListener('input', function() {
        renderJenisPickerBody(this.value);
      });
      document.addEventListener('keydown', function(ev) {
        if (ev.key === 'Escape' && bd.classList.contains('open')) closeJenisPickerSheet();
      });
      return bd;
    }

    function openJenisPickerSheet(sel) {
      if (!sel || sel.disabled) return;
      activePickerSelect = sel;
      var bd = ensurePickerSheet();
      var searchInp = document.getElementById('mrJenisSheetSearch');
      if (searchInp) searchInp.value = '';
      renderJenisPickerBody('');
      bd.classList.add('open');
    }

    function closeJenisPickerSheet() {
      var bd = document.getElementById('mrJenisPickerBackdrop');
      if (bd) bd.classList.remove('open');
      activePickerSelect = null;
    }

    function renderJenisPickerBody(keyword) {
      var body = document.getElementById('mrJenisSheetBody');
      if (!body || !activePickerSelect) return;

      var q = String(keyword || '').trim().toLowerCase();
      var curVal = String(activePickerSelect.value || '');
      var items = activePickerSelect._mrStructuredGroups || [];
      var html = '';

      items.forEach(function(grp) {
        var meta = GROUP_META[grp.name] || GROUP_META['Bencana Alam'];
        var filtered = grp.options.filter(function(o) {
          if (!q) return true;
          return (o.label + ' ' + o.raw + ' ' + grp.name).toLowerCase().indexOf(q) > -1;
        });
        if (filtered.length === 0) return;

        html +=
          '<div class="mr-jenis-grp">' +
            '<div class="mr-jenis-grp-head" style="--grp-bg:' + meta.bg + ';--grp-border:' + meta.border + ';--grp-color:' + meta.color + ';--grp-badge:' + meta.badgeBg + ';">' +
              '<span class="mr-jenis-grp-head-left"><span>' + meta.icon + '</span><span>' + localEsc(grp.name) + '</span></span>' +
              '<span class="mr-jenis-grp-count">' + filtered.length + '</span>' +
            '</div>' +
            '<div class="mr-jenis-grp-items">' +
              filtered.map(function(o) {
                var isSel = (String(o.value) === curVal);
                return (
                  '<button type="button" class="mr-jenis-opt-btn' + (isSel ? ' selected' : '') + '" data-val="' + localEsc(o.value) + '">' +
                    '<span class="mr-jenis-opt-ico">' + o.icon + '</span>' +
                    '<span class="mr-jenis-opt-lbl">' + localEsc(o.label) + '</span>' +
                    (isSel ? '<span class="mr-jenis-opt-chk">✓</span>' : '') +
                  '</button>'
                );
              }).join('') +
            '</div>' +
          '</div>';
      });

      if (!html) {
        html = '<div class="mr-jenis-empty">Tidak ditemukan jenis kejadian untuk "<strong>' + localEsc(keyword) + '</strong>"</div>';
      }
      body.innerHTML = html;

      body.querySelectorAll('.mr-jenis-opt-btn').forEach(function(btn) {
        btn.addEventListener('click', function() {
          var chosenVal = btn.getAttribute('data-val');
          var targetSel = activePickerSelect;
          closeJenisPickerSheet();
          if (!targetSel) return;
          targetSel.value = chosenVal;
          targetSel.dispatchEvent(new Event('change', { bubbles: true }));
          targetSel.dispatchEvent(new Event('input', { bubbles: true }));
          syncTriggerButton(targetSel);
        });
      });
    }

    function syncTriggerButton(sel) {
      if (!sel || !sel._mrTriggerBtn) return;
      var btn = sel._mrTriggerBtn;
      btn.disabled = !!sel.disabled;

      var icoEl = btn.querySelector('.mr-jenis-trigger-ico');
      var txtEl = btn.querySelector('.mr-jenis-trigger-txt');
      var opt = sel.options && sel.selectedIndex >= 0 ? sel.options[sel.selectedIndex] : null;
      var val = opt ? String(opt.value || '').trim() : '';

      if (!val || !opt) {
        if (icoEl) icoEl.textContent = '📋';
        if (txtEl) {
          txtEl.textContent = '-- Pilih Jenis Kejadian --';
          txtEl.classList.add('is-placeholder');
        }
        return;
      }

      var rawTxt = opt.textContent || '';
      var pGrp = (opt.parentElement && opt.parentElement.tagName === 'OPTGROUP') ? opt.parentElement.label : '';
      var grpName = classifyKejadianOption(rawTxt, pGrp, opt.getAttribute('data-klasifikasi'));
      var shortLbl = formatShortLabel(rawTxt);
      if (icoEl) icoEl.textContent = getItemEmoji(shortLbl, grpName);
      if (txtEl) {
        txtEl.textContent = shortLbl;
        txtEl.classList.remove('is-placeholder');
      }
    }

    function bindCustomTrigger(sel) {
      if (sel._mrTriggerBound) {
        syncTriggerButton(sel);
        return;
      }
      sel._mrTriggerBound = true;
      sel.classList.add('mr-jenis-native-hidden');

      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mr-jenis-trigger';
      btn.innerHTML =
        '<span class="mr-jenis-trigger-left">' +
          '<span class="mr-jenis-trigger-ico">📋</span>' +
          '<span class="mr-jenis-trigger-txt is-placeholder">-- Pilih Jenis Kejadian --</span>' +
        '</span>' +
        '<span class="material-icons mr-jenis-trigger-chev">expand_more</span>';

      btn.addEventListener('click', function() { openJenisPickerSheet(sel); });
      sel.insertAdjacentElement('afterend', btn);
      sel._mrTriggerBtn = btn;

      sel.addEventListener('change', function() { syncTriggerButton(sel); });

      try {
        var protoDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
        if (protoDesc && protoDesc.get && protoDesc.set) {
          Object.defineProperty(sel, 'value', {
            configurable: true,
            get: function() { return protoDesc.get.call(this); },
            set: function(v) {
              protoDesc.set.call(this, v);
              syncTriggerButton(this);
            }
          });
        }
      } catch (e) {}

      syncTriggerButton(sel);
    }

    function isMainJenisBencanaSelect(sel) {
      var idLow = String(sel.id || sel.name || '').toLowerCase();
      if (/status|tingkat|sektor|rumpun|validasi|override|kapanewon|kelurahan|pedukuhan|satuan|prioritas|nama_kejadian|namakejadian|sub_?jenis/.test(idLow)) {
        return false;
      }
      var allOpts = sel.querySelectorAll('option');
      if (allOpts.length < 4) return false;

      var joined = '';
      for (var k = 0; k < allOpts.length; k++) joined += ' ' + (allOpts[k].textContent || '');
      var hasBanjir = /banjir/i.test(joined);
      var hasOther = /gempa|cuaca ekstrem|gerakan tanah|longsor|kebakaran|tsunami/i.test(joined);
      return hasBanjir && hasOther;
    }

    function organizeKajiCepatJenisDropdown() {
      var modalRoot =
        document.getElementById('assessmentModalBackdrop') ||
        document.getElementById('assessmentModal') ||
        document.querySelector('.asm-modal-overlay, [id*="assessmentModal" i], [id*="asmModal" i]');
      if (!modalRoot) return;

      var selects = modalRoot.querySelectorAll('select');
      for (var i = 0; i < selects.length; i++) {
        var sel = selects[i];
        if (!isMainJenisBencanaSelect(sel)) continue;

        var allOpts = sel.querySelectorAll('option');
        var sig = Array.prototype.map.call(allOpts, function(o) { return o.value + ':' + o.textContent; }).join('|');
        if (sel.dataset.mrSortedSig === sig) {
          bindCustomTrigger(sel);
          continue;
        }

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
          var grp = classifyKejadianOption(rawTxt, pGroup, opt.getAttribute('data-klasifikasi'));
          var cleanLbl = formatShortLabel(rawTxt);
          var cloned = opt.cloneNode(true);
          cloned.textContent = cleanLbl;
          cloned.title = rawTxt;
          buckets[grp].push({ node: cloned, value: val, label: cleanLbl, raw: rawTxt, icon: getItemEmoji(cleanLbl, grp) });
        }

        sel.innerHTML = '';
        if (placeholderOpt) sel.appendChild(placeholderOpt);

        var structured = [];
        GROUP_ORDER.forEach(function(gName) {
          var items = buckets[gName];
          if (!items || items.length === 0) return;
          items.sort(function(a, b) {
            return String(a.label || '').localeCompare(String(b.label || ''), 'id', { sensitivity: 'base' });
          });
          var og = document.createElement('optgroup');
          og.label = GROUP_META[gName].optgroupLabel;
          items.forEach(function(it) { og.appendChild(it.node); });
          sel.appendChild(og);
          structured.push({ name: gName, options: items });
        });

        sel._mrStructuredGroups = structured;
        if (selectedVal) sel.value = selectedVal;
        var newOpts = sel.querySelectorAll('option');
        sel.dataset.mrSortedSig = Array.prototype.map.call(newOpts, function(o) { return o.value + ':' + o.textContent; }).join('|');
        bindCustomTrigger(sel);
      }
    }

    injectPopupPickerStyles();

    var boot = function() {
      organizeKajiCepatJenisDropdown();
      if (typeof MutationObserver === 'function' && document.body) {
        var tmr = null;
        var obs = new MutationObserver(function() {
          if (tmr) clearTimeout(tmr);
          tmr = setTimeout(organizeKajiCepatJenisDropdown, 100);
        });
        obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
      }
    };

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
  })();

// ============================================
  // 1. PEMILIH SUMBER FOTO KAJI CEPAT v2 (KAMERA LANGSUNG NATIVE vs GALERI)
  // Mendukung penuh: Foto Kejadian/Pasca, Foto Kerusakan, & Foto Pos Pengungsian
  // (termasuk input dinamis in-memory, sub-modal, dan pembungkus <label>)
  // ============================================
  (function initMrantasiAssessmentCameraPickerV2() {
    if (window.__MR_ASM_CAMERA_PICKER_V2__) return;
    window.__MR_ASM_CAMERA_PICKER_V2__ = true;

    var origInputClick = HTMLInputElement.prototype.click;
    var activeFileInput = null;
    var activeInputContextTitle = 'Tambah Foto Kaji Cepat';

    var ASM_CONTAINER_SELECTOR = [
      '#assessmentModalBackdrop',
      '#assessmentModal',
      '.asm-modal-overlay',
      '.asm-overlay',
      '.asm-modal',
      '.asm-submodal',
      '[id*="assessment" i]',
      '[id*="asmModal" i]',
      '[id*="asmKerusakan" i]',
      '[id*="asmPos" i]',
      '[id*="kerusakanModal" i]',
      '[id*="posModal" i]',
      '[id*="pengungsiModal" i]'
    ].join(', ');

    function injectCameraSheetStyles() {
      if (document.getElementById('mrAsmCamSheetStyle')) return;
      var st = document.createElement('style');
      st.id = 'mrAsmCamSheetStyle';
      st.textContent = `
        .mr-cam-backdrop {
          display: none;
          position: fixed;
          inset: 0;
          z-index: 2147483000 !important;
          background: rgba(9, 19, 34, 0.72);
          backdrop-filter: blur(4px);
          -webkit-backdrop-filter: blur(4px);
          align-items: flex-end;
          justify-content: center;
          padding: 0;
          font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
        }
        .mr-cam-backdrop.open { display: flex !important; }
        @media (min-width: 600px) {
          .mr-cam-backdrop { align-items: center; padding: 16px; }
        }
        .mr-cam-sheet {
          width: 100%;
          max-width: 420px;
          background: #ffffff;
          border-radius: 22px 22px 0 0;
          box-shadow: 0 -14px 38px rgba(15, 23, 42, 0.38);
          overflow: hidden;
          padding-bottom: calc(14px + env(safe-area-inset-bottom, 0px));
        }
        @media (min-width: 600px) {
          .mr-cam-sheet { border-radius: 18px; padding-bottom: 14px; }
        }
        .mr-cam-handle {
          width: 40px;
          height: 4px;
          border-radius: 999px;
          background: #cbd5e1;
          margin: 10px auto 4px;
        }
        @media (min-width: 600px) { .mr-cam-handle { display: none; } }
        .mr-cam-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 10px 16px 12px;
          border-bottom: 1px solid #f1f5f9;
        }
        .mr-cam-title {
          margin: 0;
          font-size: 15px;
          font-weight: 800;
          color: #0f172a;
          display: flex;
          align-items: center;
          gap: 7px;
        }
        .mr-cam-close {
          width: 32px;
          height: 32px;
          border-radius: 9px;
          border: none;
          background: #f1f5f9;
          color: #475569;
          font-size: 17px;
          font-weight: 700;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          justify-content: center;
        }
        .mr-cam-body {
          padding: 14px 16px 4px;
          display: flex;
          flex-direction: column;
          gap: 10px;
        }
        .mr-cam-option {
          width: 100%;
          display: flex;
          align-items: center;
          gap: 12px;
          padding: 13px 14px;
          border-radius: 14px;
          border: 1.5px solid #e2e8f0;
          background: #f8fafc;
          color: #0f172a;
          font-family: inherit;
          text-align: left;
          cursor: pointer;
          transition: transform 0.12s ease, border-color 0.15s ease, background 0.15s ease;
        }
        .mr-cam-option:active { transform: scale(0.98); }
        .mr-cam-option.primary {
          background: #fff7ed;
          border-color: #fdba74;
        }
        .mr-cam-ico {
          width: 44px;
          height: 44px;
          border-radius: 12px;
          display: flex;
          align-items: center;
          justify-content: center;
          flex-shrink: 0;
        }
        .mr-cam-ico.cam {
          background: linear-gradient(135deg, #f97316, #ea580c);
          color: #ffffff;
          box-shadow: 0 4px 12px rgba(234, 88, 12, 0.3);
        }
        .mr-cam-ico.gal {
          background: #eff6ff;
          color: #2563eb;
          border: 1px solid #bfdbfe;
        }
        .mr-cam-ico .material-icons { font-size: 23px; }
        .mr-cam-opt-title {
          font-size: 14px;
          font-weight: 800;
          color: #0f172a;
          line-height: 1.25;
        }
        .mr-cam-opt-sub {
          font-size: 12px;
          color: #64748b;
          margin-top: 2px;
          line-height: 1.3;
        }
        .mr-cam-cancel {
          width: 100%;
          height: 40px;
          margin-top: 2px;
          border-radius: 11px;
          border: 1px solid #e2e8f0;
          background: #ffffff;
          color: #475569;
          font-family: inherit;
          font-size: 13px;
          font-weight: 700;
          cursor: pointer;
        }
      `;
      document.head.appendChild(st);
    }

    function isElementActuallyVisible(el) {
      if (!el) return false;
      try {
        var cs = window.getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false;
        return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
      } catch (e) {
        return false;
      }
    }

    function isAssessmentModalCurrentlyOpen() {
      var nodes = document.querySelectorAll(
        '#assessmentModalBackdrop, #assessmentModal, .asm-modal-overlay, .asm-overlay, [id*="assessmentModal" i], [id*="asmModal" i]'
      );
      for (var i = 0; i < nodes.length; i++) {
        if (nodes[i].classList.contains('active') || nodes[i].classList.contains('open') || isElementActuallyVisible(nodes[i])) {
          return true;
        }
      }
      return false;
    }

    function detectPhotoContextTitle(el) {
      var sig = (
        String(el.id || '') + ' ' +
        String(el.name || '') + ' ' +
        String(el.className || '') + ' ' +
        String(el.getAttribute('onchange') || '') + ' ' +
        String(el.getAttribute('data-foto-type') || '')
      ).toLowerCase();

      var closestTxt = '';
      try {
        var box = el.closest && el.closest('.asm-card, .asm-section, .asm-tab-pane, .form-group, [id*="kerusakan" i], [id*="pos" i], [id*="pengungsi" i]');
        if (box) closestTxt = String(box.id || '') + ' ' + String(box.className || '');
      } catch (e) {}

      var hay = (sig + ' ' + closestTxt).toLowerCase();
      if (hay.indexOf('kerusakan') > -1 || hay.indexOf('krs') > -1) return 'Tambah Foto Kerusakan';
      if (hay.indexOf('pos') > -1 || hay.indexOf('pengungsi') > -1) return 'Tambah Foto Pos Pengungsian';
      if (hay.indexOf('pasca') > -1 || hay.indexOf('kejadian') > -1) return 'Tambah Foto Kejadian / Pasca';
      return 'Tambah Foto Kaji Cepat';
    }

    function isAssessmentImageInput(el) {
      if (!el || el.tagName !== 'INPUT' || String(el.type || '').toLowerCase() !== 'file') return false;

      // Abaikan input dokumen non-gambar (PDF, Excel, CSV, JSON)
      var acc = String(el.getAttribute('accept') || '').toLowerCase();
      if (acc) {
        var looksImage =
          acc.indexOf('image') > -1 ||
          acc.indexOf('.jpg') > -1 ||
          acc.indexOf('.jpeg') > -1 ||
          acc.indexOf('.png') > -1 ||
          acc.indexOf('.webp') > -1 ||
          acc === '*/*';
        if (!looksImage) return false;
      }

      // 1. Input berada di dalam container/modal/sub-modal Assessment
      try {
        if (el.closest && el.closest(ASM_CONTAINER_SELECTOR)) return true;
      } catch (e) {}

      // 2. Nama / ID / onchange input jelas milik Assessment (Kerusakan, Pos Pengungsian, Pasca)
      var metaSig = (
        String(el.id || '') + ' ' +
        String(el.name || '') + ' ' +
        String(el.className || '') + ' ' +
        String(el.getAttribute('onchange') || '')
      ).toLowerCase();
      if (/asm|kerusakan|pengungsi|posfoto|fotopos|fotokrs|fotopasca|kajicepat/.test(metaSig)) {
        return true;
      }

      // 3. Input dinamis in-memory (belum ditempel ke DOM) atau di sub-modal lain SAAT Modal Kaji Cepat sedang terbuka
      if (isAssessmentModalCurrentlyOpen()) {
        return true;
      }

      return false;
    }

    function resolveFileInputFromClickTarget(target) {
      if (!target) return null;
      if (target.tagName === 'INPUT' && String(target.type || '').toLowerCase() === 'file') {
        return target;
      }
      if (target.closest) {
        var lbl = target.closest('label');
        if (lbl) {
          if (lbl.control && lbl.control.tagName === 'INPUT' && String(lbl.control.type || '').toLowerCase() === 'file') {
            return lbl.control;
          }
          var forId = lbl.getAttribute('for');
          if (forId) {
            var byFor = document.getElementById(forId);
            if (byFor && byFor.tagName === 'INPUT' && String(byFor.type || '').toLowerCase() === 'file') {
              return byFor;
            }
          }
          var nested = lbl.querySelector('input[type="file"]');
          if (nested) return nested;
        }
      }
      return null;
    }

    function ensureCameraSheet() {
      var bd = document.getElementById('mrAsmCamBackdrop');
      if (bd) return bd;
      bd = document.createElement('div');
      bd.id = 'mrAsmCamBackdrop';
      bd.className = 'mr-cam-backdrop modal-overlay';
      bd.innerHTML =
        '<div class="mr-cam-sheet" onclick="event.stopPropagation()">' +
          '<div class="mr-cam-handle"></div>' +
          '<div class="mr-cam-head">' +
            '<h4 class="mr-cam-title"><span class="material-icons" style="font-size:20px;color:#ea580c;">add_a_photo</span><span id="mrAsmCamTitleTxt">Tambah Foto Kaji Cepat</span></h4>' +
            '<button type="button" class="mr-cam-close" id="mrAsmCamClose" aria-label="Tutup">✕</button>' +
          '</div>' +
          '<div class="mr-cam-body">' +
            '<button type="button" class="mr-cam-option primary" id="mrAsmOptCamera">' +
              '<span class="mr-cam-ico cam"><span class="material-icons">photo_camera</span></span>' +
              '<div>' +
                '<div class="mr-cam-opt-title">Ambil Foto Langsung (Kamera)</div>' +
                '<div class="mr-cam-opt-sub">Potret kondisi kejadian, kerusakan, atau pos langsung di lokasi</div>' +
              '</div>' +
            '</button>' +
            '<button type="button" class="mr-cam-option" id="mrAsmOptGallery">' +
              '<span class="mr-cam-ico gal"><span class="material-icons">photo_library</span></span>' +
              '<div>' +
                '<div class="mr-cam-opt-title">Pilih dari Galeri HP</div>' +
                '<div class="mr-cam-opt-sub">Ambil satu atau beberapa foto yang sudah tersimpan</div>' +
              '</div>' +
            '</button>' +
            '<button type="button" class="mr-cam-cancel" id="mrAsmCamCancel">Batal</button>' +
          '</div>' +
        '</div>';

      bd.addEventListener('click', closePhotoSourceSheet);
      document.body.appendChild(bd);

      document.getElementById('mrAsmCamClose').addEventListener('click', closePhotoSourceSheet);
      document.getElementById('mrAsmCamCancel').addEventListener('click', closePhotoSourceSheet);
      document.getElementById('mrAsmOptCamera').addEventListener('click', handlePickFromCamera);
      document.getElementById('mrAsmOptGallery').addEventListener('click', handlePickFromGallery);
      document.addEventListener('keydown', function(ev) {
        if (ev.key === 'Escape' && bd.classList.contains('open')) closePhotoSourceSheet();
      });
      return bd;
    }

    function openPhotoSourceSheet(inputEl) {
      activeFileInput = inputEl;
      activeInputContextTitle = detectPhotoContextTitle(inputEl);
      var bd = ensureCameraSheet();
      var titleEl = document.getElementById('mrAsmCamTitleTxt');
      if (titleEl) titleEl.textContent = activeInputContextTitle;
      bd.classList.add('open');
    }

    function closePhotoSourceSheet() {
      var bd = document.getElementById('mrAsmCamBackdrop');
      if (bd) bd.classList.remove('open');
    }

    function triggerInputBypass(inputEl, useCameraCapture) {
      if (!inputEl) return;
      var hadCapture = inputEl.hasAttribute('capture');
      var prevCapture = inputEl.getAttribute('capture');

      if (useCameraCapture) inputEl.setAttribute('capture', 'environment');
      else inputEl.removeAttribute('capture');

      inputEl._mrBypassCamSheet = true;
      try {
        origInputClick.call(inputEl);
      } finally {
        setTimeout(function() {
          inputEl._mrBypassCamSheet = false;
          if (hadCapture && prevCapture !== null) inputEl.setAttribute('capture', prevCapture);
          else inputEl.removeAttribute('capture');
        }, 600);
      }
    }

    function base64ToImageFile(base64Str, format) {
      var fmt = String(format || 'jpeg').toLowerCase();
      var mime = fmt === 'png' ? 'image/png' : (fmt === 'webp' ? 'image/webp' : 'image/jpeg');
      var ext = fmt === 'png' ? 'png' : (fmt === 'webp' ? 'webp' : 'jpg');
      var binStr = atob(base64Str);
      var bytes = new Uint8Array(binStr.length);
      for (var i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
      var blob = new Blob([bytes], { type: mime });
      return new File([blob], 'kamera_kaji_' + Date.now() + '.' + ext, {
        type: mime,
        lastModified: Date.now()
      });
    }

    function injectFileIntoInput(inputEl, fileObj) {
      if (!inputEl || !fileObj) return;
      var dt = new DataTransfer();
      dt.items.add(fileObj);
      inputEl.files = dt.files;
      inputEl.dispatchEvent(new Event('input', { bubbles: true }));
      inputEl.dispatchEvent(new Event('change', { bubbles: true }));
    }

    function handlePickFromCamera() {
      var target = activeFileInput;
      closePhotoSourceSheet();
      if (!target) return;

      var cap = window.Capacitor;
      var camPlugin = cap && cap.Plugins && cap.Plugins.Camera;
      var isNative = !!(cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform());

      if (isNative && camPlugin && typeof camPlugin.getPhoto === 'function') {
        camPlugin.getPhoto({
          quality: 82,
          width: 1280,
          allowEditing: false,
          resultType: 'base64',
          source: 'CAMERA',
          correctOrientation: true,
          saveToGallery: false
        }).then(function(photo) {
          if (photo && photo.base64String) {
            var imgFile = base64ToImageFile(photo.base64String, photo.format);
            injectFileIntoInput(target, imgFile);
          }
        }).catch(function(err) {
          var msg = String((err && err.message) || err || '');
          if (/cancel/i.test(msg)) return;
          if (/permission|denied/i.test(msg)) {
            if (typeof window.showToast === 'function') {
              window.showToast('Izin kamera ditolak. Aktifkan izin Kamera di Pengaturan Aplikasi MRANTASI.', 'warning');
            }
            return;
          }
          triggerInputBypass(target, true);
        });
        return;
      }

      // Jalur Browser HP (Web)
      triggerInputBypass(target, true);
    }

    function handlePickFromGallery() {
      var target = activeFileInput;
      closePhotoSourceSheet();
      if (!target) return;
      triggerInputBypass(target, false);
    }

    // 1. Tangkap pemanggilan programatik input.click() (termasuk input dinamis in-memory)
    HTMLInputElement.prototype.click = function() {
      if (!this._mrBypassCamSheet && isAssessmentImageInput(this)) {
        openPhotoSourceSheet(this);
        return;
      }
      return origInputClick.apply(this, arguments);
    };

    // 2. Tangkap klik langsung pada <input type="file"> atau <label> pembungkusnya
    document.addEventListener('click', function(ev) {
      if (!ev || !ev.target) return;
      var fileInp = resolveFileInputFromClickTarget(ev.target);
      if (fileInp && !fileInp._mrBypassCamSheet && isAssessmentImageInput(fileInp)) {
        ev.preventDefault();
        ev.stopPropagation();
        openPhotoSourceSheet(fileInp);
      }
    }, true);

    injectCameraSheetStyles();
  })();

  // ============================================
  // 2. DEFAULT MENU PETA SAAT MASUK DASHBOARD PETUGAS LAPANGAN DI HP
  // Berlaku untuk dashboard.html (Lembaga/Sektor) & anggota-dashboard.html (Anggota)
  // ============================================
  (function initMobileFieldDefaultMapTab() {
    if (window.__MR_MOBILE_DEFAULT_PETA_V1__) return;
    window.__MR_MOBILE_DEFAULT_PETA_V1__ = true;

    var path = String(window.location.pathname || '').toLowerCase();
    var isFieldDashboard =
      path.indexOf('anggota-dashboard') > -1 ||
      (path.indexOf('dashboard') > -1 && path.indexOf('admin') === -1 && path.indexOf('pimpinan') === -1);
    if (!isFieldDashboard) return;

    // Hanya aktif pada layar HP / tablet sempit
    var isMobileViewport = window.innerWidth <= 1024;
    if (!isMobileViewport) return;

    // Hormati deep-link jika ada parameter tab/tugas khusus dari notifikasi push
    try {
      var sp = new URLSearchParams(window.location.search || '');
      if (sp.get('tab') || sp.get('laporan_id') || sp.get('open_assessment')) return;
    } catch (e) {}

    var userInteractedTab = false;
    var petaActivated = false;

    // Jika petugas sudah mengetuk tab lain secara manual, hentikan pengalihan otomatis
    document.addEventListener('click', function(ev) {
      if (!ev || !ev.isTrusted || !ev.target || !ev.target.closest) return;
      if (ev.target.closest('.ang-tab-btn, .nav-item, .mr-bnav-btn, .mr-bnav-item, #mrBottomNav button')) {
        userInteractedTab = true;
      }
    }, true);

    function isPetaTabCurrentlyActive() {
      var pane = document.getElementById('tab-peta') || document.getElementById('ang-tab-peta');
      if (!pane) return false;
      return pane.classList.contains('active') || window.getComputedStyle(pane).display !== 'none';
    }

    function refreshFieldLeafletMaps() {
      try { window.dispatchEvent(new Event('resize')); } catch (e) {}
      ['dashboardMap', 'angMap', 'anggotaMap', 'petaMap'].forEach(function(key) {
        try {
          var m = window[key];
          if (m && typeof m.invalidateSize === 'function') m.invalidateSize(true);
        } catch (e) {}
      });
    }

    function findPetaTabButton() {
      var selectors = [
        '#mrBottomNav [data-tab="peta"]',
        '.mr-bnav-btn[data-tab="peta"]',
        '.mr-bnav-item[data-tab="peta"]',
        '.ang-tab-btn[data-tab="peta"]',
        '.nav-item[data-tab="peta"]',
        'button[onclick*="switchAnggotaTab(\'peta\')"]',
        'button[onclick*="switchAnggotaTab(\\"peta\\")"]',
        'button[onclick*="switchAngTab(\'peta\')"]',
        'button[onclick*="switchTab(\'peta\')"]',
        'button[onclick*="switchTab(\\"peta\\")"]'
      ];
      for (var i = 0; i < selectors.length; i++) {
        var btn = document.querySelector(selectors[i]);
        if (btn) return btn;
      }
      var allBtns = document.querySelectorAll('.ang-tab-btn, .nav-item, #mrBottomNav button');
      for (var j = 0; j < allBtns.length; j++) {
        var txt = String(allBtns[j].textContent || '').trim().toLowerCase();
        if (txt === 'peta' || txt.indexOf('peta') > -1) return allBtns[j];
      }
      return null;
    }

    function trySwitchToPeta() {
      if (userInteractedTab) return true;
      if (isPetaTabCurrentlyActive()) {
        petaActivated = true;
        refreshFieldLeafletMaps();
        return true;
      }

      var btn = findPetaTabButton();
      if (btn) {
        try { btn.click(); } catch (e) {}
      } else if (typeof window.switchAnggotaTab === 'function') {
        try { window.switchAnggotaTab('peta'); } catch (e) {}
      } else if (typeof window.switchAngTab === 'function') {
        try { window.switchAngTab('peta'); } catch (e) {}
      } else if (typeof window.switchTab === 'function') {
        try { window.switchTab('peta'); } catch (e) {}
      }

      // Tutup sidebar mobile jika kebetulan terbuka
      document.querySelectorAll('.sidebar.open, .ang-sidebar.open, .sidebar-overlay.active, .ang-side-overlay.active').forEach(function(el) {
        el.classList.remove('open', 'active');
      });

      if (isPetaTabCurrentlyActive()) {
        petaActivated = true;
        setTimeout(refreshFieldLeafletMaps, 220);
        setTimeout(refreshFieldLeafletMaps, 750);
        return true;
      }
      return false;
    }

    function scheduleDefaultPeta() {
      var attempts = 0;
      var timer = setInterval(function() {
        attempts++;
        if (userInteractedTab || trySwitchToPeta() || attempts >= 25) {
          clearInterval(timer);
        }
      }, 150);

      // Verifikasi ulang 1x setelah bootstrap dashboard selesai memuat data awal
      setTimeout(function() {
        if (!userInteractedTab && !isPetaTabCurrentlyActive()) {
          trySwitchToPeta();
        } else if (petaActivated) {
          refreshFieldLeafletMaps();
        }
      }, 1200);
    }

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', scheduleDefaultPeta);
    } else {
      scheduleDefaultPeta();
    }
  })();
})(window);
