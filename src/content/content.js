const HNU_RUNTIME = {
  running: false,
  paused: false,
  navigating: false,
  pageAlert: null,
  selectionRequest: null
};

const HNU_ALERT_BRIDGE_SOURCE = "hnu-picker-page-alert";
const HNU_ALERT_MODE_SOURCE = "hnu-picker-set-alert-mode";
const HNU_PAGE_CALL_SOURCE = "hnu-picker-call-page-function";
const HNU_SELECTION_REQUEST_SOURCE = "hnu-picker-selection-request";

const HNU_COURSE_TYPES = {
  required: "必修选课",
  elective: "选修选课",
  public: "公选课选课",
  all: "全部课程"
};

const HNU_COURSE_TYPE_CODES = {
  required: "bxxksfkf",
  elective: "xxxksfkf",
  public: "ggksfkf"
};

const HNU_STEPS = [
  "打开教务官网",
  "等待登录完成",
  "进入选课中心 / 临时入口",
  "进入选课轮次",
  "保存课表快照",
  "按快照正式选课"
];

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function ensureAlertBridge() {
  if (window.__hnuPickerAlertBridgeReady) return;
  window.__hnuPickerAlertBridgeReady = true;

  window.addEventListener("message", event => {
    if (event.data?.source === HNU_ALERT_BRIDGE_SOURCE) {
      HNU_RUNTIME.pageAlert = {
        message: String(event.data.message || ""),
        time: Date.now()
      };
      return;
    }

    if (event.data?.source === HNU_SELECTION_REQUEST_SOURCE) {
      HNU_RUNTIME.selectionRequest = {
        kind: String(event.data.kind || ""),
        url: String(event.data.url || ""),
        status: Number.isFinite(event.data.status) ? event.data.status : 0,
        responseText: typeof event.data.responseText === "string" ? event.data.responseText : "",
        time: Date.now()
      };
    }
  });

  if (document.querySelector("script[data-hnu-picker-alert-bridge='true']")) return;

  const script = document.createElement("script");
  script.dataset.hnuPickerAlertBridge = "true";
  script.src = chrome.runtime.getURL("src/content/page-alert-bridge.js");
  script.onload = () => script.remove();
  (document.head || document.documentElement || document.body).appendChild(script);
}

function setAutoAlertAccept(enabled, targetWindow = window) {
  targetWindow.postMessage({ source: HNU_ALERT_MODE_SOURCE, enabled }, "*");
}

