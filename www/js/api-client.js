/**
 * MRANTASI Client Engine v3.0
 * - Cloudflare Worker API Proxy (api.mrantasi.my.id)
 * - Firebase Real-Time Stream (EventSource / SSE < 2 detik, ratusan petugas mulus)
 * - Fast GPS Streamer (kirim tiap pindah >= 5m / 1.5 dtk saat status SIAGA)
 * - Zero-PII Firebase (tanpa nomor HP/WA di Firebase; kontak dipadankan lokal dari sesi login)
 * - Offline Cache & Auto-Sync Queue + Android Back Button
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
    LIVE_TTL_MS: 12 * 60 * 60 * 1000,
    GPS_MIN_INTERVAL_MS: 1500,
    GPS_MIN_MOVE_METERS: 5,
    GPS_HEARTBEAT_MS: 15000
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

  // State Real-Time Stream (SSE), Direktori Kontak Terotentikasi, & Fast GPS
  var liveState = {
    es: null,
    scopedPath: '',
    connected: false,
    ready: false,
    store: {},
    reconnectTimer: null,
    notifyTimer: null,
    listeners: [],
    legacyCallbacks: []
  };

  var contactDir = { byAnggotaId: {}, byLembagaId: {} };

  var gpsStreamer = {
    watchId: null,
    tipe: '',
    lastSentTs: 0,
    lastLat: 0,
    lastLng: 0
  };

  function hasFirebase() {
    return !!(
      CONFIG.FIREBASE_DB_URL &&
      CONFIG.FIREBASE_DB_URL.indexOf('GANTI-DENGAN-') === -1 &&
      CONFIG.FIREBASE_DB_URL.indexOf('https://') === 0
    );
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

  function calcMeters(lat1, lng1, lat2, lng2) {
    if (!lat1 || !lng1 || !lat2 || !lng2) return 999999;
    var R = 6371000;
    var dLat = (lat2 - lat1) * Math.PI / 180;
    var dLng = (lng2 - lng1) * Math.PI / 180;
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
            Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function fbUrl(subPath) {
    var base = CONFIG.FIREBASE_DB_URL + '/' + CONFIG.FIREBASE_LIVE_NODE;
    if (!subPath) return base + '.json';
    var clean = String(subPath).replace(/^\/+/, '');
    return base + '/' + clean + '.json';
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

  // ============================================
  // DIREKTORI KONTAK LOKAL (HANYA DARI RESPONS TEROTENTIKASI)
  // Nomor HP tidak pernah ditulis ke Firebase, tetap tersedia di UI untuk sesi sah
  // ============================================
  function indexContactsFromAuthResponse(action, res) {
    if (!res || !res.success || !res.data) return;
    var d = res.data;

    if (Array.isArray(d.lembaga)) {
      d.lembaga.forEach(function(l) {
        if (l && l.id && l.kontak) contactDir.byLembagaId[String(l.id)] = String(l.kontak);
      });
    }
    if (Array.isArray(d.anggotaSiaga)) {
      d.anggotaSiaga.forEach(function(a) {
        if (a && a.id && (a.no_hp || a.kontak)) contactDir.byAnggotaId[String(a.id)] = String(a.no_hp || a.kontak);
      });
    }
    if (Array.isArray(d.personelSiagaLive)) {
      d.personelSiagaLive.forEach(function(a) {
        if (a && a.id && (a.no_hp || a.kontak)) contactDir.byAnggotaId[String(a.id)] = String(a.no_hp || a.kontak);
      });
    }
    if (action === 'getAnggotaLembaga' && Array.isArray(d)) {
      d.forEach(function(a) {
        if (a && a.id && a.no_hp) contactDir.byAnggotaId[String(a.id)] = String(a.no_hp);
      });
    }
    if ((action === 'getLembagaWithStats' || action === 'getLembagaList') && Array.isArray(d)) {
      d.forEach(function(l) {
        if (l && l.id && l.kontak) contactDir.byLembagaId[String(l.id)] = String(l.kontak);
      });
    }
  }

  function resolveLocalContact(item) {
    if (!item) return '';
    if (item.tipe === 'koordinator') {
      return contactDir.byLembagaId[String(item.lembaga_id || '')] || '';
    }
    return contactDir.byAnggotaId[String(item.id || '')] ||
           contactDir.byLembagaId[String(item.lembaga_id || '')] || '';
  }

  function sniffProfileFromResponse(action, res) {
    if (!res || !res.success || !res.data) return;
    indexContactsFromAuthResponse(action, res);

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
        foto_url: safeHttpUrl(a.foto_url || ''),
        catatan: String(kp.siaga_catatan || a.siaga_catatan || '')
      });
      if (kp.is_siaga) startFastGpsStreamer('anggota');
      else stopFastGpsStreamer();
    } else if (action === 'getCurrentUserInfo' && res.data.lembaga) {
      var lmb = res.data.lembaga;
      mergeLiveProfile({
        lembaga_id: String(lmb.id || res.data.lembagaId || ''),
        lembaga_nama: String(lmb.nama || ''),
        kategori_lembaga: String(lmb.kategori_lembaga || 'Komrel-PB'),
        logo_url: safeHttpUrl(lmb.logo_url || '')
      });
    } else if (action === 'getStatusKesiapan' && res.data) {
      mergeLiveProfile({
        est_personel_siaga: parseInt(res.data.estPersonelSiaga, 10) || 0,
        total_anggota_siaga: parseInt(res.data.totalAnggotaSiaga, 10) || 0,
        siaga_catatan: String(res.data.siagaCatatan || '')
      });
      if (res.data.isSiaga) startFastGpsStreamer('koordinator');
      else stopFastGpsStreamer();
    }
  }

  // ============================================
  // PENGIRIM GPS CEPAT (HP PETUGAS -> FIREBASE < 2 DETIK, 0% NO HP)
  // ============================================
  function handleFirebaseWriteLocation(tipe, lat, lng, accuracy) {
    var numLat = parseFloat(lat), numLng = parseFloat(lng);
    var numAcc = Math.max(0, Math.min(5000, Math.round(parseFloat(accuracy) || 0)));
    if (isNaN(numLat) || isNaN(numLng) || numLat < -9 || numLat > -6 || numLng < 109 || numLng > 112) {
      return Promise.resolve({ success: false, message: 'Koordinat GPS berada di luar cakupan wilayah DIY/sekitar.' });
    }

    var prof = getLiveProfile();
    var boot = readJsonLS('mrantasi_user_bootstrap', {}) || {};
    var lidRaw = String(prof.lembaga_id || boot.lembagaId || 'UMUM');
    var lid = safeFbKey(lidRaw);
    var nowIso = new Date().toISOString();
    var nowTs = Date.now();

    var record, pid;
    if (tipe === 'koordinator') {
      pid = safeFbKey('KOORD-' + lid);
      record = {
        id: pid,
        tipe: 'koordinator',
        lembaga_id: clampStr(lidRaw, 64),
        nama: clampStr('Koordinator ' + (prof.lembaga_nama || boot.displayName || 'Lembaga'), 100),
        jabatan: 'Koordinator Lembaga',
        lembaga_nama: clampStr(prof.lembaga_nama || boot.displayName || '', 120),
        kategori_lembaga: clampStr(prof.kategori_lembaga || 'Komrel-PB', 50),
        foto_url: safeHttpUrl(prof.logo_url || '', 350),
        lat: Number(numLat.toFixed(6)),
        lng: Number(numLng.toFixed(6)),
        accuracy: numAcc,
        loc_updated_at: nowIso,
        updated_ts: nowTs,
        catatan: clampStr(prof.siaga_catatan || '', 140),
        est_personel_siaga: Math.max(0, Math.min(999, parseInt(prof.est_personel_siaga, 10) || 0)),
        total_anggota_siaga: Math.max(0, Math.min(999, parseInt(prof.total_anggota_siaga, 10) || 0))
      };
    } else {
      pid = safeFbKey(prof.anggota_id || boot.anggotaId || ('ANG-' + nowTs));
      record = {
        id: pid,
        tipe: 'anggota',
        lembaga_id: clampStr(lidRaw, 64),
        nama: clampStr(prof.nama || boot.displayName || 'Anggota Relawan', 100),
        jabatan: clampStr(prof.jabatan || 'Anggota Relawan', 80),
        lembaga_nama: clampStr(prof.lembaga_nama || '', 120),
        kategori_lembaga: clampStr(prof.kategori_lembaga || 'Komrel-PB', 50),
        foto_url: safeHttpUrl(prof.foto_url || '', 350),
        lat: Number(numLat.toFixed(6)),
        lng: Number(numLng.toFixed(6)),
        accuracy: numAcc,
        loc_updated_at: nowIso,
        updated_ts: nowTs,
        catatan: clampStr(prof.catatan || '', 140)
      };
    }

    gpsStreamer.lastSentTs = nowTs;
    gpsStreamer.lastLat = record.lat;
    gpsStreamer.lastLng = record.lng;

    return fbPut(lid + '/' + pid, record).then(function() {
      return {
        success: true,
        via: 'firebase-rt',
        data: { lat: record.lat, lng: record.lng, accuracy: numAcc, updated_at: nowIso }
      };
    });
  }

  function startFastGpsStreamer(tipe) {
    if (!hasFirebase() || !navigator.geolocation) return;
    if (gpsStreamer.watchId !== null && gpsStreamer.tipe === tipe) return;
    stopFastGpsStreamer();

    gpsStreamer.tipe = tipe;
    gpsStreamer.watchId = navigator.geolocation.watchPosition(
      function(pos) {
        if (!pos || !pos.coords) return;
        var lat = pos.coords.latitude;
        var lng = pos.coords.longitude;
        var acc = pos.coords.accuracy || 0;
        var now = Date.now();
        var elapsed = now - gpsStreamer.lastSentTs;
        var movedM = calcMeters(gpsStreamer.lastLat, gpsStreamer.lastLng, lat, lng);

        // Abaikan lompatan akurasi buruk (>150m) jika baru saja mengirim posisi akurat
        if (acc > 150 && gpsStreamer.lastSentTs > 0 && elapsed < CONFIG.GPS_HEARTBEAT_MS) return;

        var shouldPush =
          gpsStreamer.lastSentTs === 0 ||
          (movedM >= CONFIG.GPS_MIN_MOVE_METERS && elapsed >= CONFIG.GPS_MIN_INTERVAL_MS) ||
          elapsed >= CONFIG.GPS_HEARTBEAT_MS;

        if (shouldPush) {
          handleFirebaseWriteLocation(tipe, lat, lng, acc).catch(function() {});
        }
      },
      function() {},
      { enableHighAccuracy: true, maximumAge: 1500, timeout: 12000 }
    );
  }

  function stopFastGpsStreamer() {
    if (gpsStreamer.watchId !== null && navigator.geolocation) {
      try { navigator.geolocation.clearWatch(gpsStreamer.watchId); } catch (e) {}
    }
    gpsStreamer.watchId = null;
    gpsStreamer.tipe = '';
    gpsStreamer.lastSentTs = 0;
  }

  // ============================================
  // PENERIMA REAL-TIME STREAM (FIREBASE SSE -> PETA < 2 DETIK)
  // ============================================
  function getViewerScopePath() {
    var role = String(localStorage.getItem('user_role') || '').toLowerCase();
    if (role === 'relawan') {
      var prof = getLiveProfile();
      var boot = readJsonLS('mrantasi_user_bootstrap', {}) || {};
      var myLid = safeFbKey(prof.lembaga_id || boot.lembagaId || '');
      if (myLid) return myLid;
    }
    return '';
  }

  function applyFirebaseEventToStore(pathStr, val, isPatch) {
    var cleanPath = String(pathStr || '/').replace(/^\/+|\/+$/g, '');
    if (!cleanPath) {
      if (isPatch && val && typeof val === 'object') {
        Object.keys(val).forEach(function(k) {
          if (val[k] === null) delete liveState.store[k];
          else liveState.store[k] = val[k];
        });
      } else {
        liveState.store = (val && typeof val === 'object') ? val : {};
      }
      return;
    }

    var parts = cleanPath.split('/');
    var cur = liveState.store;
    for (var i = 0; i < parts.length - 1; i++) {
      var seg = parts[i];
      if (!cur[seg] || typeof cur[seg] !== 'object') {
        if (val === null) return;
        cur[seg] = {};
      }
      cur = cur[seg];
    }

    var last = parts[parts.length - 1];
    if (val === null) {
      delete cur[last];
    } else if (isPatch && typeof val === 'object') {
      if (!cur[last] || typeof cur[last] !== 'object') cur[last] = {};
      Object.keys(val).forEach(function(k) {
        if (val[k] === null) delete cur[last][k];
        else cur[last][k] = val[k];
      });
    } else {
      cur[last] = val;
    }
  }

  function buildPositionsResponseFromRaw(raw, isOrgScoped) {
    var koordinator = [], anggota = [];
    var nowTs = Date.now();

    var collectOrg = function(orgObj) {
      if (!orgObj || typeof orgObj !== 'object') return;
      Object.keys(orgObj).forEach(function(k) {
        var item = orgObj[k];
        if (!item || typeof item !== 'object' || !item.lat || !item.lng) return;
        if (item.updated_ts && (nowTs - item.updated_ts) > CONFIG.LIVE_TTL_MS) return;

        var enriched = Object.assign({}, item, {
          kontak: resolveLocalContact(item)
        });
        if (enriched.tipe === 'koordinator') koordinator.push(enriched);
        else anggota.push(enriched);
      });
    };

    if (isOrgScoped) {
      collectOrg(raw);
    } else if (raw && typeof raw === 'object') {
      Object.keys(raw).forEach(function(orgKey) { collectOrg(raw[orgKey]); });
    }

    return {
      success: true,
      via: liveState.connected ? 'firebase-sse' : 'firebase-rest',
      data: {
        koordinator: koordinator,
        anggota: anggota,
        anggotaNoGps: [],
        serverTime: new Date().toISOString()
      }
    };
  }

  function notifyLiveSubscribersDebounced() {
    if (liveState.notifyTimer) clearTimeout(liveState.notifyTimer);
    liveState.notifyTimer = setTimeout(function() {
      var resp = buildPositionsResponseFromRaw(liveState.store, !!liveState.scopedPath);

      // 1. Panggil listener resmi MrantasiAPI.subscribeLivePositions(fn)
      liveState.listeners.forEach(function(fn) {
        try { fn(resp.data, resp); } catch (e) {}
      });

      // 2. Panggil ulang handler google.script.run yang pernah meminta getRealtimeSiagaPositions
      liveState.legacyCallbacks.forEach(function(cb) {
        try { cb.fn(resp, cb.userObj); } catch (e) {}
      });

      // 3. Event DOM global untuk integrasi kustom
      try {
        global.dispatchEvent(new CustomEvent('mrantasi:live-positions', { detail: resp.data }));
      } catch (e) {}

      // 4. Auto-trigger fungsi refresh peta global bila ada (0 network wait karena dibaca dari liveState.store)
      var autoHooks = [
        'renderRealtimeSiagaPositions',
        'updateRealtimeSiagaMarkers',
        'loadRealtimeSiagaPositions',
        'fetchRealtimeSiagaPositions',
        'refreshRealtimeSiagaPositions',
        'pollRealtimeSiagaPositions'
      ];
      for (var i = 0; i < autoHooks.length; i++) {
        var fnName = autoHooks[i];
        if (typeof global[fnName] === 'function') {
          try {
            if (fnName.indexOf('render') === 0 || fnName.indexOf('update') === 0) global[fnName](resp.data);
            else global[fnName](true);
          } catch (e) {}
          break;
        }
      }
    }, 220);
  }

  function startRealtimeStream() {
    if (!hasFirebase() || typeof global.EventSource !== 'function') return false;
    var role = String(localStorage.getItem('user_role') || '').toLowerCase();
    if (role !== 'admin' && role !== 'pimpinan' && role !== 'relawan') return false;

    var scope = getViewerScopePath();
    if (liveState.es && liveState.scopedPath === scope) return true;
    stopRealtimeStream();

    liveState.scopedPath = scope;
    try {
      var es = new EventSource(fbUrl(scope));
      liveState.es = es;

      es.addEventListener('open', function() {
        liveState.connected = true;
      });

      es.addEventListener('put', function(ev) {
        try {
          var payload = JSON.parse(ev.data || '{}');
          applyFirebaseEventToStore(payload.path, payload.data, false);
          liveState.connected = true;
          liveState.ready = true;
          notifyLiveSubscribersDebounced();
        } catch (e) {}
      });

      es.addEventListener('patch', function(ev) {
        try {
          var payload = JSON.parse(ev.data || '{}');
          applyFirebaseEventToStore(payload.path, payload.data, true);
          liveState.connected = true;
          liveState.ready = true;
          notifyLiveSubscribersDebounced();
        } catch (e) {}
      });

      es.addEventListener('error', function() {
        liveState.connected = false;
        if (es.readyState === EventSource.CLOSED) {
          stopRealtimeStream();
          liveState.reconnectTimer = setTimeout(startRealtimeStream, 3000);
        }
      });
      return true;
    } catch (e) {
      return false;
    }
  }

  function stopRealtimeStream() {
    if (liveState.reconnectTimer) { clearTimeout(liveState.reconnectTimer); liveState.reconnectTimer = null; }
    if (liveState.notifyTimer) { clearTimeout(liveState.notifyTimer); liveState.notifyTimer = null; }
    if (liveState.es) {
      try { liveState.es.close(); } catch (e) {}
      liveState.es = null;
    }
    liveState.connected = false;
  }

  function subscribeLivePositions(fn) {
    if (typeof fn !== 'function') return function() {};
    liveState.listeners.push(fn);
    startRealtimeStream();
    if (liveState.ready) {
      var snap = buildPositionsResponseFromRaw(liveState.store, !!liveState.scopedPath);
      try { fn(snap.data, snap); } catch (e) {}
    }
    return function unsubscribe() {
      liveState.listeners = liveState.listeners.filter(function(x) { return x !== fn; });
    };
  }

  function handleFirebaseReadPositions() {
    var scope = getViewerScopePath();
    startRealtimeStream();

    // Jika stream SSE sudah tersinkron, kembalikan seketika (< 1 ms, 0 request jaringan!)
    if (liveState.ready && liveState.scopedPath === scope) {
      return Promise.resolve(buildPositionsResponseFromRaw(liveState.store, !!scope));
    }

    // Fallback cepat saat panggilan pertama sebelum paket SSE perdana tiba
    return fbGet(scope).then(function(raw) {
      liveState.store = (raw && typeof raw === 'object') ? raw : {};
      liveState.scopedPath = scope;
      liveState.ready = true;
      return buildPositionsResponseFromRaw(liveState.store, !!scope);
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

    var remaining = [], sentCount = 0;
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

    // 1. Jalur Real-Time Firebase untuk Live Tracking (0 beban Sheets & 0% No HP)
    if (hasFirebase()) {
      if (act === 'updateMyAnggotaLocation') {
        startFastGpsStreamer('anggota');
        return handleFirebaseWriteLocation('anggota', args[1], args[2], args[3])
          .catch(function() { return rawRestPost(act, args); });
      }
      if (act === 'updateKoordinatorLiveLocation') {
        startFastGpsStreamer('koordinator');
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
        if (stA === 'siaga') {
          startFastGpsStreamer('anggota');
        } else {
          stopFastGpsStreamer();
          var pA = getLiveProfile(), bA = readJsonLS('mrantasi_user_bootstrap', {}) || {};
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
        var pK = getLiveProfile(), bK = readJsonLS('mrantasi_user_bootstrap', {}) || {};
        var lidK = safeFbKey(pK.lembaga_id || bK.lembagaId || '');
        if (stK === 'siaga') {
          startFastGpsStreamer('koordinator');
          if (optK.lat && optK.lng) handleFirebaseWriteLocation('koordinator', optK.lat, optK.lng, optK.accuracy || 0).catch(function() {});
        } else {
          stopFastGpsStreamer();
          if (lidK) fbDelete(lidK + '/' + safeFbKey('KOORD-' + lidK));
        }
      }
    }

    // 2. Jalur REST Proxy Cloudflare -> GAS (Cache + Antrean Offline)
    var offlineCacheKey = 'mr_oc_' + act;
    return rawRestPost(act, args)
      .then(function(res) {
        showOfflineBanner(false);
        sniffProfileFromResponse(act, res);

        if (act === 'getPimpinanDashboardData' && hasFirebase() && res && res.success && res.data) {
          return handleFirebaseReadPositions().then(function(fbRes) {
            if (fbRes && fbRes.success && fbRes.data && Array.isArray(fbRes.data.anggota) && fbRes.data.anggota.length > 0) {
              res.data.personelSiagaLive = fbRes.data.anggota.map(function(a) {
                return {
                  id: a.id, nama: a.nama, jabatan: a.jabatan, lembaga_id: a.lembaga_id,
                  lembaga_nama: a.lembaga_nama, no_hp: a.kontak || '', foto_url: a.foto_url,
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
        if (READ_CACHE_ACTIONS[act]) {
          var cached = readJsonLS(offlineCacheKey, null);
          if (cached && cached.res) {
            showOfflineBanner(true, 'Mode Offline — Menampilkan data tersimpan terakhir');
            return Object.assign({}, cached.res, { _fromOfflineCache: true });
          }
        }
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
      var bootObj = {
        displayName: data.displayName || data.email || '',
        role: data.role || '',
        lembagaId: data.lembagaId || null,
        anggotaId: data.anggotaId || null
      };
      writeJsonLS('mrantasi_user_bootstrap', bootObj);
      sessionStorage.setItem('mrantasi_user_bootstrap', JSON.stringify(bootObj));
    } catch (e) {}
  }

  function clearSession() {
    stopFastGpsStreamer();
    stopRealtimeStream();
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
    stopRealtimeStream();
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
    stopFastGpsStreamer();
    stopRealtimeStream();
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
    subscribeLivePositions: subscribeLivePositions,
    getLiveStreamStatus: function() {
      return { enabled: hasFirebase(), connected: liveState.connected, ready: liveState.ready, gpsActive: gpsStreamer.watchId !== null };
    },
    getMasterCache: function() { return getCachedData(localStorage, CONFIG.MASTER_CACHE_KEY, CONFIG.MASTER_CACHE_TTL_MS); },
    setMasterCache: function(data) { setCachedData(localStorage, CONFIG.MASTER_CACHE_KEY, data); },
    getMapCache: function() { return getCachedData(sessionStorage, CONFIG.MAP_CACHE_KEY, CONFIG.MAP_CACHE_TTL_MS); },
    setMapCache: function(data) { setCachedData(sessionStorage, CONFIG.MAP_CACHE_KEY, data); },
    clearAllClientCaches: clearAllClientCaches,
    smoothNavigate: smoothNavigate,
    fastLogout: fastLogout
  };

  // Polyfill otomatis google.script.run + tangkap callback getRealtimeSiagaPositions untuk push SSE instan
  function createRunner(onSuccess, onFailure, userObj) {
    return new Proxy({}, {
      get: function(_target, prop) {
        if (prop === 'withSuccessHandler') return function(fn) { return createRunner(fn, onFailure, userObj); };
        if (prop === 'withFailureHandler') return function(fn) { return createRunner(onSuccess, fn, userObj); };
        if (prop === 'withUserObject') return function(obj) { return createRunner(onSuccess, onFailure, obj); };
        return function() {
          var propName = String(prop);
          var args = Array.prototype.slice.call(arguments);
          if (propName === 'getRealtimeSiagaPositions' && typeof onSuccess === 'function') {
            var exists = liveState.legacyCallbacks.some(function(c) { return c.fn === onSuccess; });
            if (!exists) liveState.legacyCallbacks.push({ fn: onSuccess, userObj: userObj });
          }
          call.apply(null, [propName].concat(args))
            .then(function(res) { if (typeof onSuccess === 'function') onSuccess(res, userObj); })
            .catch(function(err) {
              if (typeof onFailure === 'function') onFailure(err, userObj);
              else console.error('[MRANTASI API Error]', propName, err);
            });
        };
      }
    });
  }
  if (typeof global.google === 'undefined') global.google = {};
  if (!global.google.script) global.google.script = {};
  if (!global.google.script.run) global.google.script.run = createRunner(null, null, null);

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

  window.addEventListener('online', function() {
    showOfflineBanner(false);
    flushOfflineQueue();
    startRealtimeStream();
  });
  window.addEventListener('offline', function() {
    showOfflineBanner(true, 'Anda sedang Offline — Fitur baca & antrean kirim tetap aktif');
    stopRealtimeStream();
  });
  window.addEventListener('beforeunload', function() {
    stopRealtimeStream();
  });

  document.addEventListener('DOMContentLoaded', function() {
    if (navigator.onLine === false) showOfflineBanner(true);
    else {
      setTimeout(flushOfflineQueue, 1500);
      setTimeout(startRealtimeStream, 800);
    }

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
