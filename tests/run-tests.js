#!/usr/bin/env node
/**
 * Test runner for RapidKL Bus Dashboard
 *
 * Usage: node tests/run-tests.js
 */

var fs = require('fs');
var path = require('path');
var zlib = require('zlib');

// ─── Polyfill browser globals ───

global.window = global;
global.document = {
  readyState: 'complete',
  addEventListener: function() {},
  removeEventListener: function() {},
  getElementById: function() { return null; },
  createElement: function() { return {}; },
  hidden: false
};
global.navigator = { serviceWorker: undefined };
global.localStorage = {
  _data: {},
  getItem: function(k) { return this._data[k] || null; },
  setItem: function(k, v) { this._data[k] = v; },
  removeItem: function(k) { delete this._data[k]; }
};
global.atob = function(s) { return Buffer.from(s, 'base64').toString('binary'); };
global.btoa = function(s) { return Buffer.from(s, 'binary').toString('base64'); };
global.setTimeout = setTimeout;
global.clearTimeout = clearTimeout;
global.setInterval = function() { return 0; };
global.clearInterval = function() {};
global.console = console;
global.pako = { inflate: function(bytes) { return zlib.unzipSync(Buffer.from(bytes)); } };

// Stand-in for the open-data feed: tests set feedReply to bytes or an Error
var feedReply = new Error('offline');
var feedUrls = [];
global.fetch = function(url) {
  feedUrls.push(url);
  if (feedReply instanceof Error) return Promise.reject(feedReply);
  var copy = new Uint8Array(feedReply);
  return Promise.resolve({ ok: true, status: 200, arrayBuffer: function() { return Promise.resolve(copy.buffer); } });
};

// ─── Load source files ───

var jsDir = path.join(__dirname, '..', 'js');
var files = ['gtfs-static.js', 'favorites.js', 'live-socket.js', 'scheduler.js', 'map.js', 'ui.js', 'picker.js', 'app.js'];

files.forEach(function(f) {
  var code = fs.readFileSync(path.join(jsDir, f), 'utf8');
  try { eval(code); } catch (e) {
    console.warn('Warning: ' + f + ' failed: ' + e.message);
  }
});

// ─── Test framework ───

var passed = 0, failed = 0;

function assert(condition, msg) {
  if (condition) { passed++; }
  else { failed++; console.error('  FAIL: ' + msg); }
}

function assertEqual(actual, expected, msg) {
  if (actual === expected) { passed++; }
  else { failed++; console.error('  FAIL: ' + msg + ' — expected ' + JSON.stringify(expected) + ', got ' + JSON.stringify(actual)); }
}

// ─── Haversine distance (inline for direct testing) ───

