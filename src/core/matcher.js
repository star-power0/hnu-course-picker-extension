function normalizeText(value) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .replace(/[：:]/g, ":")
    .trim();
}

function normalizeCourseName(value) {
  return normalizeText(value).replace(/\(分组\d+\)|（分组\d+）/g, "");
}

function stripCourseCategorySuffix(value) {
  return normalizeCourseName(value).replace(/(实验|实习|上机|课程设计|综合设计)$/g, "");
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
  const weeksMatches = !snapshot.weeksText || includesLoose(row.timeText, snapshot.weeksText) || includesLoose(row.courseName, snapshot.weeksText);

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
  const weeksMatches = !snapshot.weeksText || includesLoose(row.timeText, snapshot.weeksText) || includesLoose(row.courseName, snapshot.weeksText);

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
