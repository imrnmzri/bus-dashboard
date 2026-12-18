(function() {
  'use strict';

  // Live positions come from the same Pusher-compatible server as the official
  // kiosk (https://myrapidbus.prasarana.com.my/kiosk): one public channel per
  // route. The app key is a public client identifier sent to every visitor.
  var APP_KEY = '822d7c7ba5788a2509272e195c8c5e53226ec4cd';
  var WS_HOST = 'myrapidbus.prasarana.com.my';
  var WS_PATH = '/avl';
  var CHANNEL_PREFIX = 'avl.route.';
  var EVENT = 'avl.data';

  // Buses report about every 30s. Forget one after 3 minutes of silence so an
  // old position can never produce a "live" ETA.
  var STALE_MS = 3 * 60 * 1000;
  var PRUNE_MS = 10 * 1000;
  var WAIT_MS = 60 * 1000;

  var pusher = null;
  var channel = null;
  var routeId = null;
  var waitingSince = 0;
  var buses = {}; // bus id -> { vehicle, seen }

  // ─── Parsing ───

  function decompress(base64) {
    var raw = atob(base64);
    var bytes = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    var inflated = pako.inflate(bytes);
    var text = '';
    for (var j = 0; j < inflated.length; j++) text += String.fromCharCode(inflated[j]);
    return text;
  }

  // Find the vehicle records in a message. Handles one record, a list or map of
  // records, wrappers such as { vehicles: [...] }, and any of those sent as a
  // JSON string or as base64-encoded compressed JSON.
  function extractRecords(payload, depth) {
    depth = depth || 0;
    if (!payload || depth > 5) return [];

    if (typeof payload === 'string') {
      var parsed;
      try { parsed = JSON.parse(payload); }
      catch (e) {
        try { parsed = JSON.parse(decompress(payload)); }
        catch (e2) { return []; }
      }
      return extractRecords(parsed, depth + 1);
    }
    if (typeof payload !== 'object') return [];
    if (payload.latitude !== undefined && payload.longitude !== undefined) return [payload];

    var records = [];
    for (var key in payload) {
      var value = payload[key];
      // Short strings are plain fields (route name, timestamp), not data
      if (typeof value === 'string' && value.length < 40) continue;
      records = records.concat(extractRecords(value, depth + 1));
    }
    return records;
  }

  function parseVehicles(payload, forRouteId) {
    var result = [];
    var records = extractRecords(payload);
    for (var i = 0; i < records.length; i++) {
      var b = records[i];
      var lat = parseFloat(b.latitude);
      var lng = parseFloat(b.longitude);
      if (!b.bus_no || isNaN(lat) || isNaN(lng) || (lat === 0 && lng === 0)) continue;
      result.push({
        id: b.bus_no,
        bus_no: b.bus_no,
        // The channel already tells us which route this is
        route_id: forRouteId || b.route || null,
        route_name: b.route || '',
        direction_id: b.dir === '02' ? 0 : 1,
        dir: b.dir || '',
        lat: lat, lng: lng,
        bearing: parseInt(b.angle) || 0,
        speed: parseInt(b.speed) || 0,
        gps_time: b.dt_gps || '',
        vehicle_label: b.bus_no,
        trip_status: b.trip_rev_kind || ''
      });
    }
    return result;
  }

  // Main routes use their GTFS id (U1710). Feeder routes have numeric GTFS ids,
  // so their code is the route name plus "0" (T105 -> T1050).
  function getChannelCode(id, staticData) {
    if (!id) return null;
    if (!/^\d+$/.test(id)) return id;
    var r = staticData && staticData.routes ? staticData.routes[id] : null;
    var name = r ? (r.short_name || r.long_name || '') : '';
    return /^T\d+$/.test(name) ? name + '0' : null;
  }

  // ─── State ───

  function publish() {
    var list = [];
    for (var id in buses) list.push(buses[id].vehicle);
    RapidKL.state.vehicles = list;
    RapidKL.emit('vehicles-updated', list);
  }

  function onData(payload) {
    var list = parseVehicles(payload, routeId);
    if (list.length === 0) {
      console.warn('[live] Message without usable vehicles');
      return;
    }
    var now = Date.now();
    for (var i = 0; i < list.length; i++) buses[list[i].id] = { vehicle: list[i], seen: now };
    RapidKL.state.lastRefresh = now;
    publish();
  }

  function pruneStale(now) {
    var cutoff = (now || Date.now()) - STALE_MS;
    var changed = false;
    for (var id in buses) {
      if (buses[id].seen < cutoff) { delete buses[id]; changed = true; }
    }
    if (changed) publish();
  }

  // 'idle' no route chosen | 'down' no connection | 'waiting' connected, nothing
  // yet | 'empty' connected, nothing for a while | 'live' receiving buses
  function getLiveStatus() {
    if (!routeId) return 'idle';
    var conn = pusher ? pusher.connection.state : 'failed';
    if (conn !== 'connected' && conn !== 'connecting' && conn !== 'initialized') return 'down';
    for (var id in buses) return 'live';
    return Date.now() - waitingSince < WAIT_MS ? 'waiting' : 'empty';
  }

  // ─── Connection ───

  function ensureConnected() {
    if (pusher) { pusher.connect(); return; }
    if (typeof Pusher === 'undefined') {
      console.warn('[live] Pusher library not loaded');
      return;
    }
    pusher = new Pusher(APP_KEY, {
      cluster: 'mt1', // required by the library, unused with a custom host
      wsHost: WS_HOST,
      wsPath: WS_PATH,
      wssPort: 443,
      forceTLS: true,
      enabledTransports: ['ws', 'wss'],
      disableStats: true
    });
    pusher.connection.bind('state_change', function(s) {
      console.log('[live] ' + s.previous + ' -> ' + s.current);
      if (s.current === 'connected') waitingSince = Date.now();
      RapidKL.updateUI();
    });
  }

  function setLiveRoute(id) {
    id = id || null;
    if (id === routeId) return;

    if (channel) {
      channel.unbind(EVENT, onData);
      pusher.unsubscribe(channel.name);
      channel = null;
    }
    routeId = id;
    buses = {};
    waitingSince = Date.now();
    RapidKL.state.lastRefresh = null;

    var code = getChannelCode(id, RapidKL.state.static);
    if (code) {
      ensureConnected();
      if (pusher) {
        channel = pusher.subscribe(CHANNEL_PREFIX + code);
        channel.bind(EVENT, onData);
      }
    } else if (id) {
      console.warn('[live] No live channel known for route ' + id);
    }
    publish();
  }

  function handleVisibility() {
    if (!pusher) return;
    if (document.hidden) {
      pusher.disconnect();
    } else {
      pruneStale();
      // Pusher resubscribes to the current channel by itself
      if (channel) pusher.connect();
    }
  }

  document.addEventListener('visibilitychange', handleVisibility);
  setInterval(function() { pruneStale(); }, PRUNE_MS);

  window.RapidKL = window.RapidKL || {};
  window.RapidKL.setLiveRoute = setLiveRoute;
  window.RapidKL.getLiveStatus = getLiveStatus;
  window.RapidKL.parseVehicles = parseVehicles;
  window.RapidKL.getChannelCode = getChannelCode;
  window.RapidKL.pruneStaleVehicles = pruneStale;
})();