function parseJavascriptCall(expression = "") {
  const normalized = String(expression || "")
    .trim()
    .replace(/^javascript:\s*/i, "")
    .replace(/;\s*$/, "");
  if (!normalized) return null;

  const match = normalized.match(/^([\w$]+)\((.*)\)$/);
  if (!match) return null;

  const [, functionName, argsText] = match;
  const tokens = argsText.match(/'(?:\\'|[^'])*'|null|undefined|true|false|-?\d+(?:\.\d+)?/g) || [];
  const args = tokens.map(token => {
    if (token === "null") return null;
    if (token === "undefined") return undefined;
    if (token === "true") return true;
    if (token === "false") return false;
    if (/^-?\d+(?:\.\d+)?$/.test(token)) return Number(token);
    return token.slice(1, -1).replace(/\\'/g, "'");
  });

  return { functionName, args };
}

function callPageFunction(functionName, args = [], targetWindow = window) {
  targetWindow.postMessage({
    source: HNU_PAGE_CALL_SOURCE,
    functionName,
    args
  }, "*");
}

function getElementViewportPointInTopWindow(element) {
  const target = getClickableElement(element);
  const rect = target.getBoundingClientRect();
  let x = rect.left + (rect.width / 2);
  let y = rect.top + (rect.height / 2);
  let currentWindow = target.ownerDocument.defaultView;

  while (currentWindow && currentWindow !== currentWindow.top) {
    const frameElement = currentWindow.frameElement;
    if (!frameElement) break;
    const frameRect = frameElement.getBoundingClientRect();
    x += frameRect.left;
    y += frameRect.top;
    currentWindow = currentWindow.parent;
  }

  return {
    x: Math.round(x),
    y: Math.round(y)
  };
}

async function requestTrustedClick(element) {
  const target = getClickableElement(element);
  target.scrollIntoView({ block: "center", inline: "center" });
  await sleep(120);
  const point = getElementViewportPointInTopWindow(target);
  const response = await chrome.runtime.sendMessage({ type: "HNU_TRUSTED_CLICK", point });
  if (!response?.ok) {
    throw new Error(response?.error || "浏览器级真点击失败");
  }
  if (response.dialog?.opened && response.dialog?.message) {
    HNU_RUNTIME.pageAlert = {
      message: String(response.dialog.message || ""),
      time: Date.now()
    };
  }
  return point;
}

async function triggerSelectionAction(actionLink, targetWindow = window) {
  const parsed = parseJavascriptCall(actionLink?.getAttribute?.("href"))
    || parseJavascriptCall(actionLink?.getAttribute?.("onclick"));

  try {
    await requestTrustedClick(actionLink);
    return "trusted-click";
  } catch (_error) {
    if (parsed) {
      callPageFunction(parsed.functionName, parsed.args, targetWindow);
      return `function:${parsed.functionName}`;
    }
    dispatchRealClick(getClickableElement(actionLink));
    return "click";
  }
}

function createSnapshotCourse(partial, index) {
  return {
    id: partial.id || crypto.randomUUID(),
    courseName: partial.courseName || "",
    rawCourseName: partial.rawCourseName || partial.courseName || "",
    group: partial.group || "",
    teacher: partial.teacher || "",
    weekday: partial.weekday || "",
    period: partial.period || "",
    timeText: partial.timeText || "",
    weeksText: partial.weeksText || "",
    timeSlots: Array.isArray(partial.timeSlots) ? partial.timeSlots : [{
      weekday: partial.weekday || "",
      period: partial.period || "",
      timeText: partial.timeText || "",
      weeksText: partial.weeksText || ""
    }].filter(slot => slot.weekday || slot.period || slot.timeText),
    courseType: partial.courseType || "required",
    source: partial.source || "schedule",
    code: partial.code || "",
    courseTypeManual: Boolean(partial.courseTypeManual),
    enabled: partial.enabled !== false,
    order: Number.isFinite(partial.order) ? partial.order : index,
    lastResult: partial.lastResult || "waiting",
    lastMessage: partial.lastMessage || "未开始"
  };
}

function getSnapshotMergeKey(course) {
  const base = [
    normalizeCourseName(course.courseName),
    normalizeText(course.teacher),
    normalizeText(course.group),
    course.courseType || "required"
  ];
  if (course.source === "course-list" || course.source === "manual") {
    base.push(course.source, course.id || normalizeText(course.timeText));
  }
  return base.join("|");
}

function mergeTimeSlots(slots = []) {
  const seen = new Set();
  return slots.filter(slot => {
    const key = [slot.weekday || "", slot.period || "", slot.timeText || "", slot.weeksText || ""].join("|");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function mergeSnapshotCourses(courses = []) {
  const merged = [];
  const map = new Map();

  courses.forEach((course, index) => {
    const normalized = createSnapshotCourse(course, index);
    const key = getSnapshotMergeKey(normalized);
    const existing = map.get(key);
    if (!existing) {
      const next = {
        ...normalized,
        timeSlots: mergeTimeSlots(normalized.timeSlots),
        timeText: normalized.timeSlots.map(slot => slot.timeText).filter(Boolean).join(" / "),
        weekday: normalized.timeSlots[0]?.weekday || normalized.weekday,
        period: normalized.timeSlots[0]?.period || normalized.period,
        weeksText: normalized.timeSlots.map(slot => slot.weeksText).filter(Boolean).join(" / ")
      };
      map.set(key, next);
      merged.push(next);
      return;
    }

    existing.timeSlots = mergeTimeSlots(existing.timeSlots.concat(normalized.timeSlots));
    existing.timeText = existing.timeSlots.map(slot => slot.timeText).filter(Boolean).join(" / ");
    existing.weeksText = existing.timeSlots.map(slot => slot.weeksText).filter(Boolean).join(" / ");
  });

  return merged;
}

function normalizeSnapshotCourses(courses = []) {
  return mergeSnapshotCourses(courses)
    .sort((a, b) => a.order - b.order)
    .map((course, index) => ({ ...course, order: index }));
}

async function saveSnapshotCourses(courses) {
  const snapshot = await HnuStorage.get(HNU_STORAGE_KEYS.snapshot);
  if (!snapshot) return null;
  const normalizedCourses = normalizeSnapshotCourses(courses);
  const nextSnapshot = { ...snapshot, courses: normalizedCourses };
  await HnuStorage.set(HNU_STORAGE_KEYS.snapshot, nextSnapshot);
  return nextSnapshot;
}

function getLogLabel(level) {
  return {
    info: "信息",
    success: "成功",
    warn: "警告",
    error: "失败"
  }[level] || "信息";
}

function renderFloatLogs(logs = []) {
  return logs.length
    ? logs.slice(0, 6).map(log => {
      const message = String(log.message || "");
      const compactMessage = message.startsWith("调试：候选")
        ? message.replace(/ 匹配=\[[^\]]+\] 可选=[YN]$/, "")
        : message;
      return `
      <li class="hnu-picker-log hnu-picker-log-${log.level || "info"}">
        <span class="hnu-picker-log-badge">${getLogLabel(log.level || "info")}</span>
        <div class="hnu-picker-log-main">
          <div class="hnu-picker-log-title">${log.courseName || "系统"}</div>
          <div class="hnu-picker-log-message">${compactMessage}</div>
        </div>
      </li>`;
    }).join("")
    : '<li class="hnu-picker-log-empty">暂无日志</li>';
}

async function getRunState() {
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

async function setRunState(patch) {
  const state = await getRunState();
  const nextState = { ...state, ...patch };
  await HnuStorage.set(HNU_STORAGE_KEYS.runState, nextState);
  await renderFloatPanelSteps();
  return nextState;
}

async function updateFloatPanelStatus(text) {
  const panel = document.querySelector("#hnu-picker-float");
  const status = panel?.querySelector(".hnu-picker-status");
  if (status) status.textContent = text;
}

const contentResultStateHelpers = window.HnuResultState || {
  summarizeCourseResults: () => ({ waiting: 0, success: 0, warn: 0, error: 0 }),
  formatResultSummary: summary => `结果：成功 ${summary.success || 0} / 警告 ${summary.warn || 0} / 失败 ${summary.error || 0}`,
  shouldRetryCourse: () => false,
  getRetryableCount: () => 0
};

async function renderFloatPanelSteps() {
  const panel = document.querySelector("#hnu-picker-float");
  if (!panel) return;

  const [state, snapshot, logs, runState] = await Promise.all([
    HnuStorage.get(HNU_STORAGE_KEYS.state, { steps: {} }),
    HnuStorage.get(HNU_STORAGE_KEYS.snapshot),
    HnuStorage.get(HNU_STORAGE_KEYS.logs, []),
    getRunState()
  ]);

  const list = panel.querySelector(".hnu-picker-steps");
  if (list) {
    list.innerHTML = HNU_STEPS.map((text, index) => {
      const status = state.steps?.[index + 1] || "waiting";
      const icon = status === "success" ? "✓" : status === "error" ? "!" : index + 1;
      return `<li class="hnu-picker-step hnu-picker-step-${status}"><span class="hnu-picker-step-index">${icon}</span><span>${text}</span></li>`;
    }).join("");
  }

  const progressInfo = panel.querySelector(".hnu-picker-progress");
  if (progressInfo) {
    const total = runState.totalCount || snapshot?.courses?.filter(course => course.enabled !== false).length || 0;
    const nextIndex = runState.nextIndex >= 0 ? runState.nextIndex + 1 : 0;
    const stateText = runState.running ? "运行中" : runState.paused ? "已暂停" : "待命";
    const summary = contentResultStateHelpers.summarizeCourseResults(snapshot?.courses || []);
    progressInfo.textContent = `状态：${stateText} / 进度：${Math.min(runState.completedCount || 0, total)} / ${total}${runState.paused && total ? ` / 下次从第 ${Math.min(nextIndex + 1, total)} 门继续` : ""} / ${contentResultStateHelpers.formatResultSummary(summary, "本轮完成")}`;
  }

  const retryButton = panel.querySelector("[data-action='retry']");
  if (retryButton) {
    const retryableCount = contentResultStateHelpers.getRetryableCount(snapshot?.courses || []);
    retryButton.hidden = retryableCount === 0;
    retryButton.textContent = `补跑失败项（${retryableCount}）`;
  }

  const snapshotInfo = panel.querySelector(".hnu-picker-snapshot");
  if (snapshotInfo) {
    const enabledCount = snapshot?.courses?.filter(course => course.enabled !== false).length || 0;
    snapshotInfo.textContent = snapshot?.courses?.length
      ? `快照：${snapshot.courses.length} 门，其中 ${enabledCount} 门参与正式选课`
      : "快照：暂无";
  }

  const logsInfo = panel.querySelector(".hnu-picker-logs");
  if (logsInfo) {
    logsInfo.innerHTML = renderFloatLogs(logs);
  }
}

function enableFloatPanelDrag(panel) {
  const header = panel.querySelector(".hnu-picker-header");
  let dragging = false;
  let offsetX = 0;
  let offsetY = 0;

  header.addEventListener("mousedown", event => {
    if (event.target.closest("button")) return;
    dragging = true;
    offsetX = event.clientX - panel.getBoundingClientRect().left;
    offsetY = event.clientY - panel.getBoundingClientRect().top;
    event.preventDefault();
  });

  document.addEventListener("mousemove", event => {
    if (!dragging) return;
    panel.style.left = `${Math.max(0, event.clientX - offsetX)}px`;
    panel.style.top = `${Math.max(0, event.clientY - offsetY)}px`;
    panel.style.right = "auto";
  });

  document.addEventListener("mouseup", () => {
    dragging = false;
  });
}

function ensureFloatPanel() {
  if (window.top !== window) return;
  if (document.querySelector("#hnu-picker-float")) return;

  const panel = document.createElement("div");
  panel.id = "hnu-picker-float";
  panel.innerHTML = `
    <div class="hnu-picker-header">
      <span class="hnu-picker-title">海南大学选课助手</span>
      <span class="hnu-picker-actions">
        <button class="hnu-picker-icon-btn" data-action="minimize">—</button>
        <button class="hnu-picker-icon-btn" data-action="close">×</button>
      </span>
    </div>
    <div class="hnu-picker-body">
      <p class="hnu-picker-status">等待操作</p>
      <ol class="hnu-picker-steps"></ol>
      <p class="hnu-picker-progress">状态：待命 / 进度：0 / 0</p>
      <div class="hnu-picker-top-actions">
        <button class="hnu-picker-button hnu-picker-button-secondary" data-action="retry" hidden>补跑失败项（0）</button>
      </div>
      <div class="hnu-picker-buttons">
        <button class="hnu-picker-button" data-action="pause">暂停</button>
        <button class="hnu-picker-button" data-action="resume">继续</button>
      </div>
      <p class="hnu-picker-snapshot">快照：暂无</p>
      <ul class="hnu-picker-logs"><li class="hnu-picker-log-empty">暂无日志</li></ul>
      <div class="hnu-picker-buttons">
        <button class="hnu-picker-button" data-action="snapshot">保存快照</button>
        <button class="hnu-picker-button" data-action="run">开始选课</button>
      </div>
    </div>`;
  document.body.appendChild(panel);
  chrome.storage.local.get("hnuCoursePicker.floatVisible").then(values => {
    if (!panel.isConnected) return;
    const visible = typeof values["hnuCoursePicker.floatVisible"] === "boolean"
      ? values["hnuCoursePicker.floatVisible"]
      : true;
    panel.style.display = visible ? "" : "none";
    if (typeof values["hnuCoursePicker.floatVisible"] !== "boolean") {
      chrome.storage.local.set({ "hnuCoursePicker.floatVisible": true });
    }
  });
  enableFloatPanelDrag(panel);
  renderFloatPanelSteps();

  panel.addEventListener("click", async event => {
    const action = event.target?.dataset?.action;
    if (!action) return;

    try {
      if (action === "minimize") {
        panel.classList.toggle("hnu-picker-minimized");
        event.target.textContent = panel.classList.contains("hnu-picker-minimized") ? "+" : "—";
        return;
      }
      if (action === "close") {
        panel.style.display = "none";
        await chrome.storage.local.set({ "hnuCoursePicker.floatVisible": false });
        return;
      }
      if (action === "pause") {
        HNU_RUNTIME.paused = true;
        HNU_RUNTIME.running = false;
        await setRunState({ running: false, paused: true, lastAction: "paused" });
        await updateFloatPanelStatus("已暂停，继续时将从下一门开始。");
      }
      if (action === "resume") {
        const snapshot = await HnuStorage.get(HNU_STORAGE_KEYS.snapshot);
        const listDocument = getCourseListDocument();
        if (!snapshot?.courses?.length) throw new Error("还没有保存课表快照");
        if (!listDocument) throw new Error("请先打开必修选课或选修选课列表页");
        await patchStep(6, "running");
        const results = await runCourseSelection(snapshot.courses, listDocument, { resume: true });
        await patchStep(6, "success");
        const summary = contentResultStateHelpers.summarizeCourseResults((await HnuStorage.get(HNU_STORAGE_KEYS.snapshot))?.courses || []);
        await updateFloatPanelStatus(`继续完成 / ${contentResultStateHelpers.formatResultSummary(summary)}`);
      }
      if (action === "navigate") {
        await updateFloatPanelStatus("正在进入选课中心...");
        const result = await autoNavigateToSelectionCenter();
        await updateFloatPanelStatus(result.message);
      }
      if (action === "snapshot") {
        await patchStep(5, "running");
        const snapshot = await saveCurrentScheduleSnapshot();
        await patchStep(5, "success");
        await updateFloatPanelStatus(`已保存 ${snapshot.courses.length} 门课程`);
      }
      if (action === "run") {
        await patchStep(6, "running");
        const snapshot = await HnuStorage.get(HNU_STORAGE_KEYS.snapshot);
        const listDocument = getCourseListDocument();
        if (!snapshot?.courses?.length) throw new Error("还没有保存课表快照");
        if (!listDocument) throw new Error("请先打开必修选课或选修选课列表页");
        const results = await runCourseSelection(snapshot.courses, listDocument);
        await patchStep(6, "success");
        const summary = contentResultStateHelpers.summarizeCourseResults((await HnuStorage.get(HNU_STORAGE_KEYS.snapshot))?.courses || []);
        await updateFloatPanelStatus(`执行完成 / ${contentResultStateHelpers.formatResultSummary(summary)}`);
      }
      if (action === "retry") {
        await patchStep(6, "running");
        const snapshot = await HnuStorage.get(HNU_STORAGE_KEYS.snapshot);
        if (!snapshot?.courses?.length) throw new Error("还没有保存课表快照");
        const retryCourses = collectRetryableCourses(snapshot.courses);
        if (!retryCourses.length) {
          await patchStep(6, deriveFinalStepStatus(await getRunState()));
          await updateFloatPanelStatus("当前没有可补跑的失败项。");
          return;
        }
        await HnuStorage.appendLog({ level: "warn", message: `手动补跑失败项：准备重试 ${retryCourses.length} 个任务。` });
        const results = await runCourseSelection(snapshot.courses, document, { retryPass: true });
        await patchStep(6, "success");
        const summary = contentResultStateHelpers.summarizeCourseResults((await HnuStorage.get(HNU_STORAGE_KEYS.snapshot))?.courses || []);
        await updateFloatPanelStatus(`补跑完成 / ${contentResultStateHelpers.formatResultSummary(summary)}`);
      }
    } catch (error) {
      await updateFloatPanelStatus(error.message);
    } finally {
      await renderFloatPanelSteps();
    }
  });
}

function getWeekdayFromIndex(index) {
  return ["周一", "周二", "周三", "周四", "周五", "周六", "周日"][index] || "";
}

function getDocumentByPath(path) {
  if (location.href.includes(path)) return document;
  const frame = HnuPage.findNestedFrame(path);
  return frame?.contentDocument || null;
}

function getScheduleDocument() {
  return getDocumentByPath(HNU_PAGE.paths.table);
}

function getBottomCourseListFrame() {
  return HnuPage.getBottomListFrame?.() || null;
}

function getBottomCourseListDocument() {
  return getBottomCourseListFrame()?.contentDocument || null;
}

function getBottomCourseListWindow() {
  return getBottomCourseListFrame()?.contentWindow || null;
}

function getCourseListDocument(courseType = "required") {
  const bottomDocument = getBottomCourseListDocument();
  if (bottomDocument?.querySelector(HNU_PAGE.selectors.courseSearch) && bottomDocument?.querySelector(HNU_PAGE.selectors.resultTable)) {
    return bottomDocument;
  }
  if (courseType === "required") return getDocumentByPath(HNU_PAGE.paths.required);
  if (courseType === "elective") return getDocumentByPath(HNU_PAGE.paths.elective);
  if (courseType === "public") return getDocumentByPath(HNU_PAGE.paths.publicElective);
  return getDocumentByPath(HNU_PAGE.paths.required) || getDocumentByPath(HNU_PAGE.paths.elective) || getDocumentByPath(HNU_PAGE.paths.publicElective);
}

function getEnvironmentDiagnostics() {
  const scheduleDocument = getScheduleDocument();
  const bottomDocument = getBottomCourseListDocument();
  const requiredDocument = getDocumentByPath(HNU_PAGE.paths.required);
  const electiveDocument = getDocumentByPath(HNU_PAGE.paths.elective);
  const publicDocument = getDocumentByPath(HNU_PAGE.paths.publicElective);

  return {
    frameKind: HnuPage.getCurrentFrameKind(),
    url: location.href,
    hasSelectionRound: hasEnteredSelectionRound(),
    hasRoundEnterButton: Boolean(findRoundEnterButton()),
    hasScheduleDocument: Boolean(scheduleDocument),
    hasScheduleTable: Boolean(scheduleDocument?.querySelector(HNU_PAGE.selectors.scheduleTable)),
    hasSelectBottomFrame: Boolean(HnuPage.getSelectBottomFrame?.()),
    hasBottomCourseListDocument: Boolean(bottomDocument),
    hasCourseSearch: Boolean(bottomDocument?.querySelector(HNU_PAGE.selectors.courseSearch)),
    hasTeacherSearch: Boolean(bottomDocument?.querySelector(HNU_PAGE.selectors.teacherSearch)),
    hasResultTable: Boolean(bottomDocument?.querySelector(HNU_PAGE.selectors.resultTable)),
    hasRequiredList: Boolean(requiredDocument?.querySelector(HNU_PAGE.selectors.resultTable)),
    hasElectiveList: Boolean(electiveDocument?.querySelector(HNU_PAGE.selectors.resultTable)),
    hasPublicList: Boolean(publicDocument?.querySelector(HNU_PAGE.selectors.resultTable))
  };
}

function getCourseTypePath(courseType) {
  if (courseType === "required") return HNU_PAGE.paths.required;
  if (courseType === "elective") return HNU_PAGE.paths.elective;
  if (courseType === "public") return HNU_PAGE.paths.publicElective;
  return "";
}

async function waitForCourseTypeDocument(courseType, timeout = 8000) {
  const start = Date.now();
  const targetLabel = HNU_COURSE_TYPES[courseType];
  const expectedPath = getCourseTypePath(courseType);
  while (Date.now() - start < timeout) {
    const bottomFrame = HnuPage.getSelectBottomFrame?.();
    const bottomDocument = bottomFrame?.contentDocument;
    const activeTab = bottomDocument?.querySelector("li.layui-this");
    const activeText = normalizeText(activeTab?.innerText || "");
    const listDocument = getCourseListDocument(courseType);
    const urlMatched = !expectedPath || Boolean(listDocument?.location?.href?.includes(expectedPath));
    const docReady = !listDocument || listDocument.readyState === "complete";
    if (
      activeText === targetLabel
      && urlMatched
      && docReady
      && listDocument?.querySelector(HNU_PAGE.selectors.courseSearch)
      && listDocument?.querySelector(HNU_PAGE.selectors.resultTable)
    ) {
      return true;
    }
    await sleep(300);
  }
  return false;
}

async function ensureCourseTypeTab(courseType) {
  if (courseType === "all") return true;
  const targetCode = HNU_COURSE_TYPE_CODES[courseType];
  const targetLabel = HNU_COURSE_TYPES[courseType];
  const expectedPath = getCourseTypePath(courseType);
  const bottomFrame = HnuPage.getSelectBottomFrame?.();
  const bottomDocument = bottomFrame?.contentDocument;
  if (!bottomDocument) return false;

  const activeTab = bottomDocument.querySelector("li.layui-this");
  const activeText = normalizeText(activeTab?.innerText || "");
  const currentListDoc = getCourseListDocument(courseType);
  if (activeText === targetLabel && currentListDoc && (!expectedPath || currentListDoc.location?.href?.includes(expectedPath))) {
    return true;
  }

  const targetTab = bottomDocument.querySelector(`li[onclick*="${targetCode}"]`);
  if (!targetTab) return false;

  dispatchRealClick(targetTab);
  return waitForCourseTypeDocument(courseType);
}

function getCourseTypeText(courseType = "required") {
  return HNU_COURSE_TYPES[courseType] || HNU_COURSE_TYPES.required;
}

function createCourseTypeMessage(courseType = "required") {
  return courseType === "all" ? "全部模式" : `${getCourseTypeText(courseType)}模式`;
}

async function patchStep(step, status) {
  const state = await HnuStorage.get(HNU_STORAGE_KEYS.state, { steps: {} });
  await HnuStorage.set(HNU_STORAGE_KEYS.state, {
    ...state,
    steps: { ...(state.steps || {}), [step]: status }
  });
  await renderFloatPanelSteps();
}

async function resetRuntimeState() {
  HNU_RUNTIME.running = false;
  HNU_RUNTIME.paused = false;
  await Promise.all([
    HnuStorage.remove(HNU_STORAGE_KEYS.state),
    HnuStorage.remove(HNU_STORAGE_KEYS.snapshot),
    HnuStorage.remove(HNU_STORAGE_KEYS.logs),
    HnuStorage.remove(HNU_STORAGE_KEYS.runState),
    chrome.storage.local.remove("hnuCoursePicker.autoNavigate")
  ]);
}

function walkDocuments(rootDocument, callback) {
  const found = callback(rootDocument);
  if (found) return found;

  for (const frame of Array.from(rootDocument.querySelectorAll("iframe"))) {
    try {
      if (!frame.contentDocument) continue;
      const nested = walkDocuments(frame.contentDocument, callback);
      if (nested) return nested;
    } catch (_error) {
      // Cross-origin frames are ignored.
    }
  }
  return null;
}

function isInsideFloatPanel(element) {
  return Boolean(element?.closest?.("#hnu-picker-float"));
}

function findClickableByText(rootDocument, text) {
  return Array.from(rootDocument.querySelectorAll("a, button, span, div, li"))
    .find(element => !isInsideFloatPanel(element) && normalizeText(element.innerText || element.textContent || "") === text);
}

function findButtonByText(rootDocument, text) {
  return Array.from(rootDocument.querySelectorAll("a, button, input[type='button'], input[type='submit'], [onclick]"))
    .find(element => !isInsideFloatPanel(element) && normalizeText(element.innerText || element.value || element.textContent || "").includes(text));
}

function getClickableElement(element) {
  return element?.closest?.("button, a, [onclick], input[type='button'], .el-button") || element;
}

function findDeepButtonByText(text) {
  const element = walkDocuments(document, rootDocument => findButtonByText(rootDocument, text) || findClickableByText(rootDocument, text));
  return getClickableElement(element);
}

function dispatchRealClick(element) {
  element.scrollIntoView({ block: "center", inline: "center" });
  ["mouseover", "mousedown", "mouseup", "click"].forEach(type => {
    element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: element.ownerDocument.defaultView }));
  });
}

function hasEnteredSelectionRound() {
  return !!walkDocuments(document, rootDocument => {
    const href = rootDocument.location.href;
    return href.includes(HNU_PAGE.paths.selectMain)
      || href.includes(HNU_PAGE.paths.bottom)
      || href.includes(HNU_PAGE.paths.table)
      || href.includes(HNU_PAGE.paths.required)
      || href.includes(HNU_PAGE.paths.elective)
      || findClickableByText(rootDocument, "必修选课")
      || findClickableByText(rootDocument, "选修选课")
      || findClickableByText(rootDocument, "公选课选课")
      || rootDocument.querySelector(HNU_PAGE.selectors.scheduleTable);
  });
}

async function waitForSelectionRound(timeout = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (hasEnteredSelectionRound()) return true;
    await sleep(500);
  }
  return false;
}

async function clickIfFound(rootDocument, text) {
  const element = getClickableElement(findClickableByText(rootDocument, text) || findButtonByText(rootDocument, text));
  if (!element) return false;
  dispatchRealClick(element);
  await sleep(1200);
  return true;
}

function findRoundEnterButton() {
  return walkDocuments(document, rootDocument => {
    const rows = Array.from(rootDocument.querySelectorAll("tr"));
    for (const row of rows) {
      if (!normalizeText(row.innerText).includes("选课时间")) continue;
      const button = findButtonByText(row, "进入选课") || findClickableByText(row, "进入选课");
      if (button) return getClickableElement(button);
    }

    const candidates = Array.from(rootDocument.querySelectorAll("button, a, input[type='button'], [onclick], .el-button"))
      .filter(element => !isInsideFloatPanel(element) && normalizeText(element.innerText || element.value || element.textContent || "").includes("进入选课"));
    return getClickableElement(candidates.at(-1));
  });
}

async function clickRoundEnterButtonWithRetry(maxAttempts = 3, retryDelay = 3000) {
  let clicks = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const element = findRoundEnterButton();
    if (element) {
      clicks += 1;
      dispatchRealClick(element);
      if (await waitForSelectionRound(attempt === maxAttempts ? 8000 : retryDelay)) {
        return { entered: true, clicks };
      }
    } else if (attempt < maxAttempts) {
      await sleep(retryDelay);
    }
  }

  return { entered: hasEnteredSelectionRound(), clicks };
}

