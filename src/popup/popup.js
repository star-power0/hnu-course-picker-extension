function reportPopupBootError(error) {
  const status = document.querySelector("#status");
  if (status) status.textContent = `侧边栏脚本错误：${error?.message || error}`;
}

window.addEventListener("error", event => reportPopupBootError(event.error || event.message));
window.addEventListener("unhandledrejection", event => reportPopupBootError(event.reason));

document.querySelector("#status").textContent = "侧边栏脚本已加载，正在初始化...";

const HNU_OFFICIAL_PREFIX = "https://jxgl.hainanu.edu.cn/jsxsd/";

const STEPS = [
  "打开教务官网",
  "等待登录完成",
  "进入选课中心 / 临时入口",
  "进入选课轮次",
  "保存课表快照",
  "按快照正式选课"
];

const COURSE_TYPE_TEXT = {
  required: "必修",
  elective: "选修",
  public: "公选"
};

const FLOAT_VISIBLE_KEY = "hnuCoursePicker.floatVisible";
const LOG_PREVIEW_LIMIT = 10;

let dragCourseId = null;
let dragDropPosition = null;
let dragArmedCourseId = null;
let activeDrag = null;
let logsExpanded = false;
let floatPanelState = { connected: false, visible: false, isHnuTab: false };
let tabRefreshTimer = null;
let tabRefreshPromise = null;
let tabRefreshQueued = false;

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
  if (currentWindowTabs.length) return currentWindowTabs.find(tab => tab.active) || currentWindowTabs[0];

  const allHnuTabs = await chrome.tabs.query({ url: `${HNU_OFFICIAL_PREFIX}*` });
  return allHnuTabs.find(tab => tab.active) || allHnuTabs[0] || activeTab;
}

async function sendToActiveTab(message) {
  const tab = await getTargetTab();
  if (!tab?.id) throw new Error("没有可用标签页");
  if (!tab.url?.startsWith(HNU_OFFICIAL_PREFIX)) {
    throw new Error("请先切换到海南大学教务系统标签页，或点击“打开并进入选课”。");
  }

  try {
    return await chrome.tabs.sendMessage(tab.id, message, { frameId: 0 });
  } catch (error) {
    const messageText = error?.message || "";
    if (messageText.includes("Could not establish connection") || messageText.includes("Receiving end does not exist") || messageText.includes("No tab with id")) {
      throw new Error("当前教务页面尚未连接到插件。若刚刚重载过扩展，请刷新教务页面后再试。");
    }
    throw new Error(`插件连接页面失败：${messageText}`);
  }
}

function setStatus(text) {
  document.querySelector("#status").textContent = text;
}

function setSelectionFeedback(message, level = "warn") {
  const feedback = document.querySelector("#selectionFeedback");
  if (!feedback) return;
  feedback.hidden = !message;
  feedback.textContent = message || "";
  feedback.className = message ? `inline-feedback is-${level}` : "inline-feedback";
}

function clearSelectionFeedback() {
  setSelectionFeedback("");
}

async function reportSelectionIssue(message, level = "warn") {
  setSelectionFeedback(message, level);
  setStatus(message);
  await HnuStorage.appendLog({ level, message });
  await refreshLogs(false);
}

async function handleActionError(error, { selection = false } = {}) {
  const message = error?.message || String(error);
  if (selection) setSelectionFeedback(message, "error");
  setStatus(message);
  await HnuStorage.appendLog({ level: "error", message });
  await refreshLogs(false);
  try {
    await refreshTabEnvironment();
  } catch (_refreshError) {
    // Keep the original action error visible.
  }
  if (selection) await syncFinalStepStatus();
}

function createElement(tagName, options = {}, children = []) {
  const element = document.createElement(tagName);
  if (options.className) element.className = options.className;
  if (options.text !== undefined) element.textContent = options.text;
  Object.entries(options.attrs || {}).forEach(([name, value]) => {
    if (value === false || value === null || value === undefined) return;
    if (value === true) {
      element.setAttribute(name, "");
      return;
    }
    element.setAttribute(name, String(value));
  });
  children.forEach(child => element.appendChild(child));
  return element;
}

function replaceChildren(parent, children) {
  parent.replaceChildren(...children);
}

function isStepClickable(step) {
  return step === 1 || step === 3 || step === 4;
}

function renderSteps(state = {}) {
  const statuses = state.steps || {};
  document.querySelector("#steps").innerHTML = STEPS.map((text, index) => {
    const step = index + 1;
    const status = statuses[step] || "waiting";
    const icon = status === "success" ? "✓" : status === "error" ? "!" : step;
    const clickable = isStepClickable(step);
    const action = step === 1 ? "openOfficial" : step === 3 || step === 4 ? "autoNavigate" : "";
    return `<li class="step step-${status}${clickable ? " step-clickable" : ""}" data-step="${step}" data-action="${action}" role="${clickable ? "button" : "presentation"}" tabindex="${clickable ? 0 : -1}"><span class="step-index">${icon}</span><span class="step-text">${text}</span></li>`;
  }).join("");
}

async function loadState() {
  return HnuStorage.get(HNU_STORAGE_KEYS.state, { steps: {} });
}

async function loadRunState() {
  return HnuStorage.get(HNU_STORAGE_KEYS.runState, {
    running: false,
    paused: false,
    currentIndex: -1,
    nextIndex: 0,
    completedCount: 0,
    totalCount: 0,
    activeCourseType: "all",
    lastAction: "idle"
  });
}

