/**
 * Stage 1 API adapter for GitHub Pages -> GAS Web App.
 * Uses text/plain POST without custom headers to avoid CORS preflight (OPTIONS).
 * Isolated here so Plan B (google.script.run) only needs to replace this adapter.
 */
(function (global) {
  'use strict';

  async function postToGas(gasUrl, payload) {
    if (!gasUrl || !gasUrl.trim()) {
      return { ok: false, error: 'GAS Web App URL is required.', elapsedMs: 0 };
    }

    var start = performance.now();
    try {
      var res = await fetch(gasUrl.trim(), {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain;charset=utf-8'
        },
        body: JSON.stringify(payload),
        redirect: 'follow'
      });

      var elapsedMs = Math.round(performance.now() - start);
      var text = await res.text();

      try {
        var data = JSON.parse(text);
        return {
          ok: Boolean(data && data.ok),
          status: res.status,
          data: data,
          elapsedMs: elapsedMs
        };
      } catch (parseErr) {
        return {
          ok: false,
          status: res.status,
          error: 'Invalid JSON response (check GAS access setting: Anyone).',
          rawSnippet: text.slice(0, 200),
          elapsedMs: elapsedMs
        };
      }
    } catch (err) {
      return {
        ok: false,
        error: err && err.message ? err.message : String(err),
        elapsedMs: Math.round(performance.now() - start)
      };
    }
  }

  global.OrderApi = {
    ping: function (gasUrl) {
      return postToGas(gasUrl, { action: 'ping' });
    },
    login: function (gasUrl, employeeId, pin) {
      return postToGas(gasUrl, {
        action: 'login',
        employeeId: String(employeeId || '').trim(),
        pin: String(pin || '').trim()
      });
    }
  };
})(window);
