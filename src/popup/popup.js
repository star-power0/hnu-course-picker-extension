const HNU_OFFICIAL_PREFIX = "https://jxgl.hainanu.edu.cn/jsxsd/";

const STEPS = [
  "打开教务官网",
  "等待登录完成",
  "进入正修选课中心",
  "进入选课轮次",
  "保存课表快照",
  "按快照正式选课"
];

const SELECTION_MODE_TEXT = {
  safe: {
    label: "稳妥模式",
    hint: "稳妥模式默认开启，约 3.5 秒处理一门，更稳。"
  },
  fast: {
    label: "快速模式",
    hint: "快速模式约 1.7 秒处理一门，适合页面响应稳定时使用。"
  }
};

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function isHnuTab(tab) {
  return tab?.url?.startsWith(HNU_OFFICIAL_PREFIX);
}

async function getTargetTab() {
  const activeTab = await getActiveTab();
  if (isHnuTab(activeTab)) return activeTab;

  const currentWindowTabs = await chrome.tabs.query({ currentWindow: true, url: `${HNU_OFFICIAL_PREFIX}*` });
  if (currentWindowTabs.length) {
    return currentWindowTabs.find(tab => tab.active) || currentWindowTabs[0];
  }

  const allHnuTabs = await chrome.tabs.query({ url: `${HNU_OFFICIAL_PREFIX}*` });
  return allHnuTabs.find(tab => tab.active) || allHnuTabs[0] || activeTab;
}

async function sendToActiveTab(message) {
  const tab = await getTargetTab();
  if (!tab?.id) throw new Error("没有可用标签页");
  if (!tab.url?.startsWith(HNU_OFFICIAL_PREFIX)) {
    throw new Error("请先切换到海南大学教务系统标签页，或点击“打开并进入选课中心”。");
  }

  try {
    return await chrome.tabs.sendMessage(tab.id, message, { frameId: 0 });
  } catch (error) {
    const message = error?.message || "";
    if (message.includes("Could not establish connection") || message.includes("Receiving end does not exist") || message.includes("No tab with id")) {
      throw new Error("当前教务页面尚未连接到插件。若刚刚重载过扩展，请刷新教务页面后再试。");
    }
    throw new Error(`插件连接页面失败：${message}`);
  }
}

function setStatus(text) {
  document.querySelector("#status").textContent = text;
}

function renderSteps(state = {}) {
  const statuses = state.steps || {};
  document.querySelector("#steps").innerHTML = STEPS.map((text, index) => {
    const status = statuses[index + 1] || "waiting";
    const icon = status === "success" ? "✓" : status === "error" ? "!" : index + 1;
    return `<li class="step step-${status}"><span class="step-index">${icon}</span><span class="step-text">${text}</span></li>`;
  }).join("");
}

async function loadState() {
  return HnuStorage.get(HNU_STORAGE_KEYS.state, { steps: {} });
}

async function patchStep(step, status) {
  const state = await loadState();
  const next = { ...state, steps: { ...(state.steps || {}), [step]: status } };
  await HnuStorage.set(HNU_STORAGE_KEYS.state, next);
  renderSteps(next);
}

function renderSnapshot(snapshot) {
  const target = document.querySelector("#snapshotInfo");
  if (!snapshot?.courses?.length) {
    target.textContent = "暂无快照";
    return;
  }
  target.textContent = snapshot.courses
    .map((course, index) => `${index + 1}. ${course.courseName} / ${course.teacher} / ${course.timeText}${course.group ? ` / ${course.group}` : ""}`)
    .join("\n");
}

function renderSelectionMode(mode = "safe") {
  const safeMode = mode === "fast" ? "fast" : "safe";
  const button = document.querySelector("#toggleSelectionMode");
  const hint = document.querySelector("#selectionModeHint");
  button.textContent = SELECTION_MODE_TEXT[safeMode].label;
  button.classList.toggle("fast", safeMode === "fast");
  hint.textContent = SELECTION_MODE_TEXT[safeMode].hint;
}

async function loadSelectionMode() {
  const mode = await HnuStorage.get(HNU_STORAGE_KEYS.selectionMode, "safe");
  renderSelectionMode(mode);
}

async function toggleSelectionMode() {
  const current = await HnuStorage.get(HNU_STORAGE_KEYS.selectionMode, "safe");
  const next = current === "fast" ? "safe" : "fast";
  await HnuStorage.set(HNU_STORAGE_KEYS.selectionMode, next);
  renderSelectionMode(next);
  setStatus(`已切换为${SELECTION_MODE_TEXT[next].label}`);
}

async function refreshSnapshot(showStatus = true) {
  const snapshot = await HnuStorage.get(HNU_STORAGE_KEYS.snapshot);
  renderSnapshot(snapshot);
  if (showStatus) {
    setStatus(snapshot?.courses?.length ? `快照刷新成功：${snapshot.courses.length} 门` : "暂无已保存快照");
  }
}