async function patchStep(step, status) {
  const state = await loadState();
  const next = { ...state, steps: { ...(state.steps || {}), [step]: status } };
  await HnuStorage.set(HNU_STORAGE_KEYS.state, next);
  renderSteps(next);
}

function normalizeCourses(courses = []) {
  return courses
    .map((course, index) => ({
      ...course,
      enabled: course.enabled !== false,
      order: Number.isFinite(course.order) ? course.order : index,
      lastResult: course.lastResult || "waiting",
      lastMessage: course.lastMessage || "未开始"
    }))
    .sort((a, b) => a.order - b.order)
    .map((course, index) => ({ ...course, order: index }));
}

function getLogLabel(level) {
  return {
    info: "信息",
    success: "成功",
    warn: "警告",
    error: "失败"
  }[level] || "信息";
}

function renderDebugToggle(enabled) {
  const button = document.querySelector("#toggleDebug");
  if (!button) return;
  button.textContent = enabled ? "调试 开" : "调试 关";
  button.setAttribute("aria-pressed", String(enabled));
  button.classList.toggle("is-on", enabled);
}

async function loadDebugEnabled() {
  const enabled = await HnuStorage.get(HNU_STORAGE_KEYS.debug, false);
  renderDebugToggle(enabled);
  return enabled;
}

async function toggleDebug() {
  const enabled = !(await HnuStorage.get(HNU_STORAGE_KEYS.debug, false));
  await HnuStorage.set(HNU_STORAGE_KEYS.debug, enabled);
  renderDebugToggle(enabled);
  setStatus(enabled ? "调试日志已开启，下一次查询会记录详细诊断。" : "调试日志已关闭，日志恢复为正常摘要。");
}

