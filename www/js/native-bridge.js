/**
 * MRANTASI Android Native Bridge v1.0
 * - Menghubungkan status SIAGA ke Android Foreground Location Service (MrantasiBg)
 *   agar live GPS tetap jalan saat lockscreen & aplikasi ditutup (0% PII ke Firebase)
 * - Mendaftarkan & menangani Firebase Cloud Messaging (Push Notification + Getar Lockscreen)
 */
(function(global) {
  var FCM_TOKEN_KEY = 'mrantasi_fcm_token_v1';
  var FCM_SYNCED_SIG_KEY = 'mrantasi_fcm_synced_sig_v1';
  var PENDING_TAB_KEY = 'mrantasi_pending_tab_v1';
  var PERM_PROMPT_DISMISSED_KEY = 'mrantasi_bg_perm_dismissed_v1';
  var pushInitialized = false;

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

  // ============================================
  // 1. FOREGROUND GPS SERVICE (LOCKSCREEN & APP CLOSED)
  // ============================================
  function buildBgTrackingPayload(tipe) {
    var fbBase = getFirebaseBaseUrl();
    if (!fbBase) return null;

    var prof = readJsonLS('mrantasi_live_profile_v1', {});
    var boot = readJsonLS('mrantasi_user_bootstrap', {});
    var lidRaw = String(prof.lembaga_id || boot.lembagaId || 'UMUM');
    var lid = safeFbKey(lidRaw);
    if (!lid) return null;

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
      var aidRaw = String(prof.anggota_id || boot.anggotaId || '');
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
    box.style.cssText = 'position:fixed;left:12px;right:12px;bottom:14px;z-index:99995;background:#0f172a;color:#f8fafc;border:1.5px solid #f97316;border-radius:14px;padding:12px 14px;box-shadow:0 14px 32px rgba(0,0,0,0.45);font-family:Inter,sans-serif;font-size:12.5px;line-height:1.45;';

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
    if (locBtn && bg) {
      locBtn.onclick = function() {
        bg.openAppLocationSettings().catch(function() {});
      };
    }
    var batBtn = document.getElementById('mrBgPermBatBtn');
    if (batBtn && bg) {
      batBtn.onclick = function() {
        bg.requestIgnoreBatteryOptimization().catch(function() {});
      };
    }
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
      if (typeof global.switchTab === 'function') {
        global.switchTab(tab);
      } else if (typeof global.switchAngTab === 'function') {
        global.switchAngTab(tab);
      }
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

    Push.addListener('registrationError', function(err) {
      console.warn('[MRANTASI FCM Register Error]', err);
    });

    // Saat aplikasi sedang terbuka (foreground): getar kuat + toast + segarkan tugas/peta
    Push.addListener('pushNotificationReceived', function(notif) {
      vibrateStrongAlert();
      var title = (notif && notif.title) || 'Notifikasi Darurat MRANTASI';
      var body = (notif && notif.body) || 'Ada pembaruan kejadian atau penugasan baru.';
      if (typeof global.showToast === 'function') {
        global.showToast(body, 'warning', title);
      }
      if (typeof global.loadMyPenugasan === 'function') global.loadMyPenugasan(true);
      if (typeof global.loadAngTugasLembaga === 'function') global.loadAngTugasLembaga(true);
      if (typeof global.refreshPetaData === 'function') global.refreshPetaData(true);
      if (typeof global.loadPetaDataForAdmin === 'function') global.loadPetaDataForAdmin(false);
    });

    // Saat notifikasi diketuk dari lockscreen / saat aplikasi tertutup
    Push.addListener('pushNotificationActionPerformed', function(action) {
      var data = (action && action.notification && action.notification.data) ? action.notification.data : {};
      routeFromPushData(data);
    });

    Push.checkPermissions()
      .then(function(perm) {
        if (perm && perm.receive === 'granted') {
          return Push.register();
        }
        return Push.requestPermissions().then(function(req) {
          if (req && req.receive === 'granted') return Push.register();
        });
      })
      .catch(function(err) {
        console.warn('[MRANTASI FCM Permission]', err);
      });
  }

  // ============================================
  // 3. HOOK OTOMATIS KE MrantasiAPI (0 REWRITE HALAMAN)
  // ============================================
  function attachApiHooks() {
    if (!global.MrantasiAPI || global.MrantasiAPI._nativeBridgeAttached) return;
    global.MrantasiAPI._nativeBridgeAttached = true;

    var origCall = global.MrantasiAPI.call;
    global.MrantasiAPI.call = function(action) {
      var act = String(action || '').trim();
      var args = Array.prototype.slice.call(arguments, 1);

      if (isNativeAndroid()) {
        if (act === 'updateMyAnggotaKesiapan') {
          var stA = String(args[1] || '').toLowerCase();
          if (stA === 'siaga') setTimeout(function() { startNativeBgTracking('anggota', true); }, 200);
          else stopNativeBgTracking();
        } else if (act === 'updateStatusKesiapan') {
          var stK = String(args[1] || '').toLowerCase();
          if (stK === 'siaga') setTimeout(function() { startNativeBgTracking('koordinator', true); }, 200);
          else stopNativeBgTracking();
        }
      }

      return origCall.apply(this, arguments).then(function(res) {
        if (isNativeAndroid() && res && res.success) {
          if (act === 'login') {
            setTimeout(function() {
              initNativePushNotifications();
              syncFcmTokenToServer();
            }, 400);
          } else if (act === 'getMyAnggotaDashboardData' && res.data) {
            syncFcmTokenToServer();
            if (res.data.kesiapanPribadi && res.data.kesiapanPribadi.is_siaga) {
              setTimeout(function() { startNativeBgTracking('anggota', true); }, 300);
            } else {
              stopNativeBgTracking();
            }
          } else if (act === 'getStatusKesiapan' && res.data) {
            syncFcmTokenToServer();
            if (res.data.isSiaga || String(res.data.status || '').toLowerCase() === 'siaga') {
              setTimeout(function() { startNativeBgTracking('koordinator', true); }, 300);
            } else {
              stopNativeBgTracking();
            }
          } else if (act === 'getCurrentUserInfo' || act === 'getPimpinanDashboardData' || act === 'getAdminStatsWithFilters') {
            syncFcmTokenToServer();
          }
        }
        return res;
      });
    };

    var origLogout = global.MrantasiAPI.fastLogout;
    global.MrantasiAPI.fastLogout = function(token, onBeforeRedirect) {
      stopNativeBgTracking();
      var fcmToken = localStorage.getItem(FCM_TOKEN_KEY) || '';
      if (isNativeAndroid() && token && fcmToken) {
        origCall.call(global.MrantasiAPI, 'unregisterDevicePushToken', token, fcmToken).catch(function() {});
      }
      try { sessionStorage.removeItem(FCM_SYNCED_SIG_KEY); } catch (e) {}
      return origLogout.call(this, token, onBeforeRedirect);
    };

    global.MrantasiNative = {
      isNativeAndroid: isNativeAndroid,
      startBgTracking: startNativeBgTracking,
      stopBgTracking: stopNativeBgTracking,
      syncPushToken: syncFcmTokenToServer,
      requestBatteryWhitelist: function() {
        var bg = getBgPlugin();
        if (bg) return bg.requestIgnoreBatteryOptimization();
      },
      openLocationSettings: function() {
        var bg = getBgPlugin();
        if (bg) return bg.openAppLocationSettings();
      }
    };
  }

  attachApiHooks();

  document.addEventListener('DOMContentLoaded', function() {
    attachApiHooks();
    if (isNativeAndroid()) {
      initNativePushNotifications();
      if (localStorage.getItem('session_token')) {
        setTimeout(function() { syncFcmTokenToServer(); }, 1000);
      }
      applyPendingPushTab();
    }
  });
})(window);
