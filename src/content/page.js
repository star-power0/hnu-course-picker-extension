const HNU_PAGE = {
  officialUrl: "https://jxgl.hainanu.edu.cn/jsxsd/",
  paths: {
    entrySelect: "/framework/xsrkxz.htmlx",
    roundList: "/xsxk/xklc_list",
    selectMain: "/xsxk/newXsxkzx",
    table: "/xsxk/selectTable",
    bottom: "/xsxk/selectBottom",
    required: "/xsxkkc/getBxxkxx",
    elective: "/xsxkkc/getXxxk",
    publicElective: "/xsxkkc/getGgxxk"
  },
  selectors: {
    scheduleTable: "table.display",
    scheduleCard: ".table-class",
    scheduleTitle: ".title-p",
    courseSearch: "#kcxx",
    teacherSearch: "#skls",
    resultTable: "#dataView",
    resultContainer: "#mainDiv"
  }
};

function isHnuPath(path) {
  return location.href.includes(path);
}

function findFrameInDocument(rootDocument, path) {
  const frames = Array.from(rootDocument.querySelectorAll("iframe"));
  for (const frame of frames) {
    try {
      const childDocument = frame.contentDocument;
      if (!childDocument) continue;
      if (childDocument.location.href.includes(path) || frame.src.includes(path)) return frame;
      const nested = findFrameInDocument(childDocument, path);
      if (nested) return nested;
    } catch (_error) {
      // Cross-origin frames are ignored.
    }
  }
  return null;
}

function findNestedFrame(path) {
  return findFrameInDocument(document, path);
}

function getCurrentFrameKind(targetDocument = document) {
  let href = "";
  try { href = targetDocument.location.href; } catch (_error) { href = ""; }
  const matches = path => href.includes(path);
  if (matches(HNU_PAGE.paths.entrySelect)) return "entrySelect";
  if (matches(HNU_PAGE.paths.table)) return "schedule";
  if (matches(HNU_PAGE.paths.required)) return "requiredCourses";
  if (matches(HNU_PAGE.paths.elective)) return "electiveCourses";
  if (matches(HNU_PAGE.paths.publicElective)) return "publicCourses";
  if (matches(HNU_PAGE.paths.bottom)) {
    const activeFrame = targetDocument.querySelector("iframe#selectTable");
    const activeHref = activeFrame?.contentDocument?.location?.href || "";
    if (activeHref.includes(HNU_PAGE.paths.elective)) return "electiveCourses";
    if (activeHref.includes(HNU_PAGE.paths.publicElective)) return "publicCourses";
    if (activeHref.includes(HNU_PAGE.paths.required)) return "requiredCourses";
    const activeTab = targetDocument.querySelector("li.layui-this")?.innerText || "";
    if (/公选|公共选修/.test(activeTab)) return "publicCourses";
    if (/选修/.test(activeTab)) return "electiveCourses";
    if (/必修/.test(activeTab)) return "requiredCourses";
    return "selectBottom";
  }
  if (matches(HNU_PAGE.paths.selectMain)) return "selectMain";
  if (matches(HNU_PAGE.paths.roundList)) return "roundList";
  return "unknown";
}

function getSelectBottomFrame() {
  return findNestedFrame(HNU_PAGE.paths.bottom);
}

function getNestedFrameById(rootDocument, frameId) {
  return rootDocument?.querySelector(`iframe#${frameId}`) || null;
}

function getBottomListFrame() {
  const bottomFrame = getSelectBottomFrame();
  const bottomDocument = bottomFrame?.contentDocument;
  if (!bottomDocument) return null;
  return getNestedFrameById(bottomDocument, "selectTable");
}

window.HnuPage = {
  config: HNU_PAGE,
  findNestedFrame,
  getCurrentFrameKind,
  getSelectBottomFrame,
  getBottomListFrame
};
