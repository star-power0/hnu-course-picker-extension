const HNU_RUNTIME = {
  running: false,
  paused: false,
  navigating: false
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

async function updateFloatPanelStatus(text) {
  const panel = document.querySelector("#hnu-picker-float");
  const status = panel?.querySelector(".hnu-picker-status");
  if (status) status.textContent = text;
}

async function renderFloatPanelSteps() {
  const panel = document.querySelector("#hnu-picker-float");
  if (!panel) return;

  const [state, snapshot, logs] = await Promise.all([
    HnuStorage.get(HNU_STORAGE_KEYS.state, { steps: {} }),
    HnuStorage.get(HNU_STORAGE_KEYS.snapshot),
    HnuStorage.get(HNU_STORAGE_KEYS.logs, [])
  ]);

  const list = panel.querySelector(".hnu-picker-steps");
  if (list) {
    list.innerHTML = HNU_STEPS.map((text, index) => {
      const status = state.steps?.[index + 1] || "waiting";
      const icon = status === "success" ? "✓" : status === "error" ? "!" : index + 1;
      return `<li class="hnu-picker-step hnu-picker-step-${status}"><span class="hnu-picker-step-index">${icon}</span><span>${text}</span></li>`;
    }).join("");
  }

  const snapshotInfo = panel.querySelector(".hnu-picker-snapshot");
  if (snapshotInfo) {
    snapshotInfo.textContent = snapshot?.courses?.length
      ? `快照：${snapshot.courses.length} 门 / ${snapshot.createdAt ? new Date(snapshot.createdAt).toLocaleString() : "已保存"}`
      : "快照：暂无";
  }

  const logsInfo = panel.querySelector(".hnu-picker-logs");
  if (logsInfo) {
    logsInfo.textContent = logs.length
      ? logs.slice(0, 3).map(log => `[${log.level || "info"}] ${log.courseName || ""} ${log.message || ""}`.trim()).join("\n")
      : "暂无日志";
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
      <p class="hnu-picker-snapshot">快照：暂无</p>
      <pre class="hnu-picker-logs">暂无日志</pre>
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

function getCourseListDocument() {
  return getDocumentByPath(HNU_PAGE.paths.required) || getDocumentByPath(HNU_PAGE.paths.elective);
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
  await Promise.all([
    HnuStorage.remove(HNU_STORAGE_KEYS.state),
    HnuStorage.remove(HNU_STORAGE_KEYS.snapshot),
    HnuStorage.remove(HNU_STORAGE_KEYS.logs),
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
        const title = normalizeText(card.querySelector(HNU_PAGE.selectors.scheduleTitle)?.innerText || "");
        const teacherLine = Array.from(card.querySelectorAll("span"))
          .map(span => normalizeText(span.innerText))
          .find(text => text.startsWith("教师"));
        if (!title || !teacherLine) return;

        courses.push({
          id: crypto.randomUUID(),
          courseName: normalizeCourseName(title),
          rawCourseName: title,
          group: extractGroup(title),
          teacher: parseTeacher(teacherLine),
          weekday: getWeekdayFromIndex(dayIndex),
          period,
          timeText: `${getWeekdayFromIndex(dayIndex)} ${period}`,
          enabled: true
        });
      });
    });
  });

  return dedupeSnapshot(courses);
}

