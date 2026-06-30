const HNU_OFFICIAL_PREFIX = "https://jxgl.hainanu.edu.cn/jsxsd/";

const STEPS = [
  "打开教务官网",
  "等待登录完成",
  "进入正修选课中心",
  "进入选课轮次",
  "保存课表快照",
  "按快照正式选课"
];

const COURSE_TYPE_TEXT = {
  required: "必修",
  elective: "选修",
  public: "公选"
};

let dragCourseId = null;
let dragDropPosition = null;
let dragArmedCourseId = null;
let activeDrag = null;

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
    throw new Error("请先切换到海南大学教务系统标签页，或点击“打开并进入选课中心”。");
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

const { summarizeCourseResults, formatResultSummary, getRetryableCount } = window.HnuResultState;

function renderRetryAction(snapshot = null) {
  const button = document.querySelector("#retryFailedSelection");
  if (!button) return;
  const count = getRetryableCount(normalizeCourses(snapshot?.courses || []));
  button.hidden = count === 0;
  button.textContent = `补跑失败项（${count}）`;
}

function renderRunState(runState = {}, snapshot = null) {
  const enabledCount = snapshot?.courses?.filter(course => course.enabled !== false).length || 0;
  const total = runState.totalCount || enabledCount;
  const stateText = runState.running ? "运行中" : runState.paused ? "已暂停" : "待命";
  const resumeText = runState.paused && total ? `，继续时从第 ${Math.min((runState.nextIndex || 0) + 1, total)} 门开始` : "";
  const summary = summarizeCourseResults(snapshot?.courses || []);
  document.querySelector("#runStateInfo").textContent = `状态：${stateText} / 进度：${Math.min(runState.completedCount || 0, total)} / ${total}${resumeText} / ${formatResultSummary(summary)}`;
}

function renderSnapshot(snapshot) {
  const list = document.querySelector("#snapshotInfo");
  if (!snapshot?.courses?.length) {
    list.innerHTML = '<div class="snapshot-empty">暂无快照</div>';
    renderRetryAction(null);
    return;
  }

  const courses = normalizeCourses(snapshot.courses);
  renderRetryAction({ ...snapshot, courses });
  list.innerHTML = courses.map((course, index) => `
    <article class="course-card course-card-${course.lastResult || "waiting"}" data-course-id="${course.id}">
      <div class="course-card-top">
        <label class="course-toggle">
          <input type="checkbox" data-action="toggle-course" data-course-id="${course.id}" ${course.enabled !== false ? "checked" : ""}>
          <span>${index + 1}</span>
        </label>
        <div class="course-actions">
          <button class="order-button" data-action="move-up" data-course-id="${course.id}" ${index === 0 ? "disabled" : ""} title="上移">↑</button>
          <button class="order-button" data-action="move-down" data-course-id="${course.id}" ${index === courses.length - 1 ? "disabled" : ""} title="下移">↓</button>
          <button class="drag-handle" draggable="true" data-action="drag-handle" data-course-id="${course.id}" title="拖动排序">⋮⋮</button>
        </div>
      </div>
      <div class="course-title">${course.courseName}</div>
      <div class="course-meta">${course.teacher || "未识别教师"} / ${course.timeText || "未识别时间"}${course.group ? ` / ${course.group}` : ""}${course.timeSlots?.length > 1 ? ` / 已合并 ${course.timeSlots.length} 个时间片` : ""}</div>
      <div class="course-type-row">
        <span class="course-type-label">课类</span>
        <select class="course-type-select" data-action="change-course-type" data-course-id="${course.id}">
          <option value="required" ${course.courseType === "required" ? "selected" : ""}>必修</option>
          <option value="elective" ${course.courseType === "elective" ? "selected" : ""}>选修</option>
          <option value="public" ${course.courseType === "public" ? "selected" : ""}>公选</option>
        </select>
      </div>
      <div class="course-footer">
        <span class="course-status course-status-${course.lastResult || "waiting"}">${course.enabled !== false ? "参与选课" : "已跳过"}</span>
        <span class="course-type-chip">${COURSE_TYPE_TEXT[course.courseType || "required"] || "必修"}</span>
        <span class="course-message">${course.lastMessage || "未开始"}</span>
      </div>
    </article>`).join("");
}

function renderLogs(logs = []) {
  const container = document.querySelector("#logs");
  container.innerHTML = logs.length
    ? logs.map(log => `
      <article class="log-item log-item-${log.level || "info"}">
        <div class="log-head">
          <span class="log-badge">${getLogLabel(log.level || "info")}</span>
          <span class="log-time">${log.time || ""}</span>
        </div>
        <div class="log-course">${log.courseName || "系统"}</div>
        <div class="log-message">${log.message || ""}</div>
      </article>`).join("")
    : '<div class="log-empty">暂无日志</div>';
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
  renderRunState(await loadRunState(), response.snapshot);
  await refreshLogs(false);
  await syncSnapshotStep(response.snapshot);
  await patchStep(6, "waiting");
  setStatus(`已保存 ${response.snapshot.courses.length} 门课程`);
}

