/**
 * MRANTASI Android Native Bridge v1.1
 * - Android Foreground Location Service (MrantasiBg) untuk live GPS saat lockscreen & aplikasi ditutup
 * - Firebase Cloud Messaging (Push Notification + Getar Lockscreen)
 * - Login Biometrik Sidik Jari & Pengenalan Wajah (MrantasiBio + AES-256 AndroidKeyStore)
 */
(function(global) {
  var FCM_TOKEN_KEY = 'mrantasi_fcm_token_v1';
  var FCM_SYNCED_SIG_KEY = 'mrantasi_fcm_synced_sig_v1';
  var PENDING_TAB_KEY = 'mrantasi_pending_tab_v1';
  var PERM_PROMPT_DISMISSED_KEY = 'mrantasi_bg_perm_dismissed_v1';
  var pushInitialized = false;
  var bioState = {
    available: false,
    enrolled: false,
    savedEmail: '',
    isBioLoginInProgress: false
  };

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

  function escHtml(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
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
      .catch(function(err) { console.warn('[MRANTASI BG GPS]', err); });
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
  // 2. BIOMETRIC LOGIN (SIDIK JARI & WAJAH — OTOMATIS DI LOGIN.HTML)
  // ============================================
  function renderBiometricLoginUI() {
    var loginForm = document.getElementById('loginForm');
    var loginBtn = document.getElementById('loginButton');
    if (!loginForm || !loginBtn || !bioState.available) return;

    var oldOpt = document.getElementById('mrBioOptInWrap');
    if (oldOpt) oldOpt.remove();
    var oldBtnWrap = document.getElementById('mrBioActionWrap');
    if (oldBtnWrap) oldBtnWrap.remove();

    // 1. Checkbox simpan biometrik (tampil tepat di atas tombol Masuk)
    var optWrap = document.createElement('label');
    optWrap.id = 'mrBioOptInWrap';
    optWrap.style.cssText = 'display:flex;align-items:center;gap:8px;margin:0 0 12px 0;padding:8px 10px;border-radius:10px;background:rgba(249,115,22,0.08);border:1px solid rgba(249,115,22,0.28);font-size:12.5px;font-weight:600;color:#cbd5e1;cursor:pointer;user-select:none;';
    optWrap.innerHTML =
      '<input type="checkbox" id="mrBioOptIn" checked style="width:17px;height:17px;accent-color:#f97316;flex-shrink:0;" />' +
      '<span class="material-icons" style="font-size:18px;color:#fb923c;flex-shrink:0;">fingerprint</span>' +
      '<span style="line-height:1.3;">Aktifkan login <strong>Sidik Jari / Wajah</strong> di HP ini</span>';
    loginBtn.parentNode.insertBefore(optWrap, loginBtn);

    // 2. Jika sudah ada akun biometrik tersimpan -> tampilkan tombol cepat tepat di bawah tombol Masuk
    if (bioState.enrolled) {
      var wrap = document.createElement('div');
      wrap.id = 'mrBioActionWrap';
      wrap.style.cssText = 'margin-top:10px;display:flex;flex-direction:column;gap:6px;';

      var btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'mrBioLoginBtn';
      btn.style.cssText = 'width:100%;display:flex;align-items:center;justify-content:center;gap:8px;padding:12px 14px;border-radius:12px;border:1.5px solid rgba(251,146,60,0.65);background:linear-gradient(135deg,rgba(15,23,42,0.95),rgba(30,58,95,0.95));color:#ffffff;font-family:inherit;font-size:13.5px;font-weight:700;cursor:pointer;box-shadow:0 6px 16px rgba(15,23,42,0.28);';
      btn.innerHTML =
        '<span class="material-icons" style="font-size:21px;color:#fb923c;">fingerprint</span>' +
        '<span>Masuk dengan Sidik Jari / Wajah</span>';
      btn.addEventListener('click', triggerBiometricLogin);

      var sub = document.createElement('div');
      sub.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 2px;font-size:11.5px;color:#94a3b8;';
      sub.innerHTML =
        '<span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">Akun tersimpan: <strong style="color:#e2e8f0;">' + escHtml(bioState.savedEmail || '-') + '</strong></span>' +
        '<button type="button" id="mrBioClearBtn" style="background:none;border:none;color:#fca5a5;font-size:11.5px;font-weight:700;cursor:pointer;padding:2px 0;white-space:nowrap;text-decoration:underline;">Hapus</button>';

      wrap.appendChild(btn);
      wrap.appendChild(sub);
      loginBtn.insertAdjacentElement('afterend', wrap);

      var clearBtn = document.getElementById('mrBioClearBtn');
      if (clearBtn) {
        clearBtn.addEventListener('click', function() {
          if (!confirm('Nonaktifkan & hapus login Sidik Jari / Wajah di HP ini?')) return;
          var bio = getBioPlugin();
          if (bio) {
            bio.clearCredentials().then(function() {
              bioState.enrolled = false;
              bioState.savedEmail = '';
              renderBiometricLoginUI();
              if (typeof global.showToast === 'function') {
                global.showToast('Login biometrik dinonaktifkan pada perangkat ini.', 'info');
              }
            }).catch(function() {});
          }
        });
      }
    }
  }

  function triggerBiometricLogin() {
    var bio = getBioPlugin();
    if (!bio || bioState.isBioLoginInProgress) return;
    bioState.isBioLoginInProgress = true;

    bio.authenticateAndGetCredentials({
      title: 'Masuk ke MRANTASI',
      subtitle: bioState.savedEmail ? ('Akun: ' + bioState.savedEmail) : 'Verifikasi sidik jari atau wajah Anda'
    })
      .then(function(cred) {
        if (!cred || !cred.email || !cred.password) {
          bioState.isBioLoginInProgress = false;
          return;
        }
        var emailEl = document.getElementById('email');
        var passEl = document.getElementById('password');
        if (emailEl && passEl) {
          passEl.type = 'password';
          emailEl.value = cred.email;
          passEl.value = cred.password;
          if (typeof global.handleLogin === 'function') {
            global.handleLogin();
          } else {
            var form = document.getElementById('loginForm');
            if (form) form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
          }
        } else {
          bioState.isBioLoginInProgress = false;
        }
      })
      .catch(function(err) {
        bioState.isBioLoginInProgress = false;
        var msg = String((err && err.message) || err || '');
        if (msg && msg !== 'CANCELLED') {
          if (typeof global.showToast === 'function') {
            global.showToast(msg, 'warning', 'Verifikasi Biometrik');
          }
          initBiometricSupport();
        }
      });
  }

  function initBiometricSupport() {
    if (!isNativeAndroid()) return;
    var bio = getBioPlugin();
    if (!bio || typeof bio.getStatus !== 'function') return;

    bio.getStatus()
      .then(function(st) {
        bioState.available = !!(st && st.available);
        bioState.enrolled = !!(st && st.enrolled);
        bioState.savedEmail = (st && st.savedEmail) ? String(st.savedEmail) : '';
        renderBiometricLoginUI();
      })
      .catch(function() {});
  }

  // ============================================
  // 3. FCM PUSH NOTIFICATIONS (LOCKSCREEN + GETAR)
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

    Push.addListener('registrationError', function(err) {
      console.warn('[MRANTASI FCM Register Error]', err);
    });

    Push.addListener('pushNotificationReceived', function(notif) {
      var bg = getBgPlugin();
      if (bg && typeof bg.triggerAlertFeedback === 'function') {
        bg.triggerAlertFeedback({ sound: true }).catch(function() { vibrateStrongAlert(); });
      } else {
        vibrateStrongAlert();
      }
      var d = (notif && notif.data) ? notif.data : {};
      var title = (notif && notif.title) || d.title || 'Notifikasi Darurat MRANTASI';
      var body = (notif && notif.body) || d.body || 'Ada pembaruan kejadian atau penugasan baru.';
      if (typeof global.showToast === 'function') global.showToast(body, 'warning', title);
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
      .catch(function(err) { console.warn('[MRANTASI FCM Permission]', err); });
  }

  // ============================================
  // 4. HOOK OTOMATIS KE MrantasiAPI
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
        } else if (act === 'updateStatusPenugasan') {
          var stTgs = String(args[2] || '').toLowerCase();
          if (stTgs === 'diterima' || stTgs === 'otw') {
            setTimeout(function() { startNativeBgTracking('koordinator', true); }, 250);
          }
        }
      }

      return origCall.apply(this, arguments).then(function(res) {
        if (!isNativeAndroid()) return res;

        // Penanganan Biometrik saat Login & Ganti Password
        if (act === 'login') {
          var loginEmail = String(args[0] || '').trim().toLowerCase();
          var loginPass = String(args[1] || '');
          var wasBio = bioState.isBioLoginInProgress;
          bioState.isBioLoginInProgress = false;

          if (res && res.success) {
            var bio = getBioPlugin();
            var optChk = document.getElementById('mrBioOptIn');
            var shouldSaveBio = bio && bioState.available && loginEmail && loginPass && (
              (optChk && optChk.checked) ||
              (bioState.enrolled && bioState.savedEmail.toLowerCase() === loginEmail)
            );
            if (shouldSaveBio) {
              bio.saveCredentials({ email: loginEmail, password: loginPass }).catch(function() {});
            }
            setTimeout(function() {
              initNativePushNotifications();
              syncFcmTokenToServer();
            }, 400);
          } else if (wasBio) {
            var passEl = document.getElementById('password');
            if (passEl) passEl.value = '';
            var msgLow = String((res && res.message) || '').toLowerCase();
            if (msgLow.indexOf('salah') > -1) {
              var bioClr = getBioPlugin();
              if (bioClr) {
                bioClr.clearCredentials().then(function() {
                  bioState.enrolled = false;
                  bioState.savedEmail = '';
                  renderBiometricLoginUI();
                }).catch(function() {});
              }
            }
          }
        } else if (act === 'changePassword' && res && res.success) {
          var newPwd = String(args[2] || '');
          var curEmail = String(localStorage.getItem('user_email') || '').trim().toLowerCase();
          var bioUpd = getBioPlugin();
          if (bioUpd && newPwd && curEmail) {
            bioUpd.getStatus().then(function(st) {
              if (st && st.enrolled && String(st.savedEmail || '').toLowerCase() === curEmail) {
                bioUpd.saveCredentials({ email: curEmail, password: newPwd }).catch(function() {});
              }
            }).catch(function() {});
          }
        } else if (res && res.success) {
          if (act === 'getMyAnggotaDashboardData' && res.data) {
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
      loginWithBiometric: triggerBiometricLogin,
      clearBiometric: function() {
        var bio = getBioPlugin();
        if (bio) return bio.clearCredentials();
      },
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
      initBiometricSupport();
      if (localStorage.getItem('session_token')) {
        setTimeout(function() { syncFcmTokenToServer(); }, 1000);
      }
      applyPendingPushTab();
    }
  });
})(window);
