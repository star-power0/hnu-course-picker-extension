function summarizeCourseResults(courses = []) {
  return courses.reduce((summary, course) => {
    const key = course.lastResult || "waiting";
    summary[key] = (summary[key] || 0) + 1;
    return summary;
  }, { waiting: 0, success: 0, warn: 0, error: 0 });
}

function formatResultSummary(summary = {}, prefix = "结果") {
  return `${prefix}：成功 ${summary.success || 0} / 警告 ${summary.warn || 0} / 失败 ${summary.error || 0}`;
}

function shouldRetryCourse(course) {
  const message = String(course?.lastMessage || "");
  return course?.lastResult === "error"
    || message.includes("未验证为成功")
    || message.includes("未收到成功信号")
    || message.includes("未找到匹配课程")
    || message.includes("未收到明确成功回执");
}

function getRetryableCount(courses = []) {
  return courses.filter(shouldRetryCourse).length;
}

function getSnapshotCourseRole(course, allCourses = []) {
  if (course?.source === "course-list" || course?.source === "manual") return "first-choice";
  const normalizeName = value => String(value || "")
    .replace(/[（(\[【]分组\d+[）)\]】]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const courseName = normalizeName(course?.courseName);
  if (courseName && allCourses.some(other => other !== course
    && (other?.source === "course-list" || other?.source === "manual")
    && normalizeName(other?.courseName) === courseName)) return "backup";
  return "schedule";
}

window.HnuResultState = {
  summarizeCourseResults,
  formatResultSummary,
  shouldRetryCourse,
  getRetryableCount,
  getSnapshotCourseRole
};
