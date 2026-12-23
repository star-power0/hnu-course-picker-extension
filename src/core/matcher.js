function normalizeText(value) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .replace(/[：:]/g, ":")
    .trim();
}

function normalizeCourseName(value) {
  return normalizeText(value).replace(/[（(\[【]分组\d+[）)\]】]/g, "");
}

function stripCourseCategorySuffix(value) {
  return normalizeCourseName(value).replace(/(实验|实习|上机|课程设计|综合设计)$/g, "");
}

function extractGroup(value) {
  const match = normalizeText(value).match(/[（(\[【](分组\d+)[）)\]】]/);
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

function extractWeekdayIndex(value) {
  const text = normalizeText(value);
  const chineseMatch = text.match(/(?:星期|周)([一二三四五六日天])/);
  if (chineseMatch) {
    return "一二三四五六日天".indexOf(chineseMatch[1]) + 1;
  }
  const digitMatch = text.match(/(?:星期|周)([1-7])/);
  return digitMatch ? Number(digitMatch[1]) : 0;
}

function extractPrimaryPeriodRanges(value) {
  const text = normalizeText(value);
  const directMatch = text.match(/(?:星期|周)[一二三四五六日天1-7]\s*(\d+\s*-\s*\d+|\d+)/);
  if (directMatch) {
    const token = directMatch[1].replace(/\s+/g, "");
    if (token.includes("-")) {
      const [startText, endText] = token.split("-");
      return [{ start: Number(startText), end: Number(endText) }];
    }
    return [{ start: Number(token), end: Number(token) }];
  }

  if (text.includes("大节")) {
    const numbers = (text.match(/\d+/g) || []).map(Number);
    if (numbers.length >= 2) {
      return [{ start: Math.min(...numbers), end: Math.max(...numbers) }];
    }
    if (numbers.length === 1) {
      return [{ start: numbers[0], end: numbers[0] }];
    }
  }

  return [];
}

function splitTimeSlots(value) {
  const text = normalizeText(value);
  const marker = /(?:星期|周)[一二三四五六日天1-7]/g;
  const matches = Array.from(text.matchAll(marker));
  if (!matches.length) return [text].filter(Boolean);

  return matches.map((match, index) => {
    const start = match.index;
    const end = index + 1 < matches.length ? matches[index + 1].index : text.length;
    return text.slice(start, end).trim();
  }).filter(Boolean);
}

function rangesOverlap(left, right) {
  return left.start <= right.end && right.start <= left.end;
}

function matchesTime(rowTimeText, targetTimeText) {
  const targetWeekday = extractWeekdayIndex(targetTimeText);
  const targetRanges = extractPrimaryPeriodRanges(targetTimeText);
  const slots = splitTimeSlots(rowTimeText);

  return slots.some(slot => {
    const slotWeekday = extractWeekdayIndex(slot);
    if (targetWeekday && slotWeekday && targetWeekday !== slotWeekday) return false;
    if (!targetRanges.length) return includesLoose(slot, targetTimeText);

    const slotRanges = extractPrimaryPeriodRanges(slot);
    return slotRanges.some(slotRange => targetRanges.some(targetRange => rangesOverlap(slotRange, targetRange)));
  });
}

function matchesWeeks(rowTimeText, courseName, weeksText) {
  if (!weeksText) return true;
  const requiredWeeks = normalizeText(weeksText).split(/[\/／;；,，]+/).map(normalizeText).filter(Boolean);
  return requiredWeeks.every(week => includesLoose(rowTimeText, week) || includesLoose(courseName, week));
}

function courseMatchesSnapshot(row, snapshot) {
  const rowCourseName = normalizeCourseName(row.courseName);
  const snapshotCourseName = normalizeCourseName(snapshot.courseName);
  const rowBaseCourseName = stripCourseCategorySuffix(row.courseName);
  const snapshotBaseCourseName = stripCourseCategorySuffix(snapshot.courseName);
  const exactNameMatches = rowCourseName === snapshotCourseName;
  const categoryAligned = rowCourseName === rowBaseCourseName && snapshotCourseName === snapshotBaseCourseName
    || rowCourseName !== rowBaseCourseName && snapshotCourseName !== snapshotBaseCourseName;
  const baseNameMatches = rowBaseCourseName === snapshotBaseCourseName;
  const looseNameMatches = includesLoose(rowCourseName, snapshotCourseName) && categoryAligned;
  const nameMatches = exactNameMatches || (baseNameMatches && looseNameMatches);
  const teacherMatches = includesLoose(row.teacher, snapshot.teacher);
  const groupMatches = !snapshot.group || includesLoose(row.group, snapshot.group) || includesLoose(row.courseName, snapshot.group);
  const targetTimeText = snapshot.weekday && snapshot.period
    ? `${snapshot.weekday} ${snapshot.period}`
    : snapshot.timeText;
  const timeMatches = matchesTime(row.timeText, targetTimeText);
  const weeksMatches = matchesWeeks(row.timeText, row.courseName, snapshot.weeksText);

  return nameMatches && teacherMatches && groupMatches && timeMatches && weeksMatches;
}

function explainCourseMatch(row, snapshot) {
  const rowCourseName = normalizeCourseName(row.courseName);
  const snapshotCourseName = normalizeCourseName(snapshot.courseName);
  const rowBaseCourseName = stripCourseCategorySuffix(row.courseName);
  const snapshotBaseCourseName = stripCourseCategorySuffix(snapshot.courseName);
  const exactNameMatches = rowCourseName === snapshotCourseName;
  const categoryAligned = rowCourseName === rowBaseCourseName && snapshotCourseName === snapshotBaseCourseName
    || rowCourseName !== rowBaseCourseName && snapshotCourseName !== snapshotBaseCourseName;
  const baseNameMatches = rowBaseCourseName === snapshotBaseCourseName;
  const looseNameMatches = includesLoose(rowCourseName, snapshotCourseName) && categoryAligned;
  const nameMatches = exactNameMatches || (baseNameMatches && looseNameMatches);
  const teacherMatches = includesLoose(row.teacher, snapshot.teacher);
  const groupMatches = !snapshot.group || includesLoose(row.group, snapshot.group) || includesLoose(row.courseName, snapshot.group);
  const targetTimeText = snapshot.weekday && snapshot.period
    ? `${snapshot.weekday} ${snapshot.period}`
    : snapshot.timeText;
  const timeMatches = matchesTime(row.timeText, targetTimeText);
  const weeksMatches = matchesWeeks(row.timeText, row.courseName, snapshot.weeksText);

  return {
    matched: nameMatches && teacherMatches && groupMatches && timeMatches && weeksMatches,
    nameMatches,
    teacherMatches,
    groupMatches,
    timeMatches,
    weeksMatches,
    rowCourseName,
    snapshotCourseName
  };
}

function isSelectable(row) {
  return row.actionText === "选课" && Number(row.remaining || 0) > 0;
}

function mapCourseAttributeToType(attributeText = "") {
  const text = normalizeText(attributeText);
  if (!text) return "";
  if (text.includes("公选") || text.includes("公共选修") || text.includes("通识") || text.includes("任选")) {
    return "public";
  }
  if (text.includes("必修")) return "required";
  if (text.includes("选修") || text.includes("限选")) return "elective";
  return "";
}

function inferCourseTypeFromCardClass(className = "", entryCount = 1) {
  const text = String(className || "");
  if (text.includes("color-bixiu")) return "required";
  if (text.includes("color-xuanxiu") || text.includes("color-xianxuan")) return "elective";
  if (text.includes("color-gongxuan") || text.includes("color-renxuan")) return "public";
  // In HNU selectTable, standalone elective cards omit any color-* class.
  if (entryCount === 1 && !/color-/.test(text)) return "elective";
  return "";
}

function resolveCourseTypeFromSelectionResults(course, selectionRows = []) {
  const targetName = normalizeCourseName(course?.courseName || "");
  if (!targetName) return "";

  const targetGroup = normalizeText(course?.group || extractGroup(course?.rawCourseName || ""));
  const targetTeacher = normalizeText(course?.teacher || "");

  const nameMatches = selectionRows.filter(row => {
    const rowName = normalizeCourseName(row.courseName || "");
    const mapped = mapCourseAttributeToType(row.courseAttr || row.courseType || "");
    return mapped && rowName === targetName;
  });
  if (!nameMatches.length) return "";

  const groupMatches = targetGroup
    ? nameMatches.filter(row => {
      const rowGroup = normalizeText(row.group || extractGroup(row.courseName || ""));
      return !rowGroup || rowGroup === targetGroup;
    })
    : nameMatches;
  const pool = groupMatches.length ? groupMatches : nameMatches;

  const teacherMatches = targetTeacher
    ? pool.filter(row => includesLoose(row.teacher, targetTeacher))
    : pool;
  const finalPool = teacherMatches.length ? teacherMatches : pool;
  const resolvedTypes = Array.from(new Set(
    finalPool.map(row => mapCourseAttributeToType(row.courseAttr || row.courseType || "")).filter(Boolean)
  ));

  if (resolvedTypes.length === 1) return resolvedTypes[0];
  return teacherMatches.length ? (resolvedTypes[0] || "") : "";
}

function buildCourseIdentityKey(course = {}) {
  return [
    normalizeCourseName(course.courseName),
    normalizeText(course.teacher),
    normalizeText(course.group)
  ].join("|");
}

function courseListRowToSnapshotCourse(row = {}, courseType = "required", order = 0) {
  const timeSlots = splitTimeSlots(row.timeText || "").map(timeText => {
    const weekdayIndex = extractWeekdayIndex(timeText);
    const periodRange = extractPrimaryPeriodRanges(timeText)[0];
    const weeksMatch = timeText.match(/\d+\s*[-~至]\s*\d+\s*周/);
    return {
      weekday: weekdayIndex ? `星期${"一二三四五六日"[weekdayIndex - 1]}` : "",
      period: periodRange ? `${periodRange.start}-${periodRange.end}` : "",
      timeText,
      weeksText: weeksMatch ? weeksMatch[0].replace(/\s+/g, "") : ""
    };
  });
  const firstSlot = timeSlots[0] || {};
  const timeKey = normalizeText(firstSlot.weekday && firstSlot.period ? `${firstSlot.weekday}-${firstSlot.period}` : row.timeText || "");
  return {
    id: row.id || `list-${row.code || normalizeCourseName(row.courseName)}-${normalizeText(row.teacher)}${timeKey ? `-${timeKey}` : ""}`,
    code: normalizeText(row.code),
    courseName: normalizeCourseName(row.courseName),
    rawCourseName: row.courseName || "",
    group: row.group || extractGroup(row.courseName || ""),
    teacher: parseTeacher(row.teacher || ""),
    weekday: firstSlot.weekday || "",
    period: firstSlot.period || "",
    timeText: timeSlots.map(slot => slot.timeText).filter(Boolean).join(" / "),
    weeksText: timeSlots.map(slot => slot.weeksText).filter(Boolean).join(" / "),
    timeSlots,
    courseType,
    courseTypeManual: false,
    enabled: true,
    order,
    lastResult: "waiting",
    lastMessage: "未开始",
    source: "course-list"
  };
}

function isSameSnapshotCandidate(left = {}, right = {}) {
  if (buildCourseIdentityKey(left) !== buildCourseIdentityKey(right)) return false;
  const leftTime = normalizeText(left.timeText || "");
  const rightTime = normalizeText(right.timeText || "");
  if (!leftTime || !rightTime) return true;
  if (leftTime === rightTime) return true;
  const leftTarget = left.weekday && left.period ? `${left.weekday} ${left.period}` : leftTime;
  const rightTarget = right.weekday && right.period ? `${right.weekday} ${right.period}` : rightTime;
  return matchesTime(leftTime, rightTarget) && matchesTime(rightTime, leftTarget);
}

function findMatchingSnapshotCourse(row = {}, courses = []) {
  const rowHasTime = Boolean(normalizeText(row.timeText || ""));
  const matchesCourse = course => {
    if (rowHasTime && (normalizeText(course.timeText || "") || (course.weekday && course.period))) {
      return courseMatchesSnapshot(row, course);
    }
    const sameName = normalizeCourseName(row.courseName) === normalizeCourseName(course.courseName);
    const groupOk = !course.group || includesLoose(row.group, course.group) || includesLoose(row.courseName, course.group);
    const teacherOk = includesLoose(row.teacher, course.teacher);
    return sameName && groupOk && teacherOk;
  };

  const preferred = courses.filter(course => course.source === "course-list" || course.source === "manual");
  const others = courses.filter(course => course.source !== "course-list" && course.source !== "manual");
  return preferred.find(matchesCourse) || others.find(matchesCourse) || null;
}

function insertCourseWithPriority(courses = [], candidate = {}) {
  if (courses.some(course => isSameSnapshotCandidate(course, candidate))) return courses;
  const next = courses.slice();
  const name = normalizeCourseName(candidate.courseName);
  const backupIndex = next.findIndex(course => normalizeCourseName(course.courseName) === name);
  next.splice(backupIndex < 0 ? next.length : backupIndex, 0, candidate);
  return next.map((course, order) => ({ ...course, order }));
}

function shouldSkipBackupCourse(course = {}, succeededCourseNames = new Set()) {
  return succeededCourseNames.has(normalizeCourseName(course.courseName));
}

function applyCourseSnapshotPreferences(courses = [], previousCourses = []) {
  const prevByKey = new Map();
  previousCourses.forEach((prev, idx) => {
    const key = buildCourseIdentityKey(prev);
    if (key && !prevByKey.has(key)) {
      prevByKey.set(key, { ...prev, _prevIndex: Number.isFinite(prev.order) ? prev.order : idx });
    }
  });

  const merged = courses.map((course, idx) => {
    const prev = prevByKey.get(buildCourseIdentityKey(course));
    if (!prev) {
      return {
        ...course,
        source: course.source || "schedule",
        order: previousCourses.length + idx
      };
    }

    const keepManualType = Boolean(prev.courseTypeManual && prev.courseType);
    return {
      ...course,
      id: prev.id || course.id,
      code: course.code || prev.code,
      source: prev.source || course.source || "schedule",
      enabled: prev.enabled !== false,
      order: prev._prevIndex,
      courseType: keepManualType ? prev.courseType : (course.courseType || prev.courseType || "required"),
      courseTypeManual: keepManualType,
      lastResult: prev.lastResult || course.lastResult || "waiting",
      lastMessage: prev.lastMessage || course.lastMessage || "未开始"
    };
  }).concat(previousCourses.filter(prev => ["course-list", "manual"].includes(prev.source || "schedule")
    && !courses.some(course => buildCourseIdentityKey(course) === buildCourseIdentityKey(prev)))
    .map((course, idx) => ({ ...course, source: course.source || "schedule", order: courses.length + idx })));
  for (const previous of previousCourses.filter(course => ["course-list", "manual"].includes(course.source || "schedule"))) {
    const currentIndex = merged.findIndex(course => buildCourseIdentityKey(course) === buildCourseIdentityKey(previous));
    if (currentIndex < 0) continue;
    const [preferred] = merged.splice(currentIndex, 1);
    const sameNameIndex = merged.findIndex(course => normalizeCourseName(course.courseName) === normalizeCourseName(preferred.courseName));
    if (sameNameIndex >= 0) merged.splice(sameNameIndex, 0, preferred);
    else merged.splice(currentIndex, 0, preferred);
  }
  return merged.map((course, order) => ({ ...course, order }));
}

function getQuerySummarySignature(summary = {}) {
  return [
    Number(summary.rowCount) || 0,
    normalizeCourseName(summary.firstCourse || ""),
    normalizeText(summary.firstTeacher || "")
  ].join("|");
}

function isQueryRowsReady({ beforeSummary = {}, currentSummary = {}, targetCourseName = "", stableCount = 0, processing = false } = {}) {
  if (processing) return false;

  const currentCount = Number(currentSummary.rowCount) || 0;
  const beforeCount = Number(beforeSummary.rowCount) || 0;
  const changedFromBefore = getQuerySummarySignature(currentSummary) !== getQuerySummarySignature(beforeSummary);

  if (changedFromBefore && stableCount >= 2) return true;
  if (currentCount === 0 && beforeCount === 0 && stableCount >= 3) return true;

  if (!changedFromBefore && currentCount > 0) {
    const targetNorm = normalizeCourseName(targetCourseName);
    const firstNorm = normalizeCourseName(currentSummary.firstCourse || "");
    const sameCourseName = Boolean(targetNorm && firstNorm && (firstNorm === targetNorm || includesLoose(firstNorm, targetNorm)));
    return sameCourseName && stableCount >= 3;
  }

  return false;
}
