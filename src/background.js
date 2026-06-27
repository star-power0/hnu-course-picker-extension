chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    if (message.type === "HNU_OPEN_OFFICIAL") {
      await chrome.storage.local.set({ "hnuCoursePicker.autoNavigate": true });
      const tab = await chrome.tabs.create({ url: "https://jxgl.hainanu.edu.cn/jsxsd/" });
      sendResponse({ ok: true, tabId: tab.id });
      return;
    }

    if (message.type === "HNU_NOTIFY") {
      await chrome.notifications.create({
        type: "basic",
        title: message.title || "海南大学选课助手",
        message: message.message || "任务状态已更新"
      });
      sendResponse({ ok: true });
    }
  })().catch(error => sendResponse({ ok: false, error: error.message }));
  return true;
});
