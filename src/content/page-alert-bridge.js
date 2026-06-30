(() => {
  const ALERT_MODE_SOURCE = "hnu-picker-set-alert-mode";
  const ALERT_BRIDGE_SOURCE = "hnu-picker-page-alert";
  const PAGE_CALL_SOURCE = "hnu-picker-call-page-function";
  const SELECTION_REQUEST_SOURCE = "hnu-picker-selection-request";

  if (window.__hnuPickerAlertBridgeInjected) return;
  window.__hnuPickerAlertBridgeInjected = true;

  const originalAlert = window.alert.bind(window);
  const originalXhrOpen = XMLHttpRequest.prototype.open;
  const originalXhrSend = XMLHttpRequest.prototype.send;
  window.__hnuPickerAlertAutoAccept = false;

  function postToClaude(payload) {
    window.postMessage(payload, "*");
    if (window.top && window.top !== window) {
      try {
        window.top.postMessage(payload, "*");
      } catch (error) {
        // Ignore cross-frame postMessage errors.
      }
    }
  }

  function shouldTrackSelectionRequest(url) {
    return /\/xsxkkc\/.+Oper(?:\?|$)/.test(String(url || ""));
  }

  function postSelectionRequest(kind, xhr) {
    const url = String(xhr.__hnuPickerRequestUrl || "");
    if (!shouldTrackSelectionRequest(url)) return;
    if (kind === "response" && xhr.__hnuPickerResponsePosted) return;
    if (kind === "response") xhr.__hnuPickerResponsePosted = true;

    postToClaude({
      source: SELECTION_REQUEST_SOURCE,
      kind,
      url,
      status: Number(xhr.status) || 0,
      responseText: typeof xhr.responseText === "string" ? xhr.responseText : ""
    });
  }

  window.addEventListener("message", event => {
    if (event.source !== window) return;

    if (event.data?.source === ALERT_MODE_SOURCE) {
      window.__hnuPickerAlertAutoAccept = Boolean(event.data.enabled);
      return;
    }

    if (event.data?.source === PAGE_CALL_SOURCE) {
      const functionName = String(event.data.functionName || "");
      const args = Array.isArray(event.data.args) ? event.data.args : [];
      const target = window[functionName];
      if (typeof target === "function") {
        target.apply(window, args);
      }
    }
  });

  XMLHttpRequest.prototype.open = function(method, url, ...rest) {
    this.__hnuPickerRequestUrl = String(url || "");
    this.__hnuPickerResponsePosted = false;
    return originalXhrOpen.call(this, method, url, ...rest);
  };

  XMLHttpRequest.prototype.send = function(body) {
    postSelectionRequest("request", this);
    this.addEventListener("loadend", () => postSelectionRequest("response", this), { once: true });
    const result = originalXhrSend.call(this, body);
    if (this.readyState === 4) {
      postSelectionRequest("response", this);
    }
    return result;
  };

  window.alert = function(message) {
    postToClaude({ source: ALERT_BRIDGE_SOURCE, message: String(message || "") });
    if (window.__hnuPickerAlertAutoAccept) return;
    return originalAlert(message);
  };
})();
