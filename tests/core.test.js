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

test("snapshot course role distinguishes first choices, backups and schedule courses", () => {
  assert.equal(resultState.getSnapshotCourseRole({ source: "course-list" }), "first-choice");
  assert.equal(resultState.getSnapshotCourseRole({ source: "manual" }), "first-choice");
  const firstChoice = { source: "course-list", courseName: "数据结构（分组02）" };
  assert.equal(resultState.getSnapshotCourseRole({ source: "schedule", courseName: "数据结构[分组01]" }, [firstChoice]), "backup");
  assert.equal(resultState.getSnapshotCourseRole({ courseName: "普通课表课程" }, []), "schedule");
  const unrelated = [{ source: "course-list", courseName: "自动化仪表" }];
  assert.equal(resultState.getSnapshotCourseRole({ source: "schedule", courseName: "检测技术[理论]" }, unrelated), "schedule");
  assert.equal(resultState.getSnapshotCourseRole({ source: "schedule", courseName: "检测技术[课内实践]" }, unrelated), "schedule");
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

test("course list rows become snapshot candidates even when full, and survive schedule resaves", () => {
  const candidate = matcher.courseListRowToSnapshotCourse({
    code: "CS101", courseName: "数据结构（分组02）", teacher: "教师:张三",
    group: "分组02", remaining: "0", actionText: "已满",
    timeText: "星期一 1-2节 1-16周；星期三 3-4节 1-16周"
  }, "elective");
  assert.equal(candidate.source, "course-list");
  assert.equal(candidate.code, "CS101");
  assert.equal(candidate.courseType, "elective");
  assert.equal(candidate.timeSlots.length, 2);
  const row = { courseName: candidate.courseName, teacher: candidate.teacher, group: candidate.group, timeText: candidate.timeText };
  assert.equal(matcher.courseMatchesSnapshot(row, candidate), true);
  assert.equal(matcher.explainCourseMatch(row, candidate).matched, true);

  const manual = { id: "m1", courseName: "手动课程", teacher: "李四", group: "", source: "manual", courseType: "required" };
  const merged = matcher.applyCourseSnapshotPreferences([{ id: "s1", courseName: "已选课程", teacher: "王五", group: "", courseType: "required" }], [candidate, manual]);
  assert.deepEqual(merged.map(course => course.id), ["s1", candidate.id, "m1"]);
  assert.equal(merged[1].source, "course-list");
  assert.equal(merged[2].source, "manual");
});

test("schedule resave deduplicates a list candidate and defaults legacy source", () => {
  const previous = [{ id: "list1", code: "CS101", courseName: "数据结构", teacher: "张三", group: "", source: "course-list", enabled: false }];
  const merged = matcher.applyCourseSnapshotPreferences([{ id: "schedule1", code: "CS101", courseName: "数据结构", teacher: "张三", group: "", courseType: "required" }], previous);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, "list1");
  assert.equal(merged[0].source, "course-list");
  assert.equal(merged[0].enabled, false);
  assert.equal(matcher.applyCourseSnapshotPreferences([{ courseName: "旧课程", teacher: "赵六", group: "" }], [])[0].source, "schedule");
});

test("course list priority stays ahead of same-name backups after a schedule resave", () => {
  const backup = { id: "backup", courseName: "数据结构", teacher: "王五", group: "", source: "schedule", order: 0 };
  const firstChoice = matcher.courseListRowToSnapshotCourse({ courseName: "数据结构", teacher: "张三" }, "elective");
  const inserted = matcher.insertCourseWithPriority([backup], firstChoice);
  assert.deepEqual(inserted.map(course => course.teacher), ["张三", "王五"]);
  const resaved = matcher.applyCourseSnapshotPreferences([backup], inserted);
  assert.deepEqual(resaved.map(course => course.teacher), ["张三", "王五"]);
  assert.equal(resaved[0].source, "course-list");
  assert.equal(resaved[1].source, "schedule");
});

test("same-name courses remain distinct and successful first choices skip only matching backups", () => {
  const backup = { courseName: "操作系统", teacher: "李四", group: "" };
  const theoretical = { courseName: "操作系统[理论]", teacher: "李四", group: "" };
  const practical = { courseName: "操作系统[课内实践]", teacher: "李四", group: "" };
  const succeeded = new Set([matcher.normalizeCourseName("操作系统")]);
  assert.equal(matcher.shouldSkipBackupCourse(backup, succeeded), true);
  assert.equal(matcher.shouldSkipBackupCourse(theoretical, succeeded), false);
  assert.equal(matcher.shouldSkipBackupCourse(practical, succeeded), false);
  assert.notEqual(matcher.buildCourseIdentityKey({ courseName: "操作系统", teacher: "张三" }), matcher.buildCourseIdentityKey({ courseName: "操作系统", teacher: "李四" }));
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

test("list button matching distinguishes time slots for the same teacher and matches partial teacher backups", () => {
  const rowTue = {
    code: "Q00015F",
    courseName: "形势与政策6",
    group: "",
    teacher: "韩云生,黄澜",
    timeText: "8周 星期二 9-10 9周 星期二 9-10"
  };
  const rowMon = {
    code: "Q00015F",
    courseName: "形势与政策6",
    group: "",
    teacher: "韩云生,黄澜",
    timeText: "8周 星期一 7-8 9周 星期一 7-8"
  };
  const rowThu = {
    code: "Q00015F",
    courseName: "形势与政策6",
    group: "",
    teacher: "王松锐,黄澜",
    timeText: "8周 星期四 7-8 9周 星期四 7-8"
  };

  const addedMon = matcher.courseListRowToSnapshotCourse(rowMon, "required", 0);
  const backupThu = {
    id: "sched-thu",
    courseName: "形势与政策6",
    group: "",
    teacher: "黄澜",
    weekday: "周四",
    period: "第四大节 (7、8小节)",
    timeText: "周四 第四大节 (7、8小节)",
    weeksText: "",
    source: "schedule",
    courseType: "required"
  };
  const snapshotCourses = [addedMon, backupThu];

  assert.equal(matcher.findMatchingSnapshotCourse(rowTue, snapshotCourses), null);
  assert.equal(matcher.findMatchingSnapshotCourse(rowMon, snapshotCourses)?.id, addedMon.id);
  assert.equal(matcher.findMatchingSnapshotCourse(rowThu, snapshotCourses)?.id, backupThu.id);

  // Adding the Tuesday class of the same teacher does not collide with the Monday class.
  const addedTue = matcher.courseListRowToSnapshotCourse(rowTue, "required", 0);
  const afterTue = matcher.insertCourseWithPriority(snapshotCourses, addedTue);
  assert.equal(afterTue.length, 3);
  assert.equal(matcher.insertCourseWithPriority(afterTue, addedMon).length, 3);
});
