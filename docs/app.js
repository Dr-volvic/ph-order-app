/**
 * PH Order App - Frontend Logic (Stage 5)
 * Includes: Order Entry, By Container (Edit/Cancel/Actuals/Locks/Admin),
 * By Item, BO List, Adjust (Approvals/Overdue Escalation/Audit), Auto-Logout.
 */
(function (global) {
  'use strict';

  var CACHE_MASTER_VER = 'ph_order_master_ver';
  var CACHE_SKUS = 'ph_order_skus';
  var CACHE_PENDING = 'ph_order_pending_orders';
  var CACHE_LAST_SEEN = 'ph_order_last_seen_at';
  var IDLE_LIMIT_MS = 30 * 60 * 1000; // 30 minutes

  var state = {
    user: null,
    skus: [],
    skuMap: {},
    containers: [],
    containerItems: [],
    orders: [],
    actuals: [],
    adjustments: [],
    approvals: [],
    locks: [],
    alerts: [],
    changesSinceCount: 0,
    serverNow: '',
    cart: [],
    pendingQueue: [],
    activeTab: '',
    actualMode: false,
    lastActivityMs: Date.now(),
    // Order entry filters
    ordMaterial: 'ALL',
    ordBrand: '',
    ordModel: '',
    ordPartQuery: '',
    // By Container filters
    bcContainerId: '',
    bcMaterial: 'ALL',
    bcBrandQuery: '',
    bcModelQuery: '',
    bcPartQuery: '',
    bcSortKey: 'brand',
    bcSortDir: 'asc',
    // By Item filters
    biContainerId: '',
    biMaterial: 'ALL',
    biBrandQuery: '',
    biModelQuery: '',
    biPartQuery: '',
    biSortKey: 'netDiff',
    biSortDir: 'asc',
    biBoOnly: false,
    biHideBo: false,
    biActualMode: false,
    biExpandedSku: '',
    // BO List filters
    boMaterial: 'ALL',
    boBrandQuery: '',
    boModelQuery: ''
  };

  function el(id) { return document.getElementById(id); }

  function esc(str) {
    return String(str || '').replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function newSubId(prefix) {
    return (prefix || 'SUB') + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
  }

  function loadCachedMaster() {
    try {
      var ver = localStorage.getItem(CACHE_MASTER_VER) || '';
      var skus = JSON.parse(localStorage.getItem(CACHE_SKUS) || '[]');
      return { ver: ver, skus: Array.isArray(skus) ? skus : [] };
    } catch (e) {
      return { ver: '', skus: [] };
    }
  }

  function saveCachedMaster(ver, skus) {
    localStorage.setItem(CACHE_MASTER_VER, ver || '');
    localStorage.setItem(CACHE_SKUS, JSON.stringify(skus || []));
  }

  function loadPendingQueue() {
    try { return JSON.parse(localStorage.getItem(CACHE_PENDING) || '[]'); }
    catch (e) { return []; }
  }

  function savePendingQueue() {
    localStorage.setItem(CACHE_PENDING, JSON.stringify(state.pendingQueue));
    renderPendingBanner();
  }

  function setSyncStatus(text, cls) {
    var pill = el('syncPill');
    pill.textContent = text;
    pill.className = 'sync-pill ' + (cls || '');
  }

  function showScreen(loggedIn) {
    el('loginView').style.display = loggedIn ? 'none' : 'block';
    el('appView').style.display = loggedIn ? 'block' : 'none';
  }

  function isJpAdmin() { return state.user && state.user.role === 'JP_ADMIN'; }
  function isPhAdmin() { return state.user && state.user.role === 'PH_ADMIN'; }
  function isAnyAdmin() { return isJpAdmin() || isPhAdmin(); }
  function isPhSide() { return state.user && (state.user.site === 'PH' || state.user.role === 'PH_ADMIN'); }
  function formatContainerStatus(status) {
    if (!status) return '';
    if (isPhSide()) {
      return { '受付中': 'Open', '締め済み': 'Closed', '出港済み': 'Shipped' }[status] || status;
    }
    return status;
  }
  function canOrderEntry() { return state.user && (state.user.role === 'JP_INPUT' || state.user.role === 'JP_ADMIN'); }
  function getContainerStatus(cId) {
    var c = state.containers.find(function (x) { return x.id === cId; });
    return c ? c.status : '';
  }
  function canInputActuals(cStatus) {
    if (!cStatus || !isAnyAdmin()) return false;
    if (isJpAdmin()) return true;
    return cStatus === '受付中' || cStatus === '締め済み';
  }
  function adminOverrideWarningPrefix(cId) {
    var st = getContainerStatus(cId);
    if (isJpAdmin() && st && st !== '受付中') {
      return '⚠ WARNING: Container ' + cId + ' is [' + st + '] (JP_ADMIN override).\n';
    }
    return '';
  }

  function switchTab(tab) {
    if (tab === 'order' && !canOrderEntry()) tab = 'container';
    if (tab === 'bo' && !isAnyAdmin()) tab = 'container';
    if (tab === 'adjust' && !isJpAdmin()) tab = 'container';

    state.activeTab = tab;
    var map = {
      order: ['tabOrderBtn', 'orderEntryPanel'],
      container: ['tabContainerBtn', 'byContainerPanel'],
      item: ['tabItemBtn', 'byItemPanel'],
      bo: ['tabBoBtn', 'boListPanel'],
      adjust: ['tabAdjustBtn', 'adjustPanel']
    };
    Object.keys(map).forEach(function (k) {
      el(map[k][0]).classList.toggle('active', k === tab);
      el(map[k][1]).style.display = k === tab ? 'block' : 'none';
    });
  }

  function applyStateData(src) {
    if (!src) return;
    if (Array.isArray(src.containers)) state.containers = src.containers;
    if (Array.isArray(src.containerItems)) state.containerItems = src.containerItems;
    if (Array.isArray(src.orders)) state.orders = src.orders;
    if (Array.isArray(src.actuals)) state.actuals = src.actuals;
    if (Array.isArray(src.adjustments)) state.adjustments = src.adjustments;
    if (Array.isArray(src.approvals)) state.approvals = src.approvals;
    if (Array.isArray(src.locks)) state.locks = src.locks;
    if (Array.isArray(src.alerts)) state.alerts = src.alerts;
    if (typeof src.changesSinceCount === 'number') state.changesSinceCount = src.changesSinceCount;
    if (src.serverNow) state.serverNow = src.serverNow;
  }

  async function initData() {
    setSyncStatus('Syncing...', 'busy');
    var cached = loadCachedMaster();
    var lastSeenAt = localStorage.getItem(CACHE_LAST_SEEN) || '';
    var res = await global.OrderApi.init(cached.ver, lastSeenAt);

    if (!res.ok) {
      if (res.authError) {
        doLogout(res.error || 'Session expired.');
        return;
      }
      setSyncStatus('Sync failed', 'err');
      return;
    }

    state.user = res.user;
    if (Array.isArray(res.skus)) {
      state.skus = res.skus;
      saveCachedMaster(res.masterVersion, res.skus);
    } else {
      state.skus = cached.skus;
    }

    state.skuMap = {};
    state.skus.forEach(function (s) { state.skuMap[s.sku] = s; });

    applyStateData(res);

    if (!state.bcContainerId && state.containers.length > 0) {
      state.bcContainerId = state.containers[0].id;
    }
    if (!state.biContainerId && state.containers.length > 0) {
      var activeC = state.containers.find(function (c) { return c.status === '受付中' || c.status === '締め済み'; });
      state.biContainerId = activeC ? activeC.id : state.containers[0].id;
    }

    el('userEmpBadge').textContent = state.user.empId;
    el('userNameBadge').textContent = state.user.name;
    el('userSiteBadge').textContent = state.user.site || 'JP';
    el('userRoleBadge').textContent = 'Role: ' + state.user.role;

    el('tabOrderBtn').style.display = canOrderEntry() ? 'inline-block' : 'none';
    el('tabBoBtn').style.display = isAnyAdmin() ? 'inline-block' : 'none';
    el('tabAdjustBtn').style.display = isJpAdmin() ? 'inline-block' : 'none';

    switchTab(state.activeTab || (canOrderEntry() ? 'order' : 'container'));
    renderAll();
    setSyncStatus('Synced (' + res.elapsedMs + 'ms)', 'ok');
  }

  function doLogout(msg) {
    global.OrderApi.clearSession();
    state.user = null;
    state.actualMode = false;
    showScreen(false);
    if (msg) el('loginError').textContent = msg;
  }

  function confirmOperator(actionDesc) {
    if (!state.user) return false;
    return global.confirm(
      '[Operator Confirmation]\n' +
      'ID: ' + state.user.empId + ' | ' + state.user.name + ' (' + state.user.site + ')\n\n' +
      actionDesc
    );
  }

  // ---------- Common Helpers ----------

  function getUniqueMaterials() {
    var set = {};
    state.skus.forEach(function (s) { if (s.material) set[s.material] = true; });
    return ['ALL'].concat(Object.keys(set).sort());
  }

  function renderMaterialButtons(containerEl, activeMat, onSelect) {
    containerEl.innerHTML = '';
    getUniqueMaterials().forEach(function (mat) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'chip' + (mat === activeMat ? ' active' : '');
      btn.textContent = mat;
      btn.addEventListener('click', function () { onSelect(mat); });
      containerEl.appendChild(btn);
    });
  }

  function openModal(title, html) {
    el('modalTitle').textContent = title;
    el('modalBody').innerHTML = html;
    el('modalBackdrop').style.display = 'flex';
  }

  function closeModal() {
    el('modalBackdrop').style.display = 'none';
    el('modalBody').innerHTML = '';
  }

  // ---------- Order Entry ----------

  function renderOrderEntry() {
    if (!canOrderEntry()) return;

    renderMaterialButtons(el('ordMaterials'), state.ordMaterial, function (mat) {
      state.ordMaterial = mat;
      state.ordBrand = '';
      state.ordModel = '';
      renderOrderEntry();
    });

    var matFiltered = state.skus.filter(function (s) {
      return state.ordMaterial === 'ALL' || s.material === state.ordMaterial;
    });

    var brandSet = {};
    matFiltered.forEach(function (s) { if (s.brand) brandSet[s.brand] = true; });
    var brands = Object.keys(brandSet).sort();
    var brandSel = el('ordBrandSelect');
    brandSel.innerHTML = '<option value="">-- Select Brand (' + brands.length + ') --</option>';
    brands.forEach(function (b) {
      var opt = document.createElement('option');
      opt.value = b;
      opt.textContent = b;
      if (b === state.ordBrand) opt.selected = true;
      brandSel.appendChild(opt);
    });

    var brandFiltered = state.ordBrand
      ? matFiltered.filter(function (s) { return s.brand === state.ordBrand; })
      : matFiltered;
    var modelSet = {};
    brandFiltered.forEach(function (s) { if (s.model) modelSet[s.model] = true; });
    var models = Object.keys(modelSet).sort();
    var modelSel = el('ordModelSelect');
    modelSel.innerHTML = '<option value="">-- Select Model (' + models.length + ') --</option>';
    models.forEach(function (m) {
      var opt = document.createElement('option');
      opt.value = m;
      opt.textContent = m;
      if (m === state.ordModel) opt.selected = true;
      modelSel.appendChild(opt);
    });

    var cSel = el('ordContainerSelect');
    var prevC = cSel.value;
    cSel.innerHTML = '';
    var selectableContainers = isJpAdmin()
      ? state.containers
      : state.containers.filter(function (c) { return c.status === '受付中'; });
    selectableContainers.forEach(function (c) {
      var opt = document.createElement('option');
      opt.value = c.id;
      opt.textContent = c.id + ' [' + formatContainerStatus(c.status) + (c.status !== '受付中' ? ' - Admin Warning' : '') + ']';
      cSel.appendChild(opt);
    });
    if (prevC && selectableContainers.some(function (c) { return c.id === prevC; })) {
      cSel.value = prevC;
    }

    var q = state.ordPartQuery.trim().toLowerCase();
    var parts = brandFiltered.filter(function (s) {
      if (state.ordModel && s.model !== state.ordModel) return false;
      if (!q) return true;
      return (s.parts + ' ' + s.sku + ' ' + s.brand + ' ' + s.model).toLowerCase().indexOf(q) >= 0;
    });

    var listEl = el('ordPartsList');
    listEl.innerHTML = '';
    if (!state.ordBrand && !state.ordModel && !q) {
      listEl.innerHTML = '<div class="muted">Select a Brand / Model or type to search parts.</div>';
    } else if (parts.length === 0) {
      listEl.innerHTML = '<div class="muted">No matching parts.</div>';
    } else {
      parts.slice(0, 80).forEach(function (p) {
        var row = document.createElement('div');
        row.className = 'part-row';
        row.innerHTML =
          '<div class="part-info">' +
            '<div class="part-title">' + esc(p.parts) + '</div>' +
            '<div class="part-sub">' + esc(p.brand) + ' / ' + esc(p.model) + ' <span class="sku-tag">' + esc(p.sku) + '</span></div>' +
          '</div>' +
          '<input class="qty-input" type="number" min="0" step="1" inputmode="numeric" data-sku="' + esc(p.sku) + '" placeholder="0" />';
        listEl.appendChild(row);
      });
    }

    renderCart();
  }

  function addToCart() {
    var cId = el('ordContainerSelect').value;
    if (!cId) { alert('No container available.'); return; }
    var cWarn = adminOverrideWarningPrefix(cId);
    if (cWarn && !global.confirm(cWarn + 'Add orders to this container?')) {
      return;
    }

    var inputs = el('ordPartsList').querySelectorAll('input.qty-input');
    var added = 0;

    for (var i = 0; i < inputs.length; i++) {
      var inp = inputs[i];
      var val = parseInt(inp.value, 10);
      if (!val || val < 1) continue;

      var sku = inp.getAttribute('data-sku');
      var existingQty = getExistingOrderQty(cId, sku);
      var cartQty = getCartQty(cId, sku);
      var totalExisting = existingQty + cartQty;

      if (totalExisting > 0) {
        var info = state.skuMap[sku] || {};
        var ok = global.confirm(
          'Container ' + cId + ' already has ' + totalExisting + ' pcs of ' +
          (info.parts || sku) + ' (' + sku + '). Add ' + val + ' more?'
        );
        if (!ok) continue;
      }

      state.cart.push({ containerId: cId, sku: sku, qty: val });
      inp.value = '';
      added += 1;
    }

    if (added > 0) renderCart();
  }

  function getExistingOrderQty(cId, sku) {
    var found = state.containerItems.find(function (ci) { return ci.containerId === cId && ci.sku === sku; });
    return found ? found.orderQty : 0;
  }

  function getCartQty(cId, sku) {
    var sum = 0;
    state.cart.forEach(function (it) { if (it.containerId === cId && it.sku === sku) sum += it.qty; });
    return sum;
  }

  function renderCart() {
    var cartEl = el('cartList');
    cartEl.innerHTML = '';
    el('btnSubmitOrders').disabled = state.cart.length === 0;

    if (state.cart.length === 0) {
      cartEl.innerHTML = '<div class="muted">Cart is empty.</div>';
      return;
    }

    state.cart.forEach(function (it, idx) {
      var s = state.skuMap[it.sku] || {};
      var row = document.createElement('div');
      row.className = 'cart-row';
      row.innerHTML =
        '<div><strong>[' + esc(it.containerId) + ']</strong> ' + esc(s.brand || '') + ' / ' + esc(s.model || '') + ' / ' + esc(s.parts || it.sku) + ' × <strong>' + it.qty + '</strong></div>';
      var rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'btn-mini';
      rm.textContent = 'Remove';
      rm.addEventListener('click', function () {
        state.cart.splice(idx, 1);
        renderCart();
      });
      row.appendChild(rm);
      cartEl.appendChild(row);
    });
  }

  async function submitCart() {
    if (state.cart.length === 0) return;
    var submissionId = newSubId('SUB');
    var items = state.cart.slice();

    items.forEach(function (it) {
      var found = state.containerItems.find(function (ci) {
        return ci.containerId === it.containerId && ci.sku === it.sku;
      });
      if (found) {
        found.orderQty += it.qty;
        found.diff = (found.actualQty + (found.adjustQty || 0)) - found.orderQty;
      } else {
        state.containerItems.push({
          containerId: it.containerId,
          sku: it.sku,
          orderQty: it.qty,
          actualQty: 0,
          adjustQty: 0,
          diff: -it.qty
        });
      }
    });
    state.cart = [];
    renderCart();
    renderAll();

    await sendOrderBatch({ submissionId: submissionId, items: items }, false);
  }

  async function sendOrderBatch(batch, isRetry) {
    setSyncStatus('Sending...', 'busy');
    var res = await global.OrderApi.submitOrders(batch.submissionId, batch.items);
    if (res.ok) {
      if (res.state) applyStateData(res.state);
      if (isRetry) {
        state.pendingQueue = state.pendingQueue.filter(function (b) { return b.submissionId !== batch.submissionId; });
        savePendingQueue();
      }
      renderAll();
      setSyncStatus('Saved (' + res.elapsedMs + 'ms)', 'ok');
    } else {
      if (!isRetry) {
        state.pendingQueue.push(batch);
        savePendingQueue();
      }
      setSyncStatus('Send failed', 'err');
    }
  }

  // ---------- By Container ----------

  function canModifyItem(cStatus, cId, sku) {
    if (!state.user) return false;
    if (isJpAdmin()) return true;
    if (cStatus === '受付中' && state.user.role === 'JP_INPUT') {
      return state.orders.some(function (o) {
        return o.containerId === cId && o.sku === sku && Number(o.empId) === Number(state.user.empId);
      });
    }
    return false;
  }

  function renderByContainer() {
    var cSel = el('bcContainerSelect');
    cSel.innerHTML = '';
    state.containers.forEach(function (c) {
      var opt = document.createElement('option');
      opt.value = c.id;
      opt.textContent = c.id + ' (' + formatContainerStatus(c.status) + ')';
      if (c.id === state.bcContainerId) opt.selected = true;
      cSel.appendChild(opt);
    });

    var currentC = state.containers.find(function (c) { return c.id === state.bcContainerId; });
    el('bcMeta').textContent = currentC
      ? 'Status: ' + formatContainerStatus(currentC.status) +
        (currentC.closeDate ? ' | Close: ' + currentC.closeDate : '') +
        (currentC.shipDate ? ' | Ship: ' + currentC.shipDate : '') +
        (currentC.arriveDate ? ' | Arrive: ' + currentC.arriveDate : '')
      : 'No container selected.';

    // Container Admin Panel (JP_ADMIN / PH_ADMIN)
    var adminBox = el('containerAdminBox');
    if (isAnyAdmin()) {
      adminBox.style.display = 'block';
      var admSel = el('admStatus');
      var admLabels = isPhSide()
        ? { '受付中': 'Open', '締め済み': 'Closed', '出港済み': 'Shipped' }
        : { '受付中': '受付中 (Open)', '締め済み': '締め済み (Closed)', '出港済み': '出港済み (Shipped)' };
      for (var ai = 0; ai < admSel.options.length; ai++) {
        var av = admSel.options[ai].value;
        if (admLabels[av]) admSel.options[ai].textContent = admLabels[av];
      }
      if (currentC) {
        admSel.value = currentC.status || '受付中';
        el('admCloseDate').value = currentC.closeDate || '';
        el('admShipDate').value = currentC.shipDate || '';
        el('admArriveDate').value = currentC.arriveDate || '';
      }
    } else {
      adminBox.style.display = 'none';
    }

    // Actuals Input Mode Toggle (PH_ADMIN: 受付中/締め済み, JP_ADMIN: all with warning on non-open)
    var actToggleBtn = el('btnToggleActualMode');
    if (isAnyAdmin()) {
      var cStatusBc = currentC ? currentC.status : '';
      var canActual = canInputActuals(cStatusBc);
      actToggleBtn.style.display = 'inline-block';
      actToggleBtn.disabled = !canActual;
      if (!canActual) state.actualMode = false;
      actToggleBtn.textContent = !canActual
        ? 'Input Actuals (Shipped locked)'
        : (state.actualMode ? 'Exit Actuals Mode' : (isJpAdmin() && cStatusBc !== '受付中' ? 'Input Actuals (Admin)' : 'Input Actuals'));
    } else {
      actToggleBtn.style.display = 'none';
      state.actualMode = false;
    }
    el('bcActualSubmitBar').style.display = state.actualMode ? 'flex' : 'none';

    renderMaterialButtons(el('bcMaterials'), state.bcMaterial, function (mat) {
      state.bcMaterial = mat;
      renderByContainer();
    });

    var bq = state.bcBrandQuery.trim().toLowerCase();
    var mq = state.bcModelQuery.trim().toLowerCase();
    var pq = state.bcPartQuery.trim().toLowerCase();

    var rows = state.containerItems
      .filter(function (ci) { return ci.containerId === state.bcContainerId && (ci.orderQty !== 0 || ci.actualQty !== 0 || ci.adjustQty !== 0); })
      .map(function (ci) {
        var s = state.skuMap[ci.sku] || { brand: '', model: '', parts: ci.sku, material: '' };
        return {
          sku: ci.sku,
          brand: s.brand,
          model: s.model,
          parts: s.parts,
          material: s.material,
          orderQty: ci.orderQty,
          actualQty: ci.actualQty,
          adjustQty: ci.adjustQty || 0,
          diff: ci.diff,
          hasIncrease: ci.hasIncrease,
          hasDecrease: ci.hasDecrease,
          hasWarning: ci.hasWarning
        };
      })
      .filter(function (r) {
        if (state.bcMaterial !== 'ALL' && r.material !== state.bcMaterial) return false;
        if (bq && r.brand.toLowerCase().indexOf(bq) < 0) return false;
        if (mq && r.model.toLowerCase().indexOf(mq) < 0) return false;
        if (pq && (r.parts + ' ' + r.sku).toLowerCase().indexOf(pq) < 0) return false;
        return true;
      });

    rows.sort(function (a, b) {
      var k = state.bcSortKey;
      var va = a[k];
      var vb = b[k];
      var cmp = typeof va === 'number' && typeof vb === 'number'
        ? va - vb
        : String(va || '').localeCompare(String(vb || ''));
      return state.bcSortDir === 'asc' ? cmp : -cmp;
    });

    var totalOrder = 0;
    var totalActual = 0;
    rows.forEach(function (r) {
      totalOrder += r.orderQty;
      totalActual += r.actualQty;
    });
    var totalDiff = rows.reduce(function (acc, r) { return acc + r.diff; }, 0);

    el('bcTotals').innerHTML =
      'Total Items: <strong>' + rows.length + '</strong> | ' +
      'ORDER Qty: <strong>' + totalOrder + '</strong> | ' +
      'ACTUAL Qty: <strong>' + totalActual + '</strong> | ' +
      'Diff: <strong class="' + (totalDiff < 0 ? 'neg' : 'pos') + '">' + totalDiff + '</strong>';

    var tbody = el('bcTableBody');
    tbody.innerHTML = '';
    if (rows.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="muted">No orders in this container.</td></tr>';
      return;
    }

    var cStatus = currentC ? currentC.status : '';
    rows.forEach(function (r) {
      var tr = document.createElement('tr');
      var badges = '';
      if (r.hasIncrease) badges += '<span class="badge badge-inc" data-hist="' + esc(r.sku) + '">+Inc</span>';
      if (r.hasDecrease) badges += '<span class="badge badge-dec" data-hist="' + esc(r.sku) + '">-Dec</span>';
      if (r.hasWarning) badges += '<span class="badge badge-warn" data-hist="' + esc(r.sku) + '">!Warn</span>';

      var actCellHtml = '';
      if (state.actualMode) {
        actCellHtml = '<input class="qty-input bc-act-input" type="number" step="1" data-sku="' + esc(r.sku) + '" data-cur="' + r.actualQty + '" placeholder="+/-" />';
      } else {
        var btns = '<button type="button" class="btn-mini" data-hist="' + esc(r.sku) + '">Hist</button>';
        if (canModifyItem(cStatus, state.bcContainerId, r.sku)) {
          btns += ' <button type="button" class="btn-mini" data-edit="' + esc(r.sku) + '">Edit</button>';
        }
        actCellHtml = btns;
      }

      tr.innerHTML =
        '<td>' + esc(r.brand) + '</td>' +
        '<td>' + esc(r.model) + '</td>' +
        '<td>' + esc(r.parts) + badges + '<div class="sku-tag">' + esc(r.sku) + '</div></td>' +
        '<td class="num">' + r.orderQty + '</td>' +
        '<td class="num">' + r.actualQty + '</td>' +
        '<td class="num ' + (r.diff < 0 ? 'neg' : 'pos') + '">' + r.diff + '</td>' +
        '<td>' + actCellHtml + '</td>';
      tbody.appendChild(tr);
    });

    tbody.querySelectorAll('[data-hist]').forEach(function (b) {
      b.addEventListener('click', function () {
        showItemHistoryModal(state.bcContainerId, b.getAttribute('data-hist'));
      });
    });
    tbody.querySelectorAll('[data-edit]').forEach(function (b) {
      b.addEventListener('click', function () {
        showModifyOrderModal(state.bcContainerId, b.getAttribute('data-edit'));
      });
    });
  }

  function showItemHistoryModal(cId, sku) {
    var info = state.skuMap[sku] || {};
    var ordHist = state.orders.filter(function (o) { return o.containerId === cId && o.sku === sku; });
    var actHist = state.actuals.filter(function (a) { return a.containerId === cId && a.sku === sku; });
    var adjHist = state.adjustments.filter(function (j) { return j.containerId === cId && j.sku === sku; });

    var html = '<div class="muted">' + esc(info.brand || '') + ' / ' + esc(info.model || '') + ' / ' + esc(info.parts || sku) + ' (' + esc(sku) + ')</div>';
    html += '<h3 style="margin-top:10px;">Order History</h3>';
    if (ordHist.length === 0) html += '<div class="muted">None</div>';
    ordHist.forEach(function (o) {
      html += '<div style="padding:4px 0;border-bottom:1px solid #eee;font-size:12px;">' +
        '<strong>' + esc(o.type) + '</strong> (' + (o.qty > 0 ? '+' + o.qty : o.qty) + ') by ' + esc(o.empName) + ' @ ' + esc(o.createdAt.slice(0, 16).replace('T', ' ')) +
        '</div>';
    });

    html += '<h3 style="margin-top:10px;">Actuals History</h3>';
    if (actHist.length === 0) html += '<div class="muted">None</div>';
    actHist.forEach(function (a) {
      html += '<div style="padding:4px 0;border-bottom:1px solid #eee;font-size:12px;">' +
        '<strong>' + (a.qty > 0 ? '+' + a.qty : a.qty) + '</strong> by ' + esc(a.empName) + ' (Confirmed: ' + esc(a.confirmedBy) + ') @ ' + esc(a.createdAt.slice(0, 16).replace('T', ' ')) +
        '</div>';
    });

    if (adjHist.length > 0) {
      html += '<h3 style="margin-top:10px;">Adjustments</h3>';
      adjHist.forEach(function (j) {
        html += '<div style="padding:4px 0;border-bottom:1px solid #eee;font-size:12px;">' +
          '<strong>' + (j.qty > 0 ? '+' + j.qty : j.qty) + '</strong> (' + esc(j.reason) + ') by ' + esc(j.empName) +
          '</div>';
      });
    }

    openModal('History: ' + cId + ' / ' + sku, html);
  }

  function showModifyOrderModal(cId, sku) {
    var ci = state.containerItems.find(function (x) { return x.containerId === cId && x.sku === sku; });
    var curQty = ci ? ci.orderQty : 0;
    var info = state.skuMap[sku] || {};

    var html =
      '<div class="muted">Container: <strong>' + esc(cId) + '</strong> | Current Order Qty: <strong>' + curQty + '</strong></div>' +
      '<div class="muted">' + esc(info.parts || sku) + '</div>' +
      '<label for="modDeltaInput">Change Qty (+ to add, - to reduce)</label>' +
      '<input id="modDeltaInput" type="number" step="1" placeholder="e.g. -2 or 3" />' +
      '<label for="modReasonInput">Reason (Required)</label>' +
      '<input id="modReasonInput" type="text" placeholder="e.g. Customer change / Input mistake" />' +
      '<div style="display:flex;gap:8px;margin-top:12px;">' +
        '<button id="btnModSave" class="btn-primary" type="button" style="flex:1;">Apply Change</button>' +
        (curQty > 0 ? '<button id="btnModCancelAll" class="btn-danger" type="button">Cancel All (-' + curQty + ')</button>' : '') +
      '</div>';

    openModal('Modify Order', html);

    el('btnModSave').addEventListener('click', function () {
      var d = parseInt(el('modDeltaInput').value, 10);
      var r = el('modReasonInput').value.trim();
      if (!d || d === 0) { alert('Enter a non-zero integer.'); return; }
      if (!r) { alert('Reason is required.'); return; }
      submitOrderModification(cId, sku, d, curQty, r, false);
    });

    if (el('btnModCancelAll')) {
      el('btnModCancelAll').addEventListener('click', function () {
        var r = el('modReasonInput').value.trim();
        if (!r) { alert('Reason is required to cancel.'); return; }
        submitOrderModification(cId, sku, -curQty, curQty, r, true);
      });
    }
  }

  async function submitOrderModification(cId, sku, delta, expectedQty, reason, isCancel, force) {
    if (!force && !confirmOperator(adminOverrideWarningPrefix(cId) + 'Modify ' + cId + ' / ' + sku + ': ' + expectedQty + ' -> ' + (expectedQty + delta) + '\nReason: ' + reason)) {
      return;
    }
    setSyncStatus('Updating...', 'busy');
    var res = await global.OrderApi.modifyOrder({
      containerId: cId,
      sku: sku,
      delta: delta,
      expectedOrderQty: expectedQty,
      reason: reason,
      isCancel: isCancel,
      force: Boolean(force),
      submissionId: newSubId('MOD')
    });

    if (!res.ok && res.conflict) {
      if (global.confirm(res.error + '\nProceed anyway?')) {
        return submitOrderModification(cId, sku, delta, res.currentQty, reason, isCancel, true);
      }
      setSyncStatus('Cancelled', 'err');
      return;
    }

    if (!res.ok) {
      alert(res.error || 'Failed to modify order.');
      setSyncStatus('Failed', 'err');
      return;
    }

    closeModal();
    if (res.state) applyStateData(res.state);
    renderAll();
    setSyncStatus('Saved (' + res.elapsedMs + 'ms)', 'ok');
  }

  async function submitActualsForContainer(containerId, tbodyId, inputSelector, force, onDone) {
    if (!containerId) { alert('Select a container first.'); return; }
    var inputs = el(tbodyId).querySelectorAll(inputSelector);
    var items = [];
    var preview = [];
    for (var i = 0; i < inputs.length; i++) {
      var val = parseInt(inputs[i].value, 10);
      if (!val || val === 0) continue;
      var sku = inputs[i].getAttribute('data-sku');
      var cur = parseInt(inputs[i].getAttribute('data-cur'), 10) || 0;
      items.push({ containerId: containerId, sku: sku, qty: val, expectedActualQty: cur });
      preview.push(sku + ': ' + cur + ' -> ' + (cur + val));
    }
    if (items.length === 0) { alert('Enter at least one actual quantity.'); return; }

    if (!force && !confirmOperator(adminOverrideWarningPrefix(containerId) + 'Submit Actuals for Container ' + containerId + ':\n' + preview.slice(0, 8).join('\n'))) {
      return;
    }

    setSyncStatus('Saving actuals...', 'busy');
    var res = await global.OrderApi.submitActuals({
      submissionId: newSubId('ACT'),
      items: items,
      force: Boolean(force)
    });

    if (!res.ok && res.conflict) {
      if (global.confirm(res.error + '\nForce overwrite with latest server count?')) {
        return submitActualsForContainer(containerId, tbodyId, inputSelector, true, onDone);
      }
      setSyncStatus('Conflict', 'err');
      return;
    }

    if (!res.ok) {
      alert(res.error || 'Failed to save actuals.');
      setSyncStatus('Failed', 'err');
      return;
    }

    if (onDone) onDone();
    if (res.state) applyStateData(res.state);
    renderAll();
    setSyncStatus('Actuals saved (' + res.elapsedMs + 'ms)', 'ok');
  }

  function submitActualsBatch(force) {
    return submitActualsForContainer(state.bcContainerId, 'bcTableBody', 'input.bc-act-input', force, function () {
      state.actualMode = false;
    });
  }

  function submitByItemActualsBatch(force) {
    return submitActualsForContainer(state.biContainerId, 'biTableBody', 'input.bi-act-input', force, function () {
      state.biActualMode = false;
    });
  }

  async function handleContainerAdmin(mode) {
    var cId = mode === 'create' ? el('admNewContainerId').value.trim() : state.bcContainerId;
    if (!cId) { alert('Container No. is required.'); return; }
    var payload = {
      mode: mode,
      containerId: cId,
      status: el('admStatus').value,
      closeDate: el('admCloseDate').value,
      shipDate: el('admShipDate').value,
      arriveDate: el('admArriveDate').value
    };
    if (!confirmOperator((mode === 'create' ? 'Register new container ' : 'Update container ') + cId + ' (' + (mode === 'create' ? '受付中' : payload.status) + ')?')) {
      return;
    }
    setSyncStatus('Updating container...', 'busy');
    var res = await global.OrderApi.manageContainer(payload);
    if (!res.ok) {
      alert(res.error || 'Container update failed.');
      setSyncStatus('Failed', 'err');
      return;
    }
    if (mode === 'create') {
      el('admNewContainerId').value = '';
      state.bcContainerId = cId;
    }
    if (res.state) applyStateData(res.state);
    renderAll();
    setSyncStatus('Container updated', 'ok');
  }

  // ---------- By Item & BO List ----------

  function parseContainerNum(cId) {
    var n = parseInt(String(cId || '').replace(/[^0-9]/g, ''), 10);
    return isNaN(n) ? 0 : n;
  }

  function buildItemSummaryRows(targetContainerId) {
    var hasTarget = Boolean(targetContainerId);
    var targetNum = hasTarget ? parseContainerNum(targetContainerId) : Infinity;

    var containerStatusMap = {};
    state.containers.forEach(function (c) { containerStatusMap[c.id] = c.status; });

    var adjBySku = {};
    state.adjustments.forEach(function (aj) {
      if (hasTarget && aj.containerId && parseContainerNum(aj.containerId) > targetNum) return;
      adjBySku[aj.sku] = (adjBySku[aj.sku] || 0) + aj.qty;
    });

    var map = {};
    function ensureSku(sku) {
      if (!map[sku]) {
        var s = state.skuMap[sku] || { brand: '', model: '', parts: sku, material: '' };
        var adj = adjBySku[sku] || 0;
        map[sku] = {
          sku: sku,
          brand: s.brand,
          model: s.model,
          parts: s.parts,
          material: s.material,
          orderQty: 0,
          actualQty: 0,
          adjustQty: adj,
          shippedDiff: adj,
          upcomingReq: 0,
          prevOrderQty: 0,
          prevActualQty: 0,
          curOrderQty: 0,
          curActualQty: 0,
          prevBo: adj,
          netDiff: adj,
          containers: []
        };
      }
      return map[sku];
    }

    state.containerItems.forEach(function (ci) {
      var cNum = parseContainerNum(ci.containerId);
      if (hasTarget && cNum > targetNum) return; // Exclude future containers

      var entry = ensureSku(ci.sku);
      entry.orderQty += ci.orderQty;
      entry.actualQty += ci.actualQty;
      var st = containerStatusMap[ci.containerId] || '';

      if (hasTarget) {
        if (cNum < targetNum && st === '出港済み') {
          entry.prevOrderQty += ci.orderQty;
          entry.prevActualQty += ci.actualQty;
        } else if (cNum === targetNum) {
          entry.curOrderQty += ci.orderQty;
          entry.curActualQty += ci.actualQty;
        }
      } else {
        if (st === '出港済み') {
          entry.shippedDiff += (ci.actualQty - ci.orderQty);
        } else {
          var rem = ci.orderQty - ci.actualQty;
          if (rem > 0) entry.upcomingReq += rem;
        }
      }

      if (ci.orderQty !== 0 || ci.actualQty !== 0) {
        entry.containers.push({
          containerId: ci.containerId,
          status: st,
          orderQty: ci.orderQty,
          actualQty: ci.actualQty,
          diff: ci.actualQty - ci.orderQty
        });
      }
    });

    Object.keys(adjBySku).forEach(function (sku) { ensureSku(sku); });

    return Object.keys(map).map(function (sku) {
      var it = map[sku];
      if (hasTarget) {
        it.prevBo = (it.prevActualQty - it.prevOrderQty) + it.adjustQty;
        it.netDiff = (it.prevBo + it.curActualQty) - it.curOrderQty;
        it.boQty = it.netDiff;
      } else {
        it.boQty = it.shippedDiff; // negative means shortage/BO
      }
      it.containers.sort(function (a, b) { return a.containerId.localeCompare(b.containerId); });
      return it;
    });
  }

  function renderByItem() {
    var sel = el('biContainerSelect');
    sel.innerHTML = '';
    if (state.containers.length === 0) {
      sel.innerHTML = '<option value="">No containers</option>';
    } else {
      state.containers.forEach(function (c) {
        var opt = document.createElement('option');
        opt.value = c.id;
        opt.textContent = c.id + ' [' + formatContainerStatus(c.status) + ']';
        if (c.id === state.biContainerId) opt.selected = true;
        sel.appendChild(opt);
      });
    }

    var currentC = state.containers.find(function (c) { return c.id === state.biContainerId; });
    var cStatus = currentC ? currentC.status : '';
    el('biContainerMeta').textContent = currentC
      ? 'Base: ' + currentC.id + ' (' + formatContainerStatus(cStatus) + ') | Close: ' + (currentC.closeDate || '-') + ' | Showing <= ' + currentC.id + ' (future containers hidden)'
      : 'Select a base container.';

    var btnAct = el('btnBiToggleActualMode');
    if (isAnyAdmin()) {
      var canInput = canInputActuals(cStatus);
      if (!canInput) state.biActualMode = false;
      btnAct.style.display = 'inline-block';
      btnAct.disabled = !canInput;
      btnAct.textContent = !canInput
        ? 'Input Actuals (Shipped locked)'
        : (state.biActualMode ? 'Exit Actuals Mode' : (isJpAdmin() && cStatus !== '受付中' ? 'Input Actuals (Admin)' : 'Input Actuals'));
    } else {
      state.biActualMode = false;
      btnAct.style.display = 'none';
    }
    el('biActualSubmitBar').style.display = state.biActualMode ? 'flex' : 'none';
    el('biBoOnlyCheck').checked = state.biBoOnly;
    el('biHideBoCheck').checked = state.biHideBo;

    renderMaterialButtons(el('biMaterials'), state.biMaterial, function (mat) {
      state.biMaterial = mat;
      renderByItem();
    });

    var bq = state.biBrandQuery.trim().toLowerCase();
    var mq = state.biModelQuery.trim().toLowerCase();
    var pq = state.biPartQuery.trim().toLowerCase();

    var rows = buildItemSummaryRows(state.biContainerId).filter(function (r) {
      if (r.prevBo === 0 && r.curOrderQty === 0 && r.curActualQty === 0) return false;
      if (state.biMaterial !== 'ALL' && r.material !== state.biMaterial) return false;
      if (state.biBoOnly && r.prevBo >= 0 && r.netDiff >= 0) return false;
      if (state.biHideBo && r.curOrderQty === 0 && r.curActualQty === 0) return false;
      if (bq && r.brand.toLowerCase().indexOf(bq) < 0) return false;
      if (mq && r.model.toLowerCase().indexOf(mq) < 0) return false;
      if (pq && (r.parts + ' ' + r.sku).toLowerCase().indexOf(pq) < 0) return false;
      return true;
    });

    rows.sort(function (a, b) {
      var k = state.biSortKey;
      var va = a[k];
      var vb = b[k];
      var cmp = typeof va === 'number' && typeof vb === 'number'
        ? va - vb
        : String(va || '').localeCompare(String(vb || ''));
      return state.biSortDir === 'asc' ? cmp : -cmp;
    });

    var totalPrevBo = 0;
    var totalCurOrder = 0;
    var totalShortage = 0;
    rows.forEach(function (r) {
      if (r.prevBo < 0) totalPrevBo += r.prevBo;
      totalCurOrder += r.curOrderQty;
      if (r.netDiff < 0) totalShortage += r.netDiff;
    });

    el('biTotals').innerHTML =
      'SKUs: <strong>' + rows.length + '</strong> | ' +
      'Prev BO: <strong class="neg">' + totalPrevBo + '</strong> | ' +
      'Container Order: <strong>' + totalCurOrder + '</strong> | ' +
      'Total Shortage: <strong class="neg">' + totalShortage + '</strong>';

    var tbody = el('biTableBody');
    tbody.innerHTML = '';
    if (rows.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" class="muted">No items found.</td></tr>';
      return;
    }

    rows.slice(0, 200).forEach(function (r) {
      var tr = document.createElement('tr');
      tr.style.cursor = 'pointer';
      var actCell = String(r.curActualQty);
      if (state.biActualMode) {
        actCell = r.curActualQty + ' + <input class="bi-act-input" type="number" inputmode="numeric" data-sku="' + esc(r.sku) + '" data-cur="' + r.curActualQty + '" placeholder="0" style="width:62px;padding:4px;" />';
      }
      var prevBoCell = String(r.prevBo);
      if (isAnyAdmin() && r.prevBo < 0) {
        prevBoCell += ' <button class="btn-mini btn-warn bi-clear-bo" type="button" data-sku="' + esc(r.sku) + '" data-bo="' + r.prevBo + '">Clear BO</button>';
      }
      tr.innerHTML =
        '<td><strong>' + esc(r.brand) + '</strong> / ' + esc(r.model) + '<br>' + esc(r.parts) + '<div class="sku-tag">' + esc(r.sku) + '</div></td>' +
        '<td class="num ' + (r.prevBo < 0 ? 'neg' : (r.prevBo > 0 ? 'pos' : '')) + '">' + prevBoCell + '</td>' +
        '<td class="num">' + r.curOrderQty + '</td>' +
        '<td class="num">' + actCell + '</td>' +
        '<td class="num ' + (r.netDiff < 0 ? 'neg' : 'pos') + '">' + r.netDiff + '</td>';
      tr.addEventListener('click', function (ev) {
        if (ev.target && (ev.target.tagName === 'INPUT' || ev.target.tagName === 'BUTTON')) return;
        state.biExpandedSku = state.biExpandedSku === r.sku ? '' : r.sku;
        renderByItem();
      });
      tbody.appendChild(tr);

      var clearBtn = tr.querySelector('.bi-clear-bo');
      if (clearBtn) {
        clearBtn.addEventListener('click', function (ev) {
          ev.stopPropagation();
          clearBoForSku(clearBtn.getAttribute('data-sku'), Number(clearBtn.getAttribute('data-bo')), false);
        });
      }

      if (state.biExpandedSku === r.sku) {
        var expTr = document.createElement('tr');
        expTr.className = 'expand-row';
        var det = r.containers.length === 0
          ? 'No container orders.'
          : r.containers.map(function (c) {
              return '[' + esc(c.containerId) + ' ' + esc(formatContainerStatus(c.status)) + '] Ord:' + c.orderQty + ' / Act:' + c.actualQty + ' / Diff:' + c.diff;
            }).join(' &nbsp;|&nbsp; ');
        expTr.innerHTML = '<td colspan="5" style="font-size:12px;">' + det + ' (Adj:' + r.adjustQty + ')</td>';
        tbody.appendChild(expTr);
      }
    });
  }

  function renderBoList() {
    if (!isAnyAdmin()) return;

    renderMaterialButtons(el('boMaterials'), state.boMaterial, function (mat) {
      state.boMaterial = mat;
      renderBoList();
    });

    var bq = state.boBrandQuery.trim().toLowerCase();
    var mq = state.boModelQuery.trim().toLowerCase();

    var rows = buildItemSummaryRows().filter(function (r) {
      if (r.boQty >= 0 && r.upcomingReq <= 0) return false;
      if (state.boMaterial !== 'ALL' && r.material !== state.boMaterial) return false;
      if (bq && r.brand.toLowerCase().indexOf(bq) < 0) return false;
      if (mq && r.model.toLowerCase().indexOf(mq) < 0) return false;
      return true;
    });

    // Sort by largest shortage (most negative boQty first, then highest upcomingReq)
    rows.sort(function (a, b) {
      if (a.boQty !== b.boQty) return a.boQty - b.boQty;
      return b.upcomingReq - a.upcomingReq;
    });

    var sumBo = rows.reduce(function (acc, r) { return acc + (r.boQty < 0 ? r.boQty : 0); }, 0);
    el('boTotals').innerHTML = 'BO SKUs: <strong>' + rows.length + '</strong> | Total BO Shortage: <strong class="neg">' + sumBo + '</strong>';

    var tbody = el('boTableBody');
    tbody.innerHTML = '';
    if (rows.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="muted">No BO items.</td></tr>';
      return;
    }

    rows.forEach(function (r, idx) {
      var tr = document.createElement('tr');
      var boCell = String(r.boQty);
      if (isAnyAdmin() && r.boQty < 0) {
        boCell += ' <button class="btn-mini btn-warn bo-clear-btn" type="button" data-sku="' + esc(r.sku) + '" data-bo="' + r.boQty + '">Clear BO</button>';
      }
      tr.innerHTML =
        '<td>' + (idx + 1) + '</td>' +
        '<td>' + esc(r.material) + '</td>' +
        '<td>' + esc(r.brand) + '</td>' +
        '<td>' + esc(r.model) + '</td>' +
        '<td>' + esc(r.parts) + '<div class="sku-tag">' + esc(r.sku) + '</div></td>' +
        '<td class="num ' + (r.boQty < 0 ? 'neg' : 'pos') + '">' + boCell + '</td>' +
        '<td class="num">' + r.upcomingReq + '</td>';
      tbody.appendChild(tr);

      var boClearBtn = tr.querySelector('.bo-clear-btn');
      if (boClearBtn) {
        boClearBtn.addEventListener('click', function () {
          clearBoForSku(boClearBtn.getAttribute('data-sku'), Number(boClearBtn.getAttribute('data-bo')), false);
        });
      }
    });
  }

  async function clearBoForSku(sku, currentBo, force, fixedReason) {
    if (!sku || !(currentBo < 0)) return;
    var reason = fixedReason;
    if (!reason) {
      var info = state.skuMap[sku] || {};
      var label = (info.parts || sku) + ' (' + sku + ')';
      var inputReason = global.prompt(
        'Clear BO for ' + label + '\nCurrent BO: ' + currentBo + ' -> 0 (Adjustment +' + Math.abs(currentBo) + ')\nReason:',
        'BO消込 (Clear BO)'
      );
      if (inputReason === null) return;
      reason = String(inputReason).trim();
      if (!reason) { alert('Reason is required.'); return; }
    }

    var qty = -currentBo;
    setSyncStatus('Clearing BO...', 'busy');
    var res = await global.OrderApi.submitAdjustment({
      sku: sku,
      containerId: '',
      qty: qty,
      reason: reason,
      clearBo: true,
      expectedBoQty: currentBo,
      force: Boolean(force),
      submissionId: newSubId('CLRBO')
    });

    if (!res.ok && res.conflict) {
      if (res.currentQty >= 0) {
        alert('BO is already 0 or positive (' + res.currentQty + ').');
        if (res.state) applyStateData(res.state);
        renderAll();
        return;
      }
      if (global.confirm(res.error + '\nClear remaining BO (' + res.currentQty + ' -> 0)?')) {
        return clearBoForSku(sku, res.currentQty, true, reason);
      }
      setSyncStatus('Cancelled', 'err');
      return;
    }

    if (!res.ok) {
      alert(res.error || 'Failed to clear BO.');
      setSyncStatus('Failed', 'err');
      return;
    }

    if (res.pendingApproval) {
      alert(res.message || 'Sent to Pending Approvals for JP_ADMIN.');
    }
    if (res.state) applyStateData(res.state);
    renderAll();
    setSyncStatus(res.pendingApproval ? 'Pending approval' : 'BO cleared', 'ok');
  }

  // ---------- Adjust & Approvals (JP_ADMIN) ----------

  function renderAdjustPanel() {
    if (!isJpAdmin()) return;

    var q = (el('adjSkuSearch').value || '').trim().toLowerCase();
    var skuSel = el('adjSkuSelect');
    var prevSku = skuSel.value;
    var filtered = state.skus.filter(function (s) {
      if (!q) return true;
      return (s.brand + ' ' + s.model + ' ' + s.parts + ' ' + s.sku).toLowerCase().indexOf(q) >= 0;
    });
    skuSel.innerHTML = '';
    filtered.slice(0, 100).forEach(function (s) {
      var opt = document.createElement('option');
      opt.value = s.sku;
      opt.textContent = s.brand + ' / ' + s.model + ' / ' + s.parts + ' (' + s.sku + ')';
      if (s.sku === prevSku) opt.selected = true;
      skuSel.appendChild(opt);
    });
    updateAdjCurrentBoLabel();

    var cSel = el('adjContainerSelect');
    var prevC = cSel.value;
    cSel.innerHTML = '<option value="">(SKU-wide / None)</option>';
    state.containers.forEach(function (c) {
      var opt = document.createElement('option');
      opt.value = c.id;
      opt.textContent = c.id + ' (' + c.status + ')';
      if (c.id === prevC) opt.selected = true;
      cSel.appendChild(opt);
    });

    // Pending Approvals + ID-25 Overdue Escalation
    var aprEl = el('approvalsList');
    aprEl.innerHTML = '';
    var pendingAprs = state.approvals.filter(function (a) { return a.status === 'PENDING' || a.status === 'ESCALATED'; });
    if (pendingAprs.length === 0) {
      aprEl.innerHTML = '<div class="muted">No pending approvals.</div>';
    } else {
      pendingAprs.forEach(function (a) {
        var div = document.createElement('div');
        div.style.cssText = 'padding:8px;border:1px solid ' + (a.overdue ? '#ef4444' : '#d1d5db') + ';border-radius:8px;margin-bottom:8px;background:' + (a.overdue ? '#fef2f2' : '#fff') + ';';
        div.innerHTML =
          '<div><strong>' + esc(a.approvalId) + '</strong> [' + esc(a.status) + (a.overdue ? ' - OVERDUE' : '') + '] SKU: ' + esc(a.sku) + ' | Qty: <strong>' + (a.qty > 0 ? '+' + a.qty : a.qty) + '</strong></div>' +
          '<div class="muted">By: ' + esc(a.empName) + ' | Reason: ' + esc(a.reason) + (a.note ? ' | Note: ' + esc(a.note) : '') + '</div>' +
          '<div style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap;">' +
            '<button class="btn-mini btn-ok" data-apr-ok="' + esc(a.approvalId) + '">Approve</button>' +
            '<button class="btn-mini btn-danger" data-apr-ng="' + esc(a.approvalId) + '">Reject</button>' +
            (a.overdue ? '<button class="btn-mini btn-warn" data-apr-esc="' + esc(a.approvalId) + '">Overdue Re-Notify (Reason+Photo)</button>' : '') +
          '</div>';
        aprEl.appendChild(div);
      });

      aprEl.querySelectorAll('[data-apr-ok]').forEach(function (b) {
        b.addEventListener('click', function () { processApproval('approve', b.getAttribute('data-apr-ok')); });
      });
      aprEl.querySelectorAll('[data-apr-ng]').forEach(function (b) {
        b.addEventListener('click', function () { processApproval('reject', b.getAttribute('data-apr-ng')); });
      });
      aprEl.querySelectorAll('[data-apr-esc]').forEach(function (b) {
        b.addEventListener('click', function () { showOverdueEscalateModal(b.getAttribute('data-apr-esc')); });
      });
    }

    // Daily Audit Alerts
    var alEl = el('alertsList');
    alEl.innerHTML = '';
    if (state.alerts.length === 0) {
      alEl.innerHTML = '<div class="muted">No correction alerts.</div>';
    } else {
      state.alerts.slice(0, 20).forEach(function (al) {
        var row = document.createElement('div');
        row.style.cssText = 'padding:4px 0;border-bottom:1px solid #eee;font-size:12px;';
        row.innerHTML = '<span class="badge ' + (al.kind === '締め後修正' ? 'badge-warn' : 'badge-dec') + '">' + esc(al.kind) + '</span> ' +
          esc(al.containerId) + ' / ' + esc(al.sku) + ' (' + (al.qty > 0 ? '+' + al.qty : al.qty) + ') by ' + esc(al.empName) + ' @ ' + esc(al.createdAt.slice(0, 16).replace('T', ' '));
        alEl.appendChild(row);
      });
    }

    // Adjustment History
    var histEl = el('adjHistoryList');
    histEl.innerHTML = '';
    if (state.adjustments.length === 0) {
      histEl.innerHTML = '<div class="muted">No adjustments recorded.</div>';
    } else {
      state.adjustments.slice(-30).reverse().forEach(function (aj) {
        var row = document.createElement('div');
        row.className = 'part-row';
        row.innerHTML =
          '<div style="font-size:12px;"><strong>' + esc(aj.sku) + '</strong> ' + (aj.containerId ? '[' + esc(aj.containerId) + '] ' : '') +
          '<strong>' + (aj.qty > 0 ? '+' + aj.qty : aj.qty) + '</strong> | ' + esc(aj.reason) + ' (' + esc(aj.empName) + ')</div>' +
          '<button type="button" class="btn-mini" data-rev-adj="' + esc(aj.adjId) + '">Reverse</button>';
        histEl.appendChild(row);
      });
      histEl.querySelectorAll('[data-rev-adj]').forEach(function (b) {
        b.addEventListener('click', function () {
          var id = b.getAttribute('data-rev-adj');
          var target = state.adjustments.find(function (x) { return x.adjId === id; });
          if (!target) return;
          submitAdjustmentRequest(target.sku, target.containerId, -target.qty, 'Reverse of ' + target.adjId, false);
        });
      });
    }
  }

  function updateAdjCurrentBoLabel() {
    var sku = el('adjSkuSelect').value;
    if (!sku) { el('adjCurrentBo').textContent = ''; return; }
    var row = buildItemSummaryRows().find(function (r) { return r.sku === sku; });
    var bo = row ? row.boQty : 0;
    el('adjCurrentBo').textContent = 'Current Shipped BO Balance: ' + bo;
    el('adjCurrentBo').setAttribute('data-bo', String(bo));
  }

  async function submitAdjustmentRequest(sku, containerId, qty, reason, force) {
    var boStr = el('adjCurrentBo').getAttribute('data-bo');
    var expectedBo = boStr !== null ? Number(boStr) : undefined;
    if (!force && !confirmOperator('Submit Adjustment for ' + sku + ': ' + (qty > 0 ? '+' + qty : qty) + '\nReason: ' + reason)) {
      return;
    }
    setSyncStatus('Submitting adjustment...', 'busy');
    var res = await global.OrderApi.submitAdjustment({
      sku: sku,
      containerId: containerId || '',
      qty: qty,
      reason: reason,
      expectedBoQty: expectedBo,
      force: Boolean(force),
      submissionId: newSubId('ADJ')
    });

    if (!res.ok && res.conflict) {
      if (global.confirm(res.error + '\nProceed anyway?')) {
        el('adjCurrentBo').setAttribute('data-bo', String(res.currentQty));
        return submitAdjustmentRequest(sku, containerId, qty, reason, true);
      }
      setSyncStatus('Conflict', 'err');
      return;
    }

    if (!res.ok) {
      alert(res.error || 'Failed to submit adjustment.');
      setSyncStatus('Failed', 'err');
      return;
    }

    if (res.pendingApproval) {
      alert(res.message || 'Sent to Pending Approvals.');
    }
    el('adjQtyInput').value = '';
    el('adjReasonInput').value = '';
    if (res.state) applyStateData(res.state);
    renderAll();
    setSyncStatus('Adjustment saved', 'ok');
  }

  async function processApproval(kind, approvalId) {
    if (!confirmOperator((kind === 'approve' ? 'Approve ' : 'Reject ') + approvalId + '?')) return;
    setSyncStatus('Processing...', 'busy');
    var res = kind === 'approve'
      ? await global.OrderApi.approveAdjustment(approvalId)
      : await global.OrderApi.rejectAdjustment(approvalId, 'Rejected by admin');
    if (!res.ok) {
      alert(res.error || 'Approval action failed.');
      setSyncStatus('Failed', 'err');
      return;
    }
    if (res.state) applyStateData(res.state);
    renderAll();
    setSyncStatus('Updated', 'ok');
  }

  function showOverdueEscalateModal(approvalId) {
    var html =
      '<div class="muted">ID-25 Policy: Overdue approvals require a reason and photo evidence to re-notify local admins.</div>' +
      '<label for="escReason">Reason (Required)</label>' +
      '<input id="escReason" type="text" placeholder="Why is it overdue?" />' +
      '<label for="escPhoto">Photo Evidence (Required)</label>' +
      '<input id="escPhoto" type="file" accept="image/*" />' +
      '<button id="btnEscSubmit" class="btn-warn" type="button" style="width:100%;margin-top:12px;">Send Re-Notification</button>';
    openModal('Overdue Re-Notify: ' + approvalId, html);

    el('btnEscSubmit').addEventListener('click', async function () {
      var reason = el('escReason').value.trim();
      var fileInp = el('escPhoto');
      var file = fileInp.files && fileInp.files[0];
      if (!reason || !file) {
        alert('Both reason and photo file are required.');
        return;
      }
      setSyncStatus('Escalating...', 'busy');
      var res = await global.OrderApi.escalateApproval(approvalId, reason, file.name);
      if (!res.ok) {
        alert(res.error || 'Escalation failed.');
        setSyncStatus('Failed', 'err');
        return;
      }
      closeModal();
      if (res.state) applyStateData(res.state);
      renderAll();
      setSyncStatus('Re-notified', 'ok');
    });
  }

  // ---------- Banners & Idle Timer ----------

  function renderPendingBanner() {
    var box = el('pendingBanner');
    if (state.pendingQueue.length === 0) {
      box.style.display = 'none';
      return;
    }
    box.style.display = 'flex';
    el('pendingText').textContent = state.pendingQueue.length + ' failed order batch(es) saved locally.';
  }

  function renderBanners() {
    renderPendingBanner();

    var chgBox = el('changesBanner');
    if (state.changesSinceCount > 0) {
      chgBox.style.display = 'flex';
      el('changesText').textContent = 'Changes since your last visit: ' + state.changesSinceCount + ' update(s).';
    } else {
      chgBox.style.display = 'none';
    }
  }

  async function retryPending() {
    var copy = state.pendingQueue.slice();
    for (var i = 0; i < copy.length; i++) {
      await sendOrderBatch(copy[i], true);
    }
  }

  function renderAll() {
    renderBanners();
    renderOrderEntry();
    renderByContainer();
    renderByItem();
    renderBoList();
    renderAdjustPanel();
  }

  function resetIdleTimer() {
    state.lastActivityMs = Date.now();
  }

  function startIdleMonitor() {
    ['click', 'keydown', 'touchstart'].forEach(function (evt) {
      document.addEventListener(evt, resetIdleTimer, { passive: true });
    });
    setInterval(function () {
      if (!state.user) return;
      var remMs = IDLE_LIMIT_MS - (Date.now() - state.lastActivityMs);
      if (remMs <= 0) {
        doLogout('Auto-logged out due to 30m inactivity.');
        return;
      }
      el('idleBadge').textContent = Math.ceil(remMs / 60000) + 'm';
    }, 15000);
  }

  // ---------- Wire Events ----------

  document.addEventListener('DOMContentLoaded', function () {
    el('gasUrlInput').value = global.OrderApi.getCustomGasUrl();
    state.pendingQueue = loadPendingQueue();
    startIdleMonitor();

    el('pinInput').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') el('btnLogin').click();
    });

    el('btnLogin').addEventListener('click', async function () {
      var gasUrl = el('gasUrlInput').value.trim();
      global.OrderApi.setGasUrl(gasUrl);
      var emp = el('empIdInput').value.trim();
      var pin = el('pinInput').value.trim();

      el('loginError').textContent = '';
      el('btnLogin').disabled = true;
      var res = await global.OrderApi.login(emp, pin);
      el('btnLogin').disabled = false;

      if (!res.ok) {
        el('loginError').textContent = res.error || 'Login failed.';
        return;
      }

      global.OrderApi.setSession(res.token, res.user);
      el('pinInput').value = '';
      resetIdleTimer();
      showScreen(true);
      await initData();
    });

    el('btnLogout').addEventListener('click', function () { doLogout(''); });
    el('btnRefresh').addEventListener('click', initData);
    el('btnAckChanges').addEventListener('click', function () {
      localStorage.setItem(CACHE_LAST_SEEN, state.serverNow || new Date().toISOString());
      state.changesSinceCount = 0;
      renderBanners();
    });

    el('tabOrderBtn').addEventListener('click', function () { switchTab('order'); });
    el('tabContainerBtn').addEventListener('click', function () { switchTab('container'); });
    el('tabItemBtn').addEventListener('click', function () { switchTab('item'); });
    el('tabBoBtn').addEventListener('click', function () { switchTab('bo'); });
    el('tabAdjustBtn').addEventListener('click', function () { switchTab('adjust'); });

    el('modalCloseBtn').addEventListener('click', closeModal);
    el('modalBackdrop').addEventListener('click', function (e) {
      if (e.target === el('modalBackdrop')) closeModal();
    });

    // Order Entry
    el('ordBrandSelect').addEventListener('change', function (e) {
      state.ordBrand = e.target.value;
      state.ordModel = '';
      renderOrderEntry();
    });
    el('ordModelSelect').addEventListener('change', function (e) {
      state.ordModel = e.target.value;
      renderOrderEntry();
    });
    el('ordPartQuery').addEventListener('input', function (e) {
      state.ordPartQuery = e.target.value;
      renderOrderEntry();
    });
    el('btnAddToCart').addEventListener('click', addToCart);
    el('btnSubmitOrders').addEventListener('click', submitCart);
    el('btnRetryPending').addEventListener('click', retryPending);

    // By Container
    el('bcContainerSelect').addEventListener('change', function (e) {
      state.bcContainerId = e.target.value;
      state.actualMode = false;
      renderByContainer();
    });
    el('bcBrandQuery').addEventListener('input', function (e) { state.bcBrandQuery = e.target.value; renderByContainer(); });
    el('bcModelQuery').addEventListener('input', function (e) { state.bcModelQuery = e.target.value; renderByContainer(); });
    el('bcPartQuery').addEventListener('input', function (e) { state.bcPartQuery = e.target.value; renderByContainer(); });
    el('bcSortKey').addEventListener('change', function (e) { state.bcSortKey = e.target.value; renderByContainer(); });
    el('bcSortDirBtn').addEventListener('click', function () {
      state.bcSortDir = state.bcSortDir === 'asc' ? 'desc' : 'asc';
      el('bcSortDirBtn').textContent = state.bcSortDir === 'asc' ? 'Asc ▲' : 'Desc ▼';
      renderByContainer();
    });
    el('btnToggleActualMode').addEventListener('click', function () {
      state.actualMode = !state.actualMode;
      renderByContainer();
    });
    el('btnSubmitActuals').addEventListener('click', function () { submitActualsBatch(false); });
    el('btnUpdateContainer').addEventListener('click', function () { handleContainerAdmin('update'); });
    el('btnCreateContainer').addEventListener('click', function () { handleContainerAdmin('create'); });

    // By Item
    el('biContainerSelect').addEventListener('change', function (e) {
      state.biContainerId = e.target.value;
      state.biActualMode = false;
      renderByItem();
    });
    el('btnBiToggleActualMode').addEventListener('click', function () {
      state.biActualMode = !state.biActualMode;
      renderByItem();
    });
    el('btnBiSubmitActuals').addEventListener('click', function () { submitByItemActualsBatch(false); });
    el('biBoOnlyCheck').addEventListener('change', function (e) {
      state.biBoOnly = Boolean(e.target.checked);
      if (state.biBoOnly) state.biHideBo = false;
      renderByItem();
    });
    el('biHideBoCheck').addEventListener('change', function (e) {
      state.biHideBo = Boolean(e.target.checked);
      if (state.biHideBo) state.biBoOnly = false;
      renderByItem();
    });
    el('biBrandQuery').addEventListener('input', function (e) { state.biBrandQuery = e.target.value; renderByItem(); });
    el('biModelQuery').addEventListener('input', function (e) { state.biModelQuery = e.target.value; renderByItem(); });
    el('biPartQuery').addEventListener('input', function (e) { state.biPartQuery = e.target.value; renderByItem(); });
    el('biSortKey').addEventListener('change', function (e) { state.biSortKey = e.target.value; renderByItem(); });
    el('biSortDirBtn').addEventListener('click', function () {
      state.biSortDir = state.biSortDir === 'asc' ? 'desc' : 'asc';
      el('biSortDirBtn').textContent = state.biSortDir === 'asc' ? 'Asc ▲' : 'Desc ▼';
      renderByItem();
    });

    // BO List
    el('boBrandQuery').addEventListener('input', function (e) { state.boBrandQuery = e.target.value; renderBoList(); });
    el('boModelQuery').addEventListener('input', function (e) { state.boModelQuery = e.target.value; renderBoList(); });

    // Adjust
    el('adjSkuSearch').addEventListener('input', renderAdjustPanel);
    el('adjSkuSelect').addEventListener('change', updateAdjCurrentBoLabel);
    el('adjReasonPreset').addEventListener('change', function (e) {
      if (e.target.value) el('adjReasonInput').value = e.target.value;
    });
    el('btnSubmitAdjustment').addEventListener('click', function () {
      var sku = el('adjSkuSelect').value;
      var cId = el('adjContainerSelect').value;
      var qty = parseInt(el('adjQtyInput').value, 10);
      var reason = el('adjReasonInput').value.trim();
      if (!sku || !qty || qty === 0 || !reason) {
        alert('SKU, non-zero integer qty, and reason are required.');
        return;
      }
      submitAdjustmentRequest(sku, cId, qty, reason, false);
    });

    if (global.OrderApi.getGasUrl()) {
      global.OrderApi.ping();
    }
    if (global.OrderApi.getToken()) {
      showScreen(true);
      initData();
    } else {
      showScreen(false);
    }
  });
})(window);
