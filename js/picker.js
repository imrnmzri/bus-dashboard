(function() {
  'use strict';

  // Turns a <select> into a button that opens a searchable list. The hidden
  // <select> still holds the options and selection, and still fires "change",
  // so the rest of the app works with it as before.

  var pickers = [];
  var open = null; // the picker whose panel is showing

  // Items whose text contains every typed word, in any order. Ungrouped matches
  // that start with the query come first ("17" lists 170 before T417).
  function filterPickerItems(items, query) {
    var q = query.trim().toLowerCase();
    if (!q) return items;
    var words = q.split(/\s+/);
    var matches = items.filter(function(item) {
      var text = item.text.toLowerCase();
      return item.value && words.every(function(w) { return text.indexOf(w) !== -1; });
    });
    if (matches.some(function(item) { return item.group; })) return matches; // keep stops in travel order
    function startsWith(item) { return item.text.toLowerCase().indexOf(q) === 0; }
    return matches.filter(startsWith).concat(matches.filter(function(item) { return !startsWith(item); }));
  }

  function readItems(select) {
    return Array.prototype.map.call(select.options, function(opt) {
      var parent = opt.parentNode;
      return { value: opt.value, text: opt.textContent, group: parent !== select ? parent.label : '' };
    });
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function createPicker(select, placeholder) {
    if (!select) return;
    var id = select.id + '-list';
    var button = el('button', 'picker-button');
    button.type = 'button';
    button.setAttribute('aria-haspopup', 'listbox');
    button.setAttribute('aria-expanded', 'false');
    select.hidden = true;
    select.parentNode.appendChild(button);

    var panel = el('div', 'picker-panel');
    panel.hidden = true;
    var input = el('input', 'picker-search');
    input.type = 'text';
    input.placeholder = placeholder;
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.setAttribute('autocorrect', 'off');
    input.setAttribute('autocapitalize', 'off');
    input.setAttribute('enterkeyhint', 'done');
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-label', placeholder);
    input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-controls', id);
    var list = el('div', 'picker-list');
    list.id = id;
    list.setAttribute('role', 'listbox');
    panel.appendChild(input);
    panel.appendChild(list);
    document.getElementById('map-container').appendChild(panel);

    var rows = [];
    var active = -1;

    function setActive(index) {
      if (rows[active]) rows[active].node.classList.remove('active');
      active = index;
      if (!rows[active]) { input.removeAttribute('aria-activedescendant'); return; }
      rows[active].node.classList.add('active');
      rows[active].node.scrollIntoView({ block: 'nearest' });
      input.setAttribute('aria-activedescendant', rows[active].node.id);
    }

    function render() {
      list.textContent = '';
      rows = [];
      active = -1;
      var group = '';
      filterPickerItems(readItems(select), input.value).forEach(function(item, i) {
        if (item.group && item.group !== group) list.appendChild(el('div', 'picker-group', item.group));
        group = item.group;
        var node = el('div', 'picker-option', item.text);
        node.id = id + '-' + i;
        node.setAttribute('role', 'option');
        node.setAttribute('aria-selected', String(item.value === select.value));
        node.addEventListener('click', function() { choose(item.value); });
        list.appendChild(node);
        rows.push({ node: node, value: item.value });
      });
      if (rows.length === 0) { list.appendChild(el('div', 'picker-empty', 'No matches')); return; }
      var current = input.value ? 0 : rows.findIndex(function(r) { return r.value === select.value; });
      setActive(Math.max(0, current));
      if (input.value) list.scrollTop = 0;
    }

    function choose(value) {
      close();
      if (select.value === value) return;
      select.value = value;
      select.dispatchEvent(new Event('change'));
      syncPickers();
    }

    // Keep the list inside the app and above the on-screen keyboard
    function fit() {
      var viewport = window.visualViewport;
      var bottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
      bottom = Math.min(bottom, document.getElementById('app').getBoundingClientRect().bottom);
      panel.style.maxHeight = Math.max(160, bottom - panel.getBoundingClientRect().top - 12) + 'px';
    }

    function show() {
      if (open) open.close();
      open = picker;
      input.value = '';
      panel.hidden = false;
      button.setAttribute('aria-expanded', 'true');
      fit();
      render();
      input.focus();
    }

    function close(returnFocus) {
      if (open !== picker) return;
      open = null;
      panel.hidden = true;
      button.setAttribute('aria-expanded', 'false');
      input.blur();
      if (returnFocus) button.focus();
    }

    button.addEventListener('click', function() {
      if (open === picker) close(); else show();
    });
    input.addEventListener('input', render);
    input.addEventListener('keydown', function(e) {
      if (e.isComposing) return;
      if (e.key === 'ArrowDown') setActive(Math.min(rows.length - 1, active + 1));
      else if (e.key === 'ArrowUp') setActive(Math.max(0, active - 1));
      else if (e.key === 'Enter') { if (rows[active]) choose(rows[active].value); }
      else if (e.key === 'Escape') close(true);
      else if (e.key === 'Tab') { close(); return; }
      else return;
      e.preventDefault();
    });

    var picker = {
      close: close,
      fit: fit,
      contains: function(node) { return panel.contains(node) || button.contains(node); },
      sync: function() {
        var opt = select.options[select.selectedIndex];
        var text = opt ? opt.textContent : '';
        if (button.textContent !== text) button.textContent = text;
        button.disabled = select.disabled;
      }
    };
    pickers.push(picker);
    picker.sync();
  }

  // Show the current selection of each <select> on its button
  function syncPickers() {
    pickers.forEach(function(p) { p.sync(); });
  }

  function setupPickers() {
    createPicker(document.getElementById('route-select'), 'Search routes');
    createPicker(document.getElementById('stop-select'), 'Search stops');
    // Capture phase: the map stops these events from bubbling
    document.addEventListener('pointerdown', function(e) {
      if (open && !open.contains(e.target)) open.close();
    }, true);
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', function() { if (open) open.fit(); });
    }
  }

  window.RapidKL = window.RapidKL || {};
  window.RapidKL.setupPickers = setupPickers;
  window.RapidKL.syncPickers = syncPickers;
  window.RapidKL.filterPickerItems = filterPickerItems;
})();