function haversine(lat1, lon1, lat2, lon2) {
  var R = 6371;
  var dLat = (lat2 - lat1) * Math.PI / 180;
  var dLon = (lon2 - lon1) * Math.PI / 180;
  var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

console.log('=== Haversine distance ===\n');

// Same point = 0
var d0 = haversine(3.139, 101.6869, 3.139, 101.6869);
assert(d0 === 0, 'same point → 0 km');

// ~111 km per degree lat at equator
var dLat = haversine(3.0, 101.0, 4.0, 101.0);
assert(dLat > 110 && dLat < 112, '1° lat ≈ 111 km');

// KLCC to KL Sentral ≈ 3.8 km
var dKL = haversine(3.1579, 101.7119, 3.1340, 101.6860);
assert(dKL > 3.5 && dKL < 4.2, 'KLCC → KL Sentral ≈ 3.8 km');

console.log('  (' + passed + ' passed)\n');

// ─── Shape / stop distance caching ───

console.log('=== getAllStopDistances caching ===\n');

var R = global.RapidKL;

var staticData = {
  trips: {
    't1': {
      route_id: 'R1',
      shape_id: 'shape1',
      stop_times: [
        { stop_id: 'S1', arrival_seconds: 0, sequence: 1 },
        { stop_id: 'S2', arrival_seconds: 300, sequence: 2 },
        { stop_id: 'S3', arrival_seconds: 600, sequence: 3 }
      ]
    }
  },
  shapes: {
    'shape1': [
      { lat: 3.1390, lng: 101.6869 },
      { lat: 3.1400, lng: 101.6870 },
      { lat: 3.1410, lng: 101.6871 }
    ]
  },
  stops: {
    'S1': { name: 'Stop 1', lat: 3.1390, lon: 101.6869 },
    'S2': { name: 'Stop 2', lat: 3.1405, lon: 101.6870 },
    'S3': { name: 'Stop 3', lat: 3.1410, lon: 101.6871 }
  },
  routes: { 'R1': { route_id: 'R1', short_name: 'R1' } }
};

// Clear caches from any previous load
delete staticData._shapeCache;
delete staticData._stopDistCache;
delete staticData._allStopDistCache;

var d1 = R.getAllStopDistances('R1', staticData, 'S3');
assert(typeof d1 === 'object' && !Array.isArray(d1), 'returns object');
assert(Object.keys(d1).length > 0, 'has entries');

var d2 = R.getAllStopDistances('R1', staticData, 'S3');
assert(d1 === d2, 'second call returns cached (same ref)');

// Different stopId = different cache key
var d3 = R.getAllStopDistances('R1', staticData, 'S2');
assert(d1 !== d3, 'different stopId → different cached result');

// Unknown route
var d4 = R.getAllStopDistances('ZZZ', staticData, 'S1');
assertEqual(Object.keys(d4).length, 0, 'unknown route → empty');

console.log('  (' + passed + ' passed)\n');

// ─── getStopsForRoute ───

console.log('=== getStopsForRoute ===\n');

var sd2 = {
  trips: {
    't1': { route_id: 'R1', stop_times: [
      { stop_id: 'A', arrival_seconds: 0, sequence: 1 },
      { stop_id: 'B', arrival_seconds: 100, sequence: 2 }
    ]},
    't2': { route_id: 'R1', stop_times: [
      { stop_id: 'A', arrival_seconds: 0, sequence: 1 },
      { stop_id: 'C', arrival_seconds: 200, sequence: 2 },
      { stop_id: 'D', arrival_seconds: 300, sequence: 3 }
    ]}
  },
  stops: {
    'A': { name: 'A', lat: 3.0, lon: 101.0 },
    'B': { name: 'B', lat: 3.1, lon: 101.1 },
    'C': { name: 'C', lat: 3.2, lon: 101.2 },
    'D': { name: 'D', lat: 3.3, lon: 101.3 }
  }
};

var stops = R.getStopsForRoute('R1', sd2);
assertEqual(stops.length, 2, 'first trip has 2 stops');

// If we pass a stopId, it picks the trip containing that stop
var stopsC = R.getStopsForRoute('R1', sd2, 'C');
assertEqual(stopsC.length, 3, 'trip with C has 3 stops');

var stopsEmpty = R.getStopsForRoute('UNKNOWN', sd2);
assertEqual(stopsEmpty.length, 0, 'unknown route → empty');

console.log('  (' + passed + ' passed)\n');

// ─── getNextStop (schedule fallback) ───

console.log('=== getNextStop (schedule) ===\n');

var sd3 = {
  trips: {
    't1': {
      route_id: 'R1',
      stop_times: [
        { stop_id: 'S1', arrival_seconds: 28800 },
        { stop_id: 'S2', arrival_seconds: 32400 }
      ]
    }
  },
  stops: {
    'S1': { name: 'Station', lat: 3.139, lon: 101.6869 },
    'S2': { name: 'Mall', lat: 3.140, lon: 101.6870 }
  },
  routes: { 'R1': { route_id: 'R1', short_name: 'R1' } },
  shapes: {}
};

var r1 = R.getNextStop('R1', 'S1', [], sd3);
assert(r1 !== null, 'returns result');
assert(r1.isProjected === true, 'schedule ETA is marked projected');

var rNone = R.getNextStop(null, 'S1', [], sd3);
assert(rNone === null, 'null for no route selected');

console.log('  (' + passed + ' passed)\n');

// ─── Live ETA: idle bus detection ───

console.log('=== Live ETA: idle bus at terminal ===\n');

// Build a simple straight-line shape with 3 stops
// Shape goes: A(0,0) → B(0.01,0) → C(0.02,0) — roughly northward
var sd4 = {
  trips: {
    't1': {
      route_id: 'R1',
      shape_id: 'shape1',
      stop_times: [
        { stop_id: 'A', arrival_seconds: 0, sequence: 1 },
        { stop_id: 'B', arrival_seconds: 300, sequence: 2 },
        { stop_id: 'C', arrival_seconds: 600, sequence: 3 }
      ]
    }
  },
  shapes: {
    'shape1': [
      { lat: 3.0000, lng: 101.0000 },
      { lat: 3.0050, lng: 101.0000 },
      { lat: 3.0100, lng: 101.0000 },
      { lat: 3.0150, lng: 101.0000 },
      { lat: 3.0200, lng: 101.0000 }
    ]
  },
  stops: {
    'A': { name: 'Terminal', lat: 3.0000, lon: 101.0000 },
    'B': { name: 'Midpoint', lat: 3.0100, lon: 101.0000 },
    'C': { name: 'End', lat: 3.0200, lon: 101.0000 }
  },
  routes: { 'R1': { route_id: 'R1', short_name: 'R1' } },
  _nameIndex: { 'R1': 'R1' }
};

// Scenario 1: moving bus + idle bus at terminal → idle bus should be ignored
var vehicles1 = [
  { route_id: 'R1', lat: 3.0090, lng: 101.0000, speed: 30, vehicle_label: 'MOVING' },
  { route_id: 'R1', lat: 3.0001, lng: 101.0000, speed: 0, vehicle_label: 'IDLE' }
];
var result1 = R.getNextStop('R1', 'C', vehicles1, sd4);
assert(result1 !== null, 'returns result when moving bus exists');
if (result1) {
  assert(result1.vehicleLabel === 'MOVING', 'prefers moving bus over idle terminal bus');
  assert(!result1.isProjected, 'live ETA is not projected');
}

// Scenario 2: only idle bus at terminal → should NOT return live ETA, falls to schedule
var vehicles2 = [
  { route_id: 'R1', lat: 3.0001, lng: 101.0000, speed: 0, vehicle_label: 'IDLE_ONLY' }
];
var result2 = R.getNextStop('R1', 'C', vehicles2, sd4);
assert(result2 !== null, 'returns result when only idle bus exists');
if (result2) {
  assert(result2.isProjected === true, 'idle bus → falls to schedule, not live');
}

// Scenario 3: no buses at all → schedule fallback
var result3 = R.getNextStop('R1', 'C', [], sd4);
assert(result3 !== null, 'returns schedule when no buses');
if (result3) {
  assert(result3.isProjected === true, 'schedule fallback is marked projected');
}

console.log('  (' + passed + ' passed)\n');

R.updateUI = function() {};
R.updateBuses = function() {}; // no map in tests

var sdLive = { routes: {
  'U1710': { route_id: 'U1710', short_name: '171', long_name: '' },
  '30000099': { route_id: '30000099', short_name: '', long_name: 'T105' }
}, trips: { 'weekend_U1710_U171001_1': { route_id: 'U1710', direction_id: 1 } }, stops: {}, shapes: {} };
R.state.static = sdLive;

// ─── Open-data feed ───

console.log('=== Open-data feed ===\n');

function varint(n) {
  var out = [];
  while (n > 127) { out.push((n % 128) | 128); n = Math.floor(n / 128); }
  return Buffer.from(out.concat(n));
}
function num(field, n) { return Buffer.concat([varint(field * 8), varint(n)]); }
function float(field, n) { var b = Buffer.alloc(4); b.writeFloatLE(n); return Buffer.concat([varint(field * 8 + 5), b]); }
function bytes(field, b) { b = Buffer.from(b); return Buffer.concat([varint(field * 8 + 2), varint(b.length), b]); }
function entity(bus, route, ageSeconds, lat) {
  return bytes(2, Buffer.concat([bytes(1, bus), bytes(4, Buffer.concat([
    bytes(1, bytes(5, route)),
    bytes(2, Buffer.concat([float(1, lat || 3.1), float(2, 101.6), float(3, 90), float(5, 31.3)])),
    num(5, Math.round(Date.now() / 1000) - ageSeconds),
    bytes(8, Buffer.concat([bytes(1, bus), bytes(3, bus)]))
  ]))]));
}
function feed() {
  return Buffer.concat([bytes(1, bytes(1, '2.0'))].concat(Array.prototype.slice.call(arguments)));
}

var decoded = R.decodeFeed(new Uint8Array(feed(entity('ABC1', 'U1710', 40))));
assertEqual(decoded.length, 1, 'decodes an entity');
assertEqual(decoded[0].bus_no, 'ABC1', 'plate decoded');
assertEqual(decoded[0].route, 'U1710', 'route decoded');
assert(Math.abs(decoded[0].lat - 3.1) < 1e-5 && Math.abs(decoded[0].lng - 101.6) < 1e-4, 'position decoded');
assert(Math.abs(Date.now() - decoded[0].ts - 40000) < 2000, 'timestamp decoded');
assertEqual(R.decodeFeed(new Uint8Array(feed())).length, 0, 'feed without buses is valid');
var threw = false;
try { R.decodeFeed(new Uint8Array(Buffer.from('<html>blocked</html>'))); } catch (e) { threw = true; }
assert(threw, 'non-feed response rejected');

sdLive.routes['30000186'] = { route_id: '30000186', short_name: '', long_name: 'T155' };
var both = R.decodeFeed(new Uint8Array(feed(entity('A', 'T155 Inbound', 10), entity('B', 'T155 Outbound', 10), entity('C', 'T105', 10))));
assertEqual(R.feedVehicles(both, '30000186', sdLive).length, 2, 'both directions of T155 match');
assertEqual(R.feedVehicles(both, '30000099', sdLive).length, 1, 'feeder matched by name');

// ETA allows for the age of a moving bus's position
var etaBus = { route_id: 'R1', lat: 3.0060, lng: 101.0000, speed: 30, vehicle_label: 'X' };
function etaWithAge(ms) {
  var r = R.getNextStop('R1', 'C', [Object.assign({ ts: Date.now() - ms }, etaBus)], sd4);
  return r.arrivalSeconds;
}
var ageEffect = etaWithAge(0) - etaWithAge(60000);
assert(Math.abs(ageEffect - 60) <= 2, 'ETA is 60s sooner for a 60s old position');

// ─── Two-way routes ───

console.log('=== Two-way routes ===\n');

function times(ids) { return ids.map(function(id, i) { return { stop_id: id, arrival_seconds: i * 300, sequence: i }; }); }
var north = [];
for (var step = 0; step <= 20; step++) north.push({ lat: 3 + step / 1000, lng: 101 });
var sdTwo = {
  routes: { 'R1': { route_id: 'R1', short_name: 'R1' } },
  trips: {
    'up': { route_id: 'R1', shape_id: 'n', direction_id: 0, stop_times: times(['S', 'UP', 'N']) },
    'down': { route_id: 'R1', shape_id: 's', direction_id: 1, stop_times: times(['N', 'DOWN', 'S']) },
    'downExtra': { route_id: 'R1', shape_id: 's', direction_id: 1, stop_times: times(['N', 'EXTRA', 'DOWN', 'S']) }
  },
  shapes: { n: north, s: north.slice().reverse() },
  stops: {
    S: { name: 'South', lat: 3.00, lon: 101 }, N: { name: 'North', lat: 3.02, lon: 101 },
    UP: { name: 'Up', lat: 3.01, lon: 101 }, DOWN: { name: 'Down', lat: 3.01, lon: 101 },
    EXTRA: { name: 'Extra', lat: 3.015, lon: 101 }
  }
};
assertEqual(R.getRoutePaths('R1', sdTwo).length, 2, 'one path per direction');
assertEqual(R.getStopGroups('R1', sdTwo).map(function(g) {
  return g.towards + ':' + g.stops.map(function(s) { return s.stop_id; }).join();
}).join(' '), 'North:S,UP South:N,EXTRA,DOWN', 'all stops grouped once, in order, under a boardable direction');
function liveFor(stop, direction) {
  var r = R.getNextStop('R1', stop, [{ route_id: 'R1', lat: 3.005, lng: 101, speed: 30, direction_id: direction, vehicle_label: 'B' }], sdTwo);
  return !r.isProjected;
}
assert(liveFor('UP', 0), 'bus heading to the stop counts');
assert(!liveFor('UP', 1), 'bus on the same road going the other way does not');
assert(!liveFor('UP', null), 'bus of unknown direction does not');

var dirs = R.feedVehicles(both, '30000186', sdLive).map(function(v) { return v.direction_id; });
assertEqual(dirs.join(), '1,0', 'T155 direction from its name');
var known = { bus_no: 'K', route: 'U1710', trip_id: 'weekend_U1710_U171001_1', lat: 3, lng: 101, bearing: 0, speed: 0, ts: Date.now() };
assertEqual(R.feedVehicles([known], 'U1710', sdLive)[0].direction_id, 1, 'direction from the scheduled trip');
assertEqual(R.feedVehicles([Object.assign({}, known, { trip_id: 'x' })], 'U1710', sdLive)[0].direction_id, null, 'unknown trip has no direction');

// ─── Dropdown search ───

console.log('=== Dropdown search ===\n');

function search(items, query) {
  return R.filterPickerItems(items, query).map(function(i) { return i.value; }).join();
}
var routeItems = [['', 'Select a bus route'], ['a', 'T417'], ['b', '170 \u00B7 Hab A ~ Lebuh Ampang'], ['c', '171 \u00B7 Hab Wira Damai ~ Lebuh Ampang']]
  .map(function(r) { return { value: r[0], text: r[1], group: '' }; });
assertEqual(search(routeItems, ' '), ',a,b,c', 'blank search lists everything');
assertEqual(search(routeItems, '17'), 'b,c,a', 'matches at the start come first');
assertEqual(search(routeItems, 'ampang WIRA'), 'c', 'words match in any order and case');
assertEqual(search(routeItems, 'select'), '', 'placeholder is not a result');
assertEqual(search([{ value: '1', text: 'OPP SENTUL', group: 'N' }, { value: '2', text: 'SENTUL', group: 'S' }], 'sentul'), '1,2', 'stops stay in travel order');

function ids() { return R.state.vehicles.map(function(v) { return v.id; }).join(); }

function asyncTests() {
  assertEqual(R.getLiveStatus(), 'idle', 'idle before a route is chosen');
  R.setLiveRoute('U1710');
  assertEqual(R.getLiveStatus(), 'waiting', 'waiting before the first reply');
  assertEqual(R.state.lastRefresh, null, 'no refresh time before data');

  return R.pollLiveFeed().then(function() {
    assertEqual(R.getLiveStatus(), 'down', 'down when the feed fails');

    feedReply = feed();
    return R.pollLiveFeed();
  }).then(function() {
    assert(/category=rapid-bus-kl$/.test(feedUrls[feedUrls.length - 1]), 'main feed requested');
    assertEqual(R.getLiveStatus(), 'limited', 'main route without buses is limited, not offline');

    feedReply = feed(entity('FEED1', 'T105', 20), entity('OLD', 'T105', 600), entity('FUTURE', 'T105', -9999999),
      entity('OTHER', 'T999', 10));
    R.setLiveRoute('30000099');
    return R.pollLiveFeed();
  }).then(function() {
    assert(/category=rapid-bus-mrtfeeder$/.test(feedUrls[feedUrls.length - 1]), 'feeder feed requested');
    assertEqual(ids(), 'FEED1', 'old, future and other-route buses excluded');
    assertEqual(R.getLiveStatus(), 'live', 'feeder with buses is live');
    assert(Math.abs(Date.now() - R.state.lastRefresh - 20000) < 2000, 'refresh time is the GPS time');

    R.pruneStaleVehicles(Date.now() + 2 * 60 * 1000);
    assertEqual(ids(), 'FEED1', 'kept after 2 minutes');
    R.pruneStaleVehicles(Date.now() + 4 * 60 * 1000);
    assertEqual(ids(), '', 'dropped after 3 minutes');
    assertEqual(R.getLiveStatus(), 'empty', 'feeder without buses is empty');

    feedReply = feed(entity('MAIN1', 'U1710', 40));
    R.setLiveRoute('U1710');
    return R.pollLiveFeed();
  }).then(function() {
    assertEqual(ids(), 'MAIN1', 'switching route replaces the buses');
    assertEqual(R.getLiveStatus(), 'limited', 'main route with buses is limited');

    // A reply for a route the user has already left must be ignored
    R.setLiveRoute('30000099');
    var late = R.pollLiveFeed();
    R.setLiveRoute(null);
    return late;
  }).then(function() {
    assertEqual(ids(), '', 'late reply ignored');
  });
}

// ─── Results ───

asyncTests().catch(function(e) { failed++; console.error('  FAIL: ' + e.stack); }).then(function() {
  console.log('=== Summary ===');
  console.log('Passed: ' + passed);
  console.log('Failed: ' + failed);
  process.exit(failed > 0 ? 1 : 0);
});
