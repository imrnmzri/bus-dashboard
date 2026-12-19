(function() {
  'use strict';

  var updateInterval = null;

  function el(id) { return document.getElementById(id); }

  function setStatus(id, state) {
    var dot = el(id);
    if (!dot) return;
    dot.className = 'status-dot ' + state;
  }

  function showLoading(show, text) {
    var overlay = el('loading-overlay');
    var label = el('loading-text');
    if (overlay) overlay.className = 'loading-overlay' + (show ? ' visible' : '');
    if (label && text) label.textContent = text;
  }

  function populateStopDropdown(routeId) {
    var select = el('stop-select');
    if (!select) return;

    var state = RapidKL.state;
    if (!state.static || !routeId) {
      select.innerHTML = '<option value="">First select a route</option>';
      select.disabled = true;
      return;
    }

    var groups = RapidKL.getStopGroups(routeId, state.static);
    var count = groups.reduce(function(n, g) { return n + g.stops.length; }, 0);
    select.disabled = false;
    select.innerHTML = '<option value="">All stops (' + count + ')</option>';

    groups.forEach(function(group) {
      var parent = select;
      if (groups.length > 1) {
        parent = document.createElement('optgroup');
        parent.label = 'Towards ' + group.towards;
        select.appendChild(parent);
      }
      group.stops.forEach(function(stop) {
        var opt = document.createElement('option');
        opt.value = stop.stop_id;
        opt.textContent = stop.name;
        parent.appendChild(opt);
      });
    });
  }

  function renderStopProgress(stops, selectedStopId, bestBusDistance, stopDistances) {
    var html = '';
    if (!stops || stops.length === 0) return '';

    for (var i = 0; i < stops.length; i++) {
      var sid = stops[i].stop_id;
      var sd = stopDistances[sid];

      var cls = 'progress-dot';
      if (sid === selectedStopId) cls += ' selected';
      if (bestBusDistance !== null && sd !== undefined && sd <= bestBusDistance) {
        cls += ' passed';
      }

      html += '<span class="' + cls + '" title="' + (stops[i].name || sid) + '"></span>';
    }

    return html;
  }

  // Live feed status -> dot colour, and text for when no buses are showing
  var LIVE_DOT = { idle: '', waiting: 'warn', empty: 'warn', limited: 'warn', live: 'ok', down: 'fail' };
  var LIVE_TEXT = { limited: 'Limited live data', waiting: 'Waiting for live buses\u2026', empty: 'No live buses', down: 'Live feed offline' };

  var KIOSK_URL = 'https://myrapidbus.prasarana.com.my/kiosk';

  function busCountText(count) {
    var status = RapidKL.getLiveStatus();
    if (count > 0) {
      return count + ' bus' + (count !== 1 ? 'es' : '') + (status === 'limited' ? ' \u00B7 limited' : '');
    }
    return LIVE_TEXT[status] || '';
  }

  // When buses may be missing, the count links to the official kiosk
  function renderBusCount(count) {
    var link = el('bus-count');
    link.textContent = busCountText(count);
    if (RapidKL.getLiveStatus() === 'limited') {
      link.href = KIOSK_URL;
      link.title = 'Some buses may be missing. Open the official kiosk to see them all.';
    } else {
      link.removeAttribute('href');
      link.removeAttribute('title');
    }
  }

  function updateBottomBar(nextStop, staticData) {
    var state = RapidKL.state;

    if (!state.static) {
      setStatus('stat-static', 'fail');
      setStatus('stat-live', 'fail');
      setStatus('stat-match', 'fail');
      el('stop-name').textContent = 'Loading schedule...';
      el('eta-text').textContent = '-- min';
      el('eta-text').className = 'live';
      el('bus-count').textContent = '';
      el('bus-count').removeAttribute('href');
      el('stop-progress').innerHTML = '';
      return;
    }

    setStatus('stat-static', 'ok');
    setStatus('stat-live', LIVE_DOT[RapidKL.getLiveStatus()]);

    var routeId = state.selectedRouteId;
    var stopId = state.selectedStopId || null;

    if (!routeId) {
      el('stop-name').textContent = 'Select a route to begin';
      el('eta-text').textContent = '-- min';
      el('eta-text').className = 'live';
      el('bus-count').textContent = '';
      el('bus-count').removeAttribute('href');
      el('stop-progress').innerHTML = '';
      return;
    }

    var stops = RapidKL.getStopsForRoute(routeId, staticData, stopId || undefined);
    var stopDistances = RapidKL.getAllStopDistances(routeId, staticData, stopId || undefined);
    var bestBusDistance = null;

    if (nextStop && !nextStop.isProjected) {
      bestBusDistance = nextStop.bestBusDistance !== undefined ? nextStop.bestBusDistance : null;
    }

    el('stop-progress').innerHTML = renderStopProgress(stops, stopId, bestBusDistance, stopDistances);

    if (!nextStop || !nextStop.arrivalSeconds) {
      el('stop-name').textContent = stopId ? (nextStop && nextStop.stopName ? nextStop.stopName : 'No schedule') : 'Select a stop';
      el('eta-text').textContent = '-- min';
      el('eta-text').className = nextStop && nextStop.isProjected ? '' : 'live';
      renderBusCount(nextStop ? nextStop.busCount : 0);
      setStatus('stat-match', 'warn');
      return;
    }

    var mins = RapidKL.getTimeUntil(nextStop);
    el('stop-name').textContent = nextStop.stopName || '';

    if (mins === 0) {
      el('eta-text').textContent = 'NOW';
    } else if (mins < 60) {
      el('eta-text').textContent = '~' + mins + ' min';
    } else {
      el('eta-text').textContent = '~' + Math.floor(mins / 60) + 'h ' + (mins % 60) + 'm';
    }

    el('eta-text').className = nextStop.isProjected ? '' : 'live';

    setStatus('stat-match', nextStop.arrivalSeconds > 0 ? 'ok' : 'warn');

    renderBusCount(nextStop.busCount);
  }

  function updateUI() {
    var state = RapidKL.state;
    RapidKL.syncPickers();
    if (!state.static) {
      updateBottomBar(null, null);
      return;
    }

    var routeId = state.selectedRouteId;
    var stopId = state.selectedStopId || null;

    if (!routeId) {
      updateBottomBar(null, state.static);
      return;
    }

    var nextStop = RapidKL.getNextStop(routeId, stopId, state.vehicles, state.static);
    updateBottomBar(nextStop, state.static);
  }

  function startUI() {
    updateUI();
    if (updateInterval) clearInterval(updateInterval);
    updateInterval = setInterval(updateUI, 5000);
    el('loading-overlay').className = 'loading-overlay';
  }

  window.RapidKL = window.RapidKL || {};
  window.RapidKL.updateUI = updateUI;
  window.RapidKL.startUI = startUI;
  window.RapidKL.populateStopDropdown = populateStopDropdown;
  window.RapidKL.showLoading = showLoading;
  window.RapidKL.setStatus = setStatus;
})();