function scrollToLogs() {
  document.querySelector("#logs")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function scrollToTopSummary() {
  document.querySelector("#status")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

const resultStateHelpers = window.HnuResultState || {
  summarizeCourseResults: () => ({ waiting: 0, success: 0, warn: 0, error: 0 }),
  formatResultSummary: summary => `结果：成功 ${summary.success || 0} / 警告 ${summary.warn || 0} / 失败 ${summary.error || 0}`,
  getRetryableCount: () => 0,
  getSnapshotCourseRole: course => course?.source === "course-list" || course?.source === "manual" ? "first-choice" : "schedule"
};

function getEnabledCoursesForType(snapshot, courseType = "all") {
  return normalizeCourses(snapshot?.courses || [])
    .filter(course => course.enabled !== false)
    .filter(course => courseType === "all" || (course.courseType || "required") === courseType);
}

function getSelectionPrecheckMessage(snapshot, courseType = "all", { retry = false } = {}) {
  if (!snapshot?.courses?.length) {
    return "还没有保存课表快照，请先保存课表快照后再试。";
  }
  const enabledCourses = getEnabledCoursesForType(snapshot, courseType);
  if (!enabledCourses.length) {
    const typeLabel = courseType === "all" ? "" : COURSE_TYPE_TEXT[courseType] || "对应课类";
    return typeLabel
      ? `当前快照中没有启用的${typeLabel}课程，请先启用或调整课类。`
      : "当前快照中没有启用的课程，请先启用至少一门课程。";
  }
  if (retry && resultStateHelpers.getRetryableCount(enabledCourses) === 0) {
    const typeLabel = courseType === "all" ? "" : COURSE_TYPE_TEXT[courseType] || "对应课类";
    return typeLabel ? `当前${typeLabel}没有可补跑的失败项。` : "当前没有可补跑的失败项。";
  }
  return "";
}

function renderRetryAction(snapshot = null) {
  const button = document.querySelector("#retryFailedSelection");
  if (!button) return;
  const count = resultStateHelpers.getRetryableCount(normalizeCourses(snapshot?.courses || []));
  button.hidden = count === 0;
  button.textContent = `补跑失败项（${count}）`;
}

function renderRunState(runState = {}, snapshot = null) {
  const enabledCount = snapshot?.courses?.filter(course => course.enabled !== false).length || 0;
  const total = runState.totalCount || enabledCount;
  const stateText = runState.running ? "运行中" : runState.paused ? "已暂停" : "待命";
  const resumeText = runState.paused && total ? `，继续时从第 ${Math.min((runState.nextIndex || 0) + 1, total)} 门开始` : "";
  const summary = resultStateHelpers.summarizeCourseResults(snapshot?.courses || []);
  document.querySelector("#runStateInfo").textContent = `状态：${stateText} / 进度：${Math.min(runState.completedCount || 0, total)} / ${total}${resumeText} / ${resultStateHelpers.formatResultSummary(summary)}`;
}

function createCourseCard(course, index, courses) {
  const checkbox = createElement("input", {
    attrs: {
      type: "checkbox",
      "data-action": "toggle-course",
      "data-course-id": course.id,
      checked: course.enabled !== false
    }
  });
  const metaText = `${course.teacher || "未识别教师"} / ${course.timeText || "未识别时间"}${course.group ? ` / ${course.group}` : ""}${course.timeSlots?.length > 1 ? ` / 已合并 ${course.timeSlots.length} 个时间片` : ""}`;
  const currentType = course.courseType || "required";
  const snapshotRole = resultStateHelpers.getSnapshotCourseRole(course, courses);
  const sourceChip = snapshotRole === "first-choice"
    ? createElement("span", { className: "course-source-chip", text: course.source === "manual" ? "手动" : "第一志愿 · 列表" })
    : snapshotRole === "backup"
      ? createElement("span", { className: "course-source-chip course-source-chip-backup", text: "保底占位" })
      : createElement("span", { className: "course-source-chip course-source-chip-schedule", text: "课表" });

  return createElement("article", {
    className: `course-card course-card-${course.lastResult || "waiting"}`,
    attrs: { "data-course-id": course.id }
  }, [
    createElement("div", { className: "course-card-top" }, [
      createElement("label", { className: "course-toggle" }, [
        checkbox,
        createElement("span", { className: "course-order", text: String(index + 1) })
      ]),
      sourceChip,
      createElement("div", { className: "course-actions" }, [
        createElement("button", { className: "order-button", text: "↑", attrs: { "data-action": "move-up", "data-course-id": course.id, disabled: index === 0, title: "上移" } }),
        createElement("button", { className: "order-button", text: "↓", attrs: { "data-action": "move-down", "data-course-id": course.id, disabled: index === courses.length - 1, title: "下移" } }),
        createElement("button", { className: "drag-handle", text: "⋮⋮", attrs: { draggable: "true", "data-action": "drag-handle", "data-course-id": course.id, title: "拖动排序" } }),
        createElement("button", { className: "order-button order-remove", text: "×", attrs: { "data-action": "remove-course", "data-course-id": course.id, title: "移除课程" } })
      ])
    ]),
    createElement("div", { className: "course-title", text: course.courseName }),
    createElement("div", { className: "course-meta", text: metaText }),
    createElement("div", { className: "course-type-row" }, [
      createElement("div", {
        className: "course-type-segmented",
        attrs: { role: "group", "aria-label": "课程类型" }
      }, ["required", "elective", "public"].map(type => createElement("button", {
        className: `segment-button${type === currentType ? " is-active" : ""}`,
        text: COURSE_TYPE_TEXT[type],
        attrs: {
          type: "button",
          "data-action": "change-course-type",
          "data-course-id": course.id,
          "data-course-type": type,
          "aria-pressed": type === currentType ? "true" : "false"
        }
      }))),
      createElement("span", { className: `course-status course-status-${course.lastResult || "waiting"}`, text: course.enabled === false ? "已跳过" : (course.lastResult === "waiting" ? "等待" : course.lastResult === "success" ? "成功" : course.lastResult === "warn" ? "跳过" : "失败") })
    ]),
    createElement("div", { className: "course-message", text: course.lastMessage || "未开始" })
  ]);
}

function renderSnapshot(snapshot) {
  const list = document.querySelector("#snapshotInfo");
  if (!snapshot?.courses?.length) {
    replaceChildren(list, [createElement("div", { className: "snapshot-empty", text: "暂无快照，保存课表快照后将在此展示课程卡片。" })]);
    renderRetryAction(null);
    return;
  }

  const courses = normalizeCourses(snapshot.courses);
  renderRetryAction({ ...snapshot, courses });
  replaceChildren(list, courses.map((course, index) => createCourseCard(course, index, courses)));
}

function renderLogs(logs = []) {
  const container = document.querySelector("#logs");
  const visibleLogs = logsExpanded ? logs : logs.slice(0, LOG_PREVIEW_LIMIT);
  const toggle = document.querySelector("#toggleAllLogs");
  if (toggle) {
    toggle.hidden = logs.length <= LOG_PREVIEW_LIMIT;
    toggle.textContent = logsExpanded
      ? `收起日志（默认显示 ${LOG_PREVIEW_LIMIT} 条）`
      : `展开全部日志（共 ${logs.length} 条）`;
  }
  replaceChildren(container, visibleLogs.length
    ? visibleLogs.map(log => createElement("article", { className: `log-item log-item-${log.level || "info"}` }, [
      createElement("div", { className: "log-head" }, [
        createElement("span", { className: "log-badge", text: getLogLabel(log.level || "info") }),
        createElement("span", { className: "log-time", text: log.time || "" })
      ]),
      createElement("div", { className: "log-course", text: log.courseName || "系统" }),
      createElement("div", { className: "log-message", text: log.message || "" })
    ]))
    : [createElement("div", { className: "log-empty", text: "暂无日志" })]);
}

function formatDiagnosticValue(value) {
  if (typeof value === "boolean") return value ? "已识别" : "未识别";
  return value || "未知";
}
function renderDiagnostics(diagnostics = {}) {
  const container = document.querySelector("#diagnosticsInfo");
  const items = [
    ["当前 frame", diagnostics.frameKind],
    ["选课轮次区域", diagnostics.hasSelectionRound],
    ["进入选课按钮", diagnostics.hasRoundEnterButton],
    ["课表文档", diagnostics.hasScheduleDocument],
    ["课表表格", diagnostics.hasScheduleTable],
    ["底部选课 frame", diagnostics.hasSelectBottomFrame],
    ["课程列表文档", diagnostics.hasBottomCourseListDocument],
    ["课程搜索框", diagnostics.hasCourseSearch],
    ["教师搜索框", diagnostics.hasTeacherSearch],
    ["结果表格", diagnostics.hasResultTable],
    ["必修列表", diagnostics.hasRequiredList],
    ["选修列表", diagnostics.hasElectiveList],
    ["公选列表", diagnostics.hasPublicList]
  ];

  container.hidden = false;
  replaceChildren(container, items.map(([label, value]) => createElement("div", { className: "diagnostic-row" }, [
    createElement("span", { className: "diagnostic-label", text: label }),
    createElement("span", { className: value === false ? "diagnostic-value diagnostic-missing" : "diagnostic-value", text: formatDiagnosticValue(value) })
  ])));
}

async function saveSnapshotCourses(courses) {
  const snapshot = await HnuStorage.get(HNU_STORAGE_KEYS.snapshot);
  if (!snapshot) throw new Error("还没有保存课表快照");
  const nextCourses = courses.map((course, index) => ({
    ...course,
    enabled: course.enabled !== false,
    courseType: course.courseType || "required",
    order: index,
    lastResult: course.lastResult || "waiting",
    lastMessage: course.lastMessage || "未开始"
  }));
  const nextSnapshot = { ...snapshot, courses: nextCourses };
  await HnuStorage.set(HNU_STORAGE_KEYS.snapshot, nextSnapshot);
  renderSnapshot(nextSnapshot);
  return nextSnapshot;
}

async function refreshSnapshot(showStatus = true) {
  const snapshot = await HnuStorage.get(HNU_STORAGE_KEYS.snapshot);
  const runState = await loadRunState();
  renderSnapshot(snapshot);
  renderRunState(runState, snapshot);
  await syncSnapshotStep(snapshot);
  if (showStatus) {
    setStatus(snapshot?.courses?.length ? `已读取本地快照：${snapshot.courses.length} 门` : "暂无已保存快照");
  }
}

async function syncSnapshotStep(snapshot = null) {
  const currentSnapshot = snapshot || await HnuStorage.get(HNU_STORAGE_KEYS.snapshot);
  await patchStep(5, currentSnapshot?.courses?.length ? "success" : "waiting");
}

async function refreshLogs(showStatus = true) {
  const logs = await HnuStorage.get(HNU_STORAGE_KEYS.logs, []);
  renderLogs(logs);
  if (showStatus) {
    setStatus(logs.length ? `日志刷新成功：${logs.length} 条` : "暂无日志");
  }
}

async function reconcileEnvironmentSteps() {
  const targetTab = await getTargetTab();
  const snapshot = await HnuStorage.get(HNU_STORAGE_KEYS.snapshot);

  await patchStep(1, isHnuTab(targetTab) ? "success" : "waiting");

  if (!isHnuTab(targetTab)) {
    await patchStep(2, "waiting");
    await patchStep(3, "waiting");
    await patchStep(4, "waiting");
    await syncSnapshotStep(snapshot);
    return;
  }

  try {
    const frameInfo = await sendToActiveTab({ type: "HNU_GET_FRAME_KIND" });
    const frameKind = frameInfo?.frameKind || "unknown";
    const inSelectionArea = ["selectMain", "schedule", "requiredCourses", "electiveCourses", "publicCourses", "selectBottom"].includes(frameKind);
    const inRoundArea = inSelectionArea || frameKind === "roundList";

    await patchStep(2, "success");
    await patchStep(3, inSelectionArea ? "success" : "waiting");
    await patchStep(4, inRoundArea ? "success" : "waiting");
  } catch (_error) {
    await patchStep(2, "waiting");
    await patchStep(3, "waiting");
    await patchStep(4, "waiting");
  }

  await syncSnapshotStep(snapshot);
}

async function refreshTabEnvironment() {
  if (tabRefreshPromise) {
    tabRefreshQueued = true;
    return tabRefreshPromise;
  }
  tabRefreshPromise = (async () => {
    do {
      tabRefreshQueued = false;
      await reconcileEnvironmentSteps();
      await probeFloatPanelState();
      renderFloatPanelButton();
    } while (tabRefreshQueued);
  })();
  try {
    await tabRefreshPromise;
  } finally {
    tabRefreshPromise = null;
  }
}

function scheduleTabEnvironmentRefresh() {
  clearTimeout(tabRefreshTimer);
  tabRefreshTimer = setTimeout(() => {
    tabRefreshTimer = null;
    refreshTabEnvironment().catch(error => {
      setStatus(`页面状态刷新失败：${error?.message || error}`);
    });
  }, 150);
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
  let response;
  try {
    response = await sendToActiveTab({ type: "HNU_AUTO_NAVIGATE" });
  } catch (error) {
    await handleActionError(error);
    return;
  }
  if (!response?.ok) {
    await patchStep(3, "error");
    throw new Error(response?.error || "自动进入选课中心失败");
  }
  await patchStep(2, "success");
  await patchStep(3, response.result.centerOpened ? "success" : "error");
  await patchStep(4, response.result.roundOpened ? "success" : "error");
  await refreshLogs(false);
  setStatus(response.result.message);
}

async function saveSnapshot() {
  await patchStep(5, "running");
  let response;
  try {
    response = await sendToActiveTab({ type: "HNU_SAVE_SNAPSHOT" });
  } catch (error) {
    await handleActionError(error);
    return;
  }
  if (!response?.ok) {
    await patchStep(5, "error");
    throw new Error(response?.error || "保存课表快照失败");
  }
  renderSnapshot(response.snapshot);
  renderRunState(await loadRunState(), response.snapshot);
  await refreshLogs(false);
  await syncSnapshotStep(response.snapshot);
  await patchStep(6, "waiting");
  clearSelectionFeedback();
  setStatus(`已保存 ${response.snapshot.courses.length} 门课程`);
}

async function runSelection(courseType = "all") {
  const snapshot = await HnuStorage.get(HNU_STORAGE_KEYS.snapshot);
  const blockMessage = getSelectionPrecheckMessage(snapshot, courseType);
  if (blockMessage) {
    await patchStep(6, "waiting");
    await reportSelectionIssue(blockMessage, "warn");
    return;
  }

  clearSelectionFeedback();
  scrollToLogs();
  await patchStep(6, "running");
  let response;
  try {
    response = await sendToActiveTab({ type: "HNU_RUN_SELECTION", courseType });
  } catch (error) {
    await handleActionError(error, { selection: true });
    return;
  }
  if (!response?.ok) {
    await patchStep(6, "error");
    throw new Error(response?.error || "正式选课启动失败");
  }
  const runState = await loadRunState();
  await syncFinalStepStatus();
  const latestSnapshot = await HnuStorage.get(HNU_STORAGE_KEYS.snapshot);
  const summary = resultStateHelpers.summarizeCourseResults(latestSnapshot?.courses || []);
  const label = courseType === "all" ? "全部" : COURSE_TYPE_TEXT[courseType];
  await HnuStorage.appendLog({
    level: "info",
    message: `${label}任务完成：${response.results.length} 个 / ${resultStateHelpers.formatResultSummary(summary)}`
  });
  await refreshSnapshot(false);
  await refreshLogs(false);
  setStatus(runState.paused
    ? `已暂停，本轮先处理了 ${response.results.length} 个${label}任务`
    : `${label}任务完成：${response.results.length} 个 / ${resultStateHelpers.formatResultSummary(summary)}`);
  scrollToTopSummary();
}

async function resumeSelection() {
  const snapshot = await HnuStorage.get(HNU_STORAGE_KEYS.snapshot);
  const currentRunState = await loadRunState();
  const blockMessage = getSelectionPrecheckMessage(snapshot, currentRunState.activeCourseType || "all");
  if (blockMessage) {
    await patchStep(6, "waiting");
    await reportSelectionIssue(blockMessage, "warn");
    return;
  }

  clearSelectionFeedback();
  scrollToLogs();
  await patchStep(6, "running");
  let response;
  try {
    response = await sendToActiveTab({ type: "HNU_RESUME_SELECTION" });
  } catch (error) {
    await handleActionError(error, { selection: true });
    return;
  }
  if (!response?.ok) {
    await patchStep(6, "error");
    throw new Error(response?.error || "继续选课失败");
  }
  const runState = await loadRunState();
  await syncFinalStepStatus();
  const latestSnapshot = await HnuStorage.get(HNU_STORAGE_KEYS.snapshot);
  const summary = resultStateHelpers.summarizeCourseResults(latestSnapshot?.courses || []);
  await HnuStorage.appendLog({
    level: "info",
    message: `继续任务结束：${response.results.length} 个 / ${resultStateHelpers.formatResultSummary(summary)}`
  });
  await refreshSnapshot(false);
  await refreshLogs(false);
  setStatus(runState.paused ? `已再次暂停，本轮先处理了 ${response.results.length} 个` : `继续完成：${response.results.length} 个 / ${resultStateHelpers.formatResultSummary(summary)}`);
  scrollToTopSummary();
}

async function retryFailedSelection(courseType = "all") {
  const snapshot = await HnuStorage.get(HNU_STORAGE_KEYS.snapshot);
  const blockMessage = getSelectionPrecheckMessage(snapshot, courseType, { retry: true });
  if (blockMessage) {
    await patchStep(6, "waiting");
    await reportSelectionIssue(blockMessage, "warn");
    return;
  }

  clearSelectionFeedback();
  scrollToLogs();
  await patchStep(6, "running");
  let response;
  try {
    response = await sendToActiveTab({ type: "HNU_RETRY_FAILED_SELECTION", courseType });
  } catch (error) {
    await handleActionError(error, { selection: true });
    return;
  }
  if (!response?.ok) {
    await patchStep(6, "error");
    throw new Error(response?.error || "补跑失败项失败");
  }
  const latestSnapshot = await HnuStorage.get(HNU_STORAGE_KEYS.snapshot);
  const summary = resultStateHelpers.summarizeCourseResults(latestSnapshot?.courses || []);
  await HnuStorage.appendLog({
    level: "info",
    message: response.retried
      ? `补跑失败项完成：${response.retried} 个 / ${resultStateHelpers.formatResultSummary(summary)}`
      : "当前没有可补跑的失败项"
  });
  await refreshSnapshot(false);
  await refreshLogs(false);
  await patchStep(6, "success");
  setStatus(response.retried
    ? `补跑失败项完成：${response.retried} 个 / ${resultStateHelpers.formatResultSummary(summary)}`
    : "当前没有可补跑的失败项");
  scrollToTopSummary();
}

function deriveFinalStepStatus(runState = {}) {
  if (runState.running || runState.paused) return "running";
  if (["run", "resume", "processing", "completed"].includes(runState.lastAction)) return "success";
  return "waiting";
}

async function syncFinalStepStatus() {
  const runState = await loadRunState();
  await patchStep(6, deriveFinalStepStatus(runState));
}

async function pauseSelection() {
  const response = await sendToActiveTab({ type: "HNU_PAUSE" });
  if (!response.ok) throw new Error(response.error);
  renderRunState(await loadRunState(), await HnuStorage.get(HNU_STORAGE_KEYS.snapshot));
  setStatus("已暂停，继续时将从下一门开始");
}

async function startStepAction(stepItem) {
  const action = stepItem?.dataset?.action;
  if (action === "openOfficial") {
    await openOfficial();
    return;
  }

  if (action === "autoNavigate") {
    await autoNavigate();
  }
}

async function handleStepInteraction(event) {
  const stepItem = event.target.closest(".step.step-clickable");
  if (!stepItem) return;

  try {
    setStatus("处理中...");
    await startStepAction(stepItem);
  } catch (error) {
    setStatus(error.message);
  }
}

async function stopSelection() {
  await sendToActiveTab({ type: "HNU_PAUSE" });
  await sendToActiveTab({ type: "HNU_RESET_RUN_STATE" });
  await patchStep(6, "waiting");
  const snapshot = await HnuStorage.get(HNU_STORAGE_KEYS.snapshot);
  renderRunState(await loadRunState(), snapshot);
  await refreshSnapshot(false);
  await refreshLogs(false);
  setStatus("已停止并重置运行进度，可重新开始正式选课。快照和日志已保留。");
}

async function probeFloatPanelState() {
  const tab = await getTargetTab();
  if (!tab?.id || !isHnuTab(tab)) {
    floatPanelState = { connected: false, visible: false, isHnuTab: false };
    return floatPanelState;
  }
  try {
    const response = await chrome.tabs.sendMessage(tab.id, { type: "HNU_GET_FLOAT_PANEL_STATE" }, { frameId: 0 });
    if (response?.ok) {
      floatPanelState = { connected: true, visible: Boolean(response.visible), isHnuTab: true };
      return floatPanelState;
    }
  } catch (_error) {
    // Content script not injected on this tab yet.
  }
  floatPanelState = { connected: false, visible: false, isHnuTab: true };
  return floatPanelState;
}

function renderFloatPanelButton() {
  const button = document.querySelector("#showFloatPanel");
  if (!button) return;
  if (!floatPanelState.connected) {
    button.textContent = floatPanelState.isHnuTab ? "悬浮窗（请刷新教务页）" : "悬浮窗（请先打开教务页）";
    button.disabled = true;
    button.classList.remove("is-visible");
    return;
  }
  button.disabled = false;
  button.classList.toggle("is-visible", floatPanelState.visible);
  button.textContent = floatPanelState.visible ? "隐藏悬浮窗" : "重新显示悬浮窗";
}

async function showFloatPanel() {
  const nextVisible = !floatPanelState.visible;
  const tab = await getTargetTab();
  if (!tab?.id || !isHnuTab(tab)) throw new Error("请先切换到海南大学教务系统标签页。");
  let response;
  try {
    response = await chrome.tabs.sendMessage(tab.id, { type: "HNU_SET_FLOAT_PANEL_VISIBLE", visible: nextVisible }, { frameId: 0 });
    if (!response?.ok) {
      response = await chrome.tabs.sendMessage(tab.id, { type: "HNU_SHOW_FLOAT_PANEL" }, { frameId: 0 });
    }
  } catch (error) {
    throw new Error(`插件连接页面失败：${error?.message || error}`);
  }
  if (!response?.ok) throw new Error(response?.error || "悬浮窗操作失败");
  floatPanelState = { connected: true, visible: nextVisible, isHnuTab: true };
  await chrome.storage.local.set({ [FLOAT_VISIBLE_KEY]: nextVisible });
  renderFloatPanelButton();
  setStatus(nextVisible ? "已显示页面悬浮窗，快照、日志和进度未清空。" : "已隐藏页面悬浮窗，快照、日志和进度未清空。");
}

async function diagnosePage() {
  const response = await sendToActiveTab({ type: "HNU_GET_ENVIRONMENT_DIAGNOSTICS" });
  if (!response.ok) throw new Error(response.error);
  renderDiagnostics(response.diagnostics || {});
  setStatus("页面检测完成，仅检查当前页面结构，不会执行点击或查询。");
}

async function resetTask() {
  await Promise.all([
    HnuStorage.remove(HNU_STORAGE_KEYS.state),
    HnuStorage.remove(HNU_STORAGE_KEYS.snapshot),
    HnuStorage.remove(HNU_STORAGE_KEYS.logs),
    HnuStorage.remove(HNU_STORAGE_KEYS.runState),
    chrome.storage.local.remove("hnuCoursePicker.autoNavigate")
  ]);
  renderSteps({ steps: {} });
  renderSnapshot(null);
  renderLogs([]);
  renderRunState({}, null);
  clearSelectionFeedback();
  setStatus("已重置本次任务");
}

async function updateCourseType(courseId, courseType) {
  const snapshot = await HnuStorage.get(HNU_STORAGE_KEYS.snapshot);
  if (!snapshot?.courses?.length) return;
  const courses = normalizeCourses(snapshot.courses).map(course =>
    course.id === courseId ? { ...course, courseType, courseTypeManual: true } : course
  );
  await saveSnapshotCourses(courses);
}

async function updateCourseEnabled(courseId, enabled) {
  const snapshot = await HnuStorage.get(HNU_STORAGE_KEYS.snapshot);
  if (!snapshot?.courses?.length) return;
  const courses = normalizeCourses(snapshot.courses).map(course => course.id === courseId ? { ...course, enabled } : course);
  await saveSnapshotCourses(courses);
  renderRunState(await loadRunState(), { ...snapshot, courses });
}

async function reorderCourses(targetCourseId, position = "before", sourceCourseId = dragCourseId) {
  if (!sourceCourseId || sourceCourseId === targetCourseId) return;
  const snapshot = await HnuStorage.get(HNU_STORAGE_KEYS.snapshot);
  if (!snapshot?.courses?.length) return;
  const courses = normalizeCourses(snapshot.courses);
  const fromIndex = courses.findIndex(course => course.id === sourceCourseId);
  const targetIndex = courses.findIndex(course => course.id === targetCourseId);
  if (fromIndex < 0 || targetIndex < 0) return;

  const [moved] = courses.splice(fromIndex, 1);
  const baseIndex = courses.findIndex(course => course.id === targetCourseId);
  const insertIndex = position === "after" ? baseIndex + 1 : baseIndex;
  courses.splice(insertIndex, 0, moved);
  await saveSnapshotCourses(courses);
}

async function moveCourse(courseId, offset) {
  const snapshot = await HnuStorage.get(HNU_STORAGE_KEYS.snapshot);
  if (!snapshot?.courses?.length) return;
  const courses = normalizeCourses(snapshot.courses);
  const index = courses.findIndex(course => course.id === courseId);
  const nextIndex = index + offset;
  if (index < 0 || nextIndex < 0 || nextIndex >= courses.length) return;
  const [moved] = courses.splice(index, 1);
  courses.splice(nextIndex, 0, moved);
  await saveSnapshotCourses(courses);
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

function bindStepInteractions() {
  const steps = document.querySelector("#steps");
  steps.addEventListener("click", handleStepInteraction);
  steps.addEventListener("keydown", async event => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    await handleStepInteraction(event);
  });
}

function clearDropIndicators(container) {
  container.querySelectorAll(".course-card").forEach(item => {
    item.classList.remove("drop-target", "drop-before", "drop-after", "dragging", "ghost-target");
    item.style.transform = "";
  });
}

function findHoveredCourse(container, clientY) {
  return Array.from(container.querySelectorAll(".course-card")).find(card => {
    const rect = card.getBoundingClientRect();
    return clientY >= rect.top && clientY <= rect.bottom;
  }) || null;
}

async function finishPointerDrag(container, clientY) {
  if (!activeDrag) return;
  const hoveredCard = findHoveredCourse(container, clientY);
  const targetCourseId = hoveredCard?.dataset.courseId;
  const position = dragDropPosition || "before";
  const sourceCourseId = dragCourseId;
  clearDropIndicators(container);
  activeDrag = null;
  dragArmedCourseId = null;
  dragCourseId = null;
  dragDropPosition = null;
  if (!hoveredCard || !targetCourseId || targetCourseId === sourceCourseId) return;
  await reorderCourses(targetCourseId, position, sourceCourseId);
  setStatus(position === "after" ? "已移动到目标课程下方" : "已移动到目标课程上方");
}

function bindSnapshotInteractions() {
  const container = document.querySelector("#snapshotInfo");
  container.addEventListener("pointerdown", event => {
    const blockedTarget = event.target.closest("input, button, select, option, label.course-toggle, .course-actions, .course-type-row, .course-type-segmented");
    const card = event.target.closest(".course-card");
    if (!card || blockedTarget) {
      dragArmedCourseId = null;
      return;
    }
    dragArmedCourseId = card.dataset.courseId;
    activeDrag = {
      pointerId: event.pointerId,
      startY: event.clientY
    };
    dragCourseId = card.dataset.courseId;
    dragDropPosition = null;
    card.classList.add("dragging");
    card.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  });

  container.addEventListener("pointermove", event => {
    if (!activeDrag || !dragCourseId) return;
    const sourceCard = container.querySelector(`.course-card[data-course-id="${dragCourseId}"]`);
    if (sourceCard) {
      const offset = Math.max(-8, Math.min(8, event.clientY - activeDrag.startY));
      sourceCard.style.transform = `translateY(${offset}px) scale(1.02)`;
    }
    const card = findHoveredCourse(container, event.clientY);
    clearDropIndicators(container);
    if (sourceCard) sourceCard.classList.add("dragging");
    if (!card || card.dataset.courseId === dragCourseId) return;
    const rect = card.getBoundingClientRect();
    const offsetY = event.clientY - rect.top;
    dragDropPosition = offsetY > rect.height / 2 ? "after" : "before";
    card.classList.add("drop-target", dragDropPosition === "after" ? "drop-after" : "drop-before");
  });

  container.addEventListener("pointerup", async event => {
    if (!activeDrag) {
      dragArmedCourseId = null;
      return;
    }
    try {
      await finishPointerDrag(container, event.clientY);
    } catch (error) {
      clearDropIndicators(container);
      activeDrag = null;
      dragArmedCourseId = null;
      dragCourseId = null;
      dragDropPosition = null;
      setStatus(error.message);
    }
  });

  container.addEventListener("pointercancel", () => {
    clearDropIndicators(container);
    activeDrag = null;
    dragArmedCourseId = null;
    dragCourseId = null;
    dragDropPosition = null;
  });

  container.addEventListener("change", async event => {
    const target = event.target;
    if (target.matches("[data-action='toggle-course']")) {
      try {
        await updateCourseEnabled(target.dataset.courseId, target.checked);
        setStatus(target.checked ? "已加入正式选课队列" : "已从正式选课队列移除");
      } catch (error) {
        setStatus(error.message);
      }
    }
  });

  container.addEventListener("click", async event => {
    const segmentButton = event.target.closest("[data-action='change-course-type']");
    if (segmentButton) {
      const type = segmentButton.dataset.courseType;
      try {
        await updateCourseType(segmentButton.dataset.courseId, type);
        setStatus(`已改为${COURSE_TYPE_TEXT[type] || "必修"}`);
      } catch (error) {
        setStatus(error.message);
      }
      return;
    }
    const removeButton = event.target.closest("[data-action='remove-course']");
    if (removeButton) {
      const snapshot = await HnuStorage.get(HNU_STORAGE_KEYS.snapshot);
      const courses = normalizeCourses(snapshot?.courses || []).filter(course => course.id !== removeButton.dataset.courseId);
      await HnuStorage.set(HNU_STORAGE_KEYS.snapshot, { ...snapshot, courses });
      setStatus("已移除快照课程");
      return;
    }
    const button = event.target.closest("[data-action='move-up'], [data-action='move-down']");
    if (!button) return;
    try {
      await moveCourse(button.dataset.courseId, button.dataset.action === "move-up" ? -1 : 1);
      setStatus(button.dataset.action === "move-up" ? "已上移课程" : "已下移课程");
    } catch (error) {
      setStatus(error.message);
    }
  });
}

chrome.storage.onChanged.addListener(async (changes, areaName) => {
  if (areaName !== "local") return;

  if (changes[FLOAT_VISIBLE_KEY]) {
    if (floatPanelState.connected) {
      floatPanelState = { ...floatPanelState, visible: Boolean(changes[FLOAT_VISIBLE_KEY].newValue) };
    }
    renderFloatPanelButton();
  }

  if (changes[HNU_STORAGE_KEYS.state]) {
    renderSteps(changes[HNU_STORAGE_KEYS.state].newValue || { steps: {} });
  }

  if (changes[HNU_STORAGE_KEYS.snapshot]) {
    const snapshot = changes[HNU_STORAGE_KEYS.snapshot].newValue || null;
    renderSnapshot(snapshot);
    renderRunState(await loadRunState(), snapshot);
    await syncSnapshotStep(snapshot);
  }

  if (changes[HNU_STORAGE_KEYS.logs]) {
    renderLogs(changes[HNU_STORAGE_KEYS.logs].newValue || []);
  }

  if (changes[HNU_STORAGE_KEYS.debug]) {
    renderDebugToggle(Boolean(changes[HNU_STORAGE_KEYS.debug].newValue));
  }

  if (changes[HNU_STORAGE_KEYS.runState]) {
    const nextRunState = changes[HNU_STORAGE_KEYS.runState].newValue || {};
    renderRunState(nextRunState, await HnuStorage.get(HNU_STORAGE_KEYS.snapshot));
    await patchStep(6, deriveFinalStepStatus(nextRunState));
  }
});

bind("#openOfficial", openOfficial);
bind("#diagnosePage", diagnosePage);
bind("#saveSnapshot", saveSnapshot);
bind("#runRequiredSelection", () => runSelection("required"));
bind("#runElectiveSelection", () => runSelection("elective"));
bind("#runPublicSelection", () => runSelection("public"));
bind("#runAllSelection", () => runSelection("all"));
bind("#retryFailedSelection", () => retryFailedSelection("all"));
bind("#pauseSelection", pauseSelection);
bind("#resumeSelection", resumeSelection);
bind("#stopSelection", stopSelection);
bind("#showFloatPanel", showFloatPanel);
bind("#refreshLogs", () => refreshLogs());
bind("#toggleAllLogs", () => {
  logsExpanded = !logsExpanded;
  refreshLogs(false);
});
bind("#toggleDebug", toggleDebug);
bind("#resetTask", resetTask);
bindSnapshotInteractions();
bindStepInteractions();

chrome.tabs.onActivated.addListener(scheduleTabEnvironmentRefresh);
chrome.tabs.onUpdated.addListener((_tabId, changeInfo) => {
  if (changeInfo.status !== "complete" && !changeInfo.url) return;
  scheduleTabEnvironmentRefresh();
});

async function initializePopup() {
  renderSteps({ steps: {} });
  renderSnapshot(null);
  renderLogs([]);
  renderRunState({}, null);
  renderFloatPanelButton();
  setStatus("正在读取本地状态...");

  try {
    renderSteps(await loadState());
    await refreshSnapshot(false);
    await refreshLogs(false);
    await loadDebugEnabled();
    renderRunState(await loadRunState(), await HnuStorage.get(HNU_STORAGE_KEYS.snapshot));
    await refreshTabEnvironment();
    setStatus("快照、日志和运行进度会保留在浏览器本地。若已保存快照，进入选课页面后可直接开始正式选课；关闭侧边栏或悬浮窗不会清空，只有手动“重置本次任务”才会清除。");
  } catch (error) {
    floatPanelState = { connected: false, visible: false, isHnuTab: false };
    renderFloatPanelButton();
    setStatus(`侧边栏初始化失败：${error.message}`);
  }
}

initializePopup();
