(function() {
  'use strict';

  var map = null;
  var routeLayer = null;
  var busLayer = null;
  var stopLayer = null;
  var currentStops = [];

  // Pale, minimal background so the route and buses stand out
  var MAP_STYLE = 'https://tiles.openfreemap.org/styles/positron';

  function initMap() {
    if (map) return;

    map = L.map('map', {
      zoomControl: false,
      attributionControl: false,
      preferCanvas: true,
      maxZoom: 19
    }).setView([3.139, 101.6869], 13);

    L.control.zoom({ position: 'bottomright' }).addTo(map);
    map.attributionControl = L.control.attribution({ position: 'bottomleft', prefix: false }).addTo(map);

    L.maplibreGL({ style: MAP_STYLE }).addTo(map);

    // The route line sits in its own layer, always below the stops
    map.createPane('route').style.zIndex = 390;
    map.getPane('route').style.pointerEvents = 'none';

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
        pane: 'route',
        interactive: false,
        color: '#60a5fa',
        weight: 5,
        opacity: opacity,
        smoothFactor: 1,
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(routeLayer);

      [latlngs[0], latlngs[latlngs.length - 1]].forEach(function(end) {
        L.circleMarker(end, { pane: 'route', interactive: false, radius: 5, color: '#60a5fa', fillColor: '#60a5fa', fillOpacity: 0.9 * opacity, weight: 0 }).addTo(routeLayer);
      });
    });
  }

  function clearRoute() {
    routeLayer.clearLayers();
    stopLayer.clearLayers();
    currentStops = [];
    map.setView([3.139, 101.6869], 13);
  }

  function drawStopMarkers(selectedStopId) {
    stopLayer.clearLayers();
    currentStops.forEach(function(s) {
      var isSelected = s.stop_id === selectedStopId;
      L.circleMarker([s.lat, s.lon], {
        radius: isSelected ? 7 : 3.5,
        fillColor: isSelected ? '#2563eb' : 'white',
        color: isSelected ? 'white' : '#2563eb',
        weight: isSelected ? 2 : 1.5,
        fillOpacity: 1
      }).bindTooltip(s.name, {
        direction: 'top',
        offset: [0, -4],
        permanent: isSelected,
        className: 'bus-tooltip'
      }).addTo(stopLayer);
    });
  }

  // Show a route's stops, and move the map to the selected one or fit them all
  function drawStops(stops, selectedStopId) {
    currentStops = stops;
    highlightStop(selectedStopId);
    if (!selectedStopId && stops.length > 0) {
      map.fitBounds(stops.map(function(s) { return [s.lat, s.lon]; }), { padding: [20, 20], maxZoom: 17 });
    }
  }

  // Mark one of the drawn stops as selected and move the map to it
  function highlightStop(stopId) {
    drawStopMarkers(stopId);
    var stop = currentStops.find(function(s) { return s.stop_id === stopId; });
    if (stop) map.setView([stop.lat, stop.lon], 16, { animate: true, duration: 0.5 });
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
        '<strong>' + v.vehicle_label + '</strong>' +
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