async function markSelectionRoundReady(result, message) {
  result.centerOpened = true;
  result.roundOpened = true;
  result.message = message;
  await patchStep(2, "success");
  await patchStep(3, "success");
  await patchStep(4, "success");
  await HnuStorage.appendLog({ level: "success", message });
  return result;
}

async function autoNavigateToSelectionCenter() {
  const result = {
    centerOpened: false,
    roundOpened: false,
    message: ""
  };

  if (hasEnteredSelectionRound()) {
    return markSelectionRoundReady(result, "已在选课页面，跳过重复进入选课点击。可以保存快照或开始正式选课。");
  }

  if (HNU_RUNTIME.navigating) {
    const entered = hasEnteredSelectionRound();
    result.centerOpened = entered;
    result.roundOpened = entered;
    result.message = "正在进入选课中心，请勿重复点击。";
    return result;
  }

  HNU_RUNTIME.navigating = true;
  try {
    await patchStep(2, "success");
    await patchStep(3, "running");

    const directEnterButton = findRoundEnterButton();
    if (location.href.includes(HNU_PAGE.paths.entrySelect) && directEnterButton) {
      result.centerOpened = true;
      await patchStep(3, "success");
      await patchStep(4, "running");
      await chrome.storage.local.set({ "hnuCoursePicker.autoNavigate": true });
      await HnuStorage.appendLog({ level: "info", message: "检测到选课临时入口页，正自动跳转选课轮次页。" });
      dispatchRealClick(directEnterButton);
      result.message = "正在从临时入口进入选课轮次，请稍候...";
      return result;
    }

    if (directEnterButton) {
      result.centerOpened = true;
      await patchStep(3, "success");
      await HnuStorage.appendLog({ level: "info", message: "当前已直达“进入选课”页面，跳过培养管理/选课管理路径。" });
    } else {
      await clickIfFound(document, "培养管理");
      await clickIfFound(document, "选课管理");
      result.centerOpened = await clickIfFound(document, "正修选课中心") || !!findDeepButtonByText("进入选课");
      await patchStep(3, result.centerOpened ? "success" : "error");

      await sleep(1800);
      if (hasEnteredSelectionRound()) {
        return markSelectionRoundReady(result, "已进入选课页面，可以保存快照或开始正式选课。");
      }
    }

    await patchStep(4, "running");

    if (hasEnteredSelectionRound()) {
      return markSelectionRoundReady(result, "已在选课页面，跳过重复进入选课点击。可以保存快照或开始正式选课。");
    }

    const clickResult = await clickRoundEnterButtonWithRetry();
    if (!clickResult.entered) {
      result.message = clickResult.clicks
        ? `已尝试点击“进入选课”${clickResult.clicks}次，但未确认进入选课页。若学校弹出验证码或安全校验，请手动完成后再继续。`
        : result.centerOpened
          ? "已进入正修选课中心，但当前未找到“进入选课”按钮，可能不在开放阶段或需要手动完成学校校验。"
          : "未找到正修选课中心入口，请确认已登录并在教务首页";
      await patchStep(4, "error");
      await HnuStorage.appendLog({ level: result.centerOpened ? "warn" : "error", message: result.message });
      return result;
    }

    return markSelectionRoundReady(result, "已进入选课页面，可以保存快照或开始正式选课。");
  } finally {
    HNU_RUNTIME.navigating = false;
  }
}