function dedupeSnapshot(courses) {
  const seen = new Set();
  return courses.filter(course => {
    const key = [course.courseName, course.teacher, course.weekday, course.period, course.group].join("|");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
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
    version: 1,
    createdAt: new Date().toISOString(),
    sourceUrl: location.href,
    courses
  };
  await HnuStorage.set(HNU_STORAGE_KEYS.snapshot, snapshot);
  await HnuStorage.appendLog({ level: "info", message: `保存课表快照：${courses.length} 门` });
  return snapshot;
}

function getSelectionTiming(mode = "safe") {
  return mode === "fast"
    ? { queryWait: 800, clickWait: 600, betweenWait: 300 }
    : { queryWait: 1500, clickWait: 1200, betweenWait: 800 };
}

async function queryCourse(course, rootDocument = document, timing = getSelectionTiming()) {
  const courseInput = rootDocument.querySelector(HNU_PAGE.selectors.courseSearch);
  const teacherInput = rootDocument.querySelector(HNU_PAGE.selectors.teacherSearch);
  const listWindow = rootDocument.defaultView;
  if (!courseInput || !teacherInput || typeof listWindow.queryKxkcList !== "function") {
    throw new Error("当前页面不是可查询的选课列表页");
  }

  courseInput.value = course.courseName;
  teacherInput.value = course.teacher || "";
  courseInput.dispatchEvent(new Event("input", { bubbles: true }));
  teacherInput.dispatchEvent(new Event("input", { bubbles: true }));
  listWindow.queryKxkcList();
  await sleep(timing.queryWait);
  return parseCourseRows(rootDocument);
}

async function runCourseSelection(courses, rootDocument = document) {
  if (HNU_RUNTIME.running) {
    throw new Error("选课任务正在运行，请勿重复点击。若需要停止，请先点“暂停”。");
  }

  const mode = await HnuStorage.get(HNU_STORAGE_KEYS.selectionMode, "safe");
  const timing = getSelectionTiming(mode);

  HNU_RUNTIME.running = true;
  HNU_RUNTIME.paused = false;
  const results = [];

  try {
    for (const course of courses.filter(item => item.enabled !== false)) {
      if (!HNU_RUNTIME.running || HNU_RUNTIME.paused) break;

      try {
        await HnuStorage.appendLog({ level: "info", courseName: course.courseName, message: `开始查询（${mode === "fast" ? "快速" : "稳妥"}模式）` });
        const rows = await queryCourse(course, rootDocument, timing);
        const matches = rows.filter(row => courseMatchesSnapshot(row, course));
        const selectable = matches.filter(isSelectable);

        if (selectable.length === 1) {
          selectable[0].row.scrollIntoView({ block: "center" });
          selectable[0].row.classList.add("hnu-picker-highlight");
          selectable[0].actionLink.click();
          results.push({ courseName: course.courseName, status: "clicked", message: "已点击页面原生“选课”。若出现验证码或确认框，请手动完成；插件不会自动处理验证码。" });
          await HnuStorage.appendLog({ level: "success", courseName: course.courseName, message: "唯一匹配，已点击页面原生“选课”" });
          await sleep(timing.clickWait);
        } else if (selectable.length > 1) {
          results.push({ courseName: course.courseName, status: "paused", message: "多个可选匹配项，已暂停" });
          await HnuStorage.appendLog({ level: "warn", courseName: course.courseName, message: "多个可选匹配项，暂停" });
          HNU_RUNTIME.paused = true;
          break;
        } else if (matches.length > 0) {
          results.push({ courseName: course.courseName, status: "skipped", message: "找到匹配项但不可选或已选" });
          await HnuStorage.appendLog({ level: "warn", courseName: course.courseName, message: "匹配项不可选或已选" });
        } else {
          results.push({ courseName: course.courseName, status: "missing", message: "未找到匹配课程" });
          await HnuStorage.appendLog({ level: "error", courseName: course.courseName, message: "未找到匹配课程" });
        }
      } catch (error) {
        results.push({ courseName: course.courseName, status: "error", message: error.message });
        await HnuStorage.appendLog({ level: "error", courseName: course.courseName, message: error.message });
      }

      await sleep(timing.betweenWait);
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
      const listDocument = getCourseListDocument();
      if (!snapshot?.courses?.length) throw new Error("还没有保存课表快照");
      if (!listDocument) throw new Error("请先打开必修选课或选修选课列表页");
      sendResponse({ ok: true, results: await runCourseSelection(snapshot.courses, listDocument) });
      return;
    }

    if (message.type === "HNU_PAUSE") {
      HNU_RUNTIME.paused = true;
      HNU_RUNTIME.running = false;
      sendResponse({ ok: true });
    }
  })().catch(error => sendResponse({ ok: false, error: error.message }));
  return true;
});

ensureFloatPanel();

runPendingAutoNavigate().catch(error => {
  HnuStorage.appendLog({ level: "error", message: `自动进入选课中心失败：${error.message}` });
});