async function refreshLogs(showStatus = true) {
  const logs = await HnuStorage.get(HNU_STORAGE_KEYS.logs, []);
  document.querySelector("#logs").textContent = logs.length
    ? logs.map(log => `[${log.time}] ${log.level || "info"} ${log.courseName || ""} ${log.message || ""}`.trim()).join("\n")
    : "暂无日志";
  if (showStatus) {
    setStatus(logs.length ? `日志刷新成功：${logs.length} 条` : "暂无日志");
  }
}

async function openOfficial() {
  await patchStep(1, "running");
  const response = await chrome.runtime.sendMessage({ type: "HNU_OPEN_OFFICIAL" });
  if (!response.ok) throw new Error(response.error);
  await patchStep(1, "success");
  await patchStep(2, "running");
  setStatus("已打开官网，请手动完成登录及学校要求的验证码。插件不会识别验证码或绕过风控；登录后仅自动尝试进入一次选课中心。");
}

async function autoNavigate() {
  await patchStep(3, "running");
  const response = await sendToActiveTab({ type: "HNU_AUTO_NAVIGATE" });
  if (!response.ok) {
    await patchStep(3, "error");
    throw new Error(response.error);
  }
  await patchStep(2, "success");
  await patchStep(3, response.result.centerOpened ? "success" : "error");
  await patchStep(4, response.result.roundOpened ? "success" : "error");
  await refreshLogs(false);
  setStatus(response.result.message);
}

async function saveSnapshot() {
  await patchStep(5, "running");
  const response = await sendToActiveTab({ type: "HNU_SAVE_SNAPSHOT" });
  if (!response.ok) {
    await patchStep(5, "error");
    throw new Error(response.error);
  }
  renderSnapshot(response.snapshot);
  await refreshLogs(false);
  await patchStep(5, "success");
  setStatus(`已保存 ${response.snapshot.courses.length} 门课程`);
}

async function runSelection() {
  await patchStep(6, "running");
  const response = await sendToActiveTab({ type: "HNU_RUN_SELECTION" });
  if (!response.ok) {
    await patchStep(6, "error");
    throw new Error(response.error);
  }
  await patchStep(6, "success");
  setStatus(`执行完成：${response.results.length} 门`);
  await refreshLogs(false);
}

async function pauseSelection() {
  const response = await sendToActiveTab({ type: "HNU_PAUSE" });
  if (!response.ok) throw new Error(response.error);
  setStatus("已暂停");
}

async function resetTask() {
  await Promise.all([
    HnuStorage.remove(HNU_STORAGE_KEYS.state),
    HnuStorage.remove(HNU_STORAGE_KEYS.snapshot),
    HnuStorage.remove(HNU_STORAGE_KEYS.logs),
    HnuStorage.remove(HNU_STORAGE_KEYS.selectionMode),
    chrome.storage.local.remove("hnuCoursePicker.autoNavigate")
  ]);
  renderSteps({ steps: {} });
  renderSnapshot(null);
  renderSelectionMode("safe");
  await refreshLogs(false);
  setStatus("已重置本次任务");
}

function bind(id, handler) {
  document.querySelector(id).addEventListener("click", async () => {
    try {
      setStatus("处理中...");
      await handler();
    } catch (error) {
      setStatus(error.message);
    }
  });
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;

  if (changes[HNU_STORAGE_KEYS.state]) {
    renderSteps(changes[HNU_STORAGE_KEYS.state].newValue || { steps: {} });
  }

  if (changes[HNU_STORAGE_KEYS.snapshot]) {
    renderSnapshot(changes[HNU_STORAGE_KEYS.snapshot].newValue);
  }

  if (changes[HNU_STORAGE_KEYS.logs]) {
    refreshLogs(false);
  }

  if (changes[HNU_STORAGE_KEYS.selectionMode]) {
    renderSelectionMode(changes[HNU_STORAGE_KEYS.selectionMode].newValue || "safe");
  }
});

bind("#openOfficial", openOfficial);
bind("#autoNavigate", autoNavigate);
bind("#toggleSelectionMode", toggleSelectionMode);
bind("#saveSnapshot", saveSnapshot);
bind("#refreshSnapshot", refreshSnapshot);
bind("#runSelection", runSelection);
bind("#pauseSelection", pauseSelection);
bind("#refreshLogs", refreshLogs);
bind("#resetTask", resetTask);

loadState().then(renderSteps);
loadSelectionMode();
refreshSnapshot(false);
refreshLogs(false);
setStatus("侧边栏会保持打开。执行保存快照或开始选课前，请先切换到教务系统标签页。");