function shouldRunPendingAutoNavigateHere() {
  if (window.top !== window) return false;
  return location.href.includes("/framework/xsMainV.htmlx")
    || location.href.includes(HNU_PAGE.paths.entrySelect)
    || location.href.includes(HNU_PAGE.paths.roundList)
    || location.href.includes(HNU_PAGE.paths.selectMain);
}

async function runPendingAutoNavigate() {
  const result = await chrome.storage.local.get("hnuCoursePicker.autoNavigate");
  if (!result["hnuCoursePicker.autoNavigate"]) return;
  if (!shouldRunPendingAutoNavigateHere()) return;

  await chrome.storage.local.set({ "hnuCoursePicker.autoNavigate": false });
  await sleep(1200);
  await autoNavigateToSelectionCenter();
}

function extractScheduleWeeks(text) {
  const normalized = normalizeText(text);
  const match = normalized.match(/(\d+(?:-\d+)?周(?:,\d+(?:-\d+)?周)*)/);
  return match ? match[1] : "";
}

function parseScheduleCardEntries(card) {
  const rawLines = String(card.innerText || "")
    .split(/\r?\n+/)
    .map(line => normalizeText(line))
    .filter(Boolean);

  const spanLines = Array.from(card.querySelectorAll("span"))
    .map(span => normalizeText(span.innerText))
    .filter(Boolean);

  const lines = rawLines.length > 1 ? rawLines : spanLines;
  const entries = [];
  let current = null;

  lines.forEach(line => {
    if (line.startsWith("教师:")) {
      if (!current) current = { rawCourseName: "", teacher: "", weeksText: "" };
      current.teacher = parseTeacher(line);
      return;
    }

    const weeksText = extractScheduleWeeks(line);
    if (weeksText && !current?.teacher) {
      if (!current) current = { rawCourseName: "", teacher: "", weeksText: "" };
      current.weeksText = weeksText;
      return;
    }

    if (!current || current.teacher) {
      if (current?.rawCourseName && current.teacher) entries.push(current);
      current = {
        rawCourseName: line,
        teacher: "",
        weeksText: weeksText || ""
      };
      return;
    }

    current.rawCourseName = `${current.rawCourseName}${line}`;
  });

  if (current?.rawCourseName && current.teacher) entries.push(current);

  if (!entries.length) {
    const title = normalizeText(card.querySelector(HNU_PAGE.selectors.scheduleTitle)?.innerText || "");
    const teacherLine = Array.from(card.querySelectorAll("span"))
      .map(span => normalizeText(span.innerText))
      .find(text => text.startsWith("教师:"));
    if (title && teacherLine) {
      entries.push({
        rawCourseName: title,
        teacher: parseTeacher(teacherLine),
        weeksText: extractScheduleWeeks(card.innerText || "")
      });
    }
  }

  return entries;
}

function parseScheduleSnapshot(rootDocument = document, selectionRows = []) {
  const table = rootDocument.querySelector(HNU_PAGE.selectors.scheduleTable);
  if (!table) return [];

  const rows = Array.from(table.querySelectorAll("tbody tr"));
  const courses = [];

  rows.forEach(row => {
    const cells = Array.from(row.children);
    const periodCell = cells[0];
    const period = normalizeText(periodCell?.innerText || "");

    cells.slice(1).forEach((cell, dayIndex) => {
      const cards = Array.from(cell.querySelectorAll(HNU_PAGE.selectors.scheduleCard));
      cards.forEach(card => {
        const entries = parseScheduleCardEntries(card);
        const cardCourseType = inferCourseTypeFromCardClass(card.className, entries.length);
        entries.forEach(entry => {
          if (!entry.rawCourseName || !entry.teacher) return;
          const courseName = normalizeCourseName(entry.rawCourseName);
          const group = extractGroup(entry.rawCourseName);
          const detectedCourseType = resolveCourseTypeFromSelectionResults(
            { courseName, rawCourseName: entry.rawCourseName, group, teacher: entry.teacher },
            selectionRows
          ) || cardCourseType || "required";

          courses.push({
            id: crypto.randomUUID(),
            courseName,
            rawCourseName: entry.rawCourseName,
            group,
            teacher: entry.teacher,
            weeksText: entry.weeksText || "",
            weekday: getWeekdayFromIndex(dayIndex),
            period,
            timeText: `${getWeekdayFromIndex(dayIndex)} ${period}`,
            timeSlots: [{
              weekday: getWeekdayFromIndex(dayIndex),
              period,
              timeText: `${getWeekdayFromIndex(dayIndex)} ${period}`,
              weeksText: entry.weeksText || ""
            }],
            courseType: detectedCourseType,
            enabled: true
          });
        });
      });
    });
  });

  return dedupeSnapshot(courses);
}

