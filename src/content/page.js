const HNU_PAGE = {
  officialUrl: "https://jxgl.hainanu.edu.cn/jsxsd/",
  paths: {
    roundList: "/xsxk/xklc_list",
    selectMain: "/xsxk/newXsxkzx",
    table: "/xsxk/selectTable",
    bottom: "/xsxk/selectBottom",
    required: "/xsxkkc/getBxxkxx",
    elective: "/xsxkkc/getXxxk",
    publicElective: "/xsxkkc/getGgxxkxk"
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

function getCurrentFrameKind() {
  if (isHnuPath(HNU_PAGE.paths.table)) return "schedule";
  if (isHnuPath(HNU_PAGE.paths.required)) return "requiredCourses";
  if (isHnuPath(HNU_PAGE.paths.elective)) return "electiveCourses";
  if (isHnuPath(HNU_PAGE.paths.publicElective)) return "publicCourses";
  if (isHnuPath(HNU_PAGE.paths.bottom)) return "selectBottom";
  if (isHnuPath(HNU_PAGE.paths.selectMain)) return "selectMain";
  if (isHnuPath(HNU_PAGE.paths.roundList)) return "roundList";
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
