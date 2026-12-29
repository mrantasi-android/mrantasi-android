/**
 * MRANTASI Client Engine v3.4
 * - Cloudflare Worker API Proxy (api.mrantasi.my.id)
 * - Firebase Real-Time Stream (SSE + 5s Fallback Sync)
 * - Cross-Check Ketat Status is_siaga Resmi Server (Anti Koordinator/Anggota Hantu di Admin & Pimpinan)
 * - Fast GPS Streamer Anti-Race-Condition & Anti-UMUM (0% PII di Firebase)
 * - Auto-Repair Foto Google Drive + Smart Android Back Button
 * - Single-Engine Offline Outbox (IndexedDB) + Auto-Sync + Offline Read Cache
 * - Tactical Map Marker Factory v8.1 (Skala Kompak)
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
    REMOVED_TTL_MS: 5 * 60 * 1000,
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

  var liveState = {
    es: null,
    scopedPath: '',
    connected: false,
    ready: false,
    store: {},
    baseAnggotaSiaga: [],
    siagaOrgIds: null, // Map resmi lembaga_id dengan is_siaga === true dari server (null = belum dimuat)
    siagaOrgLoadedAt: 0,
    knownFbIds: {},
    removedIds: {},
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
    siagaAllowed: { anggota: null, koordinator: null },
    lastSentTs: 0,
    lastLat: 0,
    lastLng: 0
  };

  var lastBackPressTs = 0;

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

  function extractDriveFileId(url) {
    var s = String(url || '').trim();
    if (!s) return '';
    var m =
      s.match(/\/file\/d\/([a-zA-Z0-9_-]{10,})/) ||
      s.match(/lh3\.googleusercontent\.com\/d\/([a-zA-Z0-9_-]{10,})/) ||
      s.match(/[?&]id=([a-zA-Z0-9_-]{10,})/);
    return (m && m[1]) ? m[1] : '';
  }

  function toReliableDriveImgUrl(url, size) {
    var s = String(url || '').trim();
    if (!s) return '';
    if (s.indexOf('data:image/') === 0) return s;
    var fid = extractDriveFileId(s);
    if (fid) return 'https://drive.google.com/thumbnail?id=' + fid + '&sz=w' + (size || 400);
    return s;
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
    if (!hasFirebase() || !subPath) return Promise.resolve();
    return fetch(fbUrl(subPath), { method: 'DELETE' }).catch(function() {});
  }

  function fbGet(subPath) {
    return fetch(fbUrl(subPath), { method: 'GET' }).then(function(r) {
      if (!r.ok) throw new Error('Firebase GET HTTP ' + r.status);
      return r.json();
    });
  }

  function deleteKoordinatorNodeSafely(lidRaw) {
    var lid = safeFbKey(lidRaw || '');
    if (lid && lid.toUpperCase() !== 'UMUM') {
      var kId = safeFbKey('KOORD-' + lid);
      markIdRemoved(kId);
      fbDelete(lid + '/' + kId);
    }
    fbDelete('UMUM/KOORD-UMUM');
  }

  // ============================================
  // ANTI-BOUNCE & SINKRON STATUS SIAGA RESMI SERVER
  // ============================================
  function markIdRemoved(personId) {
    var id = String(personId || '').trim();
    if (!id) return;
    liveState.removedIds[id] = Date.now();
    delete liveState.knownFbIds[id];
    if (Array.isArray(liveState.baseAnggotaSiaga) && liveState.baseAnggotaSiaga.length > 0) {
      liveState.baseAnggotaSiaga = liveState.baseAnggotaSiaga.filter(function(item) {
        return !item || (String(item.id) !== id && safeFbKey(item.id) !== id);
      });
    }
  }

  function isRecentlyRemoved(personId) {
    var id = String(personId || '').trim();
    if (!id) return false;
    var ts = liveState.removedIds[id] || liveState.removedIds[safeFbKey(id)];
    if (!ts) return false;
    if ((Date.now() - ts) > CONFIG.REMOVED_TTL_MS) {
      delete liveState.removedIds[id];
      delete liveState.removedIds[safeFbKey(id)];
      return false;
    }
    return true;
  }

  function clearRemovedIfNewer(personId, updatedTs) {
    var id = String(personId || '').trim();
    var ts = liveState.removedIds[id] || liveState.removedIds[safeFbKey(id)];
    if (!ts) return;
    if (!updatedTs || Number(updatedTs) > ts) {
      delete liveState.removedIds[id];
      delete liveState.removedIds[safeFbKey(id)];
    }
  }

  function updateAuthoritativeSiagaOrgs(lembagaArr) {
    if (!Array.isArray(lembagaArr)) return;
    var map = {};
    lembagaArr.forEach(function(l) {
      if (!l || !l.id) return;
      var isS = (l.is_siaga === true || String(l.is_siaga).toLowerCase() === 'true' || String(l.status_siaga || '').toLowerCase() === 'siaga');
      if (isS) {
        map[String(l.id)] = true;
        map[safeFbKey(l.id)] = true;
      }
    });
    liveState.siagaOrgIds = map;
    liveState.siagaOrgLoadedAt = Date.now();
  }

  function isKoordinatorAuthorizedSiaga(item) {
    if (!item) return false;
    var lid = String(item.lembaga_id || '').trim();
    var pid = String(item.id || '').trim();
    if (!lid || lid.toUpperCase() === 'UMUM' || pid.toUpperCase() === 'KOORD-UMUM') return false;
    if (isRecentlyRemoved(pid)) return false;

    var role = String(localStorage.getItem('user_role') || '').toLowerCase();
    // Untuk Admin & Pimpinan: wajib terverifikasi is_siaga === true dari data lembaga resmi server
    if (role === 'admin' || role === 'pimpinan') {
      if (liveState.siagaOrgIds === null) return false;
      return !!(liveState.siagaOrgIds[lid] || liveState.siagaOrgIds[safeFbKey(lid)]);
    }
    // Untuk Dashboard Lembaga sendiri: cocokkan dengan status lokal / server
    if (role === 'relawan') {
      if (gpsStreamer.siagaAllowed.koordinator === false) return false;
      if (liveState.siagaOrgIds !== null) {
        return !!(liveState.siagaOrgIds[lid] || liveState.siagaOrgIds[safeFbKey(lid)]);
      }
    }
    return true;
  }

  // ============================================
  // DIREKTORI KONTAK LOKAL & NORMALISASI FOTO PROFIL
  // ============================================
  function indexContactsFromAuthResponse(action, res) {
    if (!res || !res.success || !res.data) return;
    var d = res.data;

    if (Array.isArray(d.lembaga)) {
      updateAuthoritativeSiagaOrgs(d.lembaga);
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
      updateAuthoritativeSiagaOrgs(d);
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
      if (a.foto_url) a.foto_url = toReliableDriveImgUrl(a.foto_url, 400);
      if (l.logo_url) l.logo_url = toReliableDriveImgUrl(l.logo_url, 200);
      var lidA = String(l.id || a.lembaga_id || '');
      var aidA = String(a.id || '');
      mergeLiveProfile({
        anggota_id: aidA,
        lembaga_id: lidA,
        nama: String(a.nama || 'Relawan'),
        jabatan: String(a.jabatan || 'Anggota Relawan'),
        lembaga_nama: String(l.nama || ''),
        kategori_lembaga: String(l.kategori_lembaga || 'Komrel-PB'),
        foto_url: safeHttpUrl(a.foto_url || ''),
        catatan: String(kp.siaga_catatan || a.siaga_catatan || '')
      });
      var isAngSiaga = !!(kp.is_siaga || String(kp.status_siaga || '').toLowerCase() === 'siaga');
      gpsStreamer.siagaAllowed.anggota = isAngSiaga;
      if (isAngSiaga) {
        startFastGpsStreamer('anggota');
      } else {
        stopFastGpsStreamer();
        if (hasFirebase() && lidA && aidA) {
          markIdRemoved(aidA);
          fbDelete(safeFbKey(lidA) + '/' + safeFbKey(aidA));
        }
      }
    } else if (action === 'getCurrentUserInfo' && res.data.lembaga) {
      var lmb = res.data.lembaga;
      if (lmb.logo_url) lmb.logo_url = toReliableDriveImgUrl(lmb.logo_url, 200);
      mergeLiveProfile({
        lembaga_id: String(lmb.id || res.data.lembagaId || ''),
        lembaga_nama: String(lmb.nama || ''),
        kategori_lembaga: String(lmb.kategori_lembaga || 'Komrel-PB'),
        logo_url: safeHttpUrl(lmb.logo_url || '')
      });
    } else if (action === 'getStatusKesiapan' && res.data) {
      var isKoordSiaga = !!(res.data.isSiaga || String(res.data.status || '').toLowerCase() === 'siaga');
      gpsStreamer.siagaAllowed.koordinator = isKoordSiaga;
      mergeLiveProfile({
        est_personel_siaga: parseInt(res.data.estPersonelSiaga, 10) || 0,
        total_anggota_siaga: parseInt(res.data.totalAnggotaSiaga, 10) || 0,
        siaga_catatan: String(res.data.siagaCatatan || '')
      });
      if (isKoordSiaga) {
        startFastGpsStreamer('koordinator');
      } else {
        stopFastGpsStreamer();
        var profK = getLiveProfile(), bootK = readJsonLS('mrantasi_user_bootstrap', {}) || {};
        deleteKoordinatorNodeSafely(profK.lembaga_id || bootK.lembagaId || '');
      }
    }
  }

  // ============================================
  // PENGIRIM GPS CEPAT (HANYA SAAT SIAGA & ID LEMBAGA VALID)
  // ============================================
  function handleFirebaseWriteLocation(tipe, lat, lng, accuracy) {
    if (tipe === 'koordinator' && gpsStreamer.siagaAllowed.koordinator === false) {
      return Promise.resolve({ success: false, message: 'Status Koordinator sedang Tidak Siaga.' });
    }
    if (tipe === 'anggota' && gpsStreamer.siagaAllowed.anggota === false) {
      return Promise.resolve({ success: false, message: 'Status Anggota sedang Tidak Siaga.' });
    }

    var numLat = parseFloat(lat), numLng = parseFloat(lng);
    var numAcc = Math.max(0, Math.min(5000, Math.round(parseFloat(accuracy) || 0)));
    if (isNaN(numLat) || isNaN(numLng) || numLat < -9 || numLat > -6 || numLng < 109 || numLng > 112) {
      return Promise.resolve({ success: false, message: 'Koordinat GPS berada di luar cakupan wilayah DIY/sekitar.' });
    }

    var prof = getLiveProfile();
    var boot = readJsonLS('mrantasi_user_bootstrap', {}) || {};
    var lidRaw = String(prof.lembaga_id || boot.lembagaId || '').trim();
    if (!lidRaw || lidRaw.toUpperCase() === 'UMUM') {
      return Promise.resolve({ success: false, message: 'ID lembaga belum termuat.' });
    }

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
      var aidRaw = String(prof.anggota_id || boot.anggotaId || '').trim();
      if (!aidRaw) return Promise.resolve({ success: false, message: 'ID anggota belum termuat.' });
      pid = safeFbKey(aidRaw);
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

    clearRemovedIfNewer(pid, nowTs);
    gpsStreamer.lastSentTs = nowTs;
    gpsStreamer.lastLat = record.lat;
    gpsStreamer.lastLng = record.lng;
    try {
      localStorage.setItem('mrantasi_last_gps_v1', JSON.stringify({ lat: record.lat, lng: record.lng, acc: numAcc, ts: nowTs }));
    } catch (e) {}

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
    if (gpsStreamer.siagaAllowed[tipe] === false) return;
    if (gpsStreamer.watchId !== null && gpsStreamer.tipe === tipe) return;
    stopFastGpsStreamer();

    gpsStreamer.tipe = tipe;
    gpsStreamer.watchId = navigator.geolocation.watchPosition(
      function(pos) {
        if (!pos || !pos.coords) return;
        if (gpsStreamer.siagaAllowed[tipe] === false) { stopFastGpsStreamer(); return; }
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
  // PENGGABUNGAN KOORDINAT LIVE FIREBASE (CROSS-CHECK STATUS RESMI SERVER)
  // ============================================
  function getViewerScopePath() {
    var role = String(localStorage.getItem('user_role') || '').toLowerCase();
    if (role === 'relawan') {
      var prof = getLiveProfile();
      var boot = readJsonLS('mrantasi_user_bootstrap', {}) || {};
      var myLid = safeFbKey(prof.lembaga_id || boot.lembagaId || '');
      if (myLid && myLid.toUpperCase() !== 'UMUM') return myLid;
    }
    return '';
  }

  function stripLegacyKoordinator(resp) {
    if (!resp || !resp.data) return resp;
    return Object.assign({}, resp, {
      data: Object.assign({}, resp.data, { koordinator: [] })
    });
  }

  function mergeFirebaseIntoAnggotaSiagaList(baseList, fbResp) {
    var byId = {};
    var order = [];

    (Array.isArray(baseList) ? baseList : []).forEach(function(item) {
      if (!item || !item.id) return;
      var k = String(item.id);
      if (isRecentlyRemoved(k)) return;
      byId[k] = Object.assign({}, item);
      order.push(k);
    });

    var viewerRole = String(localStorage.getItem('user_role') || '').toLowerCase();
    var fbAnggota = (fbResp && fbResp.data && Array.isArray(fbResp.data.anggota)) ? fbResp.data.anggota.slice() : [];
    if ((viewerRole === 'admin' || viewerRole === 'pimpinan' || viewerRole === 'relawan') && fbResp && fbResp.data && Array.isArray(fbResp.data.koordinator)) {
      fbAnggota = fbAnggota.concat(fbResp.data.koordinator);
    }

    fbAnggota.forEach(function(fb) {
      if (!fb || !fb.id) return;
      var lat = parseFloat(fb.lat), lng = parseFloat(fb.lng);
      if (isNaN(lat) || isNaN(lng) || lat === 0 || lng === 0) return;

      var k = String(fb.id);
      clearRemovedIfNewer(k, fb.updated_ts);
      if (isRecentlyRemoved(k)) return;

      var existing = byId[k];
      if (existing) {
        byId[k] = Object.assign({}, existing, {
          tipe: fb.tipe || existing.tipe || 'anggota',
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
          tipe: fb.tipe || 'anggota',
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

  function extractAllPersonIdsFromStore(storeObj, isScoped) {
    var ids = {};
    var scanOrg = function(org) {
      if (!org || typeof org !== 'object') return;
      Object.keys(org).forEach(function(k) {
        var it = org[k];
        if (it && typeof it === 'object' && it.lat && it.lng) {
          ids[String(it.id || k)] = it.updated_ts || Date.now();
        }
      });
    };
    if (isScoped) scanOrg(storeObj);
    else if (storeObj && typeof storeObj === 'object') {
      Object.keys(storeObj).forEach(function(orgKey) { scanOrg(storeObj[orgKey]); });
    }
    return ids;
  }

  function applyFirebaseEventToStore(pathStr, val, isPatch) {
    var isScoped = !!liveState.scopedPath;
    var prevIds = extractAllPersonIdsFromStore(liveState.store, isScoped);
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
    } else {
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
        if ((isScoped && parts.length === 1) || (!isScoped && parts.length === 2)) {
          markIdRemoved(last);
        }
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

    var nextIds = extractAllPersonIdsFromStore(liveState.store, isScoped);
    Object.keys(prevIds).forEach(function(oldId) {
      if (!nextIds[oldId]) markIdRemoved(oldId);
    });
    Object.keys(nextIds).forEach(function(newId) {
      liveState.knownFbIds[newId] = true;
      clearRemovedIfNewer(newId, nextIds[newId]);
    });
  }

  function buildPositionsResponseFromRaw(raw, isOrgScoped) {
    var koordinator = [], anggota = [];
    var nowTs = Date.now();

    var collectOrg = function(orgObj, orgKey) {
      if (!orgObj || typeof orgObj !== 'object') return;
      if (String(orgKey || '').toUpperCase() === 'UMUM') return;
      Object.keys(orgObj).forEach(function(k) {
        var item = orgObj[k];
        if (!item || typeof item !== 'object' || !item.lat || !item.lng) return;
        if (item.updated_ts && (nowTs - item.updated_ts) > CONFIG.LIVE_TTL_MS) return;

        var enriched = Object.assign({}, item, {
          kontak: resolveLocalContact(item)
        });
        if (enriched.tipe === 'koordinator') {
          if (isKoordinatorAuthorizedSiaga(enriched)) {
            koordinator.push(enriched);
          }
        } else {
          if (!isRecentlyRemoved(enriched.id || k)) {
            anggota.push(enriched);
          }
        }
      });
    };

    if (isOrgScoped) {
      collectOrg(raw, liveState.scopedPath);
    } else if (raw && typeof raw === 'object') {
      Object.keys(raw).forEach(function(orgKey) { collectOrg(raw[orgKey], orgKey); });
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

    var mapCache = getCachedData(sessionStorage, CONFIG.MAP_CACHE_KEY, CONFIG.MAP_CACHE_TTL_MS);
    if (mapCache && typeof mapCache === 'object') {
      mapCache.anggotaSiaga = mergedAnggota;
      setCachedData(sessionStorage, CONFIG.MAP_CACHE_KEY, mapCache);
    }

    if (typeof global.renderAdminPersonelLiveMarkers === 'function') {
      global.allAnggotaSiagaPeta = mergedAnggota;
      try { global.renderAdminPersonelLiveMarkers(); } catch (e) {}
    }

    if (typeof global.renderDashPersonelLiveMarkers === 'function') {
      global.allDashAnggotaSiaga = mergedAnggota;
      try { global.renderDashPersonelLiveMarkers(); } catch (e) {}
    }

    if (global.pimpinanData && typeof global.pimpinanData === 'object' && resp && resp.data) {
      var pList = [].concat(resp.data.anggota || [], resp.data.koordinator || []);
      global.pimpinanData.personelSiagaLive = pList.map(function(a) {
        return {
          id: a.id, tipe: a.tipe || 'anggota', nama: a.nama, jabatan: a.jabatan,
          lembaga_id: a.lembaga_id, lembaga_nama: a.lembaga_nama,
          no_hp: a.kontak || resolveLocalContact(a) || '', foto_url: a.foto_url,
          lat: a.lat, lng: a.lng, updated_at: a.loc_updated_at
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
      pushMergedLiveToActiveMaps(resp);

      var legacyResp = stripLegacyKoordinator(resp);

      liveState.listeners.forEach(function(fn) {
        try { fn(legacyResp.data, legacyResp); } catch (e) {}
      });

      liveState.legacyCallbacks.forEach(function(cb) {
        try { cb.fn(legacyResp, cb.userObj); } catch (e) {}
      });

      try {
        global.dispatchEvent(new CustomEvent('mrantasi:live-positions', { detail: legacyResp.data }));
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
            if (fnName.indexOf('render') === 0 || fnName.indexOf('update') === 0) global[fnName](legacyResp.data);
            else global[fnName](true);
          } catch (e) {}
          break;
        }
      }
    }, 180);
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
      var ids = extractAllPersonIdsFromStore(liveState.store, !!scope);
      Object.keys(ids).forEach(function(k) { liveState.knownFbIds[k] = true; });
      return buildPositionsResponseFromRaw(liveState.store, !!scope);
    });
  }

  // ============================================
  // TOAST BACK, DELEGASI OFFLINE, & REST TRANSPORT
  // ============================================
  function showMiniNativeToast(text) {
    try {
      var id = 'mrantasiNativeToast';
      var el = document.getElementById(id);
      if (!el && document.body) {
        el = document.createElement('div');
        el.id = id;
        el.style.cssText = 'position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:99999;background:rgba(15,23,42,0.94);color:#f8fafc;border:1px solid rgba(148,163,184,0.35);border-radius:999px;padding:9px 18px;font-size:13px;font-weight:600;font-family:Inter,sans-serif;box-shadow:0 10px 26px rgba(0,0,0,0.4);max-width:88vw;text-align:center;transition:opacity 0.2s;';
        document.body.appendChild(el);
      }
      if (el) {
        el.textContent = text;
        el.style.opacity = '1';
        clearTimeout(el._t);
        el._t = setTimeout(function() {
          if (el) {
            el.style.opacity = '0';
            setTimeout(function() { if (el && el.parentNode) el.parentNode.removeChild(el); }, 220);
          }
        }, 1900);
      }
    } catch (e) {}
  }

  function showOfflineBanner() {
    if (global.MrantasiAPI && global.MrantasiAPI.offline && typeof global.MrantasiAPI.offline.refresh === 'function') {
      global.MrantasiAPI.offline.refresh();
    }
  }

  function flushOfflineQueue() {
    if (global.MrantasiAPI && global.MrantasiAPI.offline && typeof global.MrantasiAPI.offline.syncNow === 'function') {
      return global.MrantasiAPI.offline.syncNow();
    }
    return Promise.resolve();
  }

  function rawRestPost(action, args) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return Promise.reject(new Error('Perangkat sedang offline'));
    }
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
  // AUTO-REPAIR FOTO GOOGLE DRIVE DI ANDROID WEBVIEW
  // ============================================
  function attachDriveImgFix(img) {
    if (!img || img.nodeName !== 'IMG') return;
    var rawSrc = img.getAttribute('src') || '';
    if (!rawSrc || rawSrc.indexOf('data:') === 0) return;

    var fid = extractDriveFileId(rawSrc);
    if (!fid) return;

    if (!img.getAttribute('referrerpolicy')) {
      img.setAttribute('referrerpolicy', 'no-referrer');
      img.referrerPolicy = 'no-referrer';
    }

    if (!img.dataset.mrDriveFixBound) {
      img.dataset.mrDriveFixBound = '1';
      img.dataset.mrDriveId = fid;
      img.dataset.mrDriveStage = '0';

      img.addEventListener('error', function() {
        var id = img.dataset.mrDriveId;
        var stage = parseInt(img.dataset.mrDriveStage || '0', 10);
        if (id && stage === 0) {
          img.dataset.mrDriveStage = '1';
          img.referrerPolicy = 'no-referrer';
          img.src = 'https://lh3.googleusercontent.com/d/' + id + '=w400';
        } else if (id && stage === 1) {
          img.dataset.mrDriveStage = '2';
          img.referrerPolicy = 'no-referrer';
          img.src = 'https://drive.google.com/thumbnail?id=' + id + '&sz=w200';
        } else {
          img.style.display = 'none';
          var par = img.parentElement;
          if (par && (par.classList.contains('kta-photo') || par.id === 'ktaPhoto' || par.id === 'myFotoPreview' || par.classList.contains('logo-preview-circle'))) {
            if (!par.querySelector('.mr-ava-fallback')) {
              var prof = getLiveProfile();
              var initial = String((prof && prof.nama) || 'R').trim().charAt(0).toUpperCase() || 'R';
              var sp = document.createElement('span');
              sp.className = 'mr-ava-fallback';
              sp.style.cssText = 'display:flex;align-items:center;justify-content:center;width:100%;height:100%;font-weight:800;font-size:1.75rem;color:#ffffff;';
              sp.textContent = initial;
              par.appendChild(sp);
            }
          }
        }
      });

      if (rawSrc.indexOf('drive.google.com/uc') > -1 || rawSrc.indexOf('drive.google.com/file/d/') > -1) {
        img.src = 'https://drive.google.com/thumbnail?id=' + fid + '&sz=w400';
      } else if (img.complete && img.naturalWidth === 0) {
        img.dataset.mrDriveStage = '1';
        img.src = 'https://lh3.googleusercontent.com/d/' + fid + '=w400';
      }
    }
  }

  function startDriveImageObserver() {
    try {
      var scan = function(root) {
        if (!root) return;
        if (root.nodeName === 'IMG') attachDriveImgFix(root);
        else if (root.querySelectorAll) {
          var imgs = root.querySelectorAll('img');
          for (var i = 0; i < imgs.length; i++) attachDriveImgFix(imgs[i]);
        }
      };
      scan(document.body);
      if (typeof MutationObserver === 'function' && document.body) {
        var obs = new MutationObserver(function(muts) {
          muts.forEach(function(m) {
            if (m.type === 'attributes' && m.target && m.target.nodeName === 'IMG') {
              attachDriveImgFix(m.target);
            } else if (m.addedNodes) {
              for (var i = 0; i < m.addedNodes.length; i++) scan(m.addedNodes[i]);
            }
          });
        });
        obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
      }
    } catch (e) {}
  }

  // ============================================
  // UNIVERSAL CALL DISPATCHER
  // ============================================
  function call(action) {
    var act = String(action || '').trim();
    var args = Array.prototype.slice.call(arguments, 1);

    if (hasFirebase()) {
      if (act === 'updateMyAnggotaLocation') {
        if (gpsStreamer.siagaAllowed.anggota === false) {
          return Promise.resolve({ success: false, message: 'Status Anggota sedang Tidak Siaga.' });
        }
        startFastGpsStreamer('anggota');
        return handleFirebaseWriteLocation('anggota', args[1], args[2], args[3])
          .catch(function() { return rawRestPost(act, args); });
      }
      if (act === 'updateKoordinatorLiveLocation') {
        if (gpsStreamer.siagaAllowed.koordinator === false) {
          return Promise.resolve({ success: false, message: 'Status Koordinator sedang Tidak Siaga.' });
        }
        startFastGpsStreamer('koordinator');
        return handleFirebaseWriteLocation('koordinator', args[1], args[2], args[3])
          .catch(function() { return rawRestPost(act, args); });
      }
      if (act === 'getRealtimeSiagaPositions') {
        return handleFirebaseReadPositions()
          .then(stripLegacyKoordinator)
          .catch(function() { return rawRestPost(act, args).then(stripLegacyKoordinator); });
      }
      if (act === 'updateMyAnggotaKesiapan') {
        var stA = String(args[1] || '').toLowerCase();
        var catA = String(args[2] || '');
        var isSiagaA = (stA === 'siaga');
        gpsStreamer.siagaAllowed.anggota = isSiagaA;
        mergeLiveProfile({ catatan: catA });
        if (isSiagaA) {
          startFastGpsStreamer('anggota');
        } else {
          stopFastGpsStreamer();
          var pA = getLiveProfile(), bA = readJsonLS('mrantasi_user_bootstrap', {}) || {};
          var lidA = safeFbKey(pA.lembaga_id || bA.lembagaId || '');
          var aidA = safeFbKey(pA.anggota_id || bA.anggotaId || '');
          if (aidA) markIdRemoved(aidA);
          try { sessionStorage.removeItem(CONFIG.MAP_CACHE_KEY); } catch (e) {}
          if (lidA && aidA) {
            fbDelete(lidA + '/' + aidA);
            setTimeout(function() {
              if (gpsStreamer.siagaAllowed.anggota === false) fbDelete(lidA + '/' + aidA);
            }, 2500);
          }
        }
      }
      if (act === 'updateStatusKesiapan') {
        var stK = String(args[1] || '').toLowerCase();
        var isSiagaK = (stK === 'siaga');
        gpsStreamer.siagaAllowed.koordinator = isSiagaK;
        var optK = (args[2] && typeof args[2] === 'object') ? args[2] : {};
        mergeLiveProfile({
          est_personel_siaga: parseInt(optK.estPersonelSiaga, 10) || 0,
          siaga_catatan: String(optK.catatan || '')
        });
        var pK = getLiveProfile(), bK = readJsonLS('mrantasi_user_bootstrap', {}) || {};
        var lidKRaw = pK.lembaga_id || bK.lembagaId || '';
        if (isSiagaK) {
          if (liveState.siagaOrgIds !== null && lidKRaw) {
            liveState.siagaOrgIds[String(lidKRaw)] = true;
            liveState.siagaOrgIds[safeFbKey(lidKRaw)] = true;
          }
          startFastGpsStreamer('koordinator');
          if (optK.lat && optK.lng) handleFirebaseWriteLocation('koordinator', optK.lat, optK.lng, optK.accuracy || 0).catch(function() {});
        } else {
          stopFastGpsStreamer();
          if (liveState.siagaOrgIds !== null && lidKRaw) {
            delete liveState.siagaOrgIds[String(lidKRaw)];
            delete liveState.siagaOrgIds[safeFbKey(lidKRaw)];
          }
          try { sessionStorage.removeItem(CONFIG.MAP_CACHE_KEY); } catch (e) {}
          deleteKoordinatorNodeSafely(lidKRaw);
          setTimeout(function() {
            if (gpsStreamer.siagaAllowed.koordinator === false) deleteKoordinatorNodeSafely(lidKRaw);
          }, 2500);
        }
      }
      if (act === 'updateStatusPenugasan') {
        var nextTaskSt = String(args[2] || '').toLowerCase();
        if (nextTaskSt === 'diterima' || nextTaskSt === 'otw') {
          gpsStreamer.siagaAllowed.koordinator = true;
          var pTask = getLiveProfile(), bTask = readJsonLS('mrantasi_user_bootstrap', {}) || {};
          var lidTask = pTask.lembaga_id || bTask.lembagaId || '';
          if (liveState.siagaOrgIds !== null && lidTask) {
            liveState.siagaOrgIds[String(lidTask)] = true;
            liveState.siagaOrgIds[safeFbKey(lidTask)] = true;
          }
          startFastGpsStreamer('koordinator');
        }
      }
    }

    return rawRestPost(act, args)
      .then(function(res) {
        sniffProfileFromResponse(act, res);

        if (act === 'getAllDataUntukPeta' && hasFirebase() && res && res.success && res.data) {
          var sheetAnggota = Array.isArray(res.data.anggotaSiaga)
            ? res.data.anggotaSiaga.filter(function(item) { return item && !isRecentlyRemoved(item.id); })
            : [];
          liveState.baseAnggotaSiaga = sheetAnggota;
          return handleFirebaseReadPositions().then(function(fbRes) {
            res.data.anggotaSiaga = mergeFirebaseIntoAnggotaSiagaList(sheetAnggota, fbRes);
            liveState.lastMergedSig = res.data.anggotaSiaga.map(function(a) {
              return a.id + '@' + a.lat + ',' + a.lng + '@' + (a.loc_updated_at || '');
            }).join('|');
            return res;
          }).catch(function() {
            return res;
          });
        }

        if (act === 'getPimpinanDashboardData' && hasFirebase() && res && res.success && res.data) {
          return handleFirebaseReadPositions().then(function(fbRes) {
            if (fbRes && fbRes.success && fbRes.data) {
              var combined = [].concat(fbRes.data.anggota || [], fbRes.data.koordinator || []);
              res.data.personelSiagaLive = combined
                .filter(function(a) { return a && !isRecentlyRemoved(a.id); })
                .map(function(a) {
                  return {
                    id: a.id, tipe: a.tipe || 'anggota', nama: a.nama, jabatan: a.jabatan,
                    lembaga_id: a.lembaga_id, lembaga_nama: a.lembaga_nama,
                    no_hp: a.kontak || '', foto_url: a.foto_url,
                    lat: a.lat, lng: a.lng, updated_at: a.loc_updated_at
                  };
                });
            }
            return res;
          }).catch(function() {
            return res;
          });
        }

        if (act === 'getRealtimeSiagaPositions') return stripLegacyKoordinator(res);
        return res;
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
      ['v2', 'v3', 'v4', 'v5'].forEach(function(v) {
        sessionStorage.removeItem('mrantasi_pub_infografis_' + v);
      });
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
    gpsStreamer.siagaAllowed.anggota = false;
    gpsStreamer.siagaAllowed.koordinator = false;
    stopFastGpsStreamer();
    stopRealtimeStream();
    if (hasFirebase()) {
      var p = getLiveProfile(), b = readJsonLS('mrantasi_user_bootstrap', {}) || {};
      var lid = safeFbKey(p.lembaga_id || b.lembagaId || '');
      var aid = safeFbKey(p.anggota_id || b.anggotaId || '');
      if (lid && aid) { markIdRemoved(aid); fbDelete(lid + '/' + aid); }
      if (String(localStorage.getItem('user_role') || '') === 'relawan') {
        deleteKoordinatorNodeSafely(lid);
      }
    }
    clearSession();
    if (token) rawRestPost('logout', [token]).catch(function() {});
    smoothNavigate('login', { logged_out: '1' });
  }

  // ============================================
  // SMART ANDROID HARDWARE BACK BUTTON (TIDAK PERNAH LOGOUT)
  // ============================================
  function handleAndroidBackButton(ev) {
    if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(function() {});
      return;
    }
    var fsEl = document.querySelector('.mr-map-fs-box, .is-fullscreen, .map-fullscreen, .ang-map-fullscreen');
    if (fsEl || document.body.classList.contains('mrantasi-map-fs-active')) {
      if (typeof global.mrantasiExitAnyMapFullscreen === 'function') {
        global.mrantasiExitAnyMapFullscreen();
      } else {
        if (fsEl) fsEl.classList.remove('mr-map-fs-box', 'is-fullscreen', 'map-fullscreen', 'ang-map-fullscreen');
        document.body.classList.remove('mrantasi-map-fs-active');
      }
      return;
    }

    var lb = document.getElementById('asmPhotoLightbox');
    if (lb && lb.style.display && lb.style.display !== 'none') {
      lb.style.display = 'none';
      return;
    }
    var activeModals = document.querySelectorAll(
      '.modal.active, .asm-modal-overlay.active, .modal-overlay.active, .sidebar.open, .mobile-sidebar.open, .mr-outbox-bd.open, .mr-cam-backdrop.open, .mr-jenis-sheet-backdrop.open'
    );
    if (activeModals && activeModals.length > 0) {
      for (var i = 0; i < activeModals.length; i++) {
        activeModals[i].classList.remove('active', 'open');
      }
      return;
    }

    var path = (window.location.pathname || '').toLowerCase();
    var isDashboardPage =
      path.indexOf('anggota-dashboard') > -1 ||
      path.indexOf('dashboard') > -1 ||
      path.indexOf('admin') > -1 ||
      path.indexOf('pimpinan') > -1;
    var isHomePortal = path === '/' || path.endsWith('/index.html') || path.endsWith('/login.html');

    if (isDashboardPage) {
      var activeNonHomeTab = document.querySelector('.ang-tab-pane.active:not(#tab-profil), .tab-content.active:not(#tab-overview):not(#tab-profil):not(#tab-status)');
      if (activeNonHomeTab) {
        var firstTabBtn = document.querySelector('.ang-tab-btn, .nav-item[data-tab], .sidebar-nav button, .sidebar-menu button');
        if (firstTabBtn) {
          firstTabBtn.click();
          return;
        }
      }
      var now = Date.now();
      if ((now - lastBackPressTs) < 2000) {
        global.Capacitor.Plugins.App.exitApp();
      } else {
        lastBackPressTs = now;
        showMiniNativeToast('Tekan kembali sekali lagi untuk keluar aplikasi');
      }
      return;
    }

    if (isHomePortal) {
      var nowH = Date.now();
      if ((nowH - lastBackPressTs) < 2000) {
        global.Capacitor.Plugins.App.exitApp();
      } else {
        lastBackPressTs = nowH;
        showMiniNativeToast('Tekan kembali sekali lagi untuk keluar aplikasi');
      }
      return;
    }

    if (ev && ev.canGoBack) window.history.back();
    else smoothNavigate('login');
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
    toReliableDriveImgUrl: toReliableDriveImgUrl,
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
          global.MrantasiAPI.call.apply(global.MrantasiAPI, [propName].concat(args))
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
    startRealtimeStream();
  });
  window.addEventListener('offline', function() {
    stopRealtimeStream();
  });
  window.addEventListener('beforeunload', function() {
    stopRealtimeStream();
  });

  document.addEventListener('DOMContentLoaded', function() {
    startDriveImageObserver();

    if (navigator.onLine !== false) {
      setTimeout(startRealtimeStream, 800);
      setInterval(function() {
        if (document.hidden || !hasFirebase()) return;
        var r = String(localStorage.getItem('user_role') || '').toLowerCase();
        if (r !== 'admin' && r !== 'pimpinan' && r !== 'relawan') return;
        var sc = getViewerScopePath();
        fbGet(sc).then(function(raw) {
          liveState.store = (raw && typeof raw === 'object') ? raw : {};
          liveState.scopedPath = sc;
          liveState.ready = true;
          notifyLiveSubscribersDebounced();
        }).catch(function() {});
      }, 5000);
    }

    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
      navigator.serviceWorker.register('sw.js').catch(function() {});
    }

    if (global.Capacitor && global.Capacitor.Plugins && global.Capacitor.Plugins.App) {
      global.Capacitor.Plugins.App.addListener('backButton', handleAndroidBackButton);
    }
  });

// ============================================
  // MRANTASI OFFLINE ENGINE v2 (AUTO-OFFLINE + ASSESSMENT FALLBACK + SILENT MICRO-INDICATOR)
  // ============================================
  (function initMrantasiOfflineEngine() {
    if (global.__MR_OFFLINE_ENGINE_V2__ || !global.MrantasiAPI || typeof global.MrantasiAPI.call !== 'function') return;
    global.__MR_OFFLINE_ENGINE_V2__ = true;

    var DB_NAME = 'mrantasi_offline_db_v1';
    var DB_VERSION = 1;
    var STORE_OUTBOX = 'outbox';
    var STORE_CACHE = 'read_cache';
    var PREWARM_TS_KEY = 'mrantasi_offline_prewarm_ts_v2';
    var PREWARM_TTL_MS = 30 * 60 * 1000;

    // Aksi penulisan yang otomatis masuk Antrean Offline (IndexedDB) saat sinyal/kuota putus
    var QUEUEABLE_ACTIONS = {
      submitLaporan:           { label: 'Kirim Laporan Kejadian',    hasToken: false },
      submitLaporanCepat:      { label: 'Laporan Darurat Kebakaran', hasToken: false },
      saveAssessment:          { label: 'Simpan Kaji Cepat',         hasToken: true  },
      submitAssessment:        { label: 'Simpan Kaji Cepat',         hasToken: true  },
      updateStatusPenugasan:   { label: 'Update Progres Tugas',      hasToken: true  },
      updateStatusKesiapan:    { label: 'Update Siaga Lembaga',      hasToken: true  },
      updateMyAnggotaKesiapan: { label: 'Update Siaga Pribadi',      hasToken: true  },
      checkinOpenCallRelawan:  { label: 'Check-in Open Call',        hasToken: true  }
    };

    // Aksi baca real-time yang tidak perlu disimpan ke cache baca offline
    var NON_CACHEABLE_READS = {
      getRealtimeSiagaPositions: true,
      cekLaporanTerbaru: true,
      trackLaporanByTicket: true
    };

    // Data referensi bawaan 100% seragam dengan AssessmentModal.html v8.5
    var DEFAULT_ASSESSMENT_META = {
      canAccessRescue: true,
      jenisKejadianPresets: [
        { id: 'banjir', label: 'Banjir', klasifikasiBencana: 'Bencana Alam', klasifikasiBnpb: 'Banjir', rumpun: 'bencana', templateMode: 'bencana', namaKejadianList: ['Banjir genangan', 'Banjir luapan sungai', 'Banjir rob', 'Tanggul jebol'] },
        { id: 'banjir_bandang', label: 'Banjir Bandang', klasifikasiBencana: 'Bencana Alam', klasifikasiBnpb: 'Banjir Bandang', rumpun: 'bencana', templateMode: 'bencana', namaKejadianList: ['Banjir bandang'] },
        { id: 'cuaca', label: 'Cuaca Ekstrem', klasifikasiBencana: 'Bencana Alam', klasifikasiBnpb: 'Cuaca Ekstrem', rumpun: 'bencana', templateMode: 'bencana', namaKejadianList: ['Angin kencang', 'Puting beliung', 'Pohon tumbang (angin)', 'Hujan es'] },
        { id: 'longsor', label: 'Gerakan Tanah', klasifikasiBencana: 'Bencana Alam', klasifikasiBnpb: 'Gerakan Tanah', rumpun: 'bencana', templateMode: 'bencana', namaKejadianList: ['Tanah longsor', 'Talud / tebing ambrol', 'Tanah ambles', 'Erosi'] },
        { id: 'gempa', label: 'Gempa Bumi', klasifikasiBencana: 'Bencana Alam', klasifikasiBnpb: 'Gempa Bumi', rumpun: 'bencana', templateMode: 'bencana', namaKejadianList: ['Gempa bumi'] },
        { id: 'abrasi', label: 'Gelombang Pasang & Abrasi', klasifikasiBencana: 'Bencana Alam', klasifikasiBnpb: 'Gelombang Pasang & Abrasi', rumpun: 'bencana', templateMode: 'bencana', namaKejadianList: ['Gelombang pasang', 'Abrasi pantai'] },
        { id: 'kekeringan', label: 'Kekeringan', klasifikasiBencana: 'Bencana Alam', klasifikasiBnpb: 'Kekeringan', rumpun: 'bencana', templateMode: 'bencana', namaKejadianList: ['Kekeringan / krisis air bersih'] },
        { id: 'karhutla', label: 'Kebakaran Hutan & Lahan', klasifikasiBencana: 'Bencana Alam', klasifikasiBnpb: 'Kebakaran Hutan & Lahan', rumpun: 'kebakaran', templateMode: 'bencana', namaKejadianList: ['Kebakaran lahan / ilalang', 'Kebakaran hutan / kebun'] },
        { id: 'kebakaran', label: 'Kebakaran Gedung & Pemukiman', klasifikasiBencana: 'Bencana Nonalam', klasifikasiBnpb: 'Kebakaran Gedung & Pemukiman', rumpun: 'kebakaran', templateMode: 'bencana', namaKejadianList: ['Kebakaran rumah / bangunan', 'Kebakaran tempat usaha', 'Kebakaran kendaraan'] },
        { id: 'gagal_tek', label: 'Gagal Teknologi', klasifikasiBencana: 'Bencana Nonalam', klasifikasiBnpb: 'Gagal Teknologi', rumpun: 'bencana', templateMode: 'bencana', namaKejadianList: ['Kecelakaan industri / kebocoran gas'] },
        { id: 'konflik', label: 'Konflik Sosial', klasifikasiBencana: 'Bencana Sosial', klasifikasiBnpb: 'Konflik Sosial', rumpun: 'bencana', templateMode: 'bencana', namaKejadianList: ['Konflik sosial'] },
        { id: 'kejadian_lain', label: 'Kejadian Lainnya (Pohon Tumbang / Non-Bencana)', klasifikasiBencana: 'Non Bencana', klasifikasiBnpb: 'Kejadian Lainnya', rumpun: 'bencana', templateMode: 'bencana', namaKejadianList: ['Pohon tumbang', 'Atap / tembok ambrol', 'Kejadian lainnya'] },
        { id: 'animal_rescue', label: 'Animal Rescue (Evakuasi Hewan)', klasifikasiBencana: 'Non Bencana', klasifikasiBnpb: 'Non-Bencana / Rescue', rumpun: 'animal_rescue', templateMode: 'rescue', namaKejadianList: ['Evakuasi Ular', 'Evakuasi Sarang Tawon', 'Evakuasi Biawak', 'Evakuasi Kucing / Hewan'] },
        { id: 'human_rescue', label: 'Human Rescue (Penyelamatan Manusia)', klasifikasiBencana: 'Non Bencana', klasifikasiBnpb: 'Non-Bencana / Rescue', rumpun: 'human_rescue', templateMode: 'rescue', namaKejadianList: ['Pelepasan Cincin', 'Orang Terjebak / Terkunci', 'Evakuasi Korban Kecelakaan', 'Pencarian & Penyelamatan (SAR)'] }
      ],
      sektorKerusakanBnpb: {
        'Pemukiman': ['Rumah Tinggal', 'Kos / Kontrakan', 'Pekarangan / Halaman'],
        'Fasilitas Sosial & Umum': ['Fasilitas Peribadatan', 'Fasilitas Pendidikan', 'Fasilitas Kesehatan', 'Perkantoran / Pemerintahan', 'Fasilitas Umum Lainnya'],
        'Infrastruktur Kritis': ['Akses Jalan', 'Jembatan / Sayap Jembatan', 'Talud / Tebing / Tanggul', 'Saluran Irigasi / Sungai / Pamsimas', 'Jaringan Listrik (PLN / PJU)', 'Jaringan Telekomunikasi / Internet'],
        'Ekonomi & Produktif': ['Tempat Usaha / Toko / Warung', 'Gudang Usaha / Pabrik', 'Kandang Ternak / Hewan Ternak', 'Lahan Pertanian / Perkebunan', 'Lahan / Hutan'],
        'Aset Lainnya': ['Kendaraan (Motor / Mobil / Truk)', 'Peralatan / Aset Lainnya']
      },
      tingkatKerusakan: [
        { code: 'RB', label: 'Rusak Berat (RB)' },
        { code: 'RS', label: 'Rusak Sedang (RS)' },
        { code: 'RR', label: 'Rusak Ringan (RR)' },
        { code: 'Terendam', label: 'Terendam' },
        { code: 'Terdampak', label: 'Terdampak / Tertutup Akses' }
      ],
      satuanKerusakan: ['Unit', 'Titik', 'Meter', 'Ha', 'Ekor', 'Paket'],
      hasilPenanganan: ['Selesai / Terkondisi', 'Evakuasi Berhasil', 'Butuh Tindak Lanjut / Bantuan', 'Dalam Pemantauan'],
      statusHewanOptions: ['Berhasil Dievakuasi (Hidup)', 'Sarang Dimusnahkan', 'Dilepasliarkan', 'Berhasil Dievakuasi (Mati)', 'Hewan Kabur / Tidak Ditemukan'],
      sumberDayaPreset: ['BPBD Bantul', 'Damkarmat', 'TRC BPBD', 'FPRB Kalurahan', 'TNI', 'Polri', 'PMI', 'Tagana', 'PLN', 'Pemkal', 'Warga'],
      jenisKebutuhan: ['Papan / Terpal / Tenda', 'Logistik Pangan', 'Sandang & Selimut', 'Bahan Bangunan / Material', 'Peralatan / Alat Berat', 'Layanan Medis / Psikososial', 'Air Bersih / Sanitasi / PLN', 'Kebutuhan Khusus (Bayi/Lansia/Wanita)', 'Lainnya'],
      statusPemenuhan: ['Belum Terpenuhi', 'Sebagian Terpenuhi', 'Terpenuhi'],
      kelompokUmur: ['Balita (0-5 th)', 'Anak (6-17 th)', 'Dewasa (18-59 th)', 'Lansia (>= 60 th)'],
      jenisDisabilitas: ['Tidak', 'Fisik', 'Intelektual', 'Mental', 'Sensorik', 'Ganda'],
      jenisKorban: ['Meninggal', 'Hilang', 'Luka Berat', 'Luka Ringan', 'Terdampak'],
      statusRawat: ['Rawat Inap', 'Rawat Jalan', 'Mandiri / Di Rumah', 'Meninggal'],
      jenisPosPengungsian: ['Pos Terpusat (Balai/Sekolah/Masjid)', 'Tenda Darurat', 'Rumah Kerabat / Mandiri'],
      kodeWilayahBantul: {
        SRANDAKAN: '34.02.01', SANDEN: '34.02.02', KRETEK: '34.02.03', PUNDONG: '34.02.04',
        BAMBANGLIPURO: '34.02.05', PANDAK: '34.02.06', BANTUL: '34.02.07', JETIS: '34.02.08',
        IMOGIRI: '34.02.09', DLINGO: '34.02.10', PLERET: '34.02.11', PIYUNGAN: '34.02.12',
        BANGUNTAPAN: '34.02.13', SEWON: '34.02.14', KASIHAN: '34.02.15', PAJANGAN: '34.02.16',
        SEDAYU: '34.02.17'
      },
      logistik: {}
    };

    var DEFAULT_MASTER_DAMPAK = [];

    var dbPromise = null;
    var isSyncing = false;
    var syncIntervalId = null;
    var lastQueueSnapshot = [];
    var rawApiCall = global.MrantasiAPI.call.bind(global.MrantasiAPI);

    // --- 1. INDEXEDDB LAYER ---
    function openOfflineDb() {
      if (dbPromise) return dbPromise;
      dbPromise = new Promise(function(resolve, reject) {
        if (!global.indexedDB) {
          reject(new Error('IndexedDB tidak tersedia'));
          return;
        }
        var req = global.indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = function(ev) {
          var db = ev.target.result;
          if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
            var ob = db.createObjectStore(STORE_OUTBOX, { keyPath: 'id' });
            ob.createIndex('createdAt', 'createdAt', { unique: false });
          }
          if (!db.objectStoreNames.contains(STORE_CACHE)) {
            db.createObjectStore(STORE_CACHE, { keyPath: 'key' });
          }
        };
        req.onsuccess = function(ev) { resolve(ev.target.result); };
        req.onerror = function(ev) {
          dbPromise = null;
          reject(ev.target.error || new Error('Gagal membuka IndexedDB'));
        };
      });
      return dbPromise;
    }

    function idbPut(storeName, valueObj) {
      return openOfflineDb().then(function(db) {
        return new Promise(function(resolve, reject) {
          var tx = db.transaction(storeName, 'readwrite');
          tx.objectStore(storeName).put(valueObj);
          tx.oncomplete = function() { resolve(valueObj); };
          tx.onerror = function(ev) { reject(ev.target.error); };
        });
      });
    }

    function idbGet(storeName, key) {
      return openOfflineDb().then(function(db) {
        return new Promise(function(resolve, reject) {
          var tx = db.transaction(storeName, 'readonly');
          var req = tx.objectStore(storeName).get(key);
          req.onsuccess = function() { resolve(req.result || null); };
          req.onerror = function(ev) { reject(ev.target.error); };
        });
      });
    }

    function idbGetAll(storeName) {
      return openOfflineDb().then(function(db) {
        return new Promise(function(resolve, reject) {
          var tx = db.transaction(storeName, 'readonly');
          var req = tx.objectStore(storeName).getAll();
          req.onsuccess = function() { resolve(req.result || []); };
          req.onerror = function(ev) { reject(ev.target.error); };
        });
      });
    }

    function idbDelete(storeName, key) {
      return openOfflineDb().then(function(db) {
        return new Promise(function(resolve, reject) {
          var tx = db.transaction(storeName, 'readwrite');
          tx.objectStore(storeName).delete(key);
          tx.oncomplete = function() { resolve(true); };
          tx.onerror = function(ev) { reject(ev.target.error); };
        });
      });
    }

    function isNetworkError(err) {
      if (navigator.onLine === false) return true;
      var msg = String((err && (err.message || err.name)) || err || '').toLowerCase();
      return (
        msg.indexOf('failed to fetch') > -1 ||
        msg.indexOf('networkerror') > -1 ||
        msg.indexOf('network request failed') > -1 ||
        msg.indexOf('load failed') > -1 ||
        msg.indexOf('timeout') > -1 ||
        msg.indexOf('aborterror') > -1 ||
        msg.indexOf('offline') > -1 ||
        msg.indexOf('internet') > -1 ||
        msg.indexOf('econnrefused') > -1 ||
        msg.indexOf('err_internet_disconnected') > -1 ||
        msg.indexOf('typeerror') > -1
      );
    }

    function isCacheableReadAction(act) {
      if (!act || NON_CACHEABLE_READS[act]) return false;
      return act.indexOf('get') === 0 || act.indexOf('list') === 0 || act.indexOf('load') === 0;
    }

    function buildReadCacheKey(action, args) {
      var userEmail = String(localStorage.getItem('user_email') || 'public').toLowerCase();
      var isPublicRead = (
        action === 'getMasterData' ||
        action === 'getPublicPortalInfografis' ||
        action === 'getApprovedLembagaOptions'
      );
      var extraArgs = isPublicRead ? args : args.slice(1);
      var argSig = '';
      try { argSig = JSON.stringify(extraArgs || []); } catch (e) { argSig = ''; }
      return userEmail + '::' + action + '::' + argSig.substring(0, 180);
    }

    function findLatestCachedByAction(action) {
      var userEmail = String(localStorage.getItem('user_email') || 'public').toLowerCase();
      var prefix = userEmail + '::' + action + '::';
      return idbGetAll(STORE_CACHE).then(function(rows) {
        var best = null;
        (rows || []).forEach(function(r) {
          if (!r || !r.data) return;
          if (r.action === action && String(r.key || '').indexOf(prefix) === 0) {
            if (!best || (r.ts || 0) > (best.ts || 0)) best = r;
          }
        });
        return best;
      }).catch(function() { return null; });
    }

    function findCachedLaporanById(laporanId) {
      var target = String(laporanId || '').trim();
      if (!target) return Promise.resolve(null);

      // Cek cache peta di sessionStorage lebih dulu (instan)
      try {
        var mc = global.MrantasiAPI.getMapCache ? global.MrantasiAPI.getMapCache() : null;
        if (mc && Array.isArray(mc.laporan)) {
          var hitMem = mc.laporan.find(function(l) { return l && String(l.id) === target; });
          if (hitMem) return Promise.resolve(hitMem);
        }
      } catch (e) {}

      // Cek cache IndexedDB (getAllDataUntukPeta / getMyPenugasan / getLaporanList)
      return Promise.all([
        findLatestCachedByAction('getAllDataUntukPeta'),
        findLatestCachedByAction('getMyPenugasan'),
        findLatestCachedByAction('getLaporanList')
      ]).then(function(hits) {
        var petaHit = hits[0] && hits[0].data && hits[0].data.data;
        if (petaHit && Array.isArray(petaHit.laporan)) {
          var f1 = petaHit.laporan.find(function(l) { return l && String(l.id) === target; });
          if (f1) return f1;
        }
        var tugasHit = hits[1] && hits[1].data && hits[1].data.data;
        if (Array.isArray(tugasHit)) {
          var f2 = tugasHit.find(function(t) { return t && (String(t.laporan_id) === target || (t.laporan && String(t.laporan.id) === target)); });
          if (f2) return f2.laporan || f2;
        }
        var lapHit = hits[2] && hits[2].data && hits[2].data.data;
        if (Array.isArray(lapHit)) {
          var f3 = lapHit.find(function(l) { return l && String(l.id) === target; });
          if (f3) return f3;
        }
        return null;
      }).catch(function() { return null; });
    }

    function findQueuedAssessmentByTarget(targetId) {
      var tid = String(targetId || '').trim();
      if (!tid) return Promise.resolve(null);
      return idbGetAll(STORE_OUTBOX).then(function(items) {
        var matches = (items || []).filter(function(it) {
          if (!it || (it.action !== 'saveAssessment' && it.action !== 'submitAssessment')) return false;
          var p = (it.args && it.args[1]) || {};
          var k = p.kejadian || {};
          return (
            String(p.laporan_id || p.laporanId || k.laporan_id || '') === tid ||
            String(p.assessment_id || p.assessmentId || k.id || '') === tid
          );
        }).sort(function(a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
        return matches[0] || null;
      }).catch(function() { return null; });
    }

    function buildOfflineCheckSessionResponse(token) {
      var savedToken = localStorage.getItem('session_token') || '';
      var savedRole = localStorage.getItem('user_role') || '';
      var savedEmail = localStorage.getItem('user_email') || '';
      if (!savedToken || !savedRole || (token && token !== savedToken)) {
        return { success: true, valid: false, offline: true, message: 'Belum ada sesi lokal tersimpan.' };
      }
      var boot = {};
      try {
        boot = JSON.parse(localStorage.getItem('mrantasi_user_bootstrap') || sessionStorage.getItem('mrantasi_user_bootstrap') || '{}') || {};
      } catch (e) {}
      return {
        success: true,
        valid: true,
        offline: true,
        data: {
          token: savedToken,
          userId: boot.userId || '',
          role: savedRole,
          email: savedEmail || boot.email || '',
          displayName: boot.displayName || savedEmail || 'Petugas MRANTASI',
          lembagaId: boot.lembagaId || null,
          anggotaId: boot.anggotaId || null
        }
      };
    }

    // Fallback cerdas saat baca offline belum ada di cache (mencegah error saat buka Form Assessment di mode pesawat)
    function buildOfflineReadFallback(action, args) {
      var masterCache = (global.MrantasiAPI.getMasterCache ? global.MrantasiAPI.getMasterCache() : null) || { jenisBencana: [], alamat: {} };
      var boot = {};
      var prof = {};
      try { boot = JSON.parse(localStorage.getItem('mrantasi_user_bootstrap') || '{}') || {}; } catch (e) {}
      try { prof = JSON.parse(localStorage.getItem('mrantasi_live_profile_v1') || '{}') || {}; } catch (e) {}
      var role = String(localStorage.getItem('user_role') || boot.role || '').toLowerCase();
      var defaultPetugas = String(prof.nama || boot.displayName || localStorage.getItem('user_email') || '').trim();

      if (action === 'getMasterData') {
        return Promise.resolve({ success: true, fromOfflineCache: true, offlineFallback: true, data: masterCache });
      }

      if (action === 'getActiveEventMode') {
        return Promise.resolve({ success: true, fromOfflineCache: true, offlineFallback: true, data: { active: false } });
      }

      if (action === 'getAssessmentMeta') {
        return Promise.resolve({
          success: true,
          fromOfflineCache: true,
          offlineFallback: true,
          data: Object.assign({}, DEFAULT_ASSESSMENT_META, {
            alamat: masterCache.alamat || {},
            jenisBencana: masterCache.jenisBencana || []
          })
        });
      }

      if (action === 'getMasterDampakKerusakan') {
        return Promise.resolve({ success: true, fromOfflineCache: true, offlineFallback: true, data: DEFAULT_MASTER_DAMPAK });
      }

      if (action === 'getStatusKesiapan') {
        return Promise.resolve({
          success: true,
          fromOfflineCache: true,
          offlineFallback: true,
          data: {
            status: 'tidak_siaga',
            isSiaga: false,
            estPersonelSiaga: parseInt(prof.est_personel_siaga, 10) || 0,
            totalAnggotaSiaga: parseInt(prof.total_anggota_siaga, 10) || 0,
            siagaCatatan: prof.siaga_catatan || ''
          }
        });
      }

      if (action === 'getCurrentUserInfo') {
        return Promise.resolve({
          success: true,
          fromOfflineCache: true,
          offlineFallback: true,
          data: {
            email: localStorage.getItem('user_email') || '',
            role: role,
            displayName: boot.displayName || prof.lembaga_nama || 'Petugas MRANTASI',
            lembagaId: boot.lembagaId || prof.lembaga_id || '',
            lembaga: {
              id: boot.lembagaId || prof.lembaga_id || '',
              nama: prof.lembaga_nama || boot.displayName || 'Lembaga',
              kategori_lembaga: prof.kategori_lembaga || 'Komrel-PB',
              logo_url: prof.logo_url || ''
            }
          }
        });
      }

      if (action === 'getAllDataUntukPeta') {
        var mc = (global.MrantasiAPI.getMapCache ? global.MrantasiAPI.getMapCache() : null) || { laporan: [], lembaga: [], anggotaSiaga: [] };
        return Promise.resolve({ success: true, fromOfflineCache: true, offlineFallback: true, data: mc });
      }

      // Pembuka Form Assessment (baik Mode Mandiri 'NEW' maupun berdasarkan Tiket/ID)
      if (/^getAssessment/i.test(action) && !/List|Meta|Stats|Rekap|Summary/i.test(action)) {
        var rawTarget = args[1];
        var targetId = '';
        if (typeof rawTarget === 'string' || typeof rawTarget === 'number') {
          targetId = String(rawTarget).trim();
        } else if (rawTarget && typeof rawTarget === 'object') {
          targetId = String(rawTarget.laporan_id || rawTarget.laporanId || rawTarget.assessment_id || rawTarget.assessmentId || rawTarget.id || '').trim();
        }

        var isNewStandalone = (!targetId || targetId.toUpperCase() === 'NEW' || targetId.toUpperCase() === 'MANDIRI');
        var isReadOnly = (role === 'pimpinan');

        if (isNewStandalone) {
          return Promise.resolve({
            success: true,
            fromOfflineCache: true,
            offlineFallback: true,
            data: {
              exists: false,
              isStandalone: true,
              readOnly: isReadOnly,
              canAccessRescue: true,
              laporan: null,
              kejadian: {
                id: '',
                laporan_id: '',
                petugas_assessment: defaultPetugas,
                foto_pasca_list: []
              },
              kerusakan: [],
              korban: [],
              pengungsian: [],
              kebutuhanUmum: [],
              kejadianIndukOptions: { list: [], suggestedNewId: '' }
            }
          });
        }

        return Promise.all([
          findQueuedAssessmentByTarget(targetId),
          findCachedLaporanById(targetId)
        ]).then(function(pair) {
          var queued = pair[0];
          var lap = pair[1];
          if (queued && queued.args && queued.args[1]) {
            var qp = queued.args[1];
            var qKej = Object.assign({}, qp.kejadian || {});
            qKej.id = qKej.id || String(qp.assessment_id || qp.assessmentId || ('OFF-ASM-' + String(queued.id).slice(-4)));
            qKej.laporan_id = qKej.laporan_id || String(qp.laporan_id || qp.laporanId || (lap ? lap.id : targetId));
            qKej.foto_pasca_list = Array.isArray(qp.fotoPasca) ? qp.fotoPasca : (Array.isArray(qKej.foto_pasca_list) ? qKej.foto_pasca_list : []);
            if (!qKej.petugas_assessment) qKej.petugas_assessment = defaultPetugas;
            return {
              success: true,
              fromOfflineCache: true,
              offlineFallback: true,
              offlineQueued: true,
              data: {
                exists: true,
                isStandalone: !lap && !qKej.laporan_id,
                readOnly: isReadOnly,
                canAccessRescue: true,
                laporan: lap || null,
                kejadian: qKej,
                kerusakan: Array.isArray(qp.kerusakan) ? qp.kerusakan : [],
                korban: Array.isArray(qp.korban) ? qp.korban : [],
                pengungsian: Array.isArray(qp.pengungsian) ? qp.pengungsian : [],
                kebutuhanUmum: Array.isArray(qp.kebutuhanUmum) ? qp.kebutuhanUmum : [],
                kejadianIndukOptions: { list: [], suggestedNewId: '' }
              }
            };
          }

          return {
            success: true,
            fromOfflineCache: true,
            offlineFallback: true,
            data: {
              exists: false,
              isStandalone: !lap,
              readOnly: isReadOnly,
              canAccessRescue: true,
              laporan: lap || null,
              kejadian: {
                id: '',
                laporan_id: lap ? String(lap.id) : (targetId.toUpperCase().indexOf('ASM-') === 0 ? '' : targetId),
                petugas_assessment: defaultPetugas,
                rumpun_layanan: (lap && lap.rumpun_layanan) || 'bencana',
                klasifikasi_bnpb: (lap && (lap.jenisBencana || lap.jenis_bencana_nama)) || '',
                nama_kejadian: (lap && (lap.sub_jenis || lap.jenisBencana || lap.jenis_bencana_nama)) || '',
                kapanewon: (lap && lap.kapanewon) || '',
                kelurahan: (lap && lap.kelurahan) || '',
                kampung_titik_kenal: (lap && lap.alamat) || '',
                lat: (lap && lap.lat) || '',
                lng: (lap && lap.lng) || '',
                kronologi_ringkas: (lap && lap.deskripsi) || '',
                foto_pasca_list: []
              },
              kerusakan: [],
              korban: [],
              pengungsian: [],
              kebutuhanUmum: [],
              kejadianIndukOptions: { list: [], suggestedNewId: '' }
            }
          };
        });
      }

      return Promise.resolve({
        success: true,
        fromOfflineCache: true,
        offlineFallback: true,
        data: []
      });
    }

    function countPhotosInPayload(action, args) {
      var count = 0;
      try {
        if (action === 'submitLaporan' && args[0] && Array.isArray(args[0].photos)) {
          count = args[0].photos.filter(Boolean).length;
        } else if (action === 'submitLaporanCepat' && args[0] && args[0].fotoBase64) {
          count = 1;
        } else if ((action === 'saveAssessment' || action === 'submitAssessment') && args[1]) {
          var p = args[1];
          if (Array.isArray(p.fotoPasca)) count += p.fotoPasca.length;
          if (Array.isArray(p.kerusakan)) p.kerusakan.forEach(function(k) { if (k && Array.isArray(k.foto_list)) count += k.foto_list.length; });
          if (Array.isArray(p.pengungsian)) p.pengungsian.forEach(function(ps) { if (ps && Array.isArray(ps.foto_list)) count += ps.foto_list.length; });
        }
      } catch (e) {}
      return count;
    }

    function buildItemDetailSummary(action, args) {
      try {
        if (action === 'submitLaporan' && args[0]) {
          return (args[0].subJenis || args[0].rumpunLayanan || 'Laporan') + (args[0].kapanewon ? (' • Kap. ' + args[0].kapanewon) : '');
        }
        if (action === 'submitLaporanCepat') {
          return 'Darurat Kebakaran' + (args[0] && args[0].kapanewon ? (' • Kap. ' + args[0].kapanewon) : '');
        }
        if ((action === 'saveAssessment' || action === 'submitAssessment') && args[1]) {
          var k = args[1].kejadian || {};
          return (k.klasifikasi_bnpb || 'Kaji Cepat') + (k.kapanewon ? (' • Kap. ' + k.kapanewon) : '');
        }
        if (action === 'updateStatusPenugasan') {
          return 'ID ' + (args[1] || '-') + ' → ' + String(args[2] || '').toUpperCase();
        }
        if (action === 'updateStatusKesiapan' || action === 'updateMyAnggotaKesiapan') {
          return 'Status: ' + String(args[1] || '').toUpperCase();
        }
        if (action === 'checkinOpenCallRelawan' && args[1]) {
          return 'Open Call ' + (args[1].open_call_id || '');
        }
      } catch (e) {}
      return '';
    }

    function buildOptimisticOfflineResponse(action, args, queueId) {
      var shortTag = String(queueId || '').slice(-4);
      var nowIso = new Date().toISOString();

      if (action === 'submitLaporan') {
        var tempLap = 'OFF-LP-' + shortTag;
        return {
          success: true,
          offlineQueued: true,
          message: 'Tersimpan lokal di HP (' + tempLap + '). Akan otomatis terkirim saat sinyal kembali.',
          data: {
            laporanId: tempLap,
            id: tempLap,
            rumpunLayanan: (args[0] && args[0].rumpunLayanan) || 'bencana',
            prioritas: 'tinggi',
            fotoUrls: [],
            offlineQueued: true
          }
        };
      }
      if (action === 'submitLaporanCepat') {
        var tempKb = 'OFF-KB-' + shortTag;
        return {
          success: true,
          offlineQueued: true,
          message: 'Tersimpan lokal di HP (' + tempKb + '). Akan langsung terkirim saat sinyal kembali.',
          data: {
            laporanId: tempKb,
            id: tempKb,
            fotoUrl: '',
            jenisBencana: 'Kebakaran',
            rumpunLayanan: 'kebakaran',
            offlineQueued: true
          }
        };
      }
      if (action === 'saveAssessment' || action === 'submitAssessment') {
        var p = args[1] || {};
        var tempAsm = String(p.assessment_id || p.assessmentId || (p.kejadian && p.kejadian.id) || ('OFF-ASM-' + shortTag));
        var lapId = String(p.laporan_id || p.laporanId || (p.kejadian && p.kejadian.laporan_id) || '');
        return {
          success: true,
          offlineQueued: true,
          message: 'Kaji Cepat & foto tersimpan lokal (' + tempAsm + '). Otomatis tersinkron saat sinyal kembali.',
          data: {
            id: tempAsm,
            assessmentId: tempAsm,
            laporan_id: lapId,
            laporanId: lapId,
            createdTicketId: '',
            kode_kib: '',
            status_validasi: 'draf_lapangan',
            status_threshold: 'OFFLINE_QUEUED',
            masuk_dibi: false,
            alasan_dibi: 'Tersimpan lokal — menunggu sinyal untuk sinkronisasi otomatis',
            offlineQueued: true
          }
        };
      }
      if (action === 'updateStatusPenugasan') {
        var st = String(args[2] || '').toLowerCase();
        return {
          success: true,
          offlineQueued: true,
          message: 'Progres tugas (' + st.toUpperCase() + ') tersimpan lokal dan akan otomatis terkirim saat online.',
          data: {
            id: args[1],
            status_tugas: st,
            laporanClosed: false,
            autoSiagaActivated: (st === 'diterima' || st === 'otw'),
            offlineQueued: true
          }
        };
      }
      if (action === 'updateStatusKesiapan') {
        var isS = String(args[1] || '').toLowerCase() === 'siaga';
        return {
          success: true,
          offlineQueued: true,
          message: 'Status siaga lembaga tersimpan lokal (otomatis sinkron saat online).',
          data: { status: isS ? 'siaga' : 'tidak_siaga', isSiaga: isS, timestamp: nowIso, offlineQueued: true }
        };
      }
      if (action === 'updateMyAnggotaKesiapan') {
        var isSA = String(args[1] || '').toLowerCase() === 'siaga';
        return {
          success: true,
          offlineQueued: true,
          message: 'Status siaga pribadi tersimpan lokal (otomatis sinkron saat online).',
          data: { status_siaga: isSA ? 'siaga' : 'tidak_siaga', is_siaga: isSA, siaga_updated_at: nowIso, siaga_catatan: args[2] || '', ttl_hours: 12, offlineQueued: true }
        };
      }
      return {
        success: true,
        offlineQueued: true,
        message: 'Data tersimpan lokal dan akan otomatis terkirim saat sinyal kembali.',
        data: { offlineQueued: true, queueId: queueId }
      };
    }

    function enqueueOfflineAction(action, args) {
      var meta = QUEUEABLE_ACTIONS[action] || { label: action, hasToken: true };
      var queueId = 'Q-' + Date.now() + '-' + Math.floor(1000 + Math.random() * 9000);
      var item = {
        id: queueId,
        action: action,
        args: args,
        label: meta.label,
        detail: buildItemDetailSummary(action, args),
        photoCount: countPhotosInPayload(action, args),
        hasToken: !!meta.hasToken,
        userEmail: localStorage.getItem('user_email') || '',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        retries: 0,
        status: 'pending',
        lastError: ''
      };

      return idbPut(STORE_OUTBOX, item).then(function() {
        refreshOfflineIndicatorAndDrawer();
        return buildOptimisticOfflineResponse(action, args, queueId);
      });
    }

    // --- 2. AUTO-SYNC ENGINE (FIFO SEKUENSIAL) ---
    function syncOutboxQueue(manualTrigger) {
      if (isSyncing) return Promise.resolve({ synced: 0, failed: 0, remaining: lastQueueSnapshot.length });
      if (navigator.onLine === false) {
        refreshOfflineIndicatorAndDrawer();
        if (manualTrigger && typeof global.showToast === 'function') {
          global.showToast('Masih offline. Data tetap aman di HP dan akan terkirim saat sinyal kembali.', 'info');
        }
        return Promise.resolve({ synced: 0, failed: 0, remaining: lastQueueSnapshot.length });
      }

      isSyncing = true;
      updateOfflineIndicatorUI(true);

      return idbGetAll(STORE_OUTBOX).then(function(items) {
        var targets = (items || [])
          .filter(function(it) { return it.status === 'pending' || (manualTrigger && it.status === 'failed'); })
          .sort(function(a, b) { return (a.createdAt || 0) - (b.createdAt || 0); });

        if (targets.length === 0) {
          isSyncing = false;
          refreshOfflineIndicatorAndDrawer();
          return { synced: 0, failed: 0, remaining: 0 };
        }

        var synced = 0;
        var failed = 0;
        var networkDropped = false;

        var runNext = function(idx) {
          if (idx >= targets.length || networkDropped) {
            isSyncing = false;
            return refreshOfflineIndicatorAndDrawer().then(function(remainingItems) {
              if (synced > 0) {
                if (typeof global.showToast === 'function') {
                  global.showToast(synced + ' data lapangan offline berhasil disinkronkan.', 'success', 'Sinkronisasi Selesai');
                }
                try {
                  global.dispatchEvent(new CustomEvent('mrantasi:offline-synced', {
                    detail: { syncedCount: synced, failedCount: failed, remaining: remainingItems.length }
                  }));
                } catch (ce) {}
              } else if (manualTrigger && failed > 0 && typeof global.showToast === 'function') {
                global.showToast(failed + ' data perlu dicek pada daftar Antrean Offline.', 'warning');
              }
              return { synced: synced, failed: failed, remaining: remainingItems.length };
            });
          }

          var item = targets[idx];
          item.status = 'syncing';
          item.updatedAt = Date.now();
          var sendArgs = Array.isArray(item.args) ? item.args.slice() : [];

          if (item.hasToken && sendArgs.length > 0) {
            var latestTok = localStorage.getItem('session_token') || '';
            var curEmail = localStorage.getItem('user_email') || '';
            if (latestTok && (!item.userEmail || item.userEmail === curEmail)) {
              sendArgs[0] = latestTok;
            }
          }

          return idbPut(STORE_OUTBOX, item)
            .then(function() {
              return rawApiCall.apply(null, [item.action].concat(sendArgs));
            })
            .then(function(res) {
              if (res && res.success) {
                synced++;
                return idbDelete(STORE_OUTBOX, item.id);
              }
              failed++;
              item.status = 'failed';
              item.retries = (item.retries || 0) + 1;
              item.lastError = (res && res.message) ? String(res.message) : 'Ditolak oleh server';
              item.updatedAt = Date.now();
              return idbPut(STORE_OUTBOX, item);
            })
            .catch(function(err) {
              if (isNetworkError(err)) {
                networkDropped = true;
                item.status = 'pending';
                item.lastError = 'Menunggu sinyal stabil...';
                item.updatedAt = Date.now();
                return idbPut(STORE_OUTBOX, item);
              }
              failed++;
              item.status = 'failed';
              item.retries = (item.retries || 0) + 1;
              item.lastError = String((err && err.message) || err || 'Gagal sinkron');
              item.updatedAt = Date.now();
              return idbPut(STORE_OUTBOX, item);
            })
            .then(function() {
              return runNext(idx + 1);
            });
        };

        return runNext(0);
      }).catch(function() {
        isSyncing = false;
        refreshOfflineIndicatorAndDrawer();
        return { synced: 0, failed: 0, remaining: 0 };
      });
    }

    // --- 3. AUTO PRE-WARM CACHE SAAT ONLINE (SIAPKAN FORM ASSESSMENT SEBELUM MASUK BLANK SPOT) ---
    function prewarmOfflineBundle(force) {
      if (navigator.onLine === false) return Promise.resolve(false);
      var tok = localStorage.getItem('session_token') || '';
      var role = String(localStorage.getItem('user_role') || '').toLowerCase();
      if (!tok || (role !== 'relawan' && role !== 'anggota' && role !== 'admin')) return Promise.resolve(false);

      try {
        var lastTs = parseInt(localStorage.getItem(PREWARM_TS_KEY) || '0', 10) || 0;
        if (!force && (Date.now() - lastTs) < PREWARM_TTL_MS) return Promise.resolve(false);
        localStorage.setItem(PREWARM_TS_KEY, String(Date.now()));
      } catch (e) {}

      var tasks = [
        ['getMasterData', []],
        ['getAssessmentMeta', [tok]],
        ['getMasterDampakKerusakan', [tok]],
        ['getActiveKejadianIndukOptions', [tok]]
      ];

      var step = function(i) {
        if (i >= tasks.length || navigator.onLine === false) return Promise.resolve(true);
        var t = tasks[i];
        return global.MrantasiAPI.call.apply(global.MrantasiAPI, [t[0]].concat(t[1]))
          .catch(function() {})
          .then(function() { return step(i + 1); });
      };
      return step(0);
    }

    // --- 4. INTERCEPTOR MrantasiAPI.call ---
    global.MrantasiAPI.call = function(action) {
      var args = Array.prototype.slice.call(arguments, 1);
      var act = String(action || '').trim();

      // A. Cek sesi offline (petugas tetap bisa masuk tanpa sinyal/kuota)
      if (act === 'checkSession') {
        if (navigator.onLine === false) {
          return Promise.resolve(buildOfflineCheckSessionResponse(args[0]));
        }
        return rawApiCall.apply(null, [act].concat(args)).catch(function(err) {
          if (isNetworkError(err)) return buildOfflineCheckSessionResponse(args[0]);
          throw err;
        });
      }

      // B. Aksi penulisan (Write) -> Antrekan ke IndexedDB Outbox saat offline/putus jaringan
      if (QUEUEABLE_ACTIONS[act]) {
        return rawApiCall.apply(null, [act].concat(args)).catch(function(err) {
          if (isNetworkError(err)) {
            return enqueueOfflineAction(act, args);
          }
          throw err;
        });
      }

      // C. Semua aksi baca (get* / list* / load*) -> Otomatis cache IndexedDB + Smart Fallback Offline
      if (isCacheableReadAction(act)) {
        var cKey = buildReadCacheKey(act, args);

        var resolveFromOfflineStore = function() {
          return idbGet(STORE_CACHE, cKey).then(function(hit) {
            if (hit && hit.data) {
              return Object.assign({}, hit.data, { fromOfflineCache: true, cachedAt: hit.ts });
            }
            // Untuk aksi tanpa ID unik per baris, coba cari snapshot terakhir aksi yang sama
            if (!/^getAssessment(By|For|Detail|Data)?$/i.test(act)) {
              return findLatestCachedByAction(act).then(function(anyHit) {
                if (anyHit && anyHit.data) {
                  return Object.assign({}, anyHit.data, { fromOfflineCache: true, cachedAt: anyHit.ts });
                }
                return buildOfflineReadFallback(act, args);
              });
            }
            return buildOfflineReadFallback(act, args);
          }).catch(function() {
            return buildOfflineReadFallback(act, args);
          });
        };

        if (navigator.onLine === false) {
          return resolveFromOfflineStore();
        }

        return rawApiCall.apply(null, [act].concat(args))
          .then(function(res) {
            if (res && res.success) {
              idbPut(STORE_CACHE, { key: cKey, action: act, data: res, ts: Date.now() }).catch(function() {});
              if (act === 'getMasterData' && res.data && global.MrantasiAPI.setMasterCache) {
                global.MrantasiAPI.setMasterCache(res.data);
              }
            }
            return res;
          })
          .catch(function(err) {
            if (isNetworkError(err)) {
              return resolveFromOfflineStore();
            }
            throw err;
          });
      }

      // D. Aksi lain diteruskan langsung
      return rawApiCall.apply(null, [act].concat(args));
    };

    // --- 5. TANDA MIKRO OFFLINE (TANPA BANNER MENGGANGGU) + DRAWER ANTREAN ---
    function esc(s) {
      return String(s === null || s === undefined ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
    }

    function fmtTime(ts) {
      try {
        return new Date(ts).toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
      } catch (e) { return '-'; }
    }

    function injectOfflineStyles() {
      var oldBanner = document.getElementById('mrantasiOfflineBanner');
      if (oldBanner && oldBanner.parentNode) oldBanner.parentNode.removeChild(oldBanner);

      if (document.getElementById('mrOfflineMicroStyle')) return;
      var st = document.createElement('style');
      st.id = 'mrOfflineMicroStyle';
      st.textContent = `
        /* Tanda mikro non-mengganggu di tepi atas tengah (pengganti banner offline) */
        #mrantasiOfflineIndicator {
          display: none;
          position: fixed;
          top: calc(6px + env(safe-area-inset-top, 0px));
          left: 50%;
          transform: translateX(-50%);
          z-index: 1380;
          height: 22px;
          padding: 0 9px;
          border-radius: 999px;
          background: rgba(15, 23, 42, 0.78);
          backdrop-filter: blur(6px);
          -webkit-backdrop-filter: blur(6px);
          color: #f8fafc;
          border: 1px solid rgba(251, 146, 60, 0.55);
          box-shadow: 0 2px 8px rgba(15, 23, 42, 0.24);
          font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
          font-size: 10.5px;
          font-weight: 700;
          letter-spacing: 0.01em;
          align-items: center;
          gap: 5px;
          cursor: pointer;
          opacity: 0.9;
          user-select: none;
        }
        #mrantasiOfflineIndicator.visible { display: inline-flex; }
        #mrantasiOfflineIndicator.state-syncing { background: rgba(30, 58, 138, 0.86); border-color: rgba(96, 165, 250, 0.7); }
        #mrantasiOfflineIndicator.state-failed { background: rgba(127, 29, 29, 0.88); border-color: rgba(248, 113, 113, 0.75); }
        .mr-micro-dot {
          width: 6px;
          height: 6px;
          border-radius: 50%;
          background: #f59e0b;
          flex-shrink: 0;
        }
        #mrantasiOfflineIndicator.state-syncing .mr-micro-dot {
          background: #60a5fa;
          animation: mrMicroPulse 1.2s ease-in-out infinite;
        }
        #mrantasiOfflineIndicator.state-failed .mr-micro-dot { background: #fca5a5; }
        @keyframes mrMicroPulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }

        .mr-outbox-bd {
          display: none;
          position: fixed;
          inset: 0;
          z-index: 200060;
          background: rgba(9, 19, 34, 0.68);
          backdrop-filter: blur(4px);
          align-items: flex-end;
          justify-content: center;
          font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
        }
        .mr-outbox-bd.open { display: flex; }
        @media (min-width: 600px) { .mr-outbox-bd { align-items: center; padding: 16px; } }
        .mr-outbox-sheet {
          width: 100%;
          max-width: 480px;
          max-height: 82dvh;
          background: #ffffff;
          color: #0f172a;
          border-radius: 20px 20px 0 0;
          box-shadow: 0 -14px 40px rgba(15, 23, 42, 0.34);
          display: flex;
          flex-direction: column;
          overflow: hidden;
        }
        @media (min-width: 600px) { .mr-outbox-sheet { border-radius: 16px; } }
        .mr-outbox-head {
          padding: 13px 16px;
          background: #0f172a;
          color: #ffffff;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
        }
        .mr-outbox-head h4 { margin: 0; font-size: 14.5px; font-weight: 800; }
        .mr-outbox-close {
          width: 30px; height: 30px; border-radius: 8px; border: none;
          background: rgba(255,255,255,0.16); color: #ffffff; font-weight: 800; cursor: pointer;
        }
        .mr-outbox-body {
          padding: 12px 14px;
          overflow-y: auto;
          flex: 1;
          display: flex;
          flex-direction: column;
          gap: 9px;
        }
        .mr-outbox-item {
          padding: 10px 12px;
          border-radius: 12px;
          border: 1px solid #e2e8f0;
          background: #f8fafc;
        }
        .mr-outbox-item.failed { border-color: #fecaca; background: #fef2f2; }
        .mr-outbox-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
        .mr-outbox-lbl { font-size: 13px; font-weight: 800; color: #0f172a; }
        .mr-outbox-badge {
          padding: 2px 8px; border-radius: 999px; font-size: 10.5px; font-weight: 800;
          background: #ffedd5; color: #9a3412;
        }
        .mr-outbox-item.failed .mr-outbox-badge { background: #fee2e2; color: #b91c1c; }
        .mr-outbox-meta { font-size: 11.5px; color: #475569; margin-top: 3px; line-height: 1.4; }
        .mr-outbox-err { font-size: 11.5px; color: #b91c1c; margin-top: 4px; font-weight: 600; }
        .mr-outbox-actions { display: flex; gap: 6px; margin-top: 8px; }
        .mr-outbox-btn {
          height: 32px; padding: 0 11px; border-radius: 8px; border: 1px solid #cbd5e1;
          background: #ffffff; color: #1e293b; font-family: inherit; font-size: 11.5px; font-weight: 700; cursor: pointer;
        }
        .mr-outbox-btn.danger { color: #dc2626; border-color: #fecaca; background: #fff5f5; }
        .mr-outbox-foot {
          padding: 11px 14px calc(12px + env(safe-area-inset-bottom, 0px));
          border-top: 1px solid #e2e8f0;
          background: #f8fafc;
          display: flex;
          gap: 8px;
        }
        .mr-outbox-sync-btn {
          flex: 1; height: 40px; border-radius: 10px; border: none;
          background: linear-gradient(135deg, #f97316, #ea580c); color: #ffffff;
          font-family: inherit; font-size: 13px; font-weight: 800; cursor: pointer;
        }
        .mr-outbox-sync-btn:disabled { opacity: 0.55; cursor: not-allowed; }
      `;
      document.head.appendChild(st);
    }

    function ensureIndicatorDom() {
      if (!document.body) return null;
      injectOfflineStyles();
      var el = document.getElementById('mrantasiOfflineIndicator');
      if (!el) {
        el = document.createElement('button');
        el.type = 'button';
        el.id = 'mrantasiOfflineIndicator';
        el.setAttribute('aria-label', 'Status Offline dan Antrean Sinkronisasi');
        el.innerHTML = '<span class="mr-micro-dot"></span><span id="mrMicroTxt">Offline</span>';
        el.addEventListener('click', openOutboxDrawer);
        document.body.appendChild(el);
      }
      return el;
    }

    function ensureDrawerDom() {
      if (!document.body) return null;
      injectOfflineStyles();
      var bd = document.getElementById('mrOutboxDrawerBd');
      if (!bd) {
        bd = document.createElement('div');
        bd.id = 'mrOutboxDrawerBd';
        bd.className = 'mr-outbox-bd modal-overlay';
        bd.innerHTML =
          '<div class="mr-outbox-sheet" onclick="event.stopPropagation()">' +
            '<div class="mr-outbox-head">' +
              '<h4 id="mrOutboxTitle">Antrean Sinkronisasi Offline</h4>' +
              '<button type="button" class="mr-outbox-close" id="mrOutboxClose">✕</button>' +
            '</div>' +
            '<div class="mr-outbox-body" id="mrOutboxList"></div>' +
            '<div class="mr-outbox-foot">' +
              '<button type="button" class="mr-outbox-sync-btn" id="mrOutboxSyncNow">Sinkronkan Sekarang</button>' +
            '</div>' +
          '</div>';
        bd.addEventListener('click', closeOutboxDrawer);
        document.body.appendChild(bd);
        document.getElementById('mrOutboxClose').addEventListener('click', closeOutboxDrawer);
        document.getElementById('mrOutboxSyncNow').addEventListener('click', function() {
          syncOutboxQueue(true);
        });
      }
      return bd;
    }

    function openOutboxDrawer() {
      var bd = ensureDrawerDom();
      if (!bd) return;
      renderOutboxDrawer();
      bd.classList.add('open');
    }

    function closeOutboxDrawer() {
      var bd = document.getElementById('mrOutboxDrawerBd');
      if (bd) bd.classList.remove('open');
    }

    function renderOutboxDrawer() {
      var listEl = document.getElementById('mrOutboxList');
      var btnSync = document.getElementById('mrOutboxSyncNow');
      if (!listEl) return;

      var items = lastQueueSnapshot.slice().sort(function(a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
      if (btnSync) {
        btnSync.disabled = isSyncing || items.length === 0 || navigator.onLine === false;
        btnSync.textContent = isSyncing
          ? 'Menyinkronkan...'
          : (navigator.onLine === false ? 'Menunggu Sinyal Internet...' : 'Sinkronkan Sekarang (' + items.length + ')');
      }

      if (items.length === 0) {
        listEl.innerHTML =
          '<div style="text-align:center;padding:24px 12px;color:#475569;font-size:13px;">' +
            (navigator.onLine === false
              ? '<strong>Aplikasi berjalan dalam mode Offline.</strong><br>Kaji Cepat, laporan, & progres tugas otomatis tersimpan aman di HP dan langsung terkirim saat sinyal kembali.'
              : '<strong>Semua data sudah tersinkron.</strong><br>Tidak ada antrean tertunda di perangkat ini.') +
          '</div>';
        return;
      }

      listEl.innerHTML = items.map(function(it) {
        var isFail = it.status === 'failed';
        var stLbl = it.status === 'syncing' ? 'Mengirim...' : (isFail ? 'Gagal' : 'Menunggu Sinyal');
        return (
          '<div class="mr-outbox-item' + (isFail ? ' failed' : '') + '">' +
            '<div class="mr-outbox-top">' +
              '<span class="mr-outbox-lbl">' + esc(it.label) + '</span>' +
              '<span class="mr-outbox-badge">' + esc(stLbl) + '</span>' +
            '</div>' +
            '<div class="mr-outbox-meta">' +
              (it.detail ? esc(it.detail) + '<br>' : '') +
              'Dicatat: ' + esc(fmtTime(it.createdAt)) +
              (it.photoCount > 0 ? (' • ' + it.photoCount + ' foto') : '') +
            '</div>' +
            (it.lastError ? '<div class="mr-outbox-err">Info: ' + esc(it.lastError) + '</div>' : '') +
            '<div class="mr-outbox-actions">' +
              '<button type="button" class="mr-outbox-btn" data-ob-retry="' + esc(it.id) + '">Kirim Ulang</button>' +
              '<button type="button" class="mr-outbox-btn danger" data-ob-del="' + esc(it.id) + '">Hapus</button>' +
            '</div>' +
          '</div>'
        );
      }).join('');

      listEl.querySelectorAll('[data-ob-retry]').forEach(function(b) {
        b.addEventListener('click', function() {
          var qid = b.getAttribute('data-ob-retry');
          idbGet(STORE_OUTBOX, qid).then(function(rec) {
            if (!rec) return;
            rec.status = 'pending';
            rec.lastError = '';
            return idbPut(STORE_OUTBOX, rec);
          }).then(function() {
            return syncOutboxQueue(true);
          });
        });
      });

      listEl.querySelectorAll('[data-ob-del]').forEach(function(b) {
        b.addEventListener('click', function() {
          var qid = b.getAttribute('data-ob-del');
          if (!confirm('Hapus data ini dari Antrean Offline?')) return;
          idbDelete(STORE_OUTBOX, qid).then(refreshOfflineIndicatorAndDrawer);
        });
      });
    }

    function updateOfflineIndicatorUI(syncActive) {
      var el = ensureIndicatorDom();
      if (!el) return;
      var txt = document.getElementById('mrMicroTxt');

      var offline = (navigator.onLine === false);
      var total = lastQueueSnapshot.length;
      var failedCnt = lastQueueSnapshot.filter(function(x) { return x.status === 'failed'; }).length;

      el.classList.remove('visible', 'state-syncing', 'state-failed');

      if (!offline && total === 0 && !syncActive) return;

      el.classList.add('visible');
      if (syncActive) {
        el.classList.add('state-syncing');
        if (txt) txt.textContent = 'Sync ' + total;
      } else if (failedCnt > 0) {
        el.classList.add('state-failed');
        if (txt) txt.textContent = failedCnt + ' gagal';
      } else if (offline) {
        if (txt) txt.textContent = total > 0 ? ('Offline · ' + total) : 'Offline';
      } else if (total > 0) {
        if (txt) txt.textContent = 'Antrean · ' + total;
      }
    }

    function refreshOfflineIndicatorAndDrawer() {
      return idbGetAll(STORE_OUTBOX).then(function(items) {
        lastQueueSnapshot = items || [];
        updateOfflineIndicatorUI(isSyncing);
        var bd = document.getElementById('mrOutboxDrawerBd');
        if (bd && bd.classList.contains('open')) renderOutboxDrawer();
        return lastQueueSnapshot;
      }).catch(function() {
        updateOfflineIndicatorUI(isSyncing);
        return [];
      });
    }

    // --- 6. LIFECYCLE & AUTO-SYNC ---
    function bootOfflineEngine() {
      refreshOfflineIndicatorAndDrawer().then(function(items) {
        if (navigator.onLine !== false) {
          if (items.some(function(x) { return x.status === 'pending'; })) {
            setTimeout(function() { syncOutboxQueue(false); }, 1500);
          }
          setTimeout(function() { prewarmOfflineBundle(false); }, 3500);
        }
      });

      global.addEventListener('online', function() {
        refreshOfflineIndicatorAndDrawer();
        setTimeout(function() { syncOutboxQueue(false); }, 1000);
        setTimeout(function() { prewarmOfflineBundle(false); }, 4000);
      });

      global.addEventListener('offline', function() {
        refreshOfflineIndicatorAndDrawer();
      });

      document.addEventListener('visibilitychange', function() {
        if (!document.hidden && navigator.onLine !== false) {
          refreshOfflineIndicatorAndDrawer().then(function(items) {
            if (items.some(function(x) { return x.status === 'pending'; })) syncOutboxQueue(false);
          });
        }
      });

      if (global.Capacitor && global.Capacitor.Plugins && global.Capacitor.Plugins.App) {
        try {
          global.Capacitor.Plugins.App.addListener('appStateChange', function(st) {
            if (st && st.isActive && navigator.onLine !== false) {
              setTimeout(function() { syncOutboxQueue(false); }, 1200);
            }
          });
        } catch (e) {}
      }

      if (!syncIntervalId) {
        syncIntervalId = setInterval(function() {
          if (navigator.onLine !== false && !isSyncing && lastQueueSnapshot.some(function(x) { return x.status === 'pending'; })) {
            syncOutboxQueue(false);
          }
        }, 30000);
      }
    }

    global.MrantasiAPI.offline = {
      syncNow: function() { return syncOutboxQueue(true); },
      getQueue: function() { return idbGetAll(STORE_OUTBOX); },
      openDrawer: openOutboxDrawer,
      closeDrawer: closeOutboxDrawer,
      refresh: refreshOfflineIndicatorAndDrawer,
      prewarm: function() { return prewarmOfflineBundle(true); }
    };

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', bootOfflineEngine);
    } else {
      bootOfflineEngine();
    }
  })();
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
    if (url.indexOf('thumbnail?id=') > -1) return url;
    var m =
      url.match(/\/file\/d\/([^\/\?]+)/) ||
      url.match(/lh3\.googleusercontent\.com\/d\/([^\/\?=]+)/) ||
      url.match(/[?&]id=([^&]+)/);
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
    var size = isMyHq ? 23 : 20;
    var cat = CAT_MAP[l.kategori_lembaga] || CAT_MAP['Komrel-PB'];
    var logoUrl = toDriveThumb(l.logo_url || '');

    var inner = logoUrl
      ? '<img src="' + escAttr(logoUrl) + '" referrerpolicy="no-referrer" class="mpin-org-img" alt="Logo" onerror="MrantasiMarkers.onLogoErr(this,\'' + cat.bgClass + '\',\'' + cat.icon + '\')" />'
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
      ? '<img src="' + escAttr(foto) + '" referrerpolicy="no-referrer" alt="Saya" onerror="MrantasiMarkers.onPersonelPhotoErr(this,\'' + initial + '\')" />'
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
      ? '<img src="' + escAttr(foto) + '" referrerpolicy="no-referrer" alt="Relawan" onerror="MrantasiMarkers.onPersonelPhotoErr(this,\'' + initial + '\')" />'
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

// ============================================
// OFFLINE REVERSE GEOCODER — 75 KALURAHAN & 17 KAPANEWON BANTUL (POINT-IN-POLYGON)
// ============================================
window.MrantasiOfflineGeo = (function() {
  var BANTUL_17_KAP = [
    'Bambanglipuro', 'Banguntapan', 'Bantul', 'Dlingo', 'Imogiri', 'Jetis',
    'Kasihan', 'Kretek', 'Pajangan', 'Pandak', 'Piyungan', 'Pleret',
    'Pundong', 'Sanden', 'Sedayu', 'Sewon', 'Srandakan'
  ];

  var compiledFeatures = null;
  var loadPromise = null;
  var activeSourceLevel = ''; // 'kalurahan' | 'kapanewon'

  function cleanWilName(raw) {
    return String(raw || '').trim()
      .replace(/^(kapanewon|kecamatan|kalurahan|kelurahan|desa|kap\.?|kec\.?|kal\.?|kel\.?)\s+/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function toTitleCase(str) {
    return String(str || '').toLowerCase().replace(/\b([a-z])/g, function(m) { return m.toUpperCase(); });
  }

  function matchBantulKap(raw) {
    var c = cleanWilName(raw);
    var low = c.toLowerCase();
    for (var i = 0; i < BANTUL_17_KAP.length; i++) {
      if (BANTUL_17_KAP[i].toLowerCase() === low) return BANTUL_17_KAP[i];
    }
    return c ? toTitleCase(c) : '';
  }

  function extractWilProps(props) {
    if (!props || typeof props !== 'object') return { kapanewon: '', kelurahan: '' };

    var kapKeys = [
      'WADMKC', 'wadmkc', 'KECAMATAN', 'kecamatan', 'KAPANEWON', 'kapanewon',
      'NAMA_KEC', 'nama_kec', 'NAMOBJ_KEC', 'NAME_3', 'name_3', 'nm_kecamatan', 'KEC', 'kec'
    ];
    var kelKeys = [
      'WADMKD', 'wadmkd', 'KALURAHAN', 'kalurahan', 'KELURAHAN', 'kelurahan',
      'DESA', 'desa', 'NAMOBJ', 'namobj', 'NAMA_DESA', 'nama_desa', 'NAMA_KEL', 'nama_kel',
      'NAME_4', 'name_4', 'nm_desa', 'nm_kelurahan', 'KEL', 'kel', 'NAMA', 'nama', 'NAME', 'name'
    ];

    var kap = '';
    for (var i = 0; i < kapKeys.length; i++) {
      if (props[kapKeys[i]]) { kap = matchBantulKap(props[kapKeys[i]]); break; }
    }

    var kel = '';
    for (var j = 0; j < kelKeys.length; j++) {
      if (props[kelKeys[j]]) {
        var cand = cleanWilName(props[kelKeys[j]]);
        if (cand && cand.toLowerCase() !== kap.toLowerCase()) {
          kel = toTitleCase(cand);
          break;
        }
      }
    }

    // Heuristik cadangan bila nama kolom SHP berbeda dari standar BIG/BPS
    var propKeys = Object.keys(props);
    if (!kap) {
      for (var a = 0; a < propKeys.length; a++) {
        var v = cleanWilName(props[propKeys[a]]);
        if (!v) continue;
        for (var b = 0; b < BANTUL_17_KAP.length; b++) {
          if (BANTUL_17_KAP[b].toLowerCase() === v.toLowerCase()) {
            kap = BANTUL_17_KAP[b];
            break;
          }
        }
        if (kap) break;
      }
    }
    if (!kel) {
      for (var c = 0; c < propKeys.length; c++) {
        var kLow = propKeys[c].toLowerCase();
        var rawV = props[propKeys[c]];
        if (typeof rawV !== 'string') continue;
        if (/prov|kab|kode|id|shape|ket|remark|srs|lcode/i.test(kLow)) continue;
        var cleanV = cleanWilName(rawV);
        var vLow = cleanV.toLowerCase();
        if (!cleanV || vLow === kap.toLowerCase() || vLow === 'bantul' || vLow.indexOf('yogyakarta') > -1 || vLow === 'diy') continue;
        kel = toTitleCase(cleanV);
        break;
      }
    }

    return { kapanewon: kap, kelurahan: kel };
  }

  function compileGeoJson(geojson, levelTag) {
    if (!geojson || !Array.isArray(geojson.features) || geojson.features.length === 0) return null;
    var out = [];

    geojson.features.forEach(function(f) {
      var g = f && f.geometry;
      if (!g || !g.coordinates) return;
      var wil = extractWilProps(f.properties);
      if (!wil.kapanewon && !wil.kelurahan) return;

      var polyList = [];
      if (g.type === 'Polygon') polyList = [g.coordinates];
      else if (g.type === 'MultiPolygon') polyList = g.coordinates;
      else return;

      var minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
      var validPolys = [];

      polyList.forEach(function(rings) {
        if (!Array.isArray(rings) || !rings.length || !Array.isArray(rings[0]) || rings[0].length < 3) return;
        for (var i = 0; i < rings[0].length; i++) {
          var pt = rings[0][i];
          if (!Array.isArray(pt) || pt.length < 2) continue;
          var lon = Number(pt[0]), lat = Number(pt[1]);
          if (isNaN(lon) || isNaN(lat)) continue;
          if (lon < minLon) minLon = lon;
          if (lon > maxLon) maxLon = lon;
          if (lat < minLat) minLat = lat;
          if (lat > maxLat) maxLat = lat;
        }
        validPolys.push(rings);
      });

      if (validPolys.length > 0 && isFinite(minLon)) {
        out.push({
          kapanewon: wil.kapanewon,
          kelurahan: levelTag === 'kalurahan' ? wil.kelurahan : '',
          bbox: [minLon, minLat, maxLon, maxLat],
          polygons: validPolys
        });
      }
    });

    return out.length > 0 ? out : null;
  }

  function pointInRing(lon, lat, ring) {
    var inside = false;
    for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      var xi = Number(ring[i][0]), yi = Number(ring[i][1]);
      var xj = Number(ring[j][0]), yj = Number(ring[j][1]);
      var intersect = ((yi > lat) !== (yj > lat)) &&
        (lon < (xj - xi) * (lat - yi) / ((yj - yi) || 1e-12) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function pointInPolygonRings(lon, lat, rings) {
    if (!pointInRing(lon, lat, rings[0])) return false;
    for (var h = 1; h < rings.length; h++) {
      if (Array.isArray(rings[h]) && rings[h].length >= 3 && pointInRing(lon, lat, rings[h])) {
        return false;
      }
    }
    return true;
  }

  function lookupExact(lat, lng) {
    if (!compiledFeatures || !compiledFeatures.length) return null;
    for (var i = 0; i < compiledFeatures.length; i++) {
      var feat = compiledFeatures[i];
      var b = feat.bbox;
      if (lng < b[0] || lng > b[2] || lat < b[1] || lat > b[3]) continue;
      for (var p = 0; p < feat.polygons.length; p++) {
        if (pointInPolygonRings(lng, lat, feat.polygons[p])) {
          return { kapanewon: feat.kapanewon, kelurahan: feat.kelurahan, level: activeSourceLevel };
        }
      }
    }
    return null;
  }

  function injectScript(url, globalVarName) {
    return new Promise(function(resolve, reject) {
      if (window[globalVarName] && Array.isArray(window[globalVarName].features)) {
        resolve(window[globalVarName]);
        return;
      }
      var s = document.createElement('script');
      s.src = url;
      s.async = true;
      s.onload = function() {
        var obj = window[globalVarName] || window.BANTUL_KALURAHAN_GEOJSON || window.BANTUL_DESA_GEOJSON || window.BANTUL_GEOJSON;
        if (obj && Array.isArray(obj.features)) resolve(obj);
        else reject(new Error('Variabel GeoJSON tidak ditemukan di ' + url));
      };
      s.onerror = function() {
        if (s.parentNode) s.parentNode.removeChild(s);
        reject(new Error('Gagal memuat ' + url));
      };
      document.head.appendChild(s);
    });
  }

  function ensureLoaded() {
    if (compiledFeatures && compiledFeatures.length > 0) return Promise.resolve(true);
    if (loadPromise) return loadPromise;

    if (window.BANTUL_KALURAHAN_GEOJSON && Array.isArray(window.BANTUL_KALURAHAN_GEOJSON.features)) {
      compiledFeatures = compileGeoJson(window.BANTUL_KALURAHAN_GEOJSON, 'kalurahan');
      if (compiledFeatures) { activeSourceLevel = 'kalurahan'; return Promise.resolve(true); }
    }

    var pubBase = (window.MRANTASI_CONFIG && window.MRANTASI_CONFIG.PUBLIC_WEB_URL)
      ? String(window.MRANTASI_CONFIG.PUBLIC_WEB_URL).replace(/\/+$/, '')
      : 'https://mrantasi.my.id';
    var isGas = location.hostname.indexOf('googleusercontent.com') > -1 || location.hostname.indexOf('script.google.com') > -1;

    var sources = isGas
      ? [
          { url: pubBase + '/data/bantul-kalurahan.js', varName: 'BANTUL_KALURAHAN_GEOJSON', level: 'kalurahan' },
          { url: pubBase + '/data/bantul-kapanewon.js', varName: 'BANTUL_GEOJSON', level: 'kapanewon' }
        ]
      : [
          { url: 'data/bantul-kalurahan.js', varName: 'BANTUL_KALURAHAN_GEOJSON', level: 'kalurahan' },
          { url: pubBase + '/data/bantul-kalurahan.js', varName: 'BANTUL_KALURAHAN_GEOJSON', level: 'kalurahan' },
          { url: 'data/bantul-kapanewon.js', varName: 'BANTUL_GEOJSON', level: 'kapanewon' }
        ];

    loadPromise = new Promise(function(resolve) {
      var tryIdx = function(i) {
        if (i >= sources.length) {
          loadPromise = null;
          resolve(false);
          return;
        }
        var src = sources[i];
        injectScript(src.url, src.varName)
          .then(function(geo) {
            var comp = compileGeoJson(geo, src.level);
            if (comp) {
              compiledFeatures = comp;
              activeSourceLevel = src.level;
              resolve(true);
            } else {
              tryIdx(i + 1);
            }
          })
          .catch(function() { tryIdx(i + 1); });
      };
      tryIdx(0);
    });

    return loadPromise;
  }

  function detect(lat, lng) {
    var numLat = parseFloat(lat), numLng = parseFloat(lng);
    if (isNaN(numLat) || isNaN(numLng)) {
      return Promise.resolve({ found: false, kapanewon: '', kelurahan: '', level: '' });
    }
    return ensureLoaded().then(function(ok) {
      if (!ok) return { found: false, kapanewon: '', kelurahan: '', level: '' };
      var hit = lookupExact(numLat, numLng);
      // Toleransi geser ±55m khusus titik tepat di tepi sungai/garis pantai/perbatasan
      if (!hit) {
        var eps = 0.0005;
        var offsets = [[eps, 0], [-eps, 0], [0, eps], [0, -eps]];
        for (var k = 0; k < offsets.length; k++) {
          hit = lookupExact(numLat + offsets[k][0], numLng + offsets[k][1]);
          if (hit) break;
        }
      }
      if (hit) return { found: true, kapanewon: hit.kapanewon, kelurahan: hit.kelurahan, level: hit.level };
      return { found: false, kapanewon: '', kelurahan: '', level: activeSourceLevel };
    });
  }

  // Preload ringan otomatis pada halaman pelaporan & dashboard petugas
  document.addEventListener('DOMContentLoaded', function() {
    var p = String(location.pathname || '').toLowerCase();
    if (p.indexOf('laporan') > -1 || p.indexOf('dashboard') > -1 || p.indexOf('admin') > -1) {
      setTimeout(function() { ensureLoaded(); }, 1800);
    }
  });

  return {
    ensureLoaded: ensureLoaded,
    detect: detect,
    getStatus: function() {
      return { loaded: !!(compiledFeatures && compiledFeatures.length), count: compiledFeatures ? compiledFeatures.length : 0, level: activeSourceLevel };
    }
  };
})();

// ============================================
// AUTO-INJECT FAVICON MRANTASI UNTUK SELURUH HALAMAN WEB
// ============================================
(function ensureMrantasiFavicon() {
  if (typeof document === 'undefined' || !document.head) return;
  if (document.querySelector('link[rel~="icon"]')) return;
  var link = document.createElement('link');
  link.rel = 'icon';
  link.type = 'image/svg+xml';
  link.href = 'favicon.svg?v=2';
  document.head.appendChild(link);
})();
