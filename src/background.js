chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});

function attachDebugger(target) {
  return new Promise((resolve, reject) => {
    chrome.debugger.attach(target, "1.3", () => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve();
    });
  });
}

function detachDebugger(target) {
  return new Promise(resolve => {
    chrome.debugger.detach(target, () => resolve());
  });
}

function sendDebuggerCommand(target, method, params) {
  return new Promise((resolve, reject) => {
    chrome.debugger.sendCommand(target, method, params, result => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(result);
    });
  });
}

function waitForDialog(target, timeoutMs = 8000) {
  return new Promise(resolve => {
    let settled = false;
    let timeoutId = null;

    const cleanup = () => {
      if (timeoutId) clearTimeout(timeoutId);
      chrome.debugger.onEvent.removeListener(listener);
    };

    const finish = result => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const listener = async (source, method, params) => {
      if (source.tabId !== target.tabId) return;
      if (method !== "Page.javascriptDialogOpening") return;
      try {
        await sendDebuggerCommand(target, "Page.handleJavaScriptDialog", { accept: true });
      } catch (_error) {
        // Ignore auto-accept failure; dialog text is still useful.
      }
      finish({ opened: true, message: String(params?.message || "") });
    };

    chrome.debugger.onEvent.addListener(listener);
    timeoutId = setTimeout(() => finish({ opened: false, message: "" }), timeoutMs);
  });
}

async function dispatchTrustedClick(tabId, point) {
  const target = { tabId };
  await attachDebugger(target);
  try {
    await sendDebuggerCommand(target, "Page.enable");
    const dialogPromise = waitForDialog(target, 8000);
    await sendDebuggerCommand(target, "Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: point.x,
      y: point.y,
      button: "left",
      buttons: 1,
      clickCount: 1
    });
    await sendDebuggerCommand(target, "Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: point.x,
      y: point.y,
      button: "left",
      buttons: 1,
      clickCount: 1
    });
    await sendDebuggerCommand(target, "Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: point.x,
      y: point.y,
      button: "left",
      buttons: 0,
      clickCount: 1
    });
    const dialog = await dialogPromise;
    return dialog;
  } finally {
    await detachDebugger(target);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    if (message.type === "HNU_OPEN_OFFICIAL") {
      await chrome.storage.local.set({ "hnuCoursePicker.autoNavigate": true });
      const tab = await chrome.tabs.create({ url: "https://jxgl.hainanu.edu.cn/jsxsd/" });
      sendResponse({ ok: true, tabId: tab.id });
      return;
    }

    if (message.type === "HNU_TRUSTED_CLICK") {
      if (!sender.tab?.id) throw new Error("未找到目标标签页");
      const point = message.point || {};
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
        throw new Error("无效的点击坐标");
      }
      const dialog = await dispatchTrustedClick(sender.tab.id, point);
      sendResponse({ ok: true, dialog });
    }
  })().catch(error => sendResponse({ ok: false, error: error.message }));
  return true;
});
