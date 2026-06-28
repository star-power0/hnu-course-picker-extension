const HNU_RUNTIME = {
  running: false,
  paused: false,
  navigating: false
};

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
  "进入正修选课中心",
  "进入选课轮次",
  "保存课表快照",
  "按快照正式选课"
];

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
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
    courseType: partial.courseType || "required",
    enabled: partial.enabled !== false,
    order: Number.isFinite(partial.order) ? partial.order : index,
    lastResult: partial.lastResult || "waiting",
    lastMessage: partial.lastMessage || "未开始"
  };
}

function normalizeSnapshotCourses(courses = []) {
  return courses
    .map((course, index) => createSnapshotCourse(course, index))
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
    ? logs.slice(0, 4).map(log => `
      <li class="hnu-picker-log hnu-picker-log-${log.level || "info"}">
        <span class="hnu-picker-log-badge">${getLogLabel(log.level || "info")}</span>
        <div class="hnu-picker-log-main">
          <div class="hnu-picker-log-title">${log.courseName || "系统"}</div>
          <div class="hnu-picker-log-message">${log.message || ""}</div>
        </div>
      </li>`).join("")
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

function getSelectionModeText(mode = "safe") {
  return mode === "fast" ? "快速模式" : "稳妥模式";
}

async function getSelectionMode() {
  return HnuStorage.get(HNU_STORAGE_KEYS.selectionMode, "safe");
}

async function toggleSelectionModeValue() {
  const current = await getSelectionMode();
  const next = current === "fast" ? "safe" : "fast";
  await HnuStorage.set(HNU_STORAGE_KEYS.selectionMode, next);
  return next;
}

async function updateFloatPanelStatus(text) {
  const panel = document.querySelector("#hnu-picker-float");
  const status = panel?.querySelector(".hnu-picker-status");
  if (status) status.textContent = text;
}

async function renderFloatPanelSteps() {
  const panel = document.querySelector("#hnu-picker-float");
  if (!panel) return;

  const [state, snapshot, logs, runState, mode] = await Promise.all([
    HnuStorage.get(HNU_STORAGE_KEYS.state, { steps: {} }),
    HnuStorage.get(HNU_STORAGE_KEYS.snapshot),
    HnuStorage.get(HNU_STORAGE_KEYS.logs, []),
    getRunState(),
    getSelectionMode()
  ]);

  const list = panel.querySelector(".hnu-picker-steps");
  if (list) {
    list.innerHTML = HNU_STEPS.map((text, index) => {
      const status = state.steps?.[index + 1] || "waiting";
      const icon = status === "success" ? "✓" : status === "error" ? "!" : index + 1;
      return `<li class="hnu-picker-step hnu-picker-step-${status}"><span class="hnu-picker-step-index">${icon}</span><span>${text}</span></li>`;
    }).join("");
  }

  const modeButton = panel.querySelector("[data-action='toggle-mode']");
  if (modeButton) {
    modeButton.textContent = getSelectionModeText(mode);
    modeButton.classList.toggle("is-fast", mode === "fast");
  }

  const progressInfo = panel.querySelector(".hnu-picker-progress");
  if (progressInfo) {
    const total = runState.totalCount || snapshot?.courses?.filter(course => course.enabled !== false).length || 0;
    const nextIndex = runState.nextIndex >= 0 ? runState.nextIndex + 1 : 0;
    const stateText = runState.running ? "运行中" : runState.paused ? "已暂停" : "待命";
    progressInfo.textContent = `模式：${getSelectionModeText(mode)} / 状态：${stateText} / 进度：${Math.min(runState.completedCount || 0, total)} / ${total}${runState.paused && total ? ` / 下次从第 ${Math.min(nextIndex + 1, total)} 门继续` : ""}`;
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
      <p class="hnu-picker-progress">模式：稳妥模式 / 状态：待命 / 进度：0 / 0</p>
      <div class="hnu-picker-mode-row">
        <button class="hnu-picker-button hnu-picker-mode-button" data-action="toggle-mode">稳妥模式</button>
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
        await resetRuntimeState();
        panel.remove();
        return;
      }
      if (action === "toggle-mode") {
        const mode = await toggleSelectionModeValue();
        await updateFloatPanelStatus(`已切换为${getSelectionModeText(mode)}`);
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
        await updateFloatPanelStatus(`继续完成：${results.length} 门`);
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
        await updateFloatPanelStatus(`执行完成：${results.length} 门`);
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

async function waitForCourseTypeDocument(courseType, timeout = 5000) {
  const start = Date.now();
  const targetLabel = HNU_COURSE_TYPES[courseType];
  while (Date.now() - start < timeout) {
    const bottomFrame = HnuPage.getSelectBottomFrame?.();
    const bottomDocument = bottomFrame?.contentDocument;
    const activeTab = bottomDocument?.querySelector("li.layui-this");
    const activeText = normalizeText(activeTab?.innerText || "");
    const listDocument = getCourseListDocument(courseType);
    if (activeText === targetLabel && listDocument?.querySelector(HNU_PAGE.selectors.courseSearch) && listDocument?.querySelector(HNU_PAGE.selectors.resultTable)) {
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
  const bottomFrame = HnuPage.getSelectBottomFrame?.();
  const bottomDocument = bottomFrame?.contentDocument;
  if (!bottomDocument) return false;

  const activeTab = bottomDocument.querySelector("li.layui-this");
  const activeText = normalizeText(activeTab?.innerText || "");
  if (activeText === targetLabel && getCourseListDocument(courseType)) {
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

function findClickableByText(rootDocument, text) {
  return Array.from(rootDocument.querySelectorAll("a, button, span, div, li"))
    .find(element => normalizeText(element.innerText || element.textContent || "") === text);
}

function findButtonByText(rootDocument, text) {
  return Array.from(rootDocument.querySelectorAll("a, button, input[type='button'], [onclick], span, div"))
    .find(element => normalizeText(element.innerText || element.value || element.textContent || "").includes(text));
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
      .filter(element => normalizeText(element.innerText || element.value || element.textContent || "").includes("进入选课"));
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

    await clickIfFound(document, "培养管理");
    await clickIfFound(document, "选课管理");
    result.centerOpened = await clickIfFound(document, "正修选课中心") || !!findDeepButtonByText("进入选课");
    await patchStep(3, result.centerOpened ? "success" : "error");

    await sleep(1800);
    if (hasEnteredSelectionRound()) {
      return markSelectionRoundReady(result, "已进入选课页面，可以保存快照或开始正式选课。");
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

async function runPendingAutoNavigate() {
  const result = await chrome.storage.local.get("hnuCoursePicker.autoNavigate");
  if (!result["hnuCoursePicker.autoNavigate"]) return;
  if (!location.href.includes("/framework/xsMainV.htmlx")) return;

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

function parseScheduleSnapshot(rootDocument = document) {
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
        entries.forEach(entry => {
          if (!entry.rawCourseName || !entry.teacher) return;
          courses.push({
            id: crypto.randomUUID(),
            courseName: normalizeCourseName(entry.rawCourseName),
            rawCourseName: entry.rawCourseName,
            group: extractGroup(entry.rawCourseName),
            teacher: entry.teacher,
            weeksText: entry.weeksText || "",
            weekday: getWeekdayFromIndex(dayIndex),
            period,
            timeText: `${getWeekdayFromIndex(dayIndex)} ${period}`,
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

  return Array.from(table.querySelectorAll("tbody tr")).map(row => {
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
}

async function saveCurrentScheduleSnapshot() {
  const scheduleDocument = getScheduleDocument();
  if (!scheduleDocument) throw new Error("未找到课表区域，请先进入正修选课中心并点击进入选课");

  const courses = parseScheduleSnapshot(scheduleDocument);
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
  await HnuStorage.appendLog({ level: "info", message: `保存课表快照：${courses.length} 门` });
  return snapshot;
}

function getSelectionTiming(mode = "safe") {
  return mode === "fast"
    ? { queryWait: 800, clickWait: 600, betweenWait: 300 }
    : { queryWait: 1500, clickWait: 1200, betweenWait: 800 };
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

async function queryCourse(course, rootDocument = document, timing = getSelectionTiming()) {
  const queryDocument = getBottomCourseListDocument() || (rootDocument === document ? rootDocument : rootDocument);
  const listWindow = getBottomCourseListWindow() || queryDocument.defaultView;
  const courseInput = queryDocument.querySelector(HNU_PAGE.selectors.courseSearch);
  const teacherInput = queryDocument.querySelector(HNU_PAGE.selectors.teacherSearch);
  const queryButton = findButtonByText(queryDocument, "查询") || findClickableByText(queryDocument, "查询");
  if (!courseInput || !teacherInput || (!queryButton && typeof listWindow?.queryKxkcList !== "function")) {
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
  await HnuStorage.appendLog({
    level: "info",
    courseName: course.courseName,
    message: `调试：查询前 kcxx=${courseInput.value || "空"} skls=${teacherInput.value || "空"} jqKcxx=${listWindow.$ ? listWindow.$("#kcxx").val() : "无jq"} 行数=${beforeSummary.rowCount} 首行=${beforeSummary.firstCourse} 按钮=${queryButton ? "有" : "无"} 函数=${typeof listWindow?.queryKxkcList}`
  });

  if (queryButton) {
    dispatchRealClick(getClickableElement(queryButton));
  } else {
    listWindow.queryKxkcList();
  }

  await sleep(timing.queryWait + (timing.betweenWait >= 800 ? 500 : 200));
  const afterSummary = getResultDebugSummary(queryDocument);
  await HnuStorage.appendLog({
    level: "info",
    courseName: course.courseName,
    message: `调试：查询后 kcxx=${courseInput.value || "空"} skls=${teacherInput.value || "空"} 行数=${afterSummary.rowCount} 首行=${afterSummary.firstCourse} 首师=${afterSummary.firstTeacher || "空"}`
  });
  return parseCourseRows(queryDocument);
}

async function runCourseSelection(courses, rootDocument = document, options = {}) {
  if (HNU_RUNTIME.running && !options.resume) {
    throw new Error("选课任务正在运行，请勿重复点击。若需要停止，请先点“暂停”。");
  }

  const mode = await getSelectionMode();
  const timing = getSelectionTiming(mode);
  const scope = options.courseType || "all";
  const enabledCourses = normalizeSnapshotCourses(courses)
    .filter(course => course.enabled !== false)
    .filter(course => scope === "all" ? true : (course.courseType || "required") === scope);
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
      await setRunState({
        running: true,
        paused: false,
        currentIndex: index,
        nextIndex: index,
        completedCount: index,
        totalCount: enabledCourses.length,
        lastAction: "processing"
      });

      try {
        const switched = await ensureCourseTypeTab(courseType);
        if (!switched) throw new Error(`未找到${getCourseTypeText(courseType)}入口`);
        const courseListDocument = getCourseListDocument(courseType);
        if (!courseListDocument) throw new Error(`未打开${getCourseTypeText(courseType)}列表页`);
        await HnuStorage.appendLog({ level: "info", courseName: course.courseName, message: `开始查询（${createCourseTypeMessage(courseType)} / ${mode === "fast" ? "快速" : "稳妥"}模式）` });
        const rows = await queryCourse(course, courseListDocument, timing);
        const matches = rows.filter(row => courseMatchesSnapshot(row, course));
        const selectable = matches.filter(isSelectable);
        await HnuStorage.appendLog({
          level: "info",
          courseName: course.courseName,
          message: `调试：解析结果 rows=${rows.length} matches=${matches.length} selectable=${selectable.length} 目标教师=${course.teacher || "空"} 目标时间=${course.timeText || "空"}`
        });

        if (selectable.length === 1) {
          selectable[0].row.scrollIntoView({ block: "center" });
          selectable[0].row.classList.add("hnu-picker-highlight");
          selectable[0].actionLink.click();
          results.push({ courseName: course.courseName, status: "clicked", message: "已点击页面原生“选课”。若出现验证码或确认框，请手动完成；插件不会自动处理验证码。" });
          latestCourses = await markCourseResult(latestCourses, course.id, "success", "已点击页面原生“选课”");
          await HnuStorage.appendLog({ level: "success", courseName: course.courseName, message: `唯一匹配，已在${getCourseTypeText(courseType)}中点击页面原生“选课”` });
          await sleep(timing.clickWait);
        } else if (selectable.length > 1) {
          results.push({ courseName: course.courseName, status: "skipped", message: "多个可选匹配项，已跳过" });
          latestCourses = await markCourseResult(latestCourses, course.id, "warn", "多个可选匹配项，已跳过");
          await HnuStorage.appendLog({ level: "warn", courseName: course.courseName, message: `多个${getCourseTypeText(courseType)}可选匹配项，已跳过` });
        } else if (matches.length > 0) {
          results.push({ courseName: course.courseName, status: "skipped", message: "找到匹配项但不可选或已选" });
          latestCourses = await markCourseResult(latestCourses, course.id, "warn", "匹配项不可选或已选");
          await HnuStorage.appendLog({ level: "warn", courseName: course.courseName, message: `匹配到${getCourseTypeText(courseType)}记录，但不可选或已选` });
        } else {
          results.push({ courseName: course.courseName, status: "missing", message: "未找到匹配课程" });
          latestCourses = await markCourseResult(latestCourses, course.id, "error", "未找到匹配课程");
          await HnuStorage.appendLog({ level: "error", courseName: course.courseName, message: `未在${getCourseTypeText(courseType)}中找到匹配课程` });
        }
      } catch (error) {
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

    if (message.type === "HNU_AUTO_NAVIGATE") {
      sendResponse({ ok: true, result: await autoNavigateToSelectionCenter() });
      return;
    }

    if (message.type === "HNU_SAVE_SNAPSHOT") {
      const scheduleDocument = getScheduleDocument();
      if (!scheduleDocument) throw new Error("请先进入正修选课中心并点击进入选课");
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

ensureFloatPanel();

runPendingAutoNavigate().catch(error => {
  HnuStorage.appendLog({ level: "error", message: `自动进入选课中心失败：${error.message}` });
});
