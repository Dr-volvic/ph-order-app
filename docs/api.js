/**
 * API adapter for GitHub Pages -> GAS Web App (Stage 4).
 * Uses text/plain POST without custom headers to avoid CORS preflight (OPTIONS).
 */
(function (global) {
  'use strict';

  var DEFAULT_GAS_URL = 'https://script.google.com/macros/s/AKfycbzaOaMU_dEhs_QVxRJE3gxy4naOwuyEqNVzHs9tZ1OmDOsrAbVnC9AkC5IifeT5Rm211A/exec';
  var STORAGE_GAS_URL = 'ph_order_gas_url';
  var STORAGE_TOKEN = 'ph_order_token';
  var STORAGE_USER = 'ph_order_user';

  function getCustomGasUrl() {
    return (localStorage.getItem(STORAGE_GAS_URL) || '').trim();
  }

  function getGasUrl() {
    return getCustomGasUrl() || DEFAULT_GAS_URL;
  }

  function setGasUrl(url) {
    var trimmed = String(url || '').trim();
    if (!trimmed || trimmed === DEFAULT_GAS_URL) {
      localStorage.removeItem(STORAGE_GAS_URL);
    } else {
      localStorage.setItem(STORAGE_GAS_URL, trimmed);
    }
  }

  function getToken() {
    return localStorage.getItem(STORAGE_TOKEN) || '';
  }

  function setSession(token, user) {
    localStorage.setItem(STORAGE_TOKEN, token || '');
    localStorage.setItem(STORAGE_USER, JSON.stringify(user || null));
  }

  function clearSession() {
    localStorage.removeItem(STORAGE_TOKEN);
    localStorage.removeItem(STORAGE_USER);
  }

  function getSavedUser() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_USER) || 'null');
    } catch (e) {
      return null;
    }
  }

  async function postToGas(payload) {
    var gasUrl = getGasUrl();
    if (!gasUrl) {
      return { ok: false, error: 'GAS Web App URL is not set.' };
    }

    var start = performance.now();
    try {
      var res = await fetch(gasUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload),
        redirect: 'follow'
      });
      var elapsedMs = Math.round(performance.now() - start);
      var text = await res.text();
      var data = JSON.parse(text);
      return Object.assign({ elapsedMs: elapsedMs }, data);
    } catch (err) {
      return {
        ok: false,
        error: err && err.message ? err.message : String(err),
        elapsedMs: Math.round(performance.now() - start)
      };
    }
  }

  global.OrderApi = {
    getCustomGasUrl: getCustomGasUrl,
    getGasUrl: getGasUrl,
    setGasUrl: setGasUrl,
    getToken: getToken,
    setSession: setSession,
    clearSession: clearSession,
    getSavedUser: getSavedUser,

    ping: function () {
      return postToGas({ action: 'ping' });
    },
    login: function (employeeId, pin) {
      return postToGas({
        action: 'login',
        employeeId: String(employeeId || '').trim(),
        pin: String(pin || '').trim()
      });
    },
    init: function (masterVersion, lastSeenAt) {
      return postToGas({
        action: 'init',
        token: getToken(),
        masterVersion: masterVersion || '',
        lastSeenAt: lastSeenAt || ''
      });
    },
    submitOrders: function (submissionId, items) {
      return postToGas({
        action: 'submitOrders',
        token: getToken(),
        submissionId: submissionId,
        items: items
      });
    },
    modifyOrder: function (payload) {
      return postToGas(Object.assign({ action: 'modifyOrder', token: getToken() }, payload));
    },
    submitActuals: function (payload) {
      return postToGas(Object.assign({ action: 'submitActuals', token: getToken() }, payload));
    },
    submitAdjustment: function (payload) {
      return postToGas(Object.assign({ action: 'submitAdjustment', token: getToken() }, payload));
    },
    approveAdjustment: function (approvalId) {
      return postToGas({ action: 'approveAdjustment', token: getToken(), approvalId: approvalId });
    },
    rejectAdjustment: function (approvalId, reason) {
      return postToGas({ action: 'rejectAdjustment', token: getToken(), approvalId: approvalId, reason: reason || '' });
    },
    escalateApproval: function (approvalId, reason, photoName) {
      return postToGas({
        action: 'escalateApproval',
        token: getToken(),
        approvalId: approvalId,
        reason: reason || '',
        photoName: photoName || ''
      });
    },
    toggleShelfLock: function (targetKey, mode) {
      return postToGas({ action: 'toggleShelfLock', token: getToken(), targetKey: targetKey, mode: mode });
    },
    manageContainer: function (payload) {
      return postToGas(Object.assign({ action: 'manageContainer', token: getToken() }, payload));
    }
  };
})(window);
