(function() {
  'use strict';

  var map = null;
  var routeLayer = null;
  var busLayer = null;
  var stopLayer = null;
  var currentStops = [];
  var currentSelectedStopId = null;

  function initMap() {
    if (map) return;

    map = L.map('map', {
      zoomControl: false,
      attributionControl: false,
      preferCanvas: true
    }).setView([3.139, 101.6869], 13);

    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
    }).addTo(map);

    L.control.zoom({ position: 'bottomright' }).addTo(map);
    L.control.attribution({ position: 'bottomleft', prefix: false }).addTo(map);

    routeLayer = L.layerGroup().addTo(map);
    busLayer = L.layerGroup().addTo(map);
    stopLayer = L.layerGroup().addTo(map);

    console.log('[map] Ready');
  }

  // Draw every path of a route. Paths not in activePaths are dimmed.
  function drawRoute(paths, activePaths) {
    routeLayer.clearLayers();

    var drawable = (paths || []).filter(function(p) { return p.shape; });
    function isActive(p) { return !activePaths || activePaths.length === 0 || activePaths.indexOf(p) !== -1; }
    // Dimmed paths first, so the active one stays on top where they overlap
    drawable.sort(function(a, b) { return isActive(a) - isActive(b); });

    drawable.forEach(function(p) {
      var opacity = isActive(p) ? 1 : 0.35;
      var latlngs = p.shape.map(function(pt) { return [pt.lat, pt.lng]; });

      L.polyline(latlngs, {
        color: '#60a5fa',
        weight: 5,
        opacity: opacity,
        smoothFactor: 1,
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(routeLayer);

      [latlngs[0], latlngs[latlngs.length - 1]].forEach(function(end) {
        L.circleMarker(end, { radius: 5, color: '#60a5fa', fillColor: '#60a5fa', fillOpacity: 0.9 * opacity, weight: 0 }).addTo(routeLayer);
      });
    });
  }

  function clearRoute() {
    routeLayer.clearLayers();
    stopLayer.clearLayers();
    currentStops = [];
    currentSelectedStopId = null;
    map.setView([3.139, 101.6869], 13);
  }

  function drawStops(stops, selectedStopId) {
    stopLayer.clearLayers();
    currentStops = stops || [];
    currentSelectedStopId = selectedStopId || null;

    if (!stops || stops.length === 0) return;

    for (var i = 0; i < stops.length; i++) {
      var s = stops[i];
      if (!s.lat || !s.lon) continue;

      var isSelected = selectedStopId && s.stop_id === selectedStopId;

      var marker = L.circleMarker([s.lat, s.lon], {
        radius: isSelected ? 6 : 4,
        fillColor: isSelected ? '#60a5fa' : '#94a3b8',
        color: 'white',
        weight: 1.5,
        fillOpacity: 1,
        opacity: 1,
        zIndexOffset: isSelected ? 500 : 100
      });

      marker.bindTooltip(s.name || s.stop_id, {
        direction: 'top',
        offset: [0, -4],
        className: 'bus-tooltip'
      });

      marker.addTo(stopLayer);
    }

    if (!selectedStopId && stops.length > 0) {
      var bounds = L.latLngBounds();
      for (var k = 0; k < stops.length; k++) {
        if (stops[k].lat && stops[k].lon) bounds.extend([stops[k].lat, stops[k].lon]);
      }
      if (bounds.isValid()) map.fitBounds(bounds, { padding: [20, 20], maxZoom: 17 });
    }
  }

  function highlightStop(stopId) {
    if (!currentStops.length) return;

    currentSelectedStopId = stopId || null;
    stopLayer.clearLayers();

    for (var i = 0; i < currentStops.length; i++) {
      var s = currentStops[i];
      if (!s.lat || !s.lon) continue;

      var isSelected = stopId && s.stop_id === stopId;

      var marker = L.circleMarker([s.lat, s.lon], {
        radius: isSelected ? 6 : 4,
        fillColor: isSelected ? '#60a5fa' : '#94a3b8',
        color: 'white',
        weight: 1.5,
        fillOpacity: 1,
        opacity: 1,
        zIndexOffset: isSelected ? 500 : 100
      });

      marker.bindTooltip(s.name || s.stop_id, {
        direction: 'top',
        offset: [0, -4],
        permanent: isSelected,
        className: 'bus-tooltip'
      });

      marker.addTo(stopLayer);

      if (isSelected) {
        map.setView([s.lat, s.lon], 16, { animate: true, duration: 0.5 });
      }
    }
  }

  function updateBuses(vehicles, selectedRouteId) {
    busLayer.clearLayers();

    var filtered = vehicles;
    if (selectedRouteId) {
      filtered = [];
      for (var i = 0; i < vehicles.length; i++) {
        if (vehicles[i].route_id === selectedRouteId) {
          filtered.push(vehicles[i]);
        }
      }
    }

    for (var j = 0; j < filtered.length; j++) {
      var v = filtered[j];
      var latlng = [v.lat, v.lng];
      if (latlng[0] === 0 && latlng[1] === 0) continue;

      var rotation = v.bearing || 0;

      var html = '<div class="bus-marker-inner" style="transform:rotate(' + rotation + 'deg)">' +
        '<svg width="36" height="36" viewBox="0 0 36 36">' +
        '<circle cx="18" cy="18" r="13" fill="#60a5fa"/>' +
        '<polygon points="18,7 22.5,18 18,16 13.5,18" fill="white"/>' +
        '</svg></div>';

      var popupContent = '<div class="bus-popup">' +
        '<strong>' + (v.vehicle_label || v.bus_no || '') + '</strong>' +
        '<br>GPS: ' + (v.gps_time || '--') +
        '<br>Speed: ' + (v.speed || 0) + ' km/h' +
        '</div>';

      var marker = L.marker(latlng, {
        icon: L.divIcon({ className: 'bus-marker-icon', html: html, iconSize: [36, 36], iconAnchor: [18, 18] }),
        zIndexOffset: 1000
      });

      marker.bindPopup(popupContent, { className: 'bus-popup-wrapper', closeButton: false, offset: [0, -16] });
      marker.addTo(busLayer);
    }
  }

  window.RapidKL = window.RapidKL || {};
  window.RapidKL.initMap = initMap;
  window.RapidKL.drawRoute = drawRoute;
  window.RapidKL.clearRoute = clearRoute;
  window.RapidKL.updateBuses = updateBuses;
  window.RapidKL.drawStops = drawStops;
  window.RapidKL.highlightStop = highlightStop;
})();