function dedupeSnapshot(courses) {
  const seen = new Set();
  return normalizeSnapshotCourses(courses.filter(course => {
    const key = [course.courseName, course.teacher, course.weekday, course.period, course.group, course.weeksText].join("|");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }));
}

function parseCourseRows(rootDocument = document) {
  const table = rootDocument.querySelector(HNU_PAGE.selectors.resultTable);
  if (!table) return [];

  const headers = Array.from(table.querySelectorAll("thead th")).map(th => normalizeText(th.innerText));
  const indexOf = label => headers.findIndex(header => header === label);
  const indexes = {
    code: indexOf("课程编号"),
    courseName: indexOf("课程名称"),
    group: indexOf("分组名"),
    credit: indexOf("学分"),
    teacher: indexOf("上课教师"),
    timeText: indexOf("上课时间"),
    classroom: indexOf("上课地点"),
    campus: indexOf("上课校区"),
    selected: indexOf("已选人数"),
    remaining: indexOf("剩余容量"),
    conflict: indexOf("时间冲突"),
    action: indexOf("操作")
  };

  const rows = Array.from(table.querySelectorAll("tbody tr")).map(row => {
    const cells = Array.from(row.children);
    const read = key => indexes[key] >= 0 ? normalizeText(cells[indexes[key]]?.innerText || "") : "";
    const actionCell = indexes.action >= 0 ? cells[indexes.action] : null;
    const actionLink = Array.from(actionCell?.querySelectorAll("a") || []).find(link => normalizeText(link.innerText));

    return {
      row,
      code: read("code"),
      courseName: read("courseName"),
      group: read("group"),
      credit: read("credit"),
      teacher: read("teacher"),
      timeText: read("timeText"),
      classroom: read("classroom"),
      campus: read("campus"),
      selected: read("selected"),
      remaining: read("remaining"),
      conflict: read("conflict"),
      actionText: normalizeText(actionLink?.innerText || ""),
      actionLink
    };
  });
  const frameKind = window.HnuPage?.getCurrentFrameKind?.(rootDocument);
  const courseType = frameKind === "electiveCourses" ? "elective" : frameKind === "publicCourses" ? "public" : "required";
  const refreshSnapshotButtons = async () => {
    const snapshot = await HnuStorage.get(HNU_STORAGE_KEYS.snapshot);
    const courses = snapshot?.courses || [];
    rootDocument.querySelectorAll("[data-hnu-add-snapshot]").forEach(button => {
      const item = button.__hnuCourseRow;
      const matchedCourse = findMatchingSnapshotCourse(item, courses);
      const role = matchedCourse
        ? window.HnuResultState.getSnapshotCourseRole(matchedCourse, courses)
        : "absent";
      button.dataset.hnuSnapshotRole = role;
      button.textContent = role === "first-choice" ? "第一志愿·已在快照"
        : role === "backup" ? "保底占位·已在快照"
          : role === "schedule" ? "已在课表快照" : "加入快照";
      button.style.backgroundColor = role === "first-choice" ? "#dbeafe" : role === "backup" ? "#fef3c7" : role === "schedule" ? "#f1f5f9" : "";
      button.style.color = role === "first-choice" ? "#1d4ed8" : role === "backup" ? "#92400e" : role === "schedule" ? "#475569" : "";
    });
  };
  rows.forEach(item => {
    const actionCell = indexes.action >= 0 ? item.row.children[indexes.action] : item.row;
    if (!actionCell || actionCell.querySelector("[data-hnu-add-snapshot]")) return;
    const button = rootDocument.createElement("button");
    button.type = "button";
    button.textContent = "加入快照";
    button.dataset.hnuAddSnapshot = "true";
    button.style.cssText = "margin-left:6px;padding:2px 6px;font-size:12px;cursor:pointer";
    button.__hnuCourseRow = item;
    button.addEventListener("click", async event => {
      event.preventDefault();
      event.stopPropagation();
      const snapshot = await HnuStorage.get(HNU_STORAGE_KEYS.snapshot) || { version: 2, createdAt: new Date().toISOString(), courses: [] };
      const candidate = courseListRowToSnapshotCourse(item, courseType, snapshot.courses.length);
      const courses = applyCourseSnapshotPreferences([candidate], snapshot.courses);
      const next = insertCourseWithPriority(snapshot.courses, courses[0]);
      await HnuStorage.set(HNU_STORAGE_KEYS.snapshot, { ...snapshot, courses: next });
      const runState = await getRunState();
      if (!runState.running) await setRunState({ totalCount: next.filter(course => course.enabled !== false).length });
      await refreshSnapshotButtons();
    });
    actionCell.appendChild(button);
  });
  refreshSnapshotButtons();
  return rows;
}

function observeCourseListDocument(listDocument) {
  if (!listDocument?.documentElement || listDocument.__hnuPickerListObserved) return;
  listDocument.__hnuPickerListObserved = true;
  const mount = () => parseCourseRows(listDocument);
  mount();
  new MutationObserver(mount).observe(listDocument.documentElement, { childList: true, subtree: true });
}

function observeCourseLists() {
  const mountCurrent = () => {
    if (document.querySelector(HNU_PAGE.selectors.resultTable)) observeCourseListDocument(document);
    const frame = HnuPage.getBottomListFrame?.();
    if (frame) {
      if (!frame.dataset.hnuPickerObserved) {
        frame.dataset.hnuPickerObserved = "true";
        frame.addEventListener("load", () => observeCourseListDocument(frame.contentDocument));
      }
      observeCourseListDocument(frame.contentDocument);
    }
  };
  mountCurrent();
  if (window.top === window) new MutationObserver(mountCurrent).observe(document.documentElement, { childList: true, subtree: true });
}

async function fetchSelectionResultRows() {
  try {
    const response = await fetch("/jsxsd/xsxkjg/comeXkjglb?isktx=true", { credentials: "include" });
    if (!response.ok) return [];
    const html = await response.text();
    const doc = new DOMParser().parseFromString(html, "text/html");
    const table = doc.querySelector("table");
    if (!table) return [];

    const headers = Array.from(table.querySelectorAll("thead th, tr:first-child th"))
      .map(th => normalizeText(th.textContent || ""));
    const indexOf = label => headers.findIndex(header => header === label);
    const nameIdx = indexOf("课程名称");
    const attrIdx = indexOf("课程属性");
    const teacherIdx = indexOf("上课教师");
    if (nameIdx < 0 || attrIdx < 0) return [];

    return Array.from(table.querySelectorAll("tbody tr")).map(row => {
      const cells = Array.from(row.children);
      const courseName = normalizeText(cells[nameIdx]?.textContent || "");
      const courseAttr = normalizeText(cells[attrIdx]?.textContent || "");
      const teacher = teacherIdx >= 0 ? normalizeText(cells[teacherIdx]?.textContent || "") : "";
      return {
        courseName,
        group: extractGroup(courseName),
        teacher,
        courseAttr
      };
    }).filter(item => item.courseName && item.courseAttr);
  } catch (_error) {
    return [];
  }
}

async function saveCurrentScheduleSnapshot() {
  const scheduleDocument = getScheduleDocument();
  if (!scheduleDocument) throw new Error("未找到课表区域，请先进入选课中心或临时入口并点击进入选课");

  const [previousSnapshot, selectionRows] = await Promise.all([
    HnuStorage.get(HNU_STORAGE_KEYS.snapshot),
    fetchSelectionResultRows()
  ]);

  const parsedCourses = parseScheduleSnapshot(scheduleDocument, selectionRows);
  const courses = normalizeSnapshotCourses(
    applyCourseSnapshotPreferences(parsedCourses, previousSnapshot?.courses || [])
  );
  const snapshot = {
    version: 2,
    createdAt: new Date().toISOString(),
    sourceUrl: location.href,
    courses
  };
  await HnuStorage.set(HNU_STORAGE_KEYS.snapshot, snapshot);
  await HnuStorage.set(HNU_STORAGE_KEYS.runState, {
    running: false,
    paused: false,
    currentIndex: -1,
    nextIndex: 0,
    completedCount: 0,
    totalCount: courses.filter(course => course.enabled !== false).length,
    lastAction: "snapshot"
  });
  const electiveCount = courses.filter(course => course.courseType === "elective").length;
  const publicCount = courses.filter(course => course.courseType === "public").length;
  await HnuStorage.appendLog({
    level: "info",
    message: `保存课表快照：${courses.length} 门（必修 ${courses.length - electiveCount - publicCount} / 选修 ${electiveCount} / 公选 ${publicCount}）`
  });
  return snapshot;
}

function getSelectionTiming() {
  return { queryWait: 1500, confirmWait: 1500, betweenWait: 600 };
}

async function markCourseResult(courses, courseId, result, message) {
  const nextCourses = courses.map(course => course.id === courseId
    ? { ...course, lastResult: result, lastMessage: message }
    : course);
  await saveSnapshotCourses(nextCourses);
  return nextCourses;
}

function getResultDebugSummary(rootDocument) {
  const rows = parseCourseRows(rootDocument);
  return {
    rowCount: rows.length,
    firstCourse: rows[0]?.courseName || "无结果",
    firstTeacher: rows[0]?.teacher || ""
  };
}

