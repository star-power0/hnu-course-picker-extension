function normalizeText(value) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .replace(/[：:]/g, ":")
    .trim();
}

function normalizeCourseName(value) {
  return normalizeText(value).replace(/\(分组\d+\)|（分组\d+）/g, "");
}

function extractGroup(value) {
  const match = normalizeText(value).match(/[（(](分组\d+)[）)]/);
  return match ? match[1] : "";
}

function parseTeacher(value) {
  return normalizeText(value).replace(/^教师:/, "");
}

function includesLoose(source, target) {
  const sourceText = normalizeText(source);
  const targetText = normalizeText(target);
  return !targetText || sourceText.includes(targetText) || targetText.includes(sourceText);
}

function courseMatchesSnapshot(row, snapshot) {
  const rowCourseName = normalizeCourseName(row.courseName);
  const snapshotCourseName = normalizeCourseName(snapshot.courseName);
  const nameMatches = rowCourseName === snapshotCourseName || includesLoose(rowCourseName, snapshotCourseName);
  const teacherMatches = includesLoose(row.teacher, snapshot.teacher);
  const groupMatches = !snapshot.group || includesLoose(row.group, snapshot.group) || includesLoose(row.courseName, snapshot.group);
  const timeMatches = snapshot.weekday && snapshot.period
    ? includesLoose(row.timeText, snapshot.weekday) && includesLoose(row.timeText, snapshot.period)
    : includesLoose(row.timeText, snapshot.timeText);
  const weeksMatches = !snapshot.weeksText || includesLoose(row.timeText, snapshot.weeksText) || includesLoose(row.courseName, snapshot.weeksText);

  return nameMatches && teacherMatches && groupMatches && timeMatches && weeksMatches;
}

function isSelectable(row) {
  return row.actionText === "选课" && Number(row.remaining || 0) > 0;
}
