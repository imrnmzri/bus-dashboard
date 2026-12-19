(function() {
  'use strict';

  function resolveRouteId(vehicleRouteId, staticData) {
    if (!vehicleRouteId || !staticData || !staticData.routes) return null;
    if (staticData.routes[vehicleRouteId]) return vehicleRouteId;
    var idx = staticData._nameIndex || {};
    if (idx[vehicleRouteId]) return idx[vehicleRouteId];
    return null;
  }

  function secondsToDisplay(totalSeconds) {
    var secs = totalSeconds % 86400;
    var h = Math.floor(secs / 3600);
    var m = Math.floor((secs % 3600) / 60);
    var period = h >= 12 ? 'PM' : 'AM';
    var dh = h % 12;
    if (dh === 0) dh = 12;
    return {
      time: (dh < 10 ? '0' : '') + dh + ':' + (m < 10 ? '0' : '') + m,
      period: period,
      seconds: totalSeconds
    };
  }

  function getCurrentSeconds() {
    var now = new Date();
    return now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
  }

  /**
   * Determine which service_ids are active today based on calendar data.
   * Returns an object mapping service_id -> true for active services.
   * Result is cached on staticData._activeServiceCache for the day.
   */
  function getActiveServiceIds(staticData) {
    var now = new Date();
    var todayStr = now.getFullYear() +
      ('0' + (now.getMonth() + 1)).slice(-2) +
      ('0' + now.getDate()).slice(-2);

    // Bust cache if day changed
    if (staticData._activeServiceDay === todayStr && staticData._activeServiceCache) {
      return staticData._activeServiceCache;
    }

    var dayNames = ['su', 'mo', 'tu', 'we', 'th', 'fr', 'sa'];
    var todayDay = dayNames[now.getDay()];

    var active = {};
    var cal = staticData.calendar || {};
    var calDates = staticData.calendarDates || {};

    // Process weekly calendar entries
    for (var sid in cal) {
      var c = cal[sid];
      if (c[todayDay] && todayStr >= c.start && todayStr <= c.end) {
        active[sid] = true;
      }
    }

    // Process calendar_dates exceptions (type 1 = added, 2 = removed)
    for (var sid in calDates) {
      var exceptions = calDates[sid];
      for (var i = 0; i < exceptions.length; i++) {
        if (exceptions[i].d === todayStr) {
          if (exceptions[i].t === 1) { active[sid] = true; }
          else if (exceptions[i].t === 2) { delete active[sid]; }
        }
      }
    }

    staticData._activeServiceDay = todayStr;
    staticData._activeServiceCache = active;
    return active;
  }

  /**
   * Returns true if the trip is active today (or if no calendar data exists
   * for this dataset, treat all trips as active).
   */
  function isTripActiveToday(trip, activeSvcs, staticData) {
    // If dataset has no calendar data, all trips are active
    if (!staticData.calendar && !staticData.calendarDates) return true;
    // If trip has no service_id, treat as active (shouldn't happen)
    if (!trip.service_id) return true;
    return !!activeSvcs[trip.service_id];
  }

  /**
   * Haversine distance in km between two lat/lng points.
   * @param {number} lat1
   * @param {number} lon1
   * @param {number} lat2
   * @param {number} lon2
   * @returns {number} Distance in kilometers
   */
  function haversine(lat1, lon1, lat2, lon2) {
    var R = 6371;
    var dLat = (lat2 - lat1) * Math.PI / 180;
    var dLon = (lon2 - lon1) * Math.PI / 180;
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  // Find closest point on a shape polyline, return cumulative distance from start.
  // Optional startSeg constrains the search to shape indices >= startSeg.
  function closestOnShape(lat, lng, shape, cumDist, startSeg) {
    var bestDist = Infinity;
    var bestCum = 0;
    var bestLat = shape[0].lat;
    var bestLng = shape[0].lng;
    var bestSeg = startSeg || 0;

    var s = startSeg || 0;
    for (var i = s; i < shape.length - 1; i++) {
      var aLat = shape[i].lat, aLng = shape[i].lng;
      var bLat = shape[i + 1].lat, bLng = shape[i + 1].lng;

      var dx = bLng - aLng, dy = bLat - aLat;
      var segLenSq = dx * dx + dy * dy;

      var t;
      if (segLenSq === 0) {
        t = 0;
      } else {
        t = ((lng - aLng) * dx + (lat - aLat) * dy) / segLenSq;
        if (t < 0) t = 0;
        if (t > 1) t = 1;
      }

      var projLat = aLat + t * dy;
      var projLng = aLng + t * dx;
      var d = haversine(lat, lng, projLat, projLng);

      if (d < bestDist) {
        bestDist = d;
        bestLat = projLat;
        bestLng = projLng;
        bestCum = cumDist[i] + t * (cumDist[i + 1] - cumDist[i]);
        bestSeg = i;
      }
    }

    return { distance: bestCum, lat: bestLat, lng: bestLng, snapDist: bestDist, seg: bestSeg };
  }

  // Get the cumulative distance of a stop along the shape, using stop-sequence
  // order to constrain the projection (monotonic — stops are projected in order).
  function getStopDistanceOnShape(routeId, stopId, shape, cumDist, staticData) {
    if (!staticData._stopDistCache) staticData._stopDistCache = {};

    var fp = '';
    for (var fi = 0; fi < Math.min(10, shape.length); fi++) {
      fp += shape[fi].lat.toFixed(4) + shape[fi].lng.toFixed(4);
    }
    var key = routeId + '|' + fp;

    if (staticData._stopDistCache[key]) {
      var cached = staticData._stopDistCache[key];
      if (cached[stopId] !== undefined) return cached[stopId];
    }

    // Find a trip for this route whose shape matches and which contains the stop
    var targetTrip = null;
    for (var tid in staticData.trips) {
      var trip = staticData.trips[tid];
      if (trip.route_id !== routeId) continue;
      if (!trip.shape_id) continue;
      if (!trip.stop_times || trip.stop_times.length === 0) continue;
      if (staticData.shapes[trip.shape_id] !== shape) continue;

      for (var sj = 0; sj < trip.stop_times.length; sj++) {
        if (trip.stop_times[sj].stop_id === stopId) { targetTrip = trip; break; }
      }
      if (targetTrip) break;
    }

    if (!targetTrip) return null;

    // Project each stop in sequence order. Constrain search to a window
    // around the expected position based on stop sequence fraction, to
    // avoid jumping to the wrong pass on loop routes.
    var stopDists = {};
    var prevSeg = 0;
    var totalKm = cumDist[cumDist.length - 1];
    var totalStops = targetTrip.stop_times.length;

    for (var si = 0; si < totalStops; si++) {
      var st = targetTrip.stop_times[si];
      var sid = st.stop_id;
      if (!sid) continue;

      var s = staticData.stops[sid];
      if (!s) continue;

      var expectedDist = (si / totalStops) * totalKm;
      var windowHalf = totalKm * 0.2;
      var minDist = Math.max(0, expectedDist - windowHalf);
      var maxDist = Math.min(totalKm, expectedDist + windowHalf);

      var wStart = prevSeg;
      for (var wi = prevSeg; wi < cumDist.length; wi++) {
        if (cumDist[wi] >= minDist) { wStart = wi; break; }
      }

      var wEnd = shape.length - 1;
      for (var wi = wStart; wi < cumDist.length; wi++) {
        if (cumDist[wi] > maxDist) { wEnd = wi - 1; break; }
      }

      var bestDist = Infinity;
      var bestCum = prevSeg > 0 ? cumDist[prevSeg] : 0;
      var bestSeg = wStart;

      for (var i = wStart; i < Math.min(wEnd, shape.length - 1); i++) {
        var aLat = shape[i].lat, aLng = shape[i].lng;
        var bLat = shape[i + 1].lat, bLng = shape[i + 1].lng;

        var dx = bLng - aLng, dy = bLat - aLat;
        var segLenSq = dx * dx + dy * dy;

        var t;
        if (segLenSq === 0) { t = 0; }
        else {
          t = ((s.lon - aLng) * dx + (s.lat - aLat) * dy) / segLenSq;
          if (t < 0) t = 0;
          if (t > 1) t = 1;
        }

        var projLat = aLat + t * dy;
        var projLng = aLng + t * dx;
        var d = haversine(s.lat, s.lon, projLat, projLng);

        if (d < bestDist) {
          bestDist = d;
          bestCum = cumDist[i] + t * (cumDist[i + 1] - cumDist[i]);
          bestSeg = i;
        }
      }

      stopDists[sid] = bestCum;
      prevSeg = bestSeg;
    }

    staticData._stopDistCache[key] = stopDists;
    return stopDists[stopId];
  }

  /**
   * The distinct paths a route runs: usually one per direction, or a single loop.
   * Trips sharing a shape are one path, with their stop lists combined in order.
   * Returns [{ direction_id, shape, stopIds }], cached on staticData.
   */
  function getRoutePaths(routeId, staticData) {
    if (!routeId || !staticData || !staticData.trips) return [];
    if (!staticData._pathCache) staticData._pathCache = {};
    if (staticData._pathCache[routeId]) return staticData._pathCache[routeId];

    var byKey = {}, paths = [];
    for (var tid in staticData.trips) {
      var trip = staticData.trips[tid];
      if (trip.route_id !== routeId || !trip.stop_times || trip.stop_times.length === 0) continue;

      var ids = trip.stop_times.map(function(st) { return st.stop_id; }).filter(Boolean);
      var key = trip.shape_id || ids.join('|');
      var path = byKey[key];
      if (!path) {
        var shape = staticData.shapes ? staticData.shapes[trip.shape_id] : null;
        path = byKey[key] = {
          direction_id: trip.direction_id,
          shape: shape && shape.length >= 2 ? shape : null,
          stopIds: []
        };
        paths.push(path);
      }
      // Add stops this path does not have yet, after the stop they follow
      var at = -1;
      for (var i = 0; i < ids.length; i++) {
        var found = path.stopIds.indexOf(ids[i]);
        if (found === -1) { path.stopIds.splice(++at, 0, ids[i]); }
        else if (found > at) { at = found; }
      }
    }
    paths.sort(function(a, b) { return (a.direction_id || 0) - (b.direction_id || 0); });
    staticData._pathCache[routeId] = paths;
    return paths;
  }

  // Paths on which a bus can be boarded at this stop. The end of one direction is
  // the start of the other, so skip paths that finish here if any path continues.
  function getPathsForStop(routeId, stopId, staticData) {
    var serving = getRoutePaths(routeId, staticData).filter(function(p) {
      return p.stopIds.indexOf(stopId) !== -1;
    });
    var boarding = serving.filter(function(p) {
      return p.stopIds[p.stopIds.length - 1] !== stopId;
    });
    return boarding.length > 0 ? boarding : serving;
  }

  // The path to show for a route: the one serving the stop, else the first
  function getMainPath(routeId, staticData, stopId) {
    var serving = stopId ? getPathsForStop(routeId, stopId, staticData) : [];
    return serving[0] || getRoutePaths(routeId, staticData)[0] || null;
  }

  function getRouteShape(routeId, staticData, stopId) {
    var path = getMainPath(routeId, staticData, stopId);
    return path ? path.shape : null;
  }

  // Precalculate cumulative distances for a shape
  function buildCumDist(shape) {
    var cum = [0];
    for (var i = 1; i < shape.length; i++) {
      cum.push(cum[i - 1] + haversine(shape[i - 1].lat, shape[i - 1].lng, shape[i].lat, shape[i].lng));
    }
    return cum;
  }

  // Calculate LIVE ETA based on bus GPS positions: the soonest bus on any path
  // that serves the stop
  function getLiveETA(selectedRouteId, selectedStopId, vehicles, staticData) {
    if (!selectedRouteId || !selectedStopId) return null;

    var allPaths = getRoutePaths(selectedRouteId, staticData);
    var serving = getPathsForStop(selectedRouteId, selectedStopId, staticData);
    var best = null;

    for (var i = 0; i < serving.length; i++) {
      var path = serving[i];
      // With two directions, only count buses known to be travelling this way
      var candidates = allPaths.length < 2 ? vehicles : vehicles.filter(function(v) {
        return v.direction_id === path.direction_id;
      });
      var eta = getLiveETAOnPath(path, selectedRouteId, selectedStopId, candidates, staticData);
      if (!eta) continue;
      // Stop progress is drawn for the first path only
      if (i > 0) eta.bestBusDistance = null;
      if (!best || eta.arrivalSeconds < best.arrivalSeconds) best = eta;
    }
    return best;
  }

  function getLiveETAOnPath(path, selectedRouteId, selectedStopId, vehicles, staticData) {
    var shape = path.shape;
    if (!shape) return null;

    var cumDist = buildCumDist(shape);
    var totalKm = cumDist[cumDist.length - 1];
    var stop = staticData.stops ? staticData.stops[selectedStopId] : null;
    if (!stop) return null;

    var stopDist = getStopDistanceOnShape(selectedRouteId, selectedStopId, shape, cumDist, staticData);
    if (stopDist === null || stopDist === undefined) return null;

    // Detect loop: shape start and end within 100m
    var isLoop = haversine(shape[0].lat, shape[0].lng, shape[shape.length-1].lat, shape[shape.length-1].lng) < 0.1;

    // Find the first stop's shape distance to detect terminal-idling buses
    var firstStopDist = 0;
    var lastStopDist = totalKm;
    var stopIds = path.stopIds;
    if (stopIds.length > 0) {
      var fsd = getStopDistanceOnShape(selectedRouteId, stopIds[0], shape, cumDist, staticData);
      if (fsd !== null && fsd !== undefined) firstStopDist = fsd;
      var lsd = getStopDistanceOnShape(selectedRouteId, stopIds[stopIds.length-1], shape, cumDist, staticData);
      if (lsd !== null && lsd !== undefined) lastStopDist = lsd;
    }

    function isIdleAtTerminal(busSnap) {
      // Within 500m of first stop, OR on loop routes: within 500m of last stop (same physical place)
      if (Math.abs(busSnap.distance - firstStopDist) < 0.5) return true;
      if (isLoop && Math.abs(busSnap.distance - lastStopDist) < 0.5) return true;
      return false;
    }

    var best = null;

    for (var i = 0; i < vehicles.length; i++) {
      var v = vehicles[i];
      if (v.route_id !== selectedRouteId) continue;

      var busSnap = closestOnShape(v.lat, v.lng, shape, cumDist);

      // Bus must be within 300m of the shape to be considered on route
      if (busSnap.snapDist > 0.3) continue;

      var isIdle = v.speed <= 3 && isIdleAtTerminal(busSnap);
      if (isIdle) continue; // idle buses → schedule handles them

      // Compute remaining distance to stop.
      // On loop routes, if the bus has passed the stop it will not serve
      // it again until the next scheduled cycle — let schedule handle it.
      var remainingKm;
      if (busSnap.distance <= stopDist) {
        remainingKm = stopDist - busSnap.distance;
      } else {
        // Bus has passed the stop — skip it, schedule will show next departure
        continue;
      }

      var speedKmh = v.speed > 3 ? v.speed : 25;

      // Apply a road factor: shape distance * 1.2 to account for deviations
      var etaSeconds = (remainingKm * 1.2 / speedKmh) * 3600;

      // A moving bus has kept going since its last GPS fix
      if (v.ts && v.speed > 3) {
        var ageSeconds = Math.max(0, (Date.now() - v.ts) / 1000);
        etaSeconds = Math.max(0, etaSeconds - ageSeconds);
      }

      var candidate = {
        seconds: etaSeconds,
        vehicleLabel: v.vehicle_label || '',
        remainingKm: remainingKm,
        speedKmh: speedKmh,
        busDistance: busSnap.distance
      };

      if (!best || etaSeconds < best.seconds) {
        best = candidate;
      }
    }

    if (!best) return null;

    var nowSec = getCurrentSeconds();
    var arrivalSec = nowSec + Math.round(best.seconds);
    var display = secondsToDisplay(arrivalSec);

    return {
      stopName: stop.name || selectedStopId,
      time: display.time,
      period: display.period,
      arrivalSeconds: arrivalSec,
      vehicleLabel: best.vehicleLabel,
      busCount: 1,
      isProjected: false,
      stopLat: stop.lat,
      stopLng: stop.lon,
      bestBusDistance: best.busDistance
    };
  }

  // Schedule-based fallback
  function getScheduleETA(selectedRouteId, selectedStopId, staticData) {
    if (!selectedRouteId || !selectedStopId) return null;

    var nowSeconds = getCurrentSeconds();
    var lookahead = 26 * 3600;
    var bestArrival = null;

    // Determine which services are active today
    var activeSvcs = getActiveServiceIds(staticData);

    // Check if this route has frequency-based scheduling (exact_times=0).
    // For these routes, the trip defines the stop-to-stop pattern and
    // frequencies.txt defines the actual departure headway.
    var isFrequencyBased = false;
    if (staticData.frequencies && staticData.frequencies[selectedRouteId]) {
      var freqEntries = staticData.frequencies[selectedRouteId];
      for (var fe = 0; fe < freqEntries.length; fe++) {
        if (freqEntries[fe].exact_times === 0) { isFrequencyBased = true; break; }
      }
    }

    if (isFrequencyBased) {
      // Frequency-based: compute departures from headway
      var freqDeparture = null;
      for (var fi = 0; fi < freqEntries.length; fi++) {
        var f = freqEntries[fi];
        var headwaySecs = f.headway_secs;
        var windows = [
          { s: f.start_seconds, e: f.end_seconds },
          { s: f.start_seconds + 86400, e: f.end_seconds + 86400 }
        ];
        for (var w = 0; w < windows.length; w++) {
          var ws = windows[w].s, we = windows[w].e;
          if (ws > we) continue;
          var k = Math.ceil((nowSeconds - ws) / headwaySecs);
          if (k < 0) k = 0;
          var departure = ws + k * headwaySecs;
          if (departure >= nowSeconds && departure <= we) {
            if (freqDeparture === null || departure < freqDeparture) freqDeparture = departure;
          }
        }
      }

      if (freqDeparture !== null) {
        // Find travel time from first stop to selected stop using active trips
        var tripTravelSeconds = null;
        for (var tid in staticData.trips) {
          var trip = staticData.trips[tid];
          if (trip.route_id !== selectedRouteId) continue;
          if (!isTripActiveToday(trip, activeSvcs, staticData)) continue;
          if (!trip.stop_times) continue;
          for (var j = 0; j < trip.stop_times.length; j++) {
            if (trip.stop_times[j].stop_id === selectedStopId) {
              var tripStartSec = trip.stop_times[0].arrival_seconds;
              var stopArrivalSec = trip.stop_times[j].arrival_seconds;
              var travel = stopArrivalSec - tripStartSec;
              if (travel < 0) travel += 86400;
              if (tripTravelSeconds === null || travel < tripTravelSeconds) {
                tripTravelSeconds = travel;
              }
              break;
            }
          }
        }
        if (tripTravelSeconds !== null) {
          bestArrival = freqDeparture + tripTravelSeconds;
        }
      }
    } else {
      // Timetabled: use exact stop_times from trips
      for (var tid in staticData.trips) {
        var trip = staticData.trips[tid];
        if (trip.route_id !== selectedRouteId) continue;
        if (!isTripActiveToday(trip, activeSvcs, staticData)) continue;
        if (!trip.stop_times) continue;
        for (var j = 0; j < trip.stop_times.length; j++) {
          var st = trip.stop_times[j];
          if (st.stop_id !== selectedStopId) continue;
          var arrival = st.arrival_seconds;
          if (arrival >= 86400) arrival = arrival % 86400;
          if (arrival < nowSeconds) arrival += 86400;
          if (arrival > nowSeconds && arrival < nowSeconds + lookahead) {
            if (!bestArrival || arrival < bestArrival) bestArrival = arrival;
          }
        }
      }
    }

    if (!bestArrival) return null;

    var stop = staticData.stops ? staticData.stops[selectedStopId] : null;
    var display = secondsToDisplay(bestArrival);

    return {
      stopName: stop ? stop.name : selectedStopId,
      time: display.time,
      period: display.period,
      arrivalSeconds: bestArrival,
      vehicleLabel: '',
      busCount: 0,
      isProjected: true,
      stopLat: stop ? stop.lat : 0,
      stopLng: stop ? stop.lon : 0
    };
  }

  function getNextStop(selectedRouteId, selectedStopId, vehicles, staticData) {
    if (!staticData || !staticData.trips) return null;
    if (!selectedRouteId) return null;

    // Count buses on this route
    var routeBusCount = 0;
    if (vehicles && vehicles.length > 0) {
      for (var i = 0; i < vehicles.length; i++) {
        var vr = resolveRouteId(vehicles[i].route_id, staticData);
        if (vr === selectedRouteId) routeBusCount++;
      }
    }

    // TRY LIVE ETA FIRST
    if (selectedStopId) {
      var live = getLiveETA(selectedRouteId, selectedStopId, vehicles, staticData);
      if (live) {
        live.busCount = routeBusCount;
        return live;
      }

      // Fall back to schedule
      var sched = getScheduleETA(selectedRouteId, selectedStopId, staticData);
      if (sched) {
        sched.busCount = routeBusCount;
        return sched;
      }

      var stop = staticData.stops ? staticData.stops[selectedStopId] : null;
      return {
        stopName: stop ? stop.name : 'Stop',
        time: '--:--', period: '',
        arrivalSeconds: 0, vehicleLabel: '',
        busCount: routeBusCount, isProjected: true
      };
    }

    // No stop selected — soonest stop across all trips
    if (!selectedStopId) {
      var nowSeconds = getCurrentSeconds();
      var lookahead = 26 * 3600;
      var best = null;

      var activeSvcs = getActiveServiceIds(staticData);

      for (var tid in staticData.trips) {
        var trip = staticData.trips[tid];
        if (trip.route_id !== selectedRouteId) continue;
        if (!isTripActiveToday(trip, activeSvcs, staticData)) continue;
        if (!trip.stop_times || trip.stop_times.length === 0) continue;

        for (var j = 0; j < trip.stop_times.length; j++) {
          var st = trip.stop_times[j];
          var arrival = st.arrival_seconds;
          // Normalize GTFS times that cross midnight
          if (arrival >= 86400) arrival = arrival % 86400;
          // If this time has already passed today, wrap to tomorrow
          if (arrival < nowSeconds) arrival += 86400;

          if (arrival > nowSeconds && arrival < nowSeconds + lookahead) {
            if (!best || arrival < best.arrival_seconds) {
              var stopInfo = staticData.stops ? staticData.stops[st.stop_id] : null;
              best = {
                stopName: stopInfo ? stopInfo.name : (st.stop_id || 'Unknown'),
                arrival_seconds: arrival,
                busCount: routeBusCount,
                isProjected: true
              };
            }
            break;
          }
        }
      }

      if (best) {
        var display = secondsToDisplay(best.arrival_seconds);
        best.time = display.time;
        best.period = display.period;
        return best;
      }

      return {
        stopName: 'No upcoming stops',
        time: '--:--', period: '',
        arrivalSeconds: 0, vehicleLabel: '',
        busCount: routeBusCount, isProjected: true
      };
    }

    return null;
  }

  // Stops in travel order along one path: the one serving stopId, else the first
  function getStopsForRoute(routeId, staticData, stopId) {
    var path = getMainPath(routeId, staticData, stopId);
    return path ? listStops(path.stopIds, staticData) : [];
  }

  function listStops(stopIds, staticData) {
    return stopIds.map(function(id, i) {
      var s = staticData.stops[id];
      return { stop_id: id, name: s ? s.name : id, order: i };
    });
  }

  /**
   * Every stop on the route, grouped by direction, each listed once under a
   * direction in which it can be boarded: [{ towards, direction_id, stops }]
   */
  function getStopGroups(routeId, staticData) {
    return getRoutePaths(routeId, staticData).map(function(path) {
      var ids = path.stopIds.filter(function(id) {
        return getMainPath(routeId, staticData, id) === path;
      });
      var last = staticData.stops[path.stopIds[path.stopIds.length - 1]];
      return {
        towards: last ? last.name : '',
        direction_id: path.direction_id,
        stops: listStops(ids, staticData)
      };
    });
  }

  function getTimeUntil(nextStop) {
    if (!nextStop || !nextStop.arrivalSeconds) return -1;
    var now = getCurrentSeconds();
    var diff = nextStop.arrivalSeconds - now;
    if (diff < 0) diff += 86400;
    return Math.max(0, Math.round(diff / 60));
  }

  // Return all stop -> shape distance mappings for a route (cached)
  function getAllStopDistances(routeId, staticData, stopId) {
    if (!staticData._allStopDistCache) staticData._allStopDistCache = {};
    var cacheKey = routeId + '|' + (stopId || '');
    if (staticData._allStopDistCache[cacheKey]) return staticData._allStopDistCache[cacheKey];

    var shape = getRouteShape(routeId, staticData, stopId);
    if (!shape) { staticData._allStopDistCache[cacheKey] = {}; return {}; }
    var cumDist = buildCumDist(shape);
    var stops = getStopsForRoute(routeId, staticData, stopId);
    var result = {};
    for (var i = 0; i < stops.length; i++) {
      var sid = stops[i].stop_id;
      var d = getStopDistanceOnShape(routeId, sid, shape, cumDist, staticData);
      if (d !== null && d !== undefined) result[sid] = d;
    }
    staticData._allStopDistCache[cacheKey] = result;
    return result;
  }

  window.RapidKL = window.RapidKL || {};
  window.RapidKL.getNextStop = getNextStop;
  window.RapidKL.getStopsForRoute = getStopsForRoute;
  window.RapidKL.getStopGroups = getStopGroups;
  window.RapidKL.getRoutePaths = getRoutePaths;
  window.RapidKL.getPathsForStop = getPathsForStop;
  window.RapidKL.getTimeUntil = getTimeUntil;
  window.RapidKL.getAllStopDistances = getAllStopDistances;

})();
