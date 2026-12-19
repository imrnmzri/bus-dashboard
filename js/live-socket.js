(function() {
  'use strict';

  // Live positions come from Malaysia's open-data GTFS-Realtime feed. It covers
  // MRT feeder buses well but leaves out most main-route buses.
  var API_URL = 'https://api.data.gov.my/gtfs-realtime/vehicle-position/prasarana/?category=';
  var POLL_MS = 30 * 1000;
  var MAX_POLL_MS = 2 * 60 * 1000;
  var FETCH_TIMEOUT_MS = 15 * 1000;
  var FEED_REUSE_MS = 15 * 1000;

  // Forget a bus 3 minutes after its last GPS fix so an old position can never
  // produce a "live" ETA. Ignore fixes dated in the future (broken GPS clocks).
  var STALE_MS = 3 * 60 * 1000;
  var FUTURE_MS = 60 * 1000;
  var PRUNE_MS = 10 * 1000;

  var routeId = null;
  var buses = {}; // bus id -> vehicle

  var pollTimer = null;
  var pollId = 0;        // identifies the current poll; older replies are ignored
  var apiState = 'waiting'; // 'waiting' | 'ok' | 'failed'
  var apiFailures = 0;
  var lastFeed = null;   // { category, at, records }

  // ─── Reading the feed ───

  // Plates may be spaced differently between updates
  function busKey(busNo) {
    return String(busNo).replace(/\s+/g, '').toUpperCase();
  }

  // Malaysian local time: "2026-12-19 11:42:23"
  function formatGpsTime(ms) {
    return new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ');
  }

  // Read one protobuf message into { field number: [values] }
  function readMessage(bytes) {
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var pos = 0;
    var fields = {};

    function varint() {
      var result = 0, scale = 1, byte;
      do {
        if (pos >= bytes.length) throw new Error('Truncated feed');
        byte = bytes[pos++];
        result += (byte & 127) * scale;
        scale *= 128;
      } while (byte > 127);
      return result;
    }

    while (pos < bytes.length) {
      var tag = varint();
      var type = tag & 7;
      var value;
      if (type === 0) {
        value = varint();
      } else if (type === 1) {
        value = view.getFloat64(pos, true); pos += 8;
      } else if (type === 2) {
        var length = varint();
        if (pos + length > bytes.length) throw new Error('Truncated feed');
        value = bytes.subarray(pos, pos + length); pos += length;
      } else if (type === 5) {
        value = view.getFloat32(pos, true); pos += 4;
      } else {
        throw new Error('Unexpected feed format');
      }
      var field = Math.floor(tag / 8);
      (fields[field] = fields[field] || []).push(value);
    }
    return fields;
  }

  // Decode the parts of a GTFS-Realtime vehicle feed that we use.
  // Field numbers: https://gtfs.org/documentation/realtime/proto/
  function decodeFeed(bytes) {
    function child(message, field) {
      return message[field] ? readMessage(message[field][0]) : {};
    }
    function text(message, field) {
      return message[field] ? new TextDecoder().decode(message[field][0]) : '';
    }

    var feed = readMessage(bytes);
    if (!feed[1]) throw new Error('Not a GTFS-Realtime feed');
    var records = [];
    (feed[2] || []).forEach(function(entityBytes) {
      var vehicle = child(readMessage(entityBytes), 4);
      var trip = child(vehicle, 1);
      var position = child(vehicle, 2);
      var descriptor = child(vehicle, 8);
      var busNo = text(descriptor, 3) || text(descriptor, 2) || text(descriptor, 1);
      if (!busNo || !position[1] || !position[2] || !vehicle[5]) return;
      records.push({
        bus_no: busNo,
        route: text(trip, 5),
        trip_id: text(trip, 1),
        lat: position[1][0],
        lng: position[2][0],
        bearing: position[3] ? position[3][0] : 0,
        speed: position[5] ? position[5][0] : 0, // km/h in this feed
        ts: vehicle[5][0] * 1000
      });
    });
    return records;
  }

  // Feeder buses are listed by name ("T105", "T155 Inbound"), others by GTFS id
  function resolveFeedRoute(name, staticData) {
    if (!staticData || !staticData.routes) return null;
    if (staticData.routes[name]) return name;
    var base = name.replace(/\s+(inbound|outbound)$/i, '');
    for (var id in staticData.routes) {
      var r = staticData.routes[id];
      if (isFeeder(id) && (r.short_name === base || r.long_name === base)) return id;
    }
    return null;
  }

  // 0 or 1 as in the schedule, or null when the feed does not say
  function feedDirection(record, staticData) {
    var trip = staticData.trips ? staticData.trips[record.trip_id] : null;
    if (trip) return trip.direction_id;
    if (/\soutbound$/i.test(record.route)) return 0;
    if (/\sinbound$/i.test(record.route)) return 1;
    return null;
  }

  function isFeeder(id) { return /^\d+$/.test(id); }

  function feedVehicles(records, forRouteId, staticData) {
    return records.filter(function(r) {
      return resolveFeedRoute(r.route, staticData) === forRouteId && !(r.lat === 0 && r.lng === 0);
    }).map(function(r) {
      return {
        id: busKey(r.bus_no),
        bus_no: r.bus_no,
        route_id: forRouteId,
        route_name: r.route,
        direction_id: feedDirection(r, staticData),
        lat: r.lat, lng: r.lng,
        bearing: Math.round(r.bearing),
        speed: Math.round(r.speed),
        gps_time: formatGpsTime(r.ts),
        ts: r.ts,
        vehicle_label: r.bus_no,
        trip_status: ''
      };
    });
  }

  // ─── State ───

  function publish() {
    var list = [];
    var newest = null;
    for (var id in buses) {
      list.push(buses[id]);
      if (newest === null || buses[id].ts > newest) newest = buses[id].ts;
    }
    RapidKL.state.vehicles = list;
    RapidKL.state.lastRefresh = newest === null ? null : Math.min(newest, Date.now());
    RapidKL.emit('vehicles-updated', list);
  }

  // Keep the newest GPS fix for each bus
  function merge(list) {
    var now = Date.now();
    for (var i = 0; i < list.length; i++) {
      var v = list[i];
      if (v.ts > now + FUTURE_MS || v.ts < now - STALE_MS) continue;
      if (!buses[v.id] || v.ts >= buses[v.id].ts) buses[v.id] = v;
    }
    publish();
  }

  function pruneStale(now) {
    var cutoff = (now || Date.now()) - STALE_MS;
    var changed = false;
    for (var id in buses) {
      if (buses[id].ts < cutoff) { delete buses[id]; changed = true; }
    }
    if (changed) publish();
  }

  // 'idle'    no route chosen
  // 'live'    showing buses on a feeder route
  // 'limited' main route: the feed works but may leave buses out
  // 'waiting' the feed has not answered yet
  // 'empty'   the feed works and reports no buses on a feeder route
  // 'down'    the feed is unreachable
  function getLiveStatus() {
    if (!routeId) return 'idle';
    if (Object.keys(buses).length === 0) {
      if (apiState === 'failed') return 'down';
      if (apiState === 'waiting') return 'waiting';
      return isFeeder(routeId) ? 'empty' : 'limited';
    }
    return isFeeder(routeId) ? 'live' : 'limited';
  }

  // ─── Polling ───

  function fetchFeed(category) {
    if (lastFeed && lastFeed.category === category && Date.now() - lastFeed.at < FEED_REUSE_MS) {
      return Promise.resolve(lastFeed.records);
    }
    var abort = new AbortController();
    var timeout = setTimeout(function() { abort.abort(); }, FETCH_TIMEOUT_MS);
    return fetch(API_URL + category, { cache: 'no-store', signal: abort.signal }).then(function(resp) {
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      return resp.arrayBuffer();
    }).then(function(buf) {
      var records = decodeFeed(new Uint8Array(buf));
      lastFeed = { category: category, at: Date.now(), records: records };
      return records;
    }).finally(function() { clearTimeout(timeout); });
  }

  function stopPolling() {
    pollId++;
    clearTimeout(pollTimer);
    pollTimer = null;
  }

  function poll() {
    stopPolling();
    if (!routeId || document.hidden) return Promise.resolve();
    var id = pollId;
    return fetchFeed(isFeeder(routeId) ? 'rapid-bus-mrtfeeder' : 'rapid-bus-kl').then(function(records) {
      if (id !== pollId) return;
      apiState = 'ok';
      apiFailures = 0;
      merge(feedVehicles(records, routeId, RapidKL.state.static));
    }).catch(function(e) {
      if (id !== pollId) return;
      console.warn('[live] Open-data feed: ' + e.message);
      apiState = 'failed';
      apiFailures++;
      RapidKL.updateUI();
    }).then(function() {
      if (id !== pollId) return;
      pollTimer = setTimeout(poll, Math.min(POLL_MS * Math.pow(2, apiFailures), MAX_POLL_MS));
    });
  }

  // ─── Control ───

  function setLiveRoute(id) {
    id = id || null;
    if (id === routeId) return;
    routeId = id;
    buses = {};
    apiState = 'waiting';
    apiFailures = 0;
    publish();
    poll();
  }

  function handleVisibility() {
    if (document.hidden) {
      stopPolling();
    } else {
      pruneStale();
      poll();
    }
  }

  document.addEventListener('visibilitychange', handleVisibility);
  setInterval(function() { pruneStale(); }, PRUNE_MS);

  window.RapidKL = window.RapidKL || {};
  window.RapidKL.setLiveRoute = setLiveRoute;
  window.RapidKL.getLiveStatus = getLiveStatus;
  window.RapidKL.pollLiveFeed = poll;
  window.RapidKL.decodeFeed = decodeFeed;
  window.RapidKL.feedVehicles = feedVehicles;
  window.RapidKL.pruneStaleVehicles = pruneStale;
})();
