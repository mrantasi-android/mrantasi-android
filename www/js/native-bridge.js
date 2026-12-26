/**
 * MRANTASI Android Native Bridge v2.0
 * - Foreground GPS Location Service (Lockscreen & App Closed)
 * - FCM Push Notifications (Lockscreen + Getar Kuat)
 * - Native Biometric Login (Sidik Jari & Pengenalan Wajah via AndroidKeyStore AES-256-GCM)
 */
(function(global) {
  var FCM_TOKEN_KEY = 'mrantasi_fcm_token_v1';
  var FCM_SYNCED_SIG_KEY = 'mrantasi_fcm_synced_sig_v1';
  var PENDING_TAB_KEY = 'mrantasi_pending_tab_v1';
  var PERM_PROMPT_DISMISSED_KEY = 'mrantasi_bg_perm_dismissed_v1';
  var BIO_PENDING_KEY = 'mrantasi_bio_pending_v1';
  var BIO_DISMISSED_EMAIL_KEY = 'mrantasi_bio_dismissed_email_v1';
  var pushInitialized = false;
  var bioAutoPrompted = false;

  function isNativeAndroid() {
    try {
      return !!(
        global.Capacitor &&
        typeof global.Capacitor.isNativePlatform === 'function' &&
        global.Capacitor.isNativePlatform() &&
        (typeof global.Capacitor.getPlatform !== 'function' || global.Capacitor.getPlatform() === 'android')
      );
    } catch (e) {
      return false;
    }
  }

  function getPlugins() {
    return (global.Capacitor && global.Capacitor.Plugins) ? global.Capacitor.Plugins : {};
  }

  function getBgPlugin() {
    return getPlugins().MrantasiBg || null;
  }

  function getBioPlugin() {
    return getPlugins().MrantasiBio || null;
  }

  function getPushPlugin() {
    return getPlugins().PushNotifications || null;
  }

  function readJsonLS(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function readJsonSS(key, fallback) {
    try {
      var raw = sessionStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function escHtml(str) {
    return String(str === null || str === undefined ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
  }

  function safeFbKey(str) {
    return String(str || '').trim().replace(/[.#$\[\]\/]/g, '_').substring(0, 64);
  }

  function clampStr(str, maxLen) {
    return String(str === null || str === undefined ? '' : str).trim().substring(0, maxLen || 120);
  }

  function safeHttpUrl(url, maxLen) {
    var s = String(url || '').trim();
    if (!s || (s.indexOf('https://') !== 0 && s.indexOf('http://') !== 0)) return '';
    return s.substring(0, maxLen || 350);
  }

  function getFirebaseBaseUrl() {
    var cfg = (global.MrantasiAPI && global.MrantasiAPI.CONFIG) || global.MRANTASI_CONFIG || {};
    var dbUrl = String(cfg.FIREBASE_DB_URL || '').replace(/\/+$/, '');
    var node = String(cfg.FIREBASE_LIVE_NODE || 'mrantasi_live_v1');
    if (!dbUrl || dbUrl.indexOf('https://') !== 0 || dbUrl.indexOf('GANTI-DENGAN-') > -1) return '';
    return dbUrl + '/' + node;
  }

  function notifyToast(msg, type, title) {
    if (typeof global.showToast === 'function') {
      global.showToast(msg, type || 'info', title);
    }
  }

  // ============================================
  // 1. FOREGROUND GPS SERVICE (LOCKSCREEN & APP CLOSED)
  // ============================================
  function buildBgTrackingPayload(tipe) {
    var fbBase = getFirebaseBaseUrl();
    if (!fbBase) return null;

    var prof = readJsonLS('mrantasi_live_profile_v1', {});
    var boot = readJsonLS('mrantasi_user_bootstrap', {});
    var lidRaw = String(prof.lembaga_id || boot.lembagaId || '').trim();
    if (!lidRaw || lidRaw.toUpperCase() === 'UMUM') return null;
    var lid = safeFbKey(lidRaw);

    var pid, baseObj, notifTitle, notifText;
    if (tipe === 'koordinator') {
      pid = safeFbKey('KOORD-' + lid);
      baseObj = {
        id: pid,
        tipe: 'koordinator',
        lembaga_id: clampStr(lidRaw, 64),
        nama: clampStr('Koordinator ' + (prof.lembaga_nama || boot.displayName || 'Lembaga'), 100),
        jabatan: 'Koordinator Lembaga',
        lembaga_nama: clampStr(prof.lembaga_nama || boot.displayName || '', 120),
        kategori_lembaga: clampStr(prof.kategori_lembaga || 'Komrel-PB', 50),
        foto_url: safeHttpUrl(prof.logo_url || '', 350),
        catatan: clampStr(prof.siaga_catatan || '', 140),
        est_personel_siaga: Math.max(0, Math.min(999, parseInt(prof.est_personel_siaga, 10) || 0)),
        total_anggota_siaga: Math.max(0, Math.min(999, parseInt(prof.total_anggota_siaga, 10) || 0))
      };
      notifTitle = 'MRANTASI Siaga Lembaga Aktif';
      notifText = 'GPS live Koordinator tetap aktif saat layar terkunci';
    } else {
      var aidRaw = String(prof.anggota_id || boot.anggotaId || '').trim();
      if (!aidRaw) return null;
      pid = safeFbKey(aidRaw);
      baseObj = {
        id: pid,
        tipe: 'anggota',
        lembaga_id: clampStr(lidRaw, 64),
        nama: clampStr(prof.nama || boot.displayName || 'Anggota Relawan', 100),
        jabatan: clampStr(prof.jabatan || 'Anggota Relawan', 80),
        lembaga_nama: clampStr(prof.lembaga_nama || '', 120),
        kategori_lembaga: clampStr(prof.kategori_lembaga || 'Komrel-PB', 50),
        foto_url: safeHttpUrl(prof.foto_url || '', 350),
        catatan: clampStr(prof.catatan || '', 140)
      };
      notifTitle = 'MRANTASI Siaga Aktif';
      notifText = 'Posisi live Anda dikirim otomatis meski layar mati';
    }

    return {
      url: fbBase + '/' + lid + '/' + pid + '.json',
      baseJson: JSON.stringify(baseObj),
      title: notifTitle,
      text: notifText
    };
  }

  function showBackgroundSetupPrompt(needsBgLoc, needsBattery) {
    if (!needsBgLoc && !needsBattery) return;
    try {
      if (sessionStorage.getItem(PERM_PROMPT_DISMISSED_KEY) === '1') return;
    } catch (e) {}

    var existing = document.getElementById('mrantasiBgPermBanner');
    if (existing) existing.remove();
    if (!document.body) return;

    var bg = getBgPlugin();
    var box = document.createElement('div');
    box.id = 'mrantasiBgPermBanner';
    box.style.cssText = 'position:fixed;left:12px;right:12px;bottom:84px;z-index:99995;background:#0f172a;color:#f8fafc;border:1.5px solid #f97316;border-radius:14px;padding:12px 14px;box-shadow:0 14px 32px rgba(0,0,0,0.45);font-family:Inter,sans-serif;font-size:12.5px;line-height:1.45;';

    var items = [];
    if (needsBgLoc) items.push('Pilih <strong>Izin → Lokasi → Izinkan sepanjang waktu</strong>');
    if (needsBattery) items.push('Matikan <strong>Pembatasan Baterai</strong> agar GPS &amp; notifikasi tidak berhenti saat layar dikunci');

    box.innerHTML =
      '<div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;">' +
        '<div><div style="font-weight:800;color:#fdba74;margin-bottom:3px;">📡 Agar GPS &amp; Notifikasi Tetap Aktif Saat Layar Mati</div>' +
        '<div style="color:#e2e8f0;font-size:12px;">' + items.join(' • ') + '</div></div>' +
        '<button type="button" id="mrBgPermClose" style="background:transparent;border:none;color:#94a3b8;font-size:18px;line-height:1;cursor:pointer;padding:2px 4px;">✕</button>' +
      '</div>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;">' +
        (needsBgLoc ? '<button type="button" id="mrBgPermLocBtn" style="flex:1;min-width:130px;padding:8px 10px;border:none;border-radius:9px;background:#f97316;color:#fff;font-weight:700;font-size:12px;cursor:pointer;">Atur Lokasi Sepanjang Waktu</button>' : '') +
        (needsBattery ? '<button type="button" id="mrBgPermBatBtn" style="flex:1;min-width:130px;padding:8px 10px;border:1px solid #38bdf8;border-radius:9px;background:#0284c7;color:#fff;font-weight:700;font-size:12px;cursor:pointer;">Bebaskan Hemat Baterai</button>' : '') +
      '</div>';

    document.body.appendChild(box);

    var closeBtn = document.getElementById('mrBgPermClose');
    if (closeBtn) {
      closeBtn.onclick = function() {
        try { sessionStorage.setItem(PERM_PROMPT_DISMISSED_KEY, '1'); } catch (e) {}
        box.remove();
      };
    }
    var locBtn = document.getElementById('mrBgPermLocBtn');
    if (locBtn && bg) locBtn.onclick = function() { bg.openAppLocationSettings().catch(function() {}); };
    var batBtn = document.getElementById('mrBgPermBatBtn');
    if (batBtn && bg) batBtn.onclick = function() { bg.requestIgnoreBatteryOptimization().catch(function() {}); };
  }

  function startNativeBgTracking(tipe, promptUserIfNeeded) {
    if (!isNativeAndroid()) return;
    var bg = getBgPlugin();
    if (!bg) return;

    var payload = buildBgTrackingPayload(tipe);
    if (!payload) return;

    bg.startTracking(payload)
      .then(function(res) {
        if (promptUserIfNeeded && res) {
          showBackgroundSetupPrompt(!res.hasBackgroundLocation, !res.ignoringBatteryOptimizations);
        }
      })
      .catch(function(err) {
        console.warn('[MRANTASI BG GPS]', err);
      });
  }

  function stopNativeBgTracking() {
    if (!isNativeAndroid()) return;
    var bg = getBgPlugin();
    if (!bg) return;
    var banner = document.getElementById('mrantasiBgPermBanner');
    if (banner) banner.remove();
    bg.stopTracking().catch(function() {});
  }

  // ============================================
  // 2. FCM PUSH NOTIFICATIONS (LOCKSCREEN + GETAR)
  // ============================================
  function syncFcmTokenToServer(forceToken) {
    var fcmToken = String(forceToken || localStorage.getItem(FCM_TOKEN_KEY) || '').trim();
    var sessionToken = localStorage.getItem('session_token') || '';
    if (!fcmToken || !sessionToken || !global.MrantasiAPI) return;

    var sig = sessionToken.substring(0, 12) + ':' + fcmToken.substring(0, 24);
    try {
      if (sessionStorage.getItem(FCM_SYNCED_SIG_KEY) === sig) return;
    } catch (e) {}

    global.MrantasiAPI.call('registerDevicePushToken', sessionToken, fcmToken, 'android')
      .then(function(res) {
        if (res && res.success) {
          try { sessionStorage.setItem(FCM_SYNCED_SIG_KEY, sig); } catch (e) {}
        }
      })
      .catch(function() {});
  }

  function vibrateStrongAlert() {
    try {
      if (navigator && typeof navigator.vibrate === 'function') {
        navigator.vibrate([0, 600, 250, 600, 250, 800]);
      }
    } catch (e) {}
  }

  function routeFromPushData(data) {
    var d = data || {};
    var targetTab = String(d.target_tab || '').trim();
    if (targetTab) {
      try { sessionStorage.setItem(PENDING_TAB_KEY, targetTab); } catch (e) {}
    }

    var role = String(localStorage.getItem('user_role') || '').toLowerCase();
    if (!role || !global.MrantasiAPI) return;

    var homePage = global.MrantasiAPI.getRoleHomePage(role);
    var curFile = (window.location.pathname || '').split('/').pop() || 'index.html';
    var pageFiles = {
      'admin': 'admin.html',
      'dashboard': 'dashboard.html',
      'anggota-dashboard': 'anggota-dashboard.html',
      'pimpinan': 'pimpinan.html'
    };
    var targetFile = pageFiles[homePage];
    if (targetFile && curFile !== targetFile) {
      global.MrantasiAPI.smoothNavigate(homePage);
    } else if (targetTab) {
      applyPendingPushTab();
    }
  }

  function applyPendingPushTab() {
    var tab = '';
    try {
      tab = sessionStorage.getItem(PENDING_TAB_KEY) || '';
      if (tab) sessionStorage.removeItem(PENDING_TAB_KEY);
    } catch (e) {}
    if (!tab) return;

    setTimeout(function() {
      if (typeof global.switchTab === 'function') global.switchTab(tab);
      else if (typeof global.switchAngTab === 'function') global.switchAngTab(tab);
    }, 650);
  }

  function initNativePushNotifications() {
    if (!isNativeAndroid() || pushInitialized) return;
    var Push = getPushPlugin();
    if (!Push) return;
    pushInitialized = true;

    Push.addListener('registration', function(tokenObj) {
      var tk = tokenObj && tokenObj.value ? String(tokenObj.value) : '';
      if (tk) {
        try { localStorage.setItem(FCM_TOKEN_KEY, tk); } catch (e) {}
        syncFcmTokenToServer(tk);
      }
    });

    Push.addListener('pushNotificationReceived', function(notif) {
      vibrateStrongAlert();
      var title = (notif && notif.title) || 'Notifikasi Darurat MRANTASI';
      var body = (notif && notif.body) || 'Ada pembaruan kejadian atau penugasan baru.';
      notifyToast(body, 'warning', title);
      if (typeof global.loadMyPenugasan === 'function') global.loadMyPenugasan(true);
      if (typeof global.loadAngTugasLembaga === 'function') global.loadAngTugasLembaga(true);
      if (typeof global.refreshPetaData === 'function') global.refreshPetaData(true);
      if (typeof global.loadPetaDataForAdmin === 'function') global.loadPetaDataForAdmin(false);
    });

    Push.addListener('pushNotificationActionPerformed', function(action) {
      var data = (action && action.notification && action.notification.data) ? action.notification.data : {};
      routeFromPushData(data);
    });

    Push.checkPermissions()
      .then(function(perm) {
        if (perm && perm.receive === 'granted') return Push.register();
        return Push.requestPermissions().then(function(req) {
          if (req && req.receive === 'granted') return Push.register();
        });
      })
      .catch(function() {});
  }

  // ============================================
  // 3. NATIVE BIOMETRIC LOGIN (SIDIK JARI & WAJAH)
  // ============================================
  function performBiometricLogin(btnEl) {
    var bio = getBioPlugin();
    if (!bio || !global.MrantasiAPI) return;

    if (btnEl) {
      btnEl.disabled = true;
      btnEl.dataset.origHtml = btnEl.innerHTML;
      btnEl.innerHTML = '<span class="material-icons" style="font-size:20px;">fingerprint</span><span>Memverifikasi biometrik...</span>';
    }
    var restoreBtn = function() {
      if (btnEl && btnEl.dataset.origHtml) {
        btnEl.disabled = false;
        btnEl.innerHTML = btnEl.dataset.origHtml;
      }
    };

    bio.authenticateAndGetCredentials({
      title: 'Masuk ke MRANTASI',
      subtitle: 'Gunakan sidik jari atau pengenalan wajah Anda'
    })
      .then(function(creds) {
        if (!creds || !creds.email || !creds.password) {
          restoreBtn();
          return;
        }
        if (btnEl) {
          btnEl.innerHTML = '<span class="material-icons" style="font-size:20px;">hourglass_top</span><span>Masuk ke Dashboard...</span>';
        }
        if (typeof global.showLoading === 'function') global.showLoading('Masuk dengan biometrik...');

        return global.MrantasiAPI.call('login', creds.email, creds.password)
          .then(function(res) {
            if (typeof global.hideLoading === 'function') global.hideLoading();
            if (res && res.success && res.data && res.data.token) {
              global.MrantasiAPI.saveSession(res.data, true);
              try { sessionStorage.removeItem(BIO_PENDING_KEY); } catch (e) {}
              syncFcmTokenToServer();
              notifyToast('Login biometrik berhasil!', 'success');
              var target = global.MrantasiAPI.getRoleHomePage(res.data.role);
              setTimeout(function() { global.MrantasiAPI.smoothNavigate(target); }, 180);
            } else {
              restoreBtn();
              notifyToast(
                (res && res.message) || 'Password berubah atau akun tidak aktif. Silakan login manual untuk menautkan ulang.',
                'error',
                'Login Biometrik Gagal'
              );
            }
          });
      })
      .catch(function(err) {
        if (typeof global.hideLoading === 'function') global.hideLoading();
        restoreBtn();
        var msg = (err && err.message) ? String(err.message) : '';
        if (msg && !/batal|cancel|password/i.test(msg)) {
          notifyToast(msg, 'warning');
        }
      });
  }

  function setupBiometricOnLoginPage() {
    if (!isNativeAndroid()) return;
    var bio = getBioPlugin();
    var loginForm = document.getElementById('loginForm');
    var loginBtn = document.getElementById('loginButton');
    if (!bio || !loginForm || !loginBtn) return;

    bio.checkAvailability().then(function(info) {
      if (!info || !info.available || !info.hasCredentials) return;
      if (document.getElementById('mrBioLoginWrap')) return;

      var wrap = document.createElement('div');
      wrap.id = 'mrBioLoginWrap';
      wrap.style.cssText = 'margin-top:10px;display:flex;flex-direction:column;gap:6px;';

      var savedEmail = info.savedEmail || '';
      var bioBtn = document.createElement('button');
      bioBtn.type = 'button';
      bioBtn.id = 'mrBioLoginBtn';
      bioBtn.style.cssText = 'width:100%;display:inline-flex;align-items:center;justify-content:center;gap:8px;padding:0.75rem 1rem;border-radius:12px;border:1.5px solid #0ea5e9;background:linear-gradient(135deg,#0f172a,#1e3a5f);color:#ffffff;font-family:inherit;font-size:0.86rem;font-weight:700;cursor:pointer;box-shadow:0 6px 16px rgba(15,23,42,0.22);';
      bioBtn.innerHTML =
        '<span class="material-icons" style="font-size:21px;color:#38bdf8;">fingerprint</span>' +
        '<span>Masuk dengan Sidik Jari / Wajah</span>';
      bioBtn.addEventListener('click', function() { performBiometricLogin(bioBtn); });

      var subRow = document.createElement('div');
      subRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 4px;font-size:0.73rem;color:#64748b;';
      subRow.innerHTML =
        '<span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">Tersimpan: <strong style="color:#0f172a;">' + escHtml(savedEmail) + '</strong></span>' +
        '<button type="button" id="mrBioForgetBtn" style="background:none;border:none;color:#dc2626;font-family:inherit;font-size:0.73rem;font-weight:700;cursor:pointer;padding:2px 4px;flex-shrink:0;">Hapus</button>';

      wrap.appendChild(bioBtn);