async function runSelection(courseType = "all") {
  scrollToLogs();
  await patchStep(6, "running");
  const response = await sendToActiveTab({ type: "HNU_RUN_SELECTION", courseType });
  if (!response.ok) {
    await patchStep(6, "error");
    throw new Error(response.error);
  }
  const runState = await loadRunState();
  await syncFinalStepStatus();
  const snapshot = await HnuStorage.get(HNU_STORAGE_KEYS.snapshot);
  const summary = summarizeCourseResults(snapshot?.courses || []);
  const label = courseType === "all" ? "全部" : COURSE_TYPE_TEXT[courseType];
  await HnuStorage.appendLog({
    level: "info",
    message: `${label}任务完成：${response.results.length} 个 / ${formatResultSummary(summary)}`
  });
  await refreshSnapshot(false);
  await refreshLogs(false);
  setStatus(runState.paused
    ? `已暂停，本轮先处理了 ${response.results.length} 个${label}任务`
    : `${label}任务完成：${response.results.length} 个 / ${formatResultSummary(summary)}`);
  scrollToTopSummary();
}

async function resumeSelection() {
  scrollToLogs();
  await patchStep(6, "running");
  const response = await sendToActiveTab({ type: "HNU_RESUME_SELECTION" });
  if (!response.ok) {
    await patchStep(6, "error");
    throw new Error(response.error);
  }
  const runState = await loadRunState();
  await syncFinalStepStatus();
  const snapshot = await HnuStorage.get(HNU_STORAGE_KEYS.snapshot);
  const summary = summarizeCourseResults(snapshot?.courses || []);
  await HnuStorage.appendLog({
    level: "info",
    message: `继续任务结束：${response.results.length} 个 / ${formatResultSummary(summary)}`
  });
  await refreshSnapshot(false);
  await refreshLogs(false);
  setStatus(runState.paused ? `已再次暂停，本轮先处理了 ${response.results.length} 个` : `继续完成：${response.results.length} 个 / ${formatResultSummary(summary)}`);
  scrollToTopSummary();
}

async function retryFailedSelection(courseType = "all") {
  scrollToLogs();
  await patchStep(6, "running");
  const response = await sendToActiveTab({ type: "HNU_RETRY_FAILED_SELECTION", courseType });
  if (!response.ok) {
    await patchStep(6, "error");
    throw new Error(response.error);
  }
  const snapshot = await HnuStorage.get(HNU_STORAGE_KEYS.snapshot);
  const summary = summarizeCourseResults(snapshot?.courses || []);
  await HnuStorage.appendLog({
    level: "info",
    message: response.retried
      ? `补跑失败项完成：${response.retried} 个 / ${formatResultSummary(summary)}`
      : "当前没有可补跑的失败项"
  });
  await refreshSnapshot(false);
  await refreshLogs(false);
  await patchStep(6, "success");
  setStatus(response.retried
    ? `补跑失败项完成：${response.retried} 个 / ${formatResultSummary(summary)}`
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

async function showFloatPanel() {
  const response = await sendToActiveTab({ type: "HNU_SHOW_FLOAT_PANEL" });
  if (!response.ok) throw new Error(response.error);
  setStatus("已重新显示页面悬浮窗，快照、日志和进度未清空。");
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
  setStatus("已重置本次任务");
}

async function updateCourseType(courseId, courseType) {
  const snapshot = await HnuStorage.get(HNU_STORAGE_KEYS.snapshot);
  if (!snapshot?.courses?.length) return;
  const courses = normalizeCourses(snapshot.courses).map(course => course.id === courseId ? { ...course, courseType } : course);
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
    const blockedTarget = event.target.closest("input, button, select, option, label.course-toggle, .course-actions, .course-type-row");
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
      return;
    }

    if (target.matches("[data-action='change-course-type']")) {
      try {
        await updateCourseType(target.dataset.courseId, target.value);
        setStatus(`已改为${COURSE_TYPE_TEXT[target.value] || "必修"}`);
      } catch (error) {
        setStatus(error.message);
      }
    }
  });

  container.addEventListener("click", async event => {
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
bind("#refreshLogs", refreshLogs);
bind("#toggleDebug", toggleDebug);
bind("#resetTask", resetTask);
bindSnapshotInteractions();
bindStepInteractions();

loadState().then(renderSteps);
refreshSnapshot(false);
refreshLogs(false);
loadDebugEnabled();
loadRunState().then(state => renderRunState(state, null));
reconcileEnvironmentSteps();
setStatus("快照、日志和运行进度会保留在浏览器本地。若已保存快照，进入选课页面后可直接开始正式选课；关闭侧边栏或悬浮窗不会清空，只有手动“重置本次任务”才会清除。");