function dispatchEnter(input) {
  ["keydown", "keypress", "keyup"].forEach(type => {
    input.dispatchEvent(new KeyboardEvent(type, {
      bubbles: true,
      cancelable: true,
      key: "Enter",
      code: "Enter",
      keyCode: 13,
      which: 13,
      view: input.ownerDocument.defaultView
    }));
  });
}

function triggerQuerySubmit(queryDocument, listWindow, queryButton, courseInput) {
  if (typeof listWindow?.queryKxkcList === "function") {
    listWindow.queryKxkcList();
    return "function";
  }

  if (queryButton) {
    dispatchRealClick(getClickableElement(queryButton));
    return "button";
  }

  const form = courseInput.form || courseInput.closest("form");
  if (form) {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    return "form";
  }

  dispatchEnter(courseInput);
  return "enter";
}

async function appendDebugLog(entry) {
  const enabled = await HnuStorage.get(HNU_STORAGE_KEYS.debug, false);
  if (!enabled) return;
  await HnuStorage.appendLog({ level: "info", ...entry });
}

function isQueryProcessing(queryDocument) {
  const indicator = queryDocument?.querySelector?.("#dataView_processing");
  if (!indicator) return false;
  const style = queryDocument.defaultView?.getComputedStyle?.(indicator);
  return style ? style.display !== "none" && style.visibility !== "hidden" : false;
}

async function waitForQueryRows(queryDocument, beforeSummaryOrCount, courseName, maxAttempts = 16, interval = 250) {
  const beforeSummary = typeof beforeSummaryOrCount === "object" && beforeSummaryOrCount !== null
    ? beforeSummaryOrCount
    : { rowCount: Number(beforeSummaryOrCount) || 0, firstCourse: "", firstTeacher: "" };
  let lastSignature = "";
  let stableCount = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    await sleep(interval);
    const processing = isQueryProcessing(queryDocument);
    const summary = getResultDebugSummary(queryDocument);
    const signature = getQuerySummarySignature(summary);
    await appendDebugLog({
      courseName,
      message: `调试：等待结果稳定 第${attempt}次 rows=${summary.rowCount} 首行=${summary.firstCourse}${processing ? " (加载中)" : ""}`
    });

    if (processing) {
      lastSignature = "";
      stableCount = 0;
      continue;
    }

    if (signature === lastSignature) {
      stableCount += 1;
    } else {
      lastSignature = signature;
      stableCount = 1;
    }

    if (isQueryRowsReady({ beforeSummary, currentSummary: summary, targetCourseName: courseName, stableCount, processing })) {
      return summary;
    }
  }

  return getResultDebugSummary(queryDocument);
}

async function queryCourse(course, rootDocument = document, timing = getSelectionTiming()) {
  const queryDocument = getBottomCourseListDocument() || (rootDocument === document ? rootDocument : rootDocument);
  const listWindow = getBottomCourseListWindow() || queryDocument.defaultView;
  const courseInput = queryDocument.querySelector(HNU_PAGE.selectors.courseSearch);
  const teacherInput = queryDocument.querySelector(HNU_PAGE.selectors.teacherSearch);
  const queryButton = findButtonByText(queryDocument, "查询");
  if (!courseInput || !teacherInput) {
    throw new Error("当前页面不是可查询的选课列表页");
  }

  const setLikeUser = (input, value) => {
    input.focus();
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    input.blur();
  };

  setLikeUser(courseInput, course.courseName);
  setLikeUser(teacherInput, course.teacher || "");

  if (listWindow.$) {
    listWindow.$("#kcxx").val(course.courseName);
    listWindow.$("#skls").val(course.teacher || "");
  }

  const beforeSummary = getResultDebugSummary(queryDocument);
  const buttonInfo = queryButton
    ? `${queryButton.tagName.toLowerCase()}:${normalizeText(queryButton.value || queryButton.innerText || queryButton.textContent || "无文本")}:${queryButton.getAttribute("onclick") || "无onclick"}`
    : "无";
  await appendDebugLog({
    courseName: course.courseName,
    message: `调试：查询前 kcxx=${courseInput.value || "空"} skls=${teacherInput.value || "空"} jqKcxx=${listWindow.$ ? listWindow.$("#kcxx").val() : "无jq"} 行数=${beforeSummary.rowCount} 首行=${beforeSummary.firstCourse} 按钮=${buttonInfo} 函数=${typeof listWindow?.queryKxkcList}`
  });

  const triggerType = triggerQuerySubmit(queryDocument, listWindow, queryButton, courseInput);

  await sleep(timing.queryWait + 500);
  const afterSummary = await waitForQueryRows(queryDocument, beforeSummary, course.courseName);
  await appendDebugLog({
    courseName: course.courseName,
    message: `调试：查询后 触发=${triggerType} kcxx=${courseInput.value || "空"} skls=${teacherInput.value || "空"} 行数=${afterSummary.rowCount} 首行=${afterSummary.firstCourse} 首师=${afterSummary.firstTeacher || "空"}`
  });
  return parseCourseRows(queryDocument);
}

function findConfirmedSelectedRow(rows, course) {
  return rows.find(row => courseMatchesSnapshot(row, course) && row.actionText === "退课");
}

function collectRetryableCourses(courses = [], scope = "all") {
  return normalizeSnapshotCourses(courses)
    .filter(course => scope === "all" ? true : (course.courseType || "required") === scope)
    .filter(contentResultStateHelpers.shouldRetryCourse);
}

async function confirmCourseSelection(course, courseListDocument, timing) {
  const rows = await queryCourse(course, courseListDocument, timing);
  return findConfirmedSelectedRow(rows, course);
}

function consumeLatestPageAlert(maxAge = 8000) {
  const alertInfo = HNU_RUNTIME.pageAlert;
  HNU_RUNTIME.pageAlert = null;
  if (!alertInfo) return null;
  if (Date.now() - alertInfo.time > maxAge) return null;
  return alertInfo.message;
}

function consumeLatestSelectionRequest(maxAge = 8000) {
  const requestInfo = HNU_RUNTIME.selectionRequest;
  HNU_RUNTIME.selectionRequest = null;
  if (!requestInfo) return null;
  if (Date.now() - requestInfo.time > maxAge) return null;
  return requestInfo;
}

function isSelectionOperationUrl(url = "") {
  return /\/xsxkkc\/.+Oper(?:\?|$)/.test(String(url || ""));
}

function parseSelectionResponseText(responseText = "") {
  try {
    return JSON.parse(responseText);
  } catch (_error) {
    return null;
  }
}

async function refindSelectableActionLink(course, courseListDocument, timing) {
  const rows = await queryCourse(course, courseListDocument, timing);
  const selectable = rows.filter(row => courseMatchesSnapshot(row, course)).filter(isSelectable);
  return selectable.length === 1 ? selectable[0].actionLink : null;
}

async function triggerSelectionOnce(course, courseType, courseListDocument) {
  HNU_RUNTIME.pageAlert = null;
  HNU_RUNTIME.selectionRequest = null;
  setAutoAlertAccept(true, courseListDocument.defaultView || window);
  const actionTrigger = await triggerSelectionAction(course.actionLink, courseListDocument.defaultView || window);
  await HnuStorage.appendLog({ level: "info", courseName: course.courseName, message: actionTrigger === "trusted-click"
    ? `已通过浏览器级真点击触发${getCourseTypeText(courseType)}页面原生“选课”，正在等待学校返回结果。`
    : actionTrigger.startsWith("function:")
      ? `浏览器级真点击失败，已回退调用${getCourseTypeText(courseType)}页面原生函数“${actionTrigger.slice("function:".length)}”，正在等待学校返回结果。`
      : `浏览器级真点击与函数回退均不可用，已退回脚本点击${getCourseTypeText(courseType)}页面原生“选课”，正在等待学校返回结果。` });
  return actionTrigger;
}

async function waitForSelectionSuccessSignal(course, courseListDocument, timing) {
  const start = Date.now();
  let lastAlert = null;
  let retried = false;
  let requestObserved = false;

  while (Date.now() - start < 8000) {
    const requestInfo = consumeLatestSelectionRequest();
    if (requestInfo && isSelectionOperationUrl(requestInfo.url)) {
      requestObserved = true;
      if (requestInfo.kind === "response") {
        const rev = parseSelectionResponseText(requestInfo.responseText);
        const message = String(rev?.message || "");
        if (rev?.success) {
          return { ok: true, source: "ajax", message: message || "学校接口返回 success=true" };
        }
        if (message.includes("此课程已选") || message.includes("课程已选")) {
          return { ok: true, source: "ajax-selected", message };
        }
        return { ok: false, source: "ajax", message: message || `学校接口返回失败（status=${requestInfo.status || 0}）` };
      }
    }

    const alertMessage = consumeLatestPageAlert();
    if (alertMessage) {
      lastAlert = alertMessage;
      if (alertMessage.includes("选课成功")) {
        return { ok: true, source: "alert", message: alertMessage };
      }
      if (alertMessage.includes("此课程已选") || alertMessage.includes("课程已选")) {
        return { ok: true, source: "alert-selected", message: alertMessage };
      }
      return { ok: false, source: "alert", message: alertMessage };
    }

    const confirmedRow = await confirmCourseSelection(course, courseListDocument, timing);
    if (confirmedRow) {
      return { ok: true, source: "row", message: "列表已刷新为退课" };
    }

    if (!retried && !requestObserved && Date.now() - start >= 3500) {
      const refreshedActionLink = await refindSelectableActionLink(course, courseListDocument, timing);
      if (!refreshedActionLink) {
        return { ok: false, source: "no-target", message: "首枪未确认发出请求，且补发前目标行已变化或不再唯一可选" };
      }
      retried = true;
      await HnuStorage.appendLog({ level: "warn", courseName: course.courseName, message: `首枪未确认发出请求，正在补发一次${getCourseTypeText(course.courseType || "required")}“选课”。` });
      await triggerSelectionOnce({ ...course, actionLink: refreshedActionLink }, course.courseType || "required", courseListDocument);
    }

    await sleep(500);
  }

  return { ok: false, source: retried ? "timeout-retried" : requestObserved ? "timeout-requested" : "timeout", message: lastAlert || (requestObserved ? "学校请求已发出，但在等待窗口内未收到明确成功回执" : "未收到成功弹框，也未看到列表刷新为退课") };
}

