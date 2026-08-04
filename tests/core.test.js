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
