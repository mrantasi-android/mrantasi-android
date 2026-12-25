/**
 * MRANTASI Client Engine v3.1
 * - Cloudflare Worker API Proxy (api.mrantasi.my.id)
 * - Firebase Real-Time Stream (EventSource / SSE < 2 detik) tersinkron ke Peta Admin, Lembaga, & Pimpinan
 * - Fast GPS Streamer (kirim tiap pindah >= 5m / 1.5 dtk saat status SIAGA)
 * - Zero-PII Firebase (tanpa nomor HP/WA di Firebase; kontak dipadankan lokal dari sesi login)
 * - Offline Cache & Auto-Sync Queue + Android Back Button
 * - Tactical Map Marker Factory v8.1 (Skala Kompak: Lembaga 20px, Personel 22px, Laporan 21-26px)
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
    baseAnggotaSiaga: [],
    lastMergedSig: '',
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
  // PENGGABUNGAN KOORDINAT LIVE FIREBASE KE ANGGOTA SIAGA (ADMIN, LEMBAGA, PIMPINAN)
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

  function mergeFirebaseIntoAnggotaSiagaList(baseList, fbResp) {
    var byId = {};
    var order = [];

    (Array.isArray(baseList) ? baseList : []).forEach(function(item) {
      if (!item || !item.id) return;
      var k = String(item.id);
      byId[k] = Object.assign({}, item);
      order.push(k);
    });

    var fbAnggota = (fbResp && fbResp.data && Array.isArray(fbResp.data.anggota)) ? fbResp.data.anggota : [];
    fbAnggota.forEach(function(fb) {
      if (!fb || !fb.id) return;
      var lat = parseFloat(fb.lat), lng = parseFloat(fb.lng);
      if (isNaN(lat) || isNaN(lng) || lat === 0 || lng === 0) return;

      var k = String(fb.id);
      var existing = byId[k];
      if (existing) {
        byId[k] = Object.assign({}, existing, {
          lat: lat,
          lng: lng,
          accuracy: parseFloat(fb.accuracy) || existing.accuracy || 0,
          loc_source: 'gps',
          loc_updated_at: fb.loc_updated_at || existing.loc_updated_at || new Date().toISOString(),
          catatan: fb.catatan || existing.catatan || '',
          no_hp: existing.no_hp || resolveLocalContact(fb) || ''
        });
      } else {
        byId[k] = {
          id: k,
          lembaga_id: String(fb.lembaga_id || ''),
          lembaga_nama: fb.lembaga_nama || '-',
          kategori_lembaga: fb.kategori_lembaga || 'Komrel-PB',
          nama: fb.nama || 'Relawan',
          jabatan: fb.jabatan || 'Anggota',
          no_hp: resolveLocalContact(fb) || '',
          foto_url: fb.foto_url || '',
          lat: lat,
          lng: lng,
          accuracy: parseFloat(fb.accuracy) || 0,
          loc_source: 'gps',
          catatan: fb.catatan || '',
          loc_updated_at: fb.loc_updated_at || new Date().toISOString(),
          kompetensi: []
        };
        order.push(k);
      }
    });

    return order.map(function(k) { return byId[k]; });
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

  function pushMergedLiveToActiveMaps(resp) {
    var mergedAnggota = mergeFirebaseIntoAnggotaSiagaList(liveState.baseAnggotaSiaga, resp);
    var sig = mergedAnggota.map(function(a) {
      return a.id + '@' + a.lat + ',' + a.lng + '@' + (a.loc_updated_at || '');
    }).join('|');
    if (sig === liveState.lastMergedSig) return;
    liveState.lastMergedSig = sig;

    // Sinkronkan cache peta lokal agar fungsi render peta selalu baca koordinat terbaru
    var mapCache = getCachedData(sessionStorage, CONFIG.MAP_CACHE_KEY, CONFIG.MAP_CACHE_TTL_MS);
    if (mapCache && typeof mapCache === 'object') {
      mapCache.anggotaSiaga = mergedAnggota;
      setCachedData(sessionStorage, CONFIG.MAP_CACHE_KEY, mapCache);
    }

    // 1. Peta Admin Pusdalops (Admin.html)
    if (typeof global.renderAdminPersonelLiveMarkers === 'function') {
      global.allAnggotaSiagaPeta = mergedAnggota;
      try { global.renderAdminPersonelLiveMarkers(); } catch (e) {}
    }

    // 2. Peta Koordinator Lembaga (Dashboard.html)
    if (typeof global.renderDashPersonelLiveMarkers === 'function') {
      global.allDashAnggotaSiaga = mergedAnggota;
      try { global.renderDashPersonelLiveMarkers(); } catch (e) {}
    }

    // 3. Peta Pimpinan (Pimpinan.html)
    if (global.pimpinanData && typeof global.pimpinanData === 'object' && resp && resp.data && Array.isArray(resp.data.anggota)) {
      global.pimpinanData.personelSiagaLive = resp.data.anggota.map(function(a) {
        return {
          id: a.id, nama: a.nama, jabatan: a.jabatan, lembaga_id: a.lembaga_id,
          lembaga_nama: a.lembaga_nama, no_hp: a.kontak || resolveLocalContact(a) || '',
          foto_url: a.foto_url, lat: a.lat, lng: a.lng, updated_at: a.loc_updated_at
        };
      });
      if (typeof global.renderPimpinanPersonelLiveMarkers === 'function') {
        try { global.renderPimpinanPersonelLiveMarkers(); } catch (e) {}
      }
    }
  }

  function notifyLiveSubscribersDebounced() {
    if (liveState.notifyTimer) clearTimeout(liveState.notifyTimer);
    liveState.notifyTimer = setTimeout(function() {
      var resp = buildPositionsResponseFromRaw(liveState.store, !!liveState.scopedPath);

      // Dorong langsung ke Peta Admin, Dashboard Lembaga, & Pimpinan (< 2 detik)
      pushMergedLiveToActiveMaps(resp);

      liveState.listeners.forEach(function(fn) {
        try { fn(resp.data, resp); } catch (e) {}
      });

      liveState.legacyCallbacks.forEach(function(cb) {
        try { cb.fn(resp, cb.userObj); } catch (e) {}
      });

      try {
        global.dispatchEvent(new CustomEvent('mrantasi:live-positions', { detail: resp.data }));
      } catch (e) {}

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

    if (liveState.ready && liveState.scopedPath === scope) {
      return Promise.resolve(buildPositionsResponseFromRaw(liveState.store, !!scope));
    }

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

    // 2. Jalur REST Proxy Cloudflare -> GAS (Cache + Antrean Offline + Merge Firebase)
    var offlineCacheKey = 'mr_oc_' + act;
    return rawRestPost(act, args)
      .then(function(res) {
        showOfflineBanner(false);
        sniffProfileFromResponse(act, res);

        // Gabungkan koordinat GPS live dari Firebase ke getAllDataUntukPeta (Admin & Dashboard Lembaga)
        if (act === 'getAllDataUntukPeta' && hasFirebase() && res && res.success && res.data) {
          var sheetAnggota = Array.isArray(res.data.anggotaSiaga) ? res.data.anggotaSiaga.slice() : [];
          liveState.baseAnggotaSiaga = sheetAnggota;
          return handleFirebaseReadPositions().then(function(fbRes) {
            res.data.anggotaSiaga = mergeFirebaseIntoAnggotaSiagaList(sheetAnggota, fbRes);
            liveState.lastMergedSig = res.data.anggotaSiaga.map(function(a) {
              return a.id + '@' + a.lat + ',' + a.lng + '@' + (a.loc_updated_at || '');
            }).join('|');
            if (READ_CACHE_ACTIONS[act]) writeJsonLS(offlineCacheKey, { ts: Date.now(), res: res });
            return res;
          }).catch(function() {
            if (READ_CACHE_ACTIONS[act]) writeJsonLS(offlineCacheKey, { ts: Date.now(), res: res });
            return res;
          });
        }

        // Gabungkan koordinat GPS live dari Firebase ke getPimpinanDashboardData (Pimpinan)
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

// ============================================
// TACTICAL MAP MARKER FACTORY v8.1 (SKALA KOMPAK — SERAGAM 4 PERAN)
// ============================================
window.MrantasiMarkers = (function() {
  var CAT_MAP = {
    'Damkarmat':      { bgClass: 'cat-bg-damkarmat', icon: 'local_fire_department' },
    'TRC BPBD':       { bgClass: 'cat-bg-trc',       icon: 'flash_on' },
    'Mitra BPBD':     { bgClass: 'cat-bg-mitra',     icon: 'handshake' },
    'FPRB Kalurahan': { bgClass: 'cat-bg-fprb',      icon: 'account_balance' },
    'Komrel-PB':      { bgClass: 'cat-bg-komrel',    icon: 'volunteer_activism' }
  };

  function escAttr(str) {
    return String(str === null || str === undefined ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
  }

  function toDriveThumb(url) {
    if (!url || typeof url !== 'string') return '';
    url = url.trim();
    if (url.indexOf('thumbnail?id=') > -1 || url.indexOf('lh3.googleusercontent.com') > -1) return url;
    var m = url.match(/\/file\/d\/([^\/\?]+)/) || url.match(/[?&]id=([^&]+)/);
    return (m && m[1]) ? ('https://drive.google.com/thumbnail?id=' + m[1] + '&sz=w200') : url;
  }

  function getBencanaIconName(jenis, rumpunOpt) {
    var j = String(jenis || '').toLowerCase();
    var r = String(rumpunOpt || '').toLowerCase();
    if (j.indexOf('kebakaran') > -1 || r === 'kebakaran') return 'local_fire_department';
    if (j.indexOf('tawon') > -1) return 'pest_control';
    if (j.indexOf('ular') > -1 || j.indexOf('biawak') > -1 || j.indexOf('kucing') > -1 || j.indexOf('hewan') > -1 || r === 'animal_rescue') return 'pets';
    if (j.indexOf('cincin') > -1 || j.indexOf('terjebak') > -1 || j.indexOf('terkunci') > -1 || j.indexOf('kecelakaan') > -1 || j.indexOf('pencarian') > -1 || j.indexOf('penyelamatan') > -1 || r === 'human_rescue') return 'health_and_safety';
    if (j.indexOf('banjir') > -1) return 'water_damage';
    if (j.indexOf('longsor') > -1) return 'landscape';
    if (j.indexOf('gempa') > -1) return 'public';
    if (j.indexOf('angin') > -1 || j.indexOf('puting') > -1) return 'air';
    if (j.indexOf('pohon') > -1) return 'park';
    if (j.indexOf('kekeringan') > -1) return 'wb_sunny';
    if (j.indexOf('tsunami') > -1) return 'waves';
    if (r === 'lain_lain') return 'support_agent';
    return 'warning';
  }

  function hasEscalation(l) {
    if (!l || !Array.isArray(l.penugasan)) return false;
    var st = String(l.status || '').toLowerCase();
    if (st === 'selesai' || st === 'ditolak') return false;
    return l.penugasan.some(function(t) {
      return String(t.status_tugas || '').toLowerCase() === 'tidak_dapat_merespons';
    });
  }

  function getReportSpec(l) {
    var item = l || {};
    var status = String(item.status || 'menunggu_verifikasi').trim().toLowerCase();
    var rumpun = String(item.rumpun_layanan || '').trim().toLowerCase();
    var prioritas = String(item.prioritas || '').trim().toLowerCase();
    var isQuickFire = (item.tipe_laporan === 'cepat_kebakaran');
    var isDarurat = isQuickFire || prioritas === 'darurat';
    var esk = hasEscalation(item);
    var jenis = item.sub_jenis || item.jenisBencana || item.jenis_bencana_nama || 'Kejadian';
    var iconName = getBencanaIconName(jenis, rumpun);

    var color = '#64748b';
    var severity = 0;
    var zIndexOffset = 150;

    if (isDarurat && (status === 'menunggu_verifikasi' || status === 'terverifikasi')) {
      color = '#dc2626'; severity = 3; zIndexOffset = 820;
    } else if (status === 'menunggu_verifikasi') {
      color = (rumpun === 'animal_rescue') ? '#0d9488' : (rumpun === 'human_rescue' ? '#7c3aed' : '#ef4444');
      severity = (prioritas === 'normal' || prioritas === 'terjadwal') ? 2 : 3;
      zIndexOffset = 580;
    } else if (status === 'terverifikasi') {
      color = '#2563eb'; severity = 3; zIndexOffset = 540;
    } else if (status === 'terjadwal') {
      color = '#9333ea'; severity = 2; zIndexOffset = 460;
    } else if (status === 'ditindaklanjuti') {
      color = '#f59e0b'; severity = 2; zIndexOffset = esk ? 620 : 400;
    } else if (status === 'selesai') {
      color = '#10b981'; severity = 1; zIndexOffset = 150;
    } else if (status === 'ditolak') {
      color = '#64748b'; severity = 0; zIndexOffset = 120;
    }

    return {
      status: status,
      rumpun: rumpun || 'bencana',
      prioritas: prioritas || 'normal',
      isQuickFire: isQuickFire,
      isFireActive: isDarurat && (status === 'menunggu_verifikasi' || status === 'terverifikasi'),
      isDarurat: isDarurat,
      hasEscalation: esk,
      jenis: jenis,
      iconName: iconName,
      color: color,
      severity: severity,
      zIndexOffset: zIndexOffset,
      isPriorityLayer: isDarurat && (status === 'menunggu_verifikasi' || status === 'terverifikasi')
    };
  }

  function resolveStatus(color, statusOrBool) {
    if (typeof statusOrBool === 'string' && statusOrBool.trim() !== '') {
      return statusOrBool.trim().toLowerCase();
    }
    var c = String(color || '').toLowerCase();
    if (c === '#10b981' || c === '#059669') return 'selesai';
    if (c === '#f59e0b' || c === '#d97706') return 'ditindaklanjuti';
    if (c === '#9333ea' || c === '#7c3aed') return 'terjadwal';
    if (c === '#2563eb' || c === '#3b82f6') return 'terverifikasi';
    if (c === '#64748b' || c === '#475569') return 'ditolak';
    return 'menunggu_verifikasi';
  }

  function onLogoErr(imgEl, bgClass, iconName) {
    if (!imgEl || !imgEl.parentElement) return;
    var span = document.createElement('span');
    span.className = 'mpin-org-fallback ' + (bgClass || 'cat-bg-komrel');
    span.innerHTML = '<span class="material-icons">' + escAttr(iconName || 'volunteer_activism') + '</span>';
    imgEl.parentElement.replaceChild(span, imgEl);
  }

  function onPersonelPhotoErr(imgEl, initialChar) {
    if (!imgEl || !imgEl.parentElement) return;
    imgEl.parentElement.textContent = initialChar || 'R';
  }

  function createReportPin(color, iconName, statusOrBool, isQuickFire, opts) {
    if (typeof L === 'undefined') return null;
    var options = opts || {};
    var st = resolveStatus(color, statusOrBool);
    var safeIcon = escAttr(iconName || 'warning');
    var esk = !!options.hasEscalation;
    var isDarurat = !!isQuickFire || !!options.isDarurat;

    // 1. Selesai / Ditolak -> Pin bulat mini (14px / 12px)
    if (st === 'selesai' || st === 'ditolak') {
      var sz = st === 'ditolak' ? 12 : 14;
      var fill = st === 'ditolak' ? '#64748b' : (color || '#10b981');
      var doneIcon = st === 'ditolak' ? 'close' : safeIcon;
      return L.divIcon({
        className: 'mrantasi-div-icon',
        html: '<div class="mpin-done st-' + escAttr(st) + '" style="--pin-color:' + escAttr(fill) + ';width:' + sz + 'px;height:' + sz + 'px;"><span class="material-icons">' + doneIcon + '</span></div>',
        iconSize: [sz, sz],
        iconAnchor: [sz / 2, sz / 2],
        popupAnchor: [0, -(sz / 2 + 4)]
      });
    }

    // 2. Laporan Aktif -> Ukuran kompak presisi (21–26px)
    var isFireActive = isDarurat && (st === 'menunggu_verifikasi' || st === 'terverifikasi');
    var isHandling = (st === 'ditindaklanjuti');
    var isScheduled = (st === 'terjadwal');
    var w = isFireActive ? 26 : (isHandling || isScheduled ? 21 : (st === 'terverifikasi' ? 22 : 23));
    var h = isFireActive ? 32 : (isHandling || isScheduled ? 26 : (st === 'terverifikasi' ? 27 : 29));
    var pinColor = color || (isFireActive ? '#dc2626' : (st === 'terverifikasi' ? '#2563eb' : (isScheduled ? '#9333ea' : (isHandling ? '#f59e0b' : '#ef4444'))));
    var radarColor = esk ? '#dc2626' : pinColor;

    var radarHtml = '';
    if (isFireActive || esk) {
      radarHtml = '<span class="mpin-radar"></span><span class="mpin-radar r2"></span>';
    } else if (st === 'menunggu_verifikasi' || st === 'terverifikasi') {
      radarHtml = '<span class="mpin-radar"></span>';
    }

    var badgeHtml = '';
    if (esk) {
      badgeHtml = '<span class="mpin-badge badge-esk" title="Kendala / Eskalasi"><span class="material-icons">priority_high</span></span>';
    } else if (isFireActive) {
      badgeHtml = '<span class="mpin-badge badge-fire" title="Prioritas Darurat"><span class="material-icons">bolt</span></span>';
    } else if (isScheduled) {
      badgeHtml = '<span class="mpin-badge badge-sched" title="Terjadwal"><span class="material-icons">schedule</span></span>';
    } else if (st === 'terverifikasi') {
      badgeHtml = '<span class="mpin-badge badge-verif" title="Terverifikasi"><span class="material-icons">check</span></span>';
    }

    var svg =
      '<svg class="mpin-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 48" width="' + w + '" height="' + h + '">' +
        '<path d="M20 2C10.06 2 2 10.06 2 20c0 12.1 15.8 24.3 17.3 25.45a1.15 1.15 0 0 0 1.4 0C22.2 44.3 38 32.1 38 20 38 10.06 29.94 2 20 2z" fill="' + escAttr(pinColor) + '" stroke="#ffffff" stroke-width="2.8"/>' +
        '<ellipse cx="20" cy="11.5" rx="10" ry="5.2" fill="rgba(255,255,255,0.2)"/>' +
        '<circle cx="20" cy="19.2" r="11.2" fill="rgba(15,23,42,0.16)" stroke="rgba(255,255,255,0.5)" stroke-width="1.3"/>' +
      '</svg>';

    var cls = 'mpin-report st-' + escAttr(st) + (isFireActive ? ' is-quick-fire' : '') + (esk ? ' is-escalated' : '');
    return L.divIcon({
      className: 'mrantasi-div-icon',
      html:
        '<div class="' + cls + '" style="--pin-color:' + escAttr(radarColor) + ';width:' + w + 'px;height:' + h + 'px;">' +
          radarHtml + svg +
          '<span class="material-icons mpin-icon">' + safeIcon + '</span>' +
          badgeHtml +
          '<span class="mpin-anchor-dot"></span>' +
        '</div>',
      iconSize: [w, h],
      iconAnchor: [Math.round(w / 2), h],
      popupAnchor: [0, -(h - 2)]
    });
  }

  function createReportPinFromLaporan(l) {
    var spec = getReportSpec(l);
    return createReportPin(spec.color, spec.iconName, spec.status, spec.isQuickFire, {
      hasEscalation: spec.hasEscalation,
      isDarurat: spec.isDarurat
    });
  }

  function createOrgPin(lembaga, opts) {
    if (typeof L === 'undefined') return null;
    var options = opts || {};
    var l = lembaga || {};
    var isMyHq = !!options.isMyHq;
    var isSiaga = (l.is_siaga === true || String(l.is_siaga).toLowerCase() === 'true');
    // Ukuran kompak 20px (23px untuk Markas Anda)
    var size = isMyHq ? 23 : 20;
    var cat = CAT_MAP[l.kategori_lembaga] || CAT_MAP['Komrel-PB'];
    var logoUrl = toDriveThumb(l.logo_url || '');

    var inner = logoUrl
      ? '<img src="' + escAttr(logoUrl) + '" class="mpin-org-img" alt="Logo" onerror="MrantasiMarkers.onLogoErr(this,\'' + cat.bgClass + '\',\'' + cat.icon + '\')" />'
      : '<span class="mpin-org-fallback ' + cat.bgClass + '"><span class="material-icons">' + cat.icon + '</span></span>';

    var siagaHalo = isSiaga ? '<span class="mpin-org-siaga-halo"></span>' : '';
    var hqBadge = isMyHq
      ? '<span class="mpin-org-hq-badge" title="Markas Anda"><span class="material-icons">home</span></span>'
      : '';
    var cls = 'mpin-org' + (isSiaga ? ' is-siaga' : '') + (isMyHq ? ' is-my-hq' : '');

    return L.divIcon({
      className: 'mrantasi-div-icon',
      html:
        '<div class="' + cls + '" style="width:' + size + 'px;height:' + size + 'px;">' +
          siagaHalo +
          '<div class="mpin-org-inner">' + inner + '</div>' +
          '<span class="mpin-org-dot"></span>' +
          hqBadge +
        '</div>',
      iconSize: [size, size],
      iconAnchor: [Math.round(size / 2), Math.round(size / 2)],
      popupAnchor: [0, -(Math.round(size / 2) + 4)]
    });
  }

  function createSelfLivePin(anggota) {
    if (typeof L === 'undefined') return null;
    var a = anggota || {};
    var initial = escAttr((a.nama || 'S').charAt(0).toUpperCase());
    var foto = toDriveThumb(a.foto_url || '');
    var coreInner = foto
      ? '<img src="' + escAttr(foto) + '" alt="Saya" onerror="MrantasiMarkers.onPersonelPhotoErr(this,\'' + initial + '\')" />'
      : initial;

    return L.divIcon({
      className: 'mrantasi-div-icon',
      html:
        '<div class="mpin-self-live" style="width:28px;height:28px;">' +
          '<span class="mpin-self-pulse"></span>' +
          '<span class="mpin-self-pulse p2"></span>' +
          '<div class="mpin-self-core" style="width:24px;height:24px;">' + coreInner + '</div>' +
          '<span class="mpin-self-tag">Posisi Saya</span>' +
        '</div>',
      iconSize: [28, 28],
      iconAnchor: [14, 14],
      popupAnchor: [0, -17]
    });
  }

  function createPersonelLivePin(personel) {
    if (typeof L === 'undefined') return null;
    var p = personel || {};
    var isKoord = String(p.tipe || '').toLowerCase() === 'koordinator';
    var initial = escAttr((p.nama || (isKoord ? 'K' : 'R')).charAt(0).toUpperCase());
    var foto = toDriveThumb(p.foto_url || '');
    var inner = foto
      ? '<img src="' + escAttr(foto) + '" alt="Relawan" onerror="MrantasiMarkers.onPersonelPhotoErr(this,\'' + initial + '\')" />'
      : initial;
    var isGps = (p.loc_source !== 'markas');
    var badgeIcon = isKoord ? 'star' : (isGps ? 'my_location' : 'person');

    return L.divIcon({
      className: 'mrantasi-div-icon',
      html:
        '<div class="mpin-personel-live' + (isGps ? ' is-gps' : ' is-markas') + '" style="width:22px;height:22px;">' +
          '<span class="mpin-personel-pulse"></span>' +
          '<div class="mpin-personel-core" style="width:20px;height:20px;">' + inner + '</div>' +
          '<span class="mpin-personel-badge"><span class="material-icons">' + badgeIcon + '</span></span>' +
        '</div>',
      iconSize: [22, 22],
      iconAnchor: [11, 11],
      popupAnchor: [0, -13]
    });
  }

  return {
    getBencanaIconName: getBencanaIconName,
    getReportSpec: getReportSpec,
    getReportStyle: getReportSpec,
    createReportPin: createReportPin,
    createReportPinFromLaporan: createReportPinFromLaporan,
    createOrgPin: createOrgPin,
    createSelfLivePin: createSelfLivePin,
    createMyPositionPin: createSelfLivePin,
    createPersonelLivePin: createPersonelLivePin,
    createKoordinatorLivePin: createPersonelLivePin,
    onLogoErr: onLogoErr,
    onPersonelPhotoErr: onPersonelPhotoErr
  };
})();