function findConfirmedSelectedRow(rows, course) {
  return rows.find(row => courseMatchesSnapshot(row, course) && row.actionText === "退课");
}

function collectRetryableCourses(courses = [], scope = "all") {
  return normalizeSnapshotCourses(courses)
    .filter(course => scope === "all" ? true : (course.courseType || "required") === scope)
    .filter(contentResultStateHelpers.shouldRetryCourse);
}

async function waitForCourseListSteady(courseType, timing) {
  const courseListDocument = getCourseListDocument(courseType);
  if (!courseListDocument) throw new Error(`未打开${getCourseTypeText(courseType)}列表页`);

  await HnuStorage.appendLog({
    level: "info",
    message: `首次进入${getCourseTypeText(courseType)}，先等待页面稳定后再开始第一门查询。`
  });
  await sleep(timing.queryWait);
  const stableSummary = await waitForQueryRows(courseListDocument, { rowCount: -1, firstCourse: "", firstTeacher: "" }, `${getCourseTypeText(courseType)}预热`, 6, 250);
  await HnuStorage.appendLog({
    level: "info",
    message: `预热完成：${getCourseTypeText(courseType)} rows=${stableSummary.rowCount} 首行=${stableSummary.firstCourse}`
  });
  return courseListDocument;
}

async function runCourseSelection(courses, rootDocument = document, options = {}) {
  if (HNU_RUNTIME.running && !options.resume) {
    throw new Error("选课任务正在运行，请勿重复点击。若需要停止，请先点“暂停”。");
  }

  const timing = getSelectionTiming();
  const scope = options.courseType || "all";
  const enabledCourses = normalizeSnapshotCourses(courses)
    .filter(course => course.enabled !== false)
    .filter(course => scope === "all" ? true : (course.courseType || "required") === scope)
    .filter(course => options.retryPass ? contentResultStateHelpers.shouldRetryCourse(course) : true);
  const runState = await getRunState();
  const startIndex = options.resume ? Math.min(runState.nextIndex || 0, enabledCourses.length) : 0;

  HNU_RUNTIME.running = true;
  HNU_RUNTIME.paused = false;
  await setRunState({
    running: true,
    paused: false,
    currentIndex: startIndex,
    nextIndex: startIndex,
    completedCount: startIndex,
    totalCount: enabledCourses.length,
    activeCourseType: scope,
    lastAction: options.resume ? "resume" : "run"
  });

  let latestCourses = normalizeSnapshotCourses(courses);
  const results = [];
  const succeededCourseNames = new Set();
  let activeTabCourseType = null;

  try {
    for (let index = startIndex; index < enabledCourses.length; index += 1) {
      if (!HNU_RUNTIME.running || HNU_RUNTIME.paused) {
        await setRunState({
          running: false,
          paused: true,
          currentIndex: index,
          nextIndex: Math.min(index + 1, enabledCourses.length),
          completedCount: index,
          totalCount: enabledCourses.length,
          lastAction: "paused"
        });
        break;
      }

      const course = enabledCourses[index];
      const courseType = course.courseType || "required";
      if (shouldSkipBackupCourse(course, succeededCourseNames)) {
        const message = "第一志愿已抢中，跳过保底备选";
        results.push({ courseName: course.courseName, status: "skipped", message });
        latestCourses = await markCourseResult(latestCourses, course.id, "warn", message);
        await HnuStorage.appendLog({ level: "info", courseName: course.courseName, message });
        await setRunState({ running: !HNU_RUNTIME.paused, paused: HNU_RUNTIME.paused, currentIndex: index, nextIndex: Math.min(index + 1, enabledCourses.length), completedCount: index + 1, totalCount: enabledCourses.length, lastAction: HNU_RUNTIME.paused ? "paused" : "processing" });
        if (!HNU_RUNTIME.paused) await sleep(timing.betweenWait);
        continue;
      }
      await setRunState({
        running: true,
        paused: false,
        currentIndex: index,
        nextIndex: index,
        completedCount: index,
        totalCount: enabledCourses.length,
        lastAction: "processing"
      });

      let courseListDocument = null;
      try {
        const needWarmup = activeTabCourseType !== courseType;
        const switched = await ensureCourseTypeTab(courseType);
        if (!switched) throw new Error(`未找到${getCourseTypeText(courseType)}入口`);
        courseListDocument = needWarmup
          ? await waitForCourseListSteady(courseType, timing)
          : getCourseListDocument(courseType);
        if (!courseListDocument) throw new Error(`未打开${getCourseTypeText(courseType)}列表页`);
        activeTabCourseType = courseType;
        await HnuStorage.appendLog({ level: "info", courseName: course.courseName, message: `开始查询（${createCourseTypeMessage(courseType)} / 稳定模式）` });
        const rows = await queryCourse(course, courseListDocument, timing);
        const matchDetails = rows.map(row => ({
          row,
          explain: explainCourseMatch(row, course)
        }));
        const matches = matchDetails.filter(item => item.explain.matched).map(item => item.row);
        const selectable = matches.filter(isSelectable);
        await appendDebugLog({
          courseName: course.courseName,
          message: `调试：解析结果 rows=${rows.length} matches=${matches.length} selectable=${selectable.length} 目标教师=${course.teacher || "空"} 目标时间=${course.timeText || "空"}`
        });

        if (!matches.length || !selectable.length || selectable.length > 1) {
          const detailLogs = matchDetails.slice(0, 6).map((item, detailIndex) => {
            const { row, explain } = item;
            return `候选${detailIndex + 1} 课名=${row.courseName || "空"} 教师=${row.teacher || "空"} 时间=${row.timeText || "空"} 操作=${row.actionText || "空"} 余量=${row.remaining || "空"} 匹配=[名:${explain.nameMatches ? "Y" : "N"},师:${explain.teacherMatches ? "Y" : "N"},组:${explain.groupMatches ? "Y" : "N"},时:${explain.timeMatches ? "Y" : "N"},周:${explain.weeksMatches ? "Y" : "N"}] 可选=${isSelectable(row) ? "Y" : "N"}`;
          });
          for (const detailLog of detailLogs) {
            await appendDebugLog({
              courseName: course.courseName,
              message: `调试：${detailLog}`
            });
          }
        }

        if (selectable.length === 1) {
          selectable[0].row.scrollIntoView({ block: "center" });
          selectable[0].row.classList.add("hnu-picker-highlight");
          await triggerSelectionOnce({ ...course, actionLink: selectable[0].actionLink }, courseType, courseListDocument);
          const successSignal = await waitForSelectionSuccessSignal({ ...course, actionLink: selectable[0].actionLink }, courseListDocument, timing);
          setAutoAlertAccept(false, courseListDocument.defaultView || window);
          if (successSignal.ok) {
            const successMessage = successSignal.source === "ajax"
              ? "学校接口已返回选课成功"
              : successSignal.source === "ajax-selected"
                ? "学校接口提示此课程已选"
                : successSignal.source === "alert"
                  ? "已收到选课成功弹框并确认"
                  : successSignal.source === "alert-selected"
                    ? "学校提示此课程已选"
                    : "列表已刷新为退课";
            results.push({ courseName: course.courseName, status: "success", message: successMessage });
            succeededCourseNames.add(normalizeCourseName(course.courseName));
            latestCourses = await markCourseResult(latestCourses, course.id, "success", successMessage);
            await HnuStorage.appendLog({ level: "success", courseName: course.courseName, message: successSignal.source === "ajax"
              ? `学校接口已明确返回成功：${successSignal.message || "success=true"}`
              : successSignal.source === "ajax-selected"
                ? `学校接口提示该课程已选，按已完成处理`
                : successSignal.source === "alert"
                  ? `已收到${getCourseTypeText(courseType)}“选课成功”提示，并自动确认`
                  : successSignal.source === "alert-selected"
                    ? `学校提示该课程已选，按已完成处理`
                    : `唯一匹配，已验证在${getCourseTypeText(courseType)}中选课成功` });
          } else {
            const warnMessage = successSignal.source === "ajax"
              ? `学校接口返回失败：${successSignal.message}`
              : successSignal.source === "no-target"
                ? successSignal.message
                : successSignal.source === "timeout-requested"
                  ? "学校请求已发出，但等待窗口内未收到明确成功回执"
                  : "已点击选课，但未收到成功信号";
            results.push({ courseName: course.courseName, status: "unconfirmed", message: warnMessage });
            latestCourses = await markCourseResult(latestCourses, course.id, "warn", warnMessage);
            await HnuStorage.appendLog({ level: "warn", courseName: course.courseName, message: successSignal.source === "alert"
              ? `学校返回提示：${successSignal.message}`
              : successSignal.source === "ajax"
                ? `学校接口返回失败：${successSignal.message}`
                : successSignal.source === "no-target"
                  ? successSignal.message
                  : successSignal.source === "timeout-requested"
                    ? `学校请求已发出，但等待窗口内未收到明确成功回执；本轮不再补发，以避免重复触发风控`
                    : `已点击${getCourseTypeText(courseType)}中的“选课”，但未收到成功弹框，也未确认列表刷新，请查看学校页面是否出现验证码或失败提示` });
          }
        } else if (selectable.length > 1) {
          results.push({ courseName: course.courseName, status: "skipped", message: "多个可选匹配项，已跳过" });
          latestCourses = await markCourseResult(latestCourses, course.id, "warn", "多个可选匹配项，已跳过");
          await HnuStorage.appendLog({ level: "warn", courseName: course.courseName, message: `多个${getCourseTypeText(courseType)}可选匹配项，已跳过` });
        } else if (matches.length > 0) {
          const selectedRow = matches.find(row => row.actionText === "退课");
          const message = selectedRow
            ? "已识别为已选课程，未执行点击"
            : "匹配到课程，但当前不可选";
          results.push({ courseName: course.courseName, status: "skipped", message });
          latestCourses = await markCourseResult(latestCourses, course.id, "warn", message);
          await HnuStorage.appendLog({ level: "warn", courseName: course.courseName, message: selectedRow ? `已识别为${getCourseTypeText(courseType)}已选课程，未执行点击` : `匹配到${getCourseTypeText(courseType)}记录，但当前不可选` });
        } else {
          results.push({ courseName: course.courseName, status: "missing", message: "未找到匹配课程" });
          latestCourses = await markCourseResult(latestCourses, course.id, "error", "未找到匹配课程");
          await HnuStorage.appendLog({ level: "error", courseName: course.courseName, message: `未在${getCourseTypeText(courseType)}中找到匹配课程` });
        }
      } catch (error) {
        setAutoAlertAccept(false, courseListDocument?.defaultView || window);
        results.push({ courseName: course.courseName, status: "error", message: error.message });
        latestCourses = await markCourseResult(latestCourses, course.id, "error", error.message);
        await HnuStorage.appendLog({ level: "error", courseName: course.courseName, message: error.message });
      }

      await setRunState({
        running: true,
        paused: false,
        currentIndex: index,
        nextIndex: Math.min(index + 1, enabledCourses.length),
        completedCount: index + 1,
        totalCount: enabledCourses.length,
        lastAction: "processing"
      });
      await sleep(timing.betweenWait);
    }

    const finalRunState = await getRunState();
    if (!finalRunState.paused) {
      await setRunState({
        running: false,
        paused: false,
        currentIndex: enabledCourses.length - 1,
        nextIndex: enabledCourses.length,
        completedCount: enabledCourses.length,
        totalCount: enabledCourses.length,
        lastAction: "completed"
      });
    }

    return results;
  } finally {
    HNU_RUNTIME.running = false;
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    if (message.type === "HNU_GET_FRAME_KIND") {
      sendResponse({ ok: true, frameKind: HnuPage.getCurrentFrameKind(), url: location.href });
      return;
    }

    if (message.type === "HNU_GET_ENVIRONMENT_DIAGNOSTICS") {
      sendResponse({ ok: true, diagnostics: getEnvironmentDiagnostics() });
      return;
    }

    if (message.type === "HNU_AUTO_NAVIGATE") {
      sendResponse({ ok: true, result: await autoNavigateToSelectionCenter() });
      return;
    }

    if (message.type === "HNU_SHOW_FLOAT_PANEL") {
      ensureFloatPanel();
      const panel = document.querySelector("#hnu-picker-float");
      if (panel) panel.style.display = "";
      await chrome.storage.local.set({ "hnuCoursePicker.floatVisible": true });
      await renderFloatPanelSteps();
      sendResponse({ ok: true, visible: true });
      return;
    }

    if (message.type === "HNU_GET_FLOAT_PANEL_STATE") {
      const panel = document.querySelector("#hnu-picker-float");
      sendResponse({ ok: true, visible: Boolean(panel && panel.style.display !== "none") });
      return;
    }

    if (message.type === "HNU_SET_FLOAT_PANEL_VISIBLE") {
      ensureFloatPanel();
      const panel = document.querySelector("#hnu-picker-float");
      const visible = Boolean(message.visible);
      if (panel) panel.style.display = visible ? "" : "none";
      await chrome.storage.local.set({ "hnuCoursePicker.floatVisible": visible });
      if (visible) await renderFloatPanelSteps();
      sendResponse({ ok: true, visible });
      return;
    }

    if (message.type === "HNU_SAVE_SNAPSHOT") {
      const scheduleDocument = getScheduleDocument();
      if (!scheduleDocument) throw new Error("请先进入选课中心或临时入口并点击进入选课");
      sendResponse({ ok: true, snapshot: await saveCurrentScheduleSnapshot() });
      return;
    }

    if (message.type === "HNU_PARSE_ROWS") {
      const listDocument = getCourseListDocument();
      sendResponse({ ok: true, rows: listDocument ? parseCourseRows(listDocument).map(({ row, actionLink, ...rest }) => rest) : [] });
      return;
    }

    if (message.type === "HNU_RUN_SELECTION") {
      const snapshot = await HnuStorage.get(HNU_STORAGE_KEYS.snapshot);
      const courseType = message.courseType || "all";
      if (!snapshot?.courses?.length) throw new Error("还没有保存课表快照");
      sendResponse({ ok: true, results: await runCourseSelection(snapshot.courses, document, { courseType }) });
      return;
    }

    if (message.type === "HNU_RESUME_SELECTION") {
      const snapshot = await HnuStorage.get(HNU_STORAGE_KEYS.snapshot);
      const runState = await getRunState();
      if (!snapshot?.courses?.length) throw new Error("还没有保存课表快照");
      sendResponse({ ok: true, results: await runCourseSelection(snapshot.courses, document, { resume: true, courseType: runState.activeCourseType || "all" }) });
      return;
    }

    if (message.type === "HNU_RETRY_FAILED_SELECTION") {
      const snapshot = await HnuStorage.get(HNU_STORAGE_KEYS.snapshot);
      const courseType = message.courseType || "all";
      if (!snapshot?.courses?.length) throw new Error("还没有保存课表快照");
      const retryCourses = collectRetryableCourses(snapshot.courses, courseType);
      if (!retryCourses.length) {
        sendResponse({ ok: true, results: [], retried: 0 });
        return;
      }
      await HnuStorage.appendLog({ level: "warn", message: `手动补跑失败项：准备重试 ${retryCourses.length} 个任务。` });
      sendResponse({ ok: true, results: await runCourseSelection(snapshot.courses, document, { courseType, retryPass: true }), retried: retryCourses.length });
      return;
    }

    if (message.type === "HNU_UPDATE_SNAPSHOT_COURSES") {
      sendResponse({ ok: true, snapshot: await saveSnapshotCourses(message.courses || []) });
      return;
    }

    if (message.type === "HNU_GET_RUN_STATE") {
      sendResponse({ ok: true, runState: await getRunState() });
      return;
    }

    if (message.type === "HNU_RESET_RUN_STATE") {
      HNU_RUNTIME.paused = false;
      HNU_RUNTIME.running = false;
      await HnuStorage.set(HNU_STORAGE_KEYS.runState, {
        running: false,
        paused: false,
        currentIndex: -1,
        nextIndex: 0,
        completedCount: 0,
        totalCount: 0,
        lastAction: "idle"
      });
      sendResponse({ ok: true });
      return;
    }

    if (message.type === "HNU_PAUSE") {
      HNU_RUNTIME.paused = true;
      HNU_RUNTIME.running = false;
      await setRunState({ running: false, paused: true, lastAction: "paused" });
      sendResponse({ ok: true });
    }
  })().catch(error => sendResponse({ ok: false, error: error.message }));
  return true;
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  if (changes[HNU_STORAGE_KEYS.snapshot]) {
    const refreshDocument = doc => doc?.querySelectorAll?.("[data-hnu-add-snapshot]").forEach(button => {
      const snapshot = changes[HNU_STORAGE_KEYS.snapshot].newValue;
      const courses = snapshot?.courses || [];
      const item = button.__hnuCourseRow;
      const matchedCourse = courses.find(course => buildCourseIdentityKey(course) === buildCourseIdentityKey(item));
      const role = matchedCourse ? window.HnuResultState.getSnapshotCourseRole(matchedCourse, courses) : "absent";
      button.dataset.hnuSnapshotRole = role;
      button.textContent = role === "first-choice" ? "第一志愿·已在快照" : role === "backup" ? "保底占位·已在快照" : role === "schedule" ? "已在课表快照" : "加入快照";
      button.style.backgroundColor = role === "first-choice" ? "#dbeafe" : role === "backup" ? "#fef3c7" : role === "schedule" ? "#f1f5f9" : "";
      button.style.color = role === "first-choice" ? "#1d4ed8" : role === "backup" ? "#92400e" : role === "schedule" ? "#475569" : "";
    });
    refreshDocument(document);
    const frame = HnuPage.getBottomListFrame?.();
    if (frame) refreshDocument(frame.document);
  }
  if (!document.querySelector("#hnu-picker-float")) return;

  if (
    changes[HNU_STORAGE_KEYS.state]
    || changes[HNU_STORAGE_KEYS.snapshot]
    || changes[HNU_STORAGE_KEYS.logs]
    || changes[HNU_STORAGE_KEYS.runState]
  ) {
    renderFloatPanelSteps();
  }
});

ensureAlertBridge();
ensureFloatPanel();
observeCourseLists();

runPendingAutoNavigate().catch(error => {
  HnuStorage.appendLog({ level: "error", message: `自动进入选课中心失败：${error.message}` });
});
