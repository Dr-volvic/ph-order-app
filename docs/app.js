/**
 * PH Order App - Frontend Logic (Stage 4: Order Entry + By Container)
 * Master data & containers are cached locally; filtering & sorting require zero network calls.
 */
(function (global) {
  'use strict';

  var CACHE_MASTER_VER = 'ph_order_master_ver';
  var CACHE_SKUS = 'ph_order_skus';
  var CACHE_PENDING = 'ph_order_pending_orders';

  var state = {
    user: null,
    skus: [],
    skuMap: {},
    containers: [],
    containerItems: [],
    cart: [],
    pendingQueue: [],
    activeTab: '',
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
    bcSortDir: 'asc'
  };

  function el(id) { return document.getElementById(id); }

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
    try {
      return JSON.parse(localStorage.getItem(CACHE_PENDING) || '[]');
    } catch (e) {
      return [];
    }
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

  function canOrderEntry() {
    return state.user && (state.user.role === 'JP_INPUT' || state.user.role === 'JP_ADMIN');
  }

  function switchTab(tab) {
    if (tab === 'order' && !canOrderEntry()) tab = 'container';
    state.activeTab = tab;
    el('tabOrderBtn').classList.toggle('active', tab === 'order');
    el('tabContainerBtn').classList.toggle('active', tab === 'container');
    el('orderEntryPanel').style.display = tab === 'order' ? 'block' : 'none';
    el('byContainerPanel').style.display = tab === 'container' ? 'block' : 'none';
  }

  async function initData() {
    setSyncStatus('Syncing...', 'busy');
    var cached = loadCachedMaster();
    var res = await global.OrderApi.init(cached.ver);

    if (!res.ok) {
      if (res.authError) {
        global.OrderApi.clearSession();
        showScreen(false);
        el('loginError').textContent = res.error || 'Session expired.';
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

    state.containers = res.containers || [];
    state.containerItems = res.containerItems || [];

    if (!state.bcContainerId && state.containers.length > 0) {
      state.bcContainerId = state.containers[0].id;
    }

    el('userBadge').textContent = state.user.name + ' (' + state.user.role + ')';
    el('tabOrderBtn').style.display = canOrderEntry() ? 'inline-block' : 'none';
    switchTab(state.activeTab || (canOrderEntry() ? 'order' : 'container'));

    renderAll();
    setSyncStatus('Synced (' + res.elapsedMs + 'ms)', 'ok');
  }

  function getUniqueMaterials() {
    var set = {};
    state.skus.forEach(function (s) {
      if (s.material) set[s.material] = true;
    });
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

    // Brands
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

    // Models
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

    // Open containers
    var cSel = el('ordContainerSelect');
    var prevC = cSel.value;
    cSel.innerHTML = '';
    var openContainers = state.containers.filter(function (c) { return c.status === '受付中'; });
    openContainers.forEach(function (c) {
      var opt = document.createElement('option');
      opt.value = c.id;
      opt.textContent = c.id + ' (Open)';
      cSel.appendChild(opt);
    });
    if (prevC && openContainers.some(function (c) { return c.id === prevC; })) {
      cSel.value = prevC;
    }

    // Parts list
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
    if (!cId) {
      alert('No open container available.');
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
    for (var i = 0; i < state.containerItems.length; i++) {
      var it = state.containerItems[i];
      if (it.containerId === cId && it.sku === sku) return it.orderQty;
    }
    return 0;
  }

  function getCartQty(cId, sku) {
    var sum = 0;
    state.cart.forEach(function (it) {
      if (it.containerId === cId && it.sku === sku) sum += it.qty;
    });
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
    var submissionId = 'SUB-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
    var items = state.cart.slice();

    // Optimistically update local summary & clear cart
    items.forEach(function (it) {
      var found = state.containerItems.find(function (ci) {
        return ci.containerId === it.containerId && ci.sku === it.sku;
      });
      if (found) {
        found.orderQty += it.qty;
        found.diff = found.actualQty - found.orderQty;
      } else {
        state.containerItems.push({
          containerId: it.containerId,
          sku: it.sku,
          orderQty: it.qty,
          actualQty: 0,
          diff: -it.qty
        });
      }
    });
    state.cart = [];
    renderCart();
    renderByContainer();

    await sendOrderBatch({ submissionId: submissionId, items: items }, false);
  }

  async function sendOrderBatch(batch, isRetry) {
    setSyncStatus('Sending...', 'busy');
    var res = await global.OrderApi.submitOrders(batch.submissionId, batch.items);
    if (res.ok) {
      if (Array.isArray(res.containerItems)) {
        state.containerItems = res.containerItems;
        renderByContainer();
      }
      if (isRetry) {
        state.pendingQueue = state.pendingQueue.filter(function (b) { return b.submissionId !== batch.submissionId; });
        savePendingQueue();
      }
      setSyncStatus('Saved (' + res.elapsedMs + 'ms)', 'ok');
    } else {
      if (!isRetry) {
        state.pendingQueue.push(batch);
        savePendingQueue();
      }
      setSyncStatus('Send failed', 'err');
    }
  }

  function renderPendingBanner() {
    var box = el('pendingBanner');
    if (state.pendingQueue.length === 0) {
      box.style.display = 'none';
      return;
    }
    box.style.display = 'flex';
    el('pendingText').textContent = state.pendingQueue.length + ' failed order batch(es) saved locally.';
  }

  async function retryPending() {
    var copy = state.pendingQueue.slice();
    for (var i = 0; i < copy.length; i++) {
      await sendOrderBatch(copy[i], true);
    }
  }

  // ---------- By Container ----------

  function renderByContainer() {
    var cSel = el('bcContainerSelect');
    cSel.innerHTML = '';
    state.containers.forEach(function (c) {
      var opt = document.createElement('option');
      opt.value = c.id;
      opt.textContent = c.id + ' (' + c.status + ')';
      if (c.id === state.bcContainerId) opt.selected = true;
      cSel.appendChild(opt);
    });

    var currentC = state.containers.find(function (c) { return c.id === state.bcContainerId; });
    el('bcMeta').textContent = currentC
      ? 'Status: ' + currentC.status +
        (currentC.closeDate ? ' | Close: ' + currentC.closeDate : '') +
        (currentC.shipDate ? ' | Ship: ' + currentC.shipDate : '') +
        (currentC.arriveDate ? ' | Arrive: ' + currentC.arriveDate : '')
      : 'No container selected.';

    renderMaterialButtons(el('bcMaterials'), state.bcMaterial, function (mat) {
      state.bcMaterial = mat;
      renderByContainer();
    });

    var bq = state.bcBrandQuery.trim().toLowerCase();
    var mq = state.bcModelQuery.trim().toLowerCase();
    var pq = state.bcPartQuery.trim().toLowerCase();

    var rows = state.containerItems
      .filter(function (ci) { return ci.containerId === state.bcContainerId && (ci.orderQty !== 0 || ci.actualQty !== 0); })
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
          diff: ci.diff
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
    var totalDiff = totalActual - totalOrder;

    el('bcTotals').innerHTML =
      'Total Items: <strong>' + rows.length + '</strong> | ' +
      'ORDER Qty: <strong>' + totalOrder + '</strong> | ' +
      'ACTUAL Qty: <strong>' + totalActual + '</strong> | ' +
      'Diff: <strong class="' + (totalDiff < 0 ? 'neg' : 'pos') + '">' + totalDiff + '</strong>';

    var tbody = el('bcTableBody');
    tbody.innerHTML = '';
    if (rows.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="muted">No orders in this container.</td></tr>';
      return;
    }

    rows.forEach(function (r) {
      var tr = document.createElement('tr');
      tr.innerHTML =
        '<td>' + esc(r.brand) + '</td>' +
        '<td>' + esc(r.model) + '</td>' +
        '<td>' + esc(r.parts) + '<div class="sku-tag">' + esc(r.sku) + '</div></td>' +
        '<td class="num">' + r.orderQty + '</td>' +
        '<td class="num">' + r.actualQty + '</td>' +
        '<td class="num ' + (r.diff < 0 ? 'neg' : 'pos') + '">' + r.diff + '</td>';
      tbody.appendChild(tr);
    });
  }

  function renderAll() {
    renderOrderEntry();
    renderByContainer();
    renderPendingBanner();
  }

  function esc(str) {
    return String(str || '').replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // ---------- Wire Events ----------

  document.addEventListener('DOMContentLoaded', function () {
    el('gasUrlInput').value = global.OrderApi.getCustomGasUrl();
    state.pendingQueue = loadPendingQueue();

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
      showScreen(true);
      await initData();
    });

    el('btnLogout').addEventListener('click', function () {
      global.OrderApi.clearSession();
      showScreen(false);
    });

    el('btnRefresh').addEventListener('click', initData);
    el('tabOrderBtn').addEventListener('click', function () { switchTab('order'); });
    el('tabContainerBtn').addEventListener('click', function () { switchTab('container'); });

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

    el('bcContainerSelect').addEventListener('change', function (e) {
      state.bcContainerId = e.target.value;
      renderByContainer();
    });
    el('bcBrandQuery').addEventListener('input', function (e) {
      state.bcBrandQuery = e.target.value;
      renderByContainer();
    });
    el('bcModelQuery').addEventListener('input', function (e) {
      state.bcModelQuery = e.target.value;
      renderByContainer();
    });
    el('bcPartQuery').addEventListener('input', function (e) {
      state.bcPartQuery = e.target.value;
      renderByContainer();
    });
    el('bcSortKey').addEventListener('change', function (e) {
      state.bcSortKey = e.target.value;
      renderByContainer();
    });
    el('bcSortDirBtn').addEventListener('click', function () {
      state.bcSortDir = state.bcSortDir === 'asc' ? 'desc' : 'asc';
      el('bcSortDirBtn').textContent = state.bcSortDir === 'asc' ? 'Asc ▲' : 'Desc ▼';
      renderByContainer();
    });

    // Warmup ping on page load + auto-resume session if token exists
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
