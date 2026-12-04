/**
 * Stage 1 Prototype - GAS Web App
 * Receives text/plain JSON POSTs from GitHub Pages, verifies Employee ID + PIN
 * against ScriptProperties (PROTOTYPE_USERS), and supports Plan B (HtmlService).
 */

function doGet(e) {
  if (e && e.parameter && e.parameter.mode === 'planb') {
    return HtmlService.createHtmlOutputFromFile('PlanB_Index')
      .setTitle('PH Order App - Plan B')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1');
  }
  return jsonOutput_({
    ok: true,
    message: 'PH Order App GAS Web App is running (Stage 1 prototype).'
  });
}

function doPost(e) {
  try {
    var raw = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    var payload = JSON.parse(raw);
    return jsonOutput_(handleAction_(payload));
  } catch (err) {
    return jsonOutput_({
      ok: false,
      error: err && err.message ? err.message : String(err)
    });
  }
}

/**
 * Plan B entry points for google.script.run
 */
function planBPing() {
  return handleAction_({ action: 'ping' });
}

function planBLogin(employeeId, pin) {
  return handleAction_({
    action: 'login',
    employeeId: employeeId,
    pin: pin
  });
}

function handleAction_(payload) {
  var startMs = Date.now();
  var action = payload && payload.action ? String(payload.action) : '';

  if (action === 'ping') {
    return {
      ok: true,
      action: 'ping',
      message: 'pong',
      serverTimeMs: Date.now() - startMs
    };
  }

  if (action === 'login') {
    var employeeId = String(payload.employeeId || '').trim();
    var pin = String(payload.pin || '').trim();

    if (!employeeId || !pin) {
      return {
        ok: false,
        error: 'Employee ID and PIN are required.',
        serverTimeMs: Date.now() - startMs
      };
    }

    var props = PropertiesService.getScriptProperties();
    var usersJson = props.getProperty('PROTOTYPE_USERS');
    if (!usersJson) {
      return {
        ok: false,
        error: 'PROTOTYPE_USERS is not set in Script Properties.',
        serverTimeMs: Date.now() - startMs
      };
    }

    var users = JSON.parse(usersJson);
    var expectedPin = users[employeeId];
    if (!expectedPin || String(expectedPin) !== pin) {
      return {
        ok: false,
        error: 'Invalid Employee ID or PIN.',
        serverTimeMs: Date.now() - startMs
      };
    }

    return {
      ok: true,
      action: 'login',
      employeeId: employeeId,
      message: 'Authenticated (Stage 1 prototype)',
      serverTimeMs: Date.now() - startMs
    };
  }

  return {
    ok: false,
    error: 'Unknown action: ' + action,
    serverTimeMs: Date.now() - startMs
  };
}

function jsonOutput_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
