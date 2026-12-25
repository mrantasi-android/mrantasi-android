/**
 * MRANTASI Client Engine v2.0 (Cloudflare API + Firebase Live GPS + Offline Queue + Android Back)
 */
(function(global) {
  var cfgSrc = global.MRANTASI_CONFIG || {};
  var CONFIG = {
    PUBLIC_WEB_URL: String(cfgSrc.PUBLIC_WEB_URL || 'https://mrantasi.my.id').replace(/\/+$/, ''),
    REST_API_URL: String(cfgSrc.REST_API_URL || 'https://api.mrantasi.my.id').replace(/\/+$/, ''),
    FIREBASE_DB_URL: String(cfgSrc.FIREBASE_DB_URL || '').replace(/\/+$/, ''),
    FIREBASE_LIVE_NODE: String(cfgSrc.FIREBASE_LIVE_NODE || 'mrantasi_live_v1'),
    MASTER_CACHE_KEY: 'mrantasi_master_cache_v1',
    MASTER_CACHE_TTL_MS: 6 * 60 * 60 * 1000,
    MAP_CACHE_KEY: 'mrantasi_peta_cache_v1',
    MAP_CACHE_TTL_MS: 15 * 60 * 1000,
    OFFLINE_QUEUE_KEY: 'mrantasi_offline_queue_v1',
    LIVE_PROFILE_KEY: 'mrantasi_live_profile_v1',
    LIVE_TTL_MS: 12 * 60 * 60 * 1000
  };

  var PAGE_FILE_MAP = {
    'login': 'index.html',
    'dashboard': 'dashboard.html',
    'anggota-dashboard': 'anggota-dashboard.html',
    'admin': 'admin.html',
    'pimpinan': 'pimpinan.html',
    'laporan': 'laporan.html',
    'forgot-password': 'forgot-password.html',
    'reset-password': 'reset-password.html',
    'triage': 'triage.html'
  };

  var READ_CACHE_ACTIONS = {
    getPublicPortalInfografis: 1, getMasterData: 1, getApprovedLembagaOptions: 1,
    getAllDataUntukPeta: 1, getMyAnggotaDashboardData: 1, getCurrentUserInfo: 1,
    getPimpinanDashboardData: 1, getAssessmentMeta: 1, getAssessmentList: 1,
    getMyPenugasan: 1, getStatusKesiapan: 1, getAnggotaLembaga: 1,
    getLogistikLembaga: 1, getPeralatanLembaga: 1, getOverviewFilterData: 1,
    getAdminStatsWithFilters: 1, getLembagaWithStats: 1
  };

  var OFFLINE_QUEUE_ACTIONS = {
    submitLaporan: 1, submitLaporanCepat: 1, saveAssessment: 1,
    updateStatusPenugasan: 1, updateMyAnggotaKesiapan: 1, updateStatusKesiapan: 1
  };

  function hasFirebase() {
    return !!(CONFIG.FIREBASE_DB_URL && CONFIG.FIREBASE_DB_URL.indexOf('GANTI-DENGAN-') === -1 && CONFIG.FIREBASE_DB_URL.indexOf('https://') === 0);
  }

  function safeFbKey(str) {
    return String(str || '').trim().replace(/[.#$\[\]\/]/g, '_');
  }

  function readJsonLS(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) { return fallback; }
  }

  function writeJsonLS(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) {}
  }

  function getLiveProfile() {
    return readJsonLS(CONFIG.LIVE_PROFILE_KEY, {});
  }

  function mergeLiveProfile(patch) {
    var cur = getLiveProfile();
    writeJsonLS(CONFIG.LIVE_PROFILE_KEY, Object.assign({}, cur, patch || {}));
  }

  function fbUrl(subPath) {
    var base = CONFIG.FIREBASE_DB_URL + '/' + CONFIG.FIREBASE_LIVE_NODE;
    return subPath ? (base + '/' + subPath + '.json') : (base + '.json');
  }

  function fbPut(subPath, data) {
    return fetch(fbUrl(subPath), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    }).then(function(r) {
      if (!r.ok) throw new Error('Firebase PUT HTTP ' + r.status);
      return r.json();
    });
  }

  function fbDelete(subPath) {
    return fetch(fbUrl(subPath), { method: 'DELETE' }).catch(function() {});
  }

  function fbGet(subPath) {
    return fetch(fbUrl(subPath), { method: 'GET' }).then(function(r) {
      if (!r.ok) throw new Error('Firebase GET HTTP ' + r.status);
      return r.json();
    });
  }

  // Simpan profil petugas otomatis saat dashboard selesai dimuat agar payload GPS Firebase lengkap
  function sniffProfileFromResponse(action, res) {
    if (!res || !res.success || !res.data) return;
    if (action === 'getMyAnggotaDashboardData' && res.data.anggota) {
      var a = res.data.anggota, l = res.data.lembaga || {};
      var kp = res.data.kesiapanPribadi || {};
      mergeLiveProfile({
        anggota_id: String(a.id || ''),
        lembaga_id: String(l.id || a.lembaga_id || ''),
        nama: String(a.nama || 'Relawan'),
        jabatan: String(a.jabatan || 'Anggota Relawan'),
        lembaga_nama: String(l.nama || ''),
        kategori_lembaga: String(l.kategori_lembaga || 'Komrel-PB'),
        kontak: String(a.no_hp || l.kontak || ''),
        foto_url: String(a.foto_url || ''),
        catatan: String(kp.siaga_catatan || a.siaga_catatan || '')
      });
    } else if (action === 'getCurrentUserInfo' && res.data.lembaga) {
      var lmb = res.data.lembaga;
      mergeLiveProfile({
        lembaga_id: String(lmb.id || res.data.lembagaId || ''),
        lembaga_nama: String(lmb.nama || ''),
        kategori_lembaga: String(lmb.kategori_lembaga || 'Komrel-PB'),
        kontak: String(lmb.kontak || ''),
        logo_url: String(lmb.logo_url || '')
      });
    } else if (action === 'getStatusKesiapan' && res.data) {
      mergeLiveProfile({
        est_personel_siaga: parseInt(res.data.estPersonelSiaga, 10) || 0,
        total_anggota_siaga: parseInt(res.data.totalAnggotaSiaga, 10) || 0,
        siaga_catatan: String(res.data.siagaCatatan || '')
      });
    }
  }

  // ============================================
  // FIREBASE LIVE TRACKING HANDLERS (0 BEBAN GOOGLE SHEETS)
  // ============================================
  function handleFirebaseWriteLocation(tipe, lat, lng, accuracy) {
    var numLat = parseFloat(lat), numLng = parseFloat(lng), numAcc = Math.round(parseFloat(accuracy) || 0);
    if (isNaN(numLat) || isNaN(numLng) || !numLat || !numLng) {
      return Promise.resolve({ success: false, message: 'Koordinat GPS tidak valid.' });
    }
    var prof = getLiveProfile();
    var boot = readJsonLS('mrantasi_user_bootstrap', {}) || {};
    var lid = safeFbKey(prof.lembaga_id || boot.lembagaId || 'UMUM');
    var nowIso = new Date().toISOString();
    var nowTs = Date.now();

    var record, pid;
    if (tipe === 'koordinator') {
      pid = safeFbKey('KOORD-' + lid);
      record = {
        id: pid,
        tipe: 'koordinator',
        lembaga_id: String(prof.lembaga_id || boot.lembagaId || ''),
        nama: 'Koordinator ' + (prof.lembaga_nama || boot.displayName || 'Lembaga'),
        jabatan: 'Koordinator Lembaga',
        lembaga_nama: String(prof.lembaga_nama || boot.displayName || ''),
        kategori_lembaga: String(prof.kategori_lembaga || 'Komrel-PB'),
        kontak: String(prof.kontak || ''),
        foto_url: String(prof.logo_url || ''),
        lat: numLat,
        lng: numLng,
        accuracy: numAcc,
        loc_updated_at: nowIso,
        updated_ts: nowTs,
        catatan: String(prof.siaga_catatan || ''),
        est_personel_siaga: parseInt(prof.est_personel_siaga, 10) || 0,
        total_anggota_siaga: parseInt(prof.total_anggota_siaga, 10) || 0
      };
    } else {
      pid = safeFbKey(prof.anggota_id || boot.anggotaId || ('ANG-' + nowTs));
      record = {
        id: pid,
        tipe: 'anggota',
        lembaga_id: String(prof.lembaga_id || boot.lembagaId || ''),
        nama: String(prof.nama || boot.displayName || 'Anggota Relawan'),
        jabatan: String(prof.jabatan || 'Anggota Relawan'),
        lembaga_nama: String(prof.lembaga_nama || ''),
        kategori_lembaga: String(prof.kategori_lembaga || 'Komrel-PB'),
        kontak: String(prof.kontak || ''),
        foto_url: String(prof.foto_url || ''),
        lat: numLat,
        lng: numLng,
        accuracy: numAcc,
        loc_updated_at: nowIso,
        updated_ts: nowTs,
        catatan: String(prof.catatan || '')
      };
    }

    return fbPut(lid + '/' + pid, record).then(function() {
      return {
        success: true,
        via: 'firebase',
        data: { lat: numLat, lng: numLng, accuracy: numAcc, updated_at: nowIso }
      };
    });
  }

  function handleFirebaseReadPositions() {
    var role = String(localStorage.getItem('user_role') || '').toLowerCase();
    var prof = getLiveProfile();
    var boot = readJsonLS('mrantasi_user_bootstrap', {}) || {};
    var myLid = safeFbKey(prof.lembaga_id || boot.lembagaId || '');
    var scopedPath = (role === 'relawan' && myLid) ? myLid : '';

    return fbGet(scopedPath).then(function(raw) {
      var koordinator = [], anggota = [];
      var nowTs = Date.now();
      var processOrgNode = function(orgObj) {
        if (!orgObj || typeof orgObj !== 'object') return;
        Object.keys(orgObj).forEach(function(k) {
          var item = orgObj[k];
          if (!item || typeof item !== 'object' || !item.lat || !item.lng) return;
          if (item.updated_ts && (nowTs - item.updated_ts) > CONFIG.LIVE_TTL_MS) return;
          if (item.tipe === 'koordinator') koordinator.push(item);
          else anggota.push(item);
        });
      };

      if (scopedPath) {
        processOrgNode(raw);
      } else if (raw && typeof raw === 'object') {
        Object.keys(raw).forEach(function(orgKey) { processOrgNode(raw[orgKey]); });
      }

      return {
        success: true,
        via: 'firebase',
        data: {
          koordinator: koordinator,
          anggota: anggota,
          anggotaNoGps: [],
          serverTime: new Date().toISOString()
        }
      };
    });
  }

  // ============================================
  // OFFLINE BANNER & AUTO-SYNC QUEUE
  // ============================================
  function showOfflineBanner(show, customText) {
    try {
      var id = 'mrantasiOfflineBanner';
      var el = document.getElementById(id);
      if (!show) { if (el) el.remove(); return; }
      if (!el && document.body) {
        el = document.createElement('div');
        el.id = id;
        el.style.cssText = 'position:fixed;bottom:10px;left:50%;transform:translateX(-50%);z-index:99998;background:#0f172a;color:#fde68a;border:1px solid #f59e0b;border-radius:999px;padding:6px 14px;font-size:12px;font-weight:700;font-family:Inter,sans-serif;box-shadow:0 8px 20px rgba(0,0,0,0.35);max-width:92vw;text-align:center;';
        document.body.appendChild(el);
      }
      if (el) el.textContent = customText || 'Mode Offline — Menampilkan data tersimpan';
    } catch (e) {}
  }

  function enqueueOfflineCall(action, args) {
    var q = readJsonLS(CONFIG.OFFLINE_QUEUE_KEY, []);
    if (!Array.isArray(q)) q = [];
    q.push({ id: 'Q-' + Date.now(), action: action, args: args, queuedAt: new Date().toISOString() });
    writeJsonLS(CONFIG.OFFLINE_QUEUE_KEY, q.slice(-15));
  }

  function flushOfflineQueue() {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    var q = readJsonLS(CONFIG.OFFLINE_QUEUE_KEY, []);
    if (!Array.isArray(q) || q.length === 0) return;

    var remaining = [];
    var sentCount = 0;
    var next = function(idx) {
      if (idx >= q.length) {
        writeJsonLS(CONFIG.OFFLINE_QUEUE_KEY, remaining);
        if (sentCount > 0 && typeof global.showToast === 'function') {
          global.showToast(sentCount + ' data offline berhasil disinkronkan ke Pusdalops!', 'success');
        }
        return;
      }
      var job = q[idx];
      rawRestPost(job.action, job.args)
        .then(function(res) {
          if (res && res.success) sentCount++;
          else remaining.push(job);
          next(idx + 1);
        })
        .catch(function() {
          remaining.push(job);
          next(idx + 1);
        });
    };
    next(0);
  }

  function rawRestPost(action, args) {
    return fetch(CONFIG.REST_API_URL, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: String(action || ''), args: args || [] })
    }).then(function(resp) {
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      return resp.text().then(function(txt) {
        try { return JSON.parse(txt); }
        catch (e) { throw new Error('Respons server bukan JSON valid.'); }
      });
    });
  }

  // ============================================
  // UNIVERSAL CALL DISPATCHER
  // ============================================
  function call(action) {
    var act = String(action || '').trim();
    var args = Array.prototype.slice.call(arguments, 1);

    // 1. Jalur cepat Firebase Realtime Database untuk Live Tracking (0 beban Sheets)
    if (hasFirebase()) {
      if (act === 'updateMyAnggotaLocation') {
        return handleFirebaseWriteLocation('anggota', args[1], args[2], args[3])
          .catch(function() { return rawRestPost(act, args); });
      }
      if (act === 'updateKoordinatorLiveLocation') {
        return handleFirebaseWriteLocation('koordinator', args[1], args[2], args[3])
          .catch(function() { return rawRestPost(act, args); });
      }
      if (act === 'getRealtimeSiagaPositions') {
        return handleFirebaseReadPositions()
          .catch(function() { return rawRestPost(act, args); });
      }
      if (act === 'updateMyAnggotaKesiapan') {
        var stA = String(args[1] || '').toLowerCase();
        var catA = String(args[2] || '');
        mergeLiveProfile({ catatan: catA });
        if (stA !== 'siaga') {
          var pA = getLiveProfile();
          var bA = readJsonLS('mrantasi_user_bootstrap', {}) || {};
          var lidA = safeFbKey(pA.lembaga_id || bA.lembagaId || '');
          var aidA = safeFbKey(pA.anggota_id || bA.anggotaId || '');
          if (lidA && aidA) fbDelete(lidA + '/' + aidA);
        }
      }
      if (act === 'updateStatusKesiapan') {
        var stK = String(args[1] || '').toLowerCase();
        var optK = (args[2] && typeof args[2] === 'object') ? args[2] : {};
        mergeLiveProfile({
          est_personel_siaga: parseInt(optK.estPersonelSiaga, 10) || 0,
          siaga_catatan: String(optK.catatan || '')
        });
        var pK = getLiveProfile();
        var bK = readJsonLS('mrantasi_user_bootstrap', {}) || {};
        var lidK = safeFbKey(pK.lembaga_id || bK.lembagaId || '');
        if (lidK) {
          if (stK !== 'siaga') fbDelete(lidK + '/' + safeFbKey('KOORD-' + lidK));
          else if (optK.lat && optK.lng) handleFirebaseWriteLocation('koordinator', optK.lat, optK.lng, optK.accuracy || 0).catch(function() {});
        }
      }
    }

    // 2. Jalur REST Proxy Cloudflare -> Google Apps Script (dengan Cache & Offline Queue)
    var offlineCacheKey = 'mr_oc_' + act;
    return rawRestPost(act, args)
      .then(function(res) {
        showOfflineBanner(false);
        sniffProfileFromResponse(act, res);

        // Gabungkan data Anggota Siaga Live dari Firebase ke Dashboard Pimpinan secara otomatis
        if (act === 'getPimpinanDashboardData' && hasFirebase() && res && res.success && res.data) {
          return handleFirebaseReadPositions().then(function(fbRes) {
            if (fbRes && fbRes.success && fbRes.data && Array.isArray(fbRes.data.anggota) && fbRes.data.anggota.length > 0) {
              res.data.personelSiagaLive = fbRes.data.anggota.map(function(a) {
                return {
                  id: a.id, nama: a.nama, jabatan: a.jabatan, lembaga_id: a.lembaga_id,
                  lembaga_nama: a.lembaga_nama, no_hp: a.kontak, foto_url: a.foto_url,
                  lat: a.lat, lng: a.lng, updated_at: a.loc_updated_at
                };
              });
            }
            if (READ_CACHE_ACTIONS[act]) writeJsonLS(offlineCacheKey, { ts: Date.now(), res: res });
            return res;
          }).catch(function() {
            if (READ_CACHE_ACTIONS[act]) writeJsonLS(offlineCacheKey, { ts: Date.now(), res: res });
            return res;
          });
        }

        if (READ_CACHE_ACTIONS[act] && res && res.success) {
          writeJsonLS(offlineCacheKey, { ts: Date.now(), res: res });
        }
        return res;
      })
      .catch(function(err) {
        // Fallback Offline untuk aksi Baca (Read)
        if (READ_CACHE_ACTIONS[act]) {
          var cached = readJsonLS(offlineCacheKey, null);
          if (cached && cached.res) {
            showOfflineBanner(true, 'Mode Offline — Menampilkan data tersimpan terakhir');
            return Object.assign({}, cached.res, { _fromOfflineCache: true });
          }
        }
        // Fallback Antrean Offline untuk aksi Kirim penting
        if (OFFLINE_QUEUE_ACTIONS[act] && (navigator.onLine === false || /failed to fetch|network/i.test(String(err && err.message)))) {
          enqueueOfflineCall(act, args);
          showOfflineBanner(true, 'Offline — Data tersimpan di antrean HP & otomatis dikirim saat online');
          return {
            success: true,
            queuedOffline: true,
            message: 'Sinyal terputus. Data disimpan aman di perangkat dan akan dikirim otomatis saat koneksi kembali.',
            data: { laporanId: 'ANTREAN-OFFLINE', id: 'ANTREAN-OFFLINE' }
          };
        }
        throw err;
      });
  }

  function getCachedData(storage, key, maxAgeMs) {
    try {
      var raw = storage.getItem(key);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !parsed.ts) return null;
      if (maxAgeMs && (Date.now() - parsed.ts) > maxAgeMs) return null;
      return parsed.data;
    } catch (e) { return null; }
  }

  function setCachedData(storage, key, data) {
    try { storage.setItem(key, JSON.stringify({ ts: Date.now(), data: data })); } catch (e) {}
  }

  function clearAllClientCaches() {
    try {
      sessionStorage.removeItem(CONFIG.MAP_CACHE_KEY);
      sessionStorage.removeItem('mrantasi_user_bootstrap');
      sessionStorage.removeItem('mrantasi_pub_infografis_v2');
      sessionStorage.removeItem('mrantasi_pimpinan_cache_v6');
      localStorage.removeItem(CONFIG.LIVE_PROFILE_KEY);
    } catch (e) {}
  }

  function getRoleHomePage(role) {
    var r = String(role || '').toLowerCase();
    if (r === 'admin') return 'admin';
    if (r === 'relawan') return 'dashboard';
    if (r === 'anggota') return 'anggota-dashboard';
    if (r === 'pimpinan') return 'pimpinan';
    return 'login';
  }

  function saveSession(data, rememberMe) {
    if (!data) return;
    try {
      if (data.token) localStorage.setItem('session_token', data.token);
      if (data.role) localStorage.setItem('user_role', data.role);
      if (data.email) localStorage.setItem('user_email', data.email);
      if (rememberMe === true && data.email) localStorage.setItem('remembered_email', data.email);
      else if (rememberMe === false) localStorage.removeItem('remembered_email');
      writeJsonLS('mrantasi_user_bootstrap', {
        displayName: data.displayName || data.email || '',
        role: data.role || '',
        lembagaId: data.lembagaId || null,
        anggotaId: data.anggotaId || null
      });
      sessionStorage.setItem('mrantasi_user_bootstrap', JSON.stringify({
        displayName: data.displayName || data.email || '',
        role: data.role || '',
        lembagaId: data.lembagaId || null,
        anggotaId: data.anggotaId || null
      }));
    } catch (e) {}
  }

  function clearSession() {
    try {
      localStorage.removeItem('session_token');
      localStorage.removeItem('user_role');
      localStorage.removeItem('user_email');
      localStorage.removeItem('mrantasi_user_bootstrap');
      clearAllClientCaches();
    } catch (e) {}
  }

  function isStandaloneApp() {
    try {
      if (global.Capacitor && typeof global.Capacitor.isNativePlatform === 'function' && global.Capacitor.isNativePlatform()) return true;
      if (global.matchMedia && global.matchMedia('(display-mode: standalone)').matches) return true;
    } catch (e) {}
    return false;
  }

  function smoothNavigate(page, params) {
    var url = PAGE_FILE_MAP[String(page || '').toLowerCase()] || 'index.html';
    if (params && typeof params === 'object') {
      var qs = Object.keys(params).map(function(k) {
        return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]);
      }).join('&');
      if (qs) url += '?' + qs;
    }
    try { document.body.classList.add('mrantasi-page-leaving'); } catch (e) {}
    setTimeout(function() { window.location.href = url; }, 80);
  }

  function fastLogout(token, onBeforeRedirect) {
    if (typeof onBeforeRedirect === 'function') {
      try { onBeforeRedirect(); } catch (e) {}
    }
    if (hasFirebase()) {
      var p = getLiveProfile(), b = readJsonLS('mrantasi_user_bootstrap', {}) || {};
      var lid = safeFbKey(p.lembaga_id || b.lembagaId || '');
      var aid = safeFbKey(p.anggota_id || b.anggotaId || '');
      if (lid && aid) fbDelete(lid + '/' + aid);
      if (lid && String(localStorage.getItem('user_role') || '') === 'relawan') fbDelete(lid + '/' + safeFbKey('KOORD-' + lid));
    }
    clearSession();
    if (token) rawRestPost('logout', [token]).catch(function() {});
    smoothNavigate('login', { logged_out: '1' });
  }

  global.MrantasiAPI = {
    CONFIG: CONFIG,
    call: call,
    isGasRuntime: function() { return false; },
    isStandaloneApp: isStandaloneApp,
    getRoleHomePage: getRoleHomePage,
    saveSession: saveSession,
    clearSession: clearSession,
    flushOfflineQueue: flushOfflineQueue,
    getMasterCache: function() { return getCachedData(localStorage, CONFIG.MASTER_CACHE_KEY, CONFIG.MASTER_CACHE_TTL_MS); },
    setMasterCache: function(data) { setCachedData(localStorage, CONFIG.MASTER_CACHE_KEY, data); },
    getMapCache: function() { return getCachedData(sessionStorage, CONFIG.MAP_CACHE_KEY, CONFIG.MAP_CACHE_TTL_MS); },
    setMapCache: function(data) { setCachedData(sessionStorage, CONFIG.MAP_CACHE_KEY, data); },
    clearAllClientCaches: clearAllClientCaches,
    smoothNavigate: smoothNavigate,
    fastLogout: fastLogout
  };

  // Polyfill otomatis google.script.run (0 rewrite untuk halaman lama)
  function createRunner(onSuccess, onFailure, userObj) {
    return new Proxy({}, {
      get: function(_target, prop) {
        if (prop === 'withSuccessHandler') return function(fn) { return createRunner(fn, onFailure, userObj); };
        if (prop === 'withFailureHandler') return function(fn) { return createRunner(onSuccess, fn, userObj); };
        if (prop === 'withUserObject') return function(obj) { return createRunner(onSuccess, onFailure, obj); };
        return function() {
          var args = Array.prototype.slice.call(arguments);
          call.apply(null, [String(prop)].concat(args))
            .then(function(res) { if (typeof onSuccess === 'function') onSuccess(res, userObj); })
            .catch(function(err) {
              if (typeof onFailure === 'function') onFailure(err, userObj);
              else console.error('[MRANTASI API Error]', prop, err);
            });
        };
      }
    });
  }
  if (typeof global.google === 'undefined') global.google = {};
  if (!global.google.script) global.google.script = {};
  if (!global.google.script.run) global.google.script.run = createRunner(null, null, null);

  // Kompatibilitas tautan lama (?page=laporan&tiket=... -> laporan.html?tiket=...)
  (function handleLegacyPageParam() {
    try {
      var sp = new URLSearchParams(window.location.search || '');
      var pg = sp.get('page');
      if (pg && PAGE_FILE_MAP[pg.toLowerCase()]) {
        var targetFile = PAGE_FILE_MAP[pg.toLowerCase()];
        var cur = (window.location.pathname || '').split('/').pop() || 'index.html';
        if (cur !== targetFile) {
          sp.delete('page');
          var rest = sp.toString();
          window.location.replace(targetFile + (rest ? ('?' + rest) : ''));
        }
      }
    } catch (e) {}
  })();

  // Auto-sync antrean offline, Service Worker & Tombol Back Android
  window.addEventListener('online', function() {
    showOfflineBanner(false);
    flushOfflineQueue();
  });
  window.addEventListener('offline', function() {
    showOfflineBanner(true, 'Anda sedang Offline — Fitur baca & antrean kirim tetap aktif');
  });

  document.addEventListener('DOMContentLoaded', function() {
    if (navigator.onLine === false) showOfflineBanner(true);
    else setTimeout(flushOfflineQueue, 1500);

    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
      navigator.serviceWorker.register('sw.js').catch(function() {});
    }

    if (global.Capacitor && global.Capacitor.Plugins && global.Capacitor.Plugins.App) {
      global.Capacitor.Plugins.App.addListener('backButton', function(ev) {
        var path = (window.location.pathname || '').toLowerCase();
        var isHome = path.endsWith('/index.html') || path.endsWith('/login.html') || path === '/';
        if (!isHome && ev.canGoBack) window.history.back();
        else if (!isHome) smoothNavigate('login');
        else global.Capacitor.Plugins.App.exitApp();
      });
    }
  });
})(window);
