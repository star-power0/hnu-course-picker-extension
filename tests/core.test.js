const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.join(__dirname, "..");

function loadScript(relativePath) {
  const context = vm.createContext({
    console,
    window: {}
  });
  const source = fs.readFileSync(path.join(root, relativePath), "utf8");
  vm.runInContext(source, context, { filename: relativePath });
  return context;
}

const matcher = loadScript("src/core/matcher.js");
const resultState = loadScript("src/core/result-state.js").window.HnuResultState;

test("course matching uses name, teacher, time and weeks", () => {
  const row = {
    courseName: "高等数学",
    teacher: "张三",
    group: "",
    timeText: "周一 1-2节 1-16周"
  };
  const snapshot = {
    courseName: "高等数学",
    teacher: "张三",
    group: "",
    weekday: "周一",
    period: "1-2",
    timeText: "周一 1-2",
    weeksText: "1-16周"
  };

  assert.equal(matcher.courseMatchesSnapshot(row, snapshot), true);
  assert.equal(matcher.explainCourseMatch(row, snapshot).matched, true);
});

test("course categories do not collapse into a false match", () => {
  const row = {
    courseName: "高等数学实验",
    teacher: "张三",
    group: "",
    timeText: "周一 1-2节"
  };
  const snapshot = {
    courseName: "高等数学",
    teacher: "张三",
    group: "",
    weekday: "周一",
    period: "1-2",
    timeText: "周一 1-2"
  };

  assert.equal(matcher.courseMatchesSnapshot(row, snapshot), false);
});

test("only a positive remaining count makes a row selectable", () => {
  assert.equal(matcher.isSelectable({ actionText: "选课", remaining: "2" }), true);
  assert.equal(matcher.isSelectable({ actionText: "选课", remaining: "0" }), false);
  assert.equal(matcher.isSelectable({ actionText: "退课", remaining: "2" }), false);
});

test("result summary and manual retry rules remain stable", () => {
  const summary = resultState.summarizeCourseResults([
    { lastResult: "success" },
    { lastResult: "warn" },
    { lastResult: "error" },
    {}
  ]);

  assert.equal(summary.waiting, 1);
  assert.equal(summary.success, 1);
  assert.equal(summary.warn, 1);
  assert.equal(summary.error, 1);
  assert.equal(resultState.shouldRetryCourse({ lastResult: "error" }), true);
  assert.equal(resultState.shouldRetryCourse({ lastResult: "success", lastMessage: "完成" }), false);
  assert.equal(resultState.getRetryableCount([
    { lastResult: "error" },
    { lastResult: "success" },
    { lastMessage: "未找到匹配课程" }
  ]), 2);
});

test("course type resolves accurately from selection results and card fallback", () => {
  const selectionRows = [
    { courseName: "自动化仪表", teacher: "张玲", courseAttr: "选修" },
    { courseName: "现代控制理论", teacher: "唐荣年,李创,钱呈", courseAttr: "必修" },
    { courseName: "计算机控制技术[课内实验][分组03]", teacher: "王良顺", courseAttr: "必修" },
    { courseName: "影视剧作赏析", teacher: "孙玥", courseAttr: "公选" }
  ];

  assert.equal(
    matcher.resolveCourseTypeFromSelectionResults({ courseName: "自动化仪表", teacher: "张玲" }, selectionRows),
    "elective"
  );
  assert.equal(
    matcher.resolveCourseTypeFromSelectionResults({ courseName: "现代控制理论", teacher: "钱呈" }, selectionRows),
    "required"
  );
  assert.equal(
    matcher.resolveCourseTypeFromSelectionResults({ courseName: "计算机控制技术[课内实验]", group: "分组03", teacher: "王良顺" }, selectionRows),
    "required"
  );
  assert.equal(
    matcher.resolveCourseTypeFromSelectionResults({ courseName: "影视剧作赏析", teacher: "孙玥" }, selectionRows),
    "public"
  );

  assert.equal(matcher.inferCourseTypeFromCardClass("table-class color-bixiu", 1), "required");
  assert.equal(matcher.inferCourseTypeFromCardClass("table-class ", 1), "elective");
  assert.equal(matcher.inferCourseTypeFromCardClass("table-class ", 2), "");
});

test("resaving snapshot preserves manual courseType, enabled and order", () => {
  const previous = [
    { id: "c1", courseName: "自动化仪表", teacher: "张玲", group: "", courseType: "public", courseTypeManual: true, enabled: false, order: 2 },
    { id: "c2", courseName: "现代控制理论", teacher: "钱呈", group: "", courseType: "required", courseTypeManual: false, enabled: true, order: 0 }
  ];
  const rescanned = [
    { id: "new1", courseName: "现代控制理论", teacher: "钱呈", group: "", courseType: "required" },
    { id: "new2", courseName: "自动化仪表", teacher: "张玲", group: "", courseType: "elective" }
  ];

  const merged = matcher.applyCourseSnapshotPreferences(rescanned, previous).sort((a, b) => a.order - b.order);
  assert.equal(merged[0].id, "c2");
  assert.equal(merged[0].courseType, "required");
  assert.equal(merged[1].id, "c1");
  assert.equal(merged[1].courseType, "public");
  assert.equal(merged[1].courseTypeManual, true);
  assert.equal(merged[1].enabled, false);
});

test("query stabilization rejects stale rows from the previous course", () => {
  const prevCourse = { rowCount: 1, firstCourse: "过程控制系统", firstTeacher: "王良顺" };
  const nextCourseSameCount = { rowCount: 1, firstCourse: "现代控制理论", firstTeacher: "唐荣年,李创,钱呈" };

  assert.equal(matcher.isQueryRowsReady({
    beforeSummary: prevCourse,
    currentSummary: prevCourse,
    targetCourseName: "现代控制理论",
    stableCount: 3,
    processing: false
  }), false);

  assert.equal(matcher.isQueryRowsReady({
    beforeSummary: prevCourse,
    currentSummary: nextCourseSameCount,
    targetCourseName: "现代控制理论",
    stableCount: 2,
    processing: true
  }), false);

  assert.equal(matcher.isQueryRowsReady({
    beforeSummary: prevCourse,
    currentSummary: nextCourseSameCount,
    targetCourseName: "现代控制理论",
    stableCount: 2,
    processing: false
  }), true);

  assert.equal(matcher.isQueryRowsReady({
    beforeSummary: prevCourse,
    currentSummary: prevCourse,
    targetCourseName: "过程控制系统",
    stableCount: 3,
    processing: false
  }), true);
});
