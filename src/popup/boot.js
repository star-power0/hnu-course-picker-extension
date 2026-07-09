function reportSidePanelBoot(message) {
  const status = document.querySelector("#status");
  if (status) status.textContent = message;
}

window.addEventListener("error", event => {
  reportSidePanelBoot(`侧边栏脚本错误：${event.message || event.error?.message || "未知错误"}`);
});

window.addEventListener("unhandledrejection", event => {
  reportSidePanelBoot(`侧边栏异步错误：${event.reason?.message || event.reason || "未知错误"}`);
});

reportSidePanelBoot("boot.js 已加载，等待 popup.js 初始化...");
