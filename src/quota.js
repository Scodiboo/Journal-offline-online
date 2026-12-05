/**
 * ============================================================================
 * OJT DIGITAL JOURNAL — QUOTA CALCULATOR, ANALYTICS & SVG CHARTS
 * ============================================================================
 * Pure deterministic calculation helpers for hours, overtime/undertime,
 * working-day projections, "What if" simulations, streaks, badges, and SVG charts.
 */

export const BADGE_CATALOG = [
  { id: 'first_day', title: 'First Day', desc: 'Logged your very first OJT entry', icon: '01' },
  { id: 'hours_50', title: '50 Hours', desc: 'Reached 50 rendered OJT hours', icon: '50' },
  { id: 'hours_100', title: '100 Hours', desc: 'Crossed the 100-hour milestone', icon: '100' },
  { id: 'perfect_week', title: 'Perfect Week', desc: '5+ consecutive scheduled days Present/Remote', icon: '5D' },
  { id: 'halfway', title: 'Halfway', desc: 'Completed 50% of required OJT hours', icon: '50%' },
  { id: 'hours_250', title: '250 Hours', desc: 'Completed 250 hours of training', icon: '250' },
  { id: 'finished', title: 'Finished', desc: 'Completed 100% of required OJT hours', icon: '100%' }
];

export function todayISO() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function parseTimeToMinutes(hhmm) {
  if (!hhmm || !/^\d{2}:\d{2}$/.test(hhmm)) return null;
  const [h, m] = hhmm.split(':').map(Number);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

export function round2(num) {
  return Math.round((Number(num) || 0) * 100) / 100;
}

/**
 * Computes net hours, overtime, and undertime for a daily entry.
 */
export function computeHoursBreakdown(timeIn, timeOut, breakMinutes, scheduledDailyHours, attendanceType) {
  if (attendanceType === 'Absent' || attendanceType === 'Holiday') {
    return { valid: true, hours: 0, overtime: 0, undertime: 0, error: '' };
  }
  const start = parseTimeToMinutes(timeIn);
  const end = parseTimeToMinutes(timeOut);
  const brk = Math.max(0, Number(breakMinutes) || 0);

  if (start === null || end === null) {
    return { valid: false, hours: 0, overtime: 0, undertime: 0, error: 'Please enter both Time In and Time Out.' };
  }
  if (end <= start) {
    return { valid: false, hours: 0, overtime: 0, undertime: 0, error: 'Time Out must be after Time In.' };
  }
  const netMinutes = end - start - brk;
  if (netMinutes < 0) {
    return { valid: false, hours: 0, overtime: 0, undertime: 0, error: 'Break duration cannot exceed shift length.' };
  }
  const hours = round2(netMinutes / 60);
  const target = Math.max(0.5, Number(scheduledDailyHours) || 8);
  const expected = attendanceType === 'Half-day' ? round2(target / 2) : target;
  const overtime = hours > expected ? round2(hours - expected) : 0;
  const undertime = hours < expected ? round2(expected - hours) : 0;
  return { valid: true, hours, overtime, undertime, error: '' };
}

/**
 * Returns scheduled daily hours based on OJT settings.
 */
export function getScheduledDailyHours(settings) {
  const start = parseTimeToMinutes(settings?.time_in || '08:00');
  const end = parseTimeToMinutes(settings?.time_out || '17:00');
  const brk = Math.max(0, Number(settings?.lunch_minutes ?? 60));
  if (start === null || end === null || end <= start) return 8;
  return Math.max(1, round2((end - start - brk) / 60));
}

function addDaysISO(isoDate, days) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function getWeekday(isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun..6=Sat
}

function getWeekKey(isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() - day + 1); // Monday of that week
  return dt.toISOString().slice(0, 10);
}

/**
 * Master OJT quota, pace, what-if projection, streak, skills, and chart calculator.
 */
export function computeQuotaStats(rawEntries, settings, whatIf = { extraHours: 0, missedDays: 0 }) {
  const activeEntries = (rawEntries || [])
    .filter((e) => !e.deleted_at)
    .slice()
    .sort((a, b) => (a.entry_date > b.entry_date ? 1 : -1));

  const requiredHours = Math.max(1, Number(settings?.required_hours) || 486);
  const dailyHours = getScheduledDailyHours(settings);
  const workingDaysSet = new Set(Array.isArray(settings?.working_days) && settings.working_days.length ? settings.working_days : [1, 2, 3, 4, 5]);
  const holidayDatesSet = new Set((settings?.holidays || []).map((h) => (typeof h === 'string' ? h : h.date)));

  const entryByDate = new Map();
  let hoursRendered = 0;
  let totalOvertime = 0;
  let totalUndertime = 0;
  let daysRendered = 0;
  let presentLikeDays = 0;
  let absentDays = 0;
  const skillMap = new Map();
  const weekMap = new Map();

  for (const e of activeEntries) {
    entryByDate.set(e.entry_date, e);
    const hrs = Number(e.hours_worked) || 0;
    hoursRendered += hrs;
    totalOvertime += Number(e.overtime_hours) || 0;
    totalUndertime += Number(e.undertime_hours) || 0;

    if (e.attendance_type !== 'Absent' && e.attendance_type !== 'Holiday' && hrs > 0) {
      daysRendered += 1;
    }
    if (['Present', 'Late', 'Remote', 'Half-day'].includes(e.attendance_type)) {
      presentLikeDays += 1;
    } else if (e.attendance_type === 'Absent') {
      absentDays += 1;
    }

    const wk = getWeekKey(e.entry_date);
    weekMap.set(wk, round2((weekMap.get(wk) || 0) + hrs));

    for (const s of e.skills || []) {
      const clean = String(s).trim();
      if (clean) skillMap.set(clean, (skillMap.get(clean) || 0) + 1);
    }
  }

  hoursRendered = round2(hoursRendered);
  const simExtra = Math.max(0, Number(whatIf?.extraHours) || 0);
  const simMissed = Math.max(0, Math.floor(Number(whatIf?.missedDays) || 0));

  const effectiveRendered = round2(hoursRendered + simExtra);
  const hoursRemaining = Math.max(0, round2(requiredHours - effectiveRendered));
  const rawHoursRemaining = Math.max(0, round2(requiredHours - hoursRendered));
  const percentComplete = Math.min(100, round2((hoursRendered / requiredHours) * 100));
  const estimatedDaysRemaining = hoursRemaining === 0 ? 0 : Math.ceil(hoursRemaining / dailyHours);

  // Project finish date forward from today (or start_date if in the future)
  const today = todayISO();
  let cursor = settings?.start_date && settings.start_date > today ? settings.start_date : today;
  // If today already has an entry, start projecting from tomorrow
  if (entryByDate.has(cursor)) {
    cursor = addDaysISO(cursor, 1);
  }

  let workDaysToSimulate = estimatedDaysRemaining;
  let missedToSkip = simMissed;
  let estimatedFinishDate = hoursRemaining === 0 ? (activeEntries.at(-1)?.entry_date || today) : cursor;
  let guard = 0;

  while ((workDaysToSimulate > 0 || missedToSkip > 0) && guard < 1500) {
    guard += 1;
    const wd = getWeekday(cursor);
    const isWorkingDay = workingDaysSet.has(wd);
    const isHoliday = holidayDatesSet.has(cursor);
    const existing = entryByDate.get(cursor);
    const isLoggedAbsence = existing && (existing.attendance_type === 'Absent' || existing.attendance_type === 'Holiday');

    if (isWorkingDay && !isHoliday && !isLoggedAbsence && !existing) {
      if (missedToSkip > 0) {
        missedToSkip -= 1;
      } else {
        workDaysToSimulate -= 1;
        estimatedFinishDate = cursor;
      }
    }
    cursor = addDaysISO(cursor, 1);
  }

  // Count working days left until target_end_date
  const targetEnd = settings?.target_end_date || '';
  let workingDaysUntilTarget = 0;
  if (targetEnd && targetEnd >= today) {
    let scan = entryByDate.has(today) ? addDaysISO(today, 1) : today;
    let scanGuard = 0;
    while (scan <= targetEnd && scanGuard < 1500) {
      scanGuard += 1;
      const wd = getWeekday(scan);
      if (workingDaysSet.has(wd) && !holidayDatesSet.has(scan)) {
        const existing = entryByDate.get(scan);
        if (!existing || (existing.attendance_type !== 'Absent' && existing.attendance_type !== 'Holiday')) {
          workingDaysUntilTarget += 1;
        }
      }
      scan = addDaysISO(scan, 1);
    }
  }

  const hoursNeededPerDay =
    hoursRemaining === 0
      ? 0
      : workingDaysUntilTarget > 0
      ? round2(hoursRemaining / workingDaysUntilTarget)
      : round2(hoursRemaining);

  // Determine pace status
  let status = 'On Track';
  if (rawHoursRemaining <= 0) {
    status = 'Completed';
  } else if (targetEnd) {
    if (estimatedFinishDate < targetEnd && hoursNeededPerDay <= dailyHours * 0.92) {
      status = 'Ahead';
    } else if (estimatedFinishDate > targetEnd || hoursNeededPerDay > dailyHours * 1.08) {
      status = 'Behind';
    } else {
      status = 'On Track';
    }
  } else if (totalOvertime > totalUndertime + dailyHours) {
    status = 'Ahead';
  }

  // Attendance rate & streak calculation
  const totalAttendanceEvents = presentLikeDays + absentDays;
  const attendanceRate = totalAttendanceEvents > 0 ? round2((presentLikeDays / totalAttendanceEvents) * 100) : 100;

  let currentStreak = 0;
  let longestStreak = 0;
  let running = 0;
  for (const e of activeEntries) {
    if (['Present', 'Remote', 'Late', 'Half-day'].includes(e.attendance_type)) {
      running += 1;
      if (running > longestStreak) longestStreak = running;
    } else if (e.attendance_type === 'Absent') {
      running = 0;
    }
  }
  // Current streak counts backwards from most recent non-holiday entry
  for (let i = activeEntries.length - 1; i >= 0; i--) {
    const e = activeEntries[i];
    if (['Present', 'Remote', 'Late', 'Half-day'].includes(e.attendance_type)) {
      currentStreak += 1;
    } else if (e.attendance_type === 'Holiday') {
      continue;
    } else {
      break;
    }
  }

  // Weekly hours series (last 8 weeks)
  const weeklyHours = Array.from(weekMap.entries())
    .sort((a, b) => (a[0] > b[0] ? 1 : -1))
    .slice(-8)
    .map(([weekStart, hours]) => ({ weekStart, hours }));

  // Cumulative series (up to 16 points)
  let runningTotal = 0;
  const cumulativeRaw = activeEntries.map((e) => {
    runningTotal = round2(runningTotal + (Number(e.hours_worked) || 0));
    return { date: e.entry_date, hours: runningTotal };
  });
  const cumulativeSeries =
    cumulativeRaw.length > 20
      ? cumulativeRaw.filter((_, idx) => idx === 0 || idx === cumulativeRaw.length - 1 || idx % Math.ceil(cumulativeRaw.length / 18) === 0)
      : cumulativeRaw;

  // Skills frequency
  const skillCounts = Array.from(skillMap.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));

  // Badges earned
  const earnedBadgeIds = [];
  if (daysRendered >= 1) earnedBadgeIds.push('first_day');
  if (hoursRendered >= 50) earnedBadgeIds.push('hours_50');
  if (hoursRendered >= 100) earnedBadgeIds.push('hours_100');
  if (longestStreak >= 5) earnedBadgeIds.push('perfect_week');
  if (percentComplete >= 50) earnedBadgeIds.push('halfway');
  if (hoursRendered >= 250) earnedBadgeIds.push('hours_250');
  if (percentComplete >= 100) earnedBadgeIds.push('finished');

  return {
    requiredHours,
    dailyHours,
    hoursRendered,
    rawHoursRemaining,
    hoursRemaining,
    percentComplete,
    daysRendered,
    estimatedDaysRemaining,
    workingDaysUntilTarget,
    estimatedFinishDate,
    targetEndDate: targetEnd,
    hoursNeededPerDay,
    status,
    totalOvertime: round2(totalOvertime),
    totalUndertime: round2(totalUndertime),
    attendanceRate,
    currentStreak,
    longestStreak,
    weeklyHours,
    cumulativeSeries,
    skillCounts,
    earnedBadgeIds
  };
}

/**
 * Generates an inline SVG circular progress ring.
 */
export function renderProgressRingSvg(percent) {
  const p = Math.max(0, Math.min(100, Number(percent) || 0));
  const r = 46;
  const c = 2 * Math.PI * r;
  const offset = c - (p / 100) * c;
  return `
    <svg class="ring-svg" viewBox="0 0 112 112" width="112" height="112" aria-label="${p}% completed">
      <circle cx="56" cy="56" r="${r}" fill="none" stroke="var(--border-subtle)" stroke-width="10" />
      <circle cx="56" cy="56" r="${r}" fill="none" stroke="var(--accent)" stroke-width="10"
        stroke-linecap="round"
        stroke-dasharray="${c.toFixed(2)}"
        stroke-dashoffset="${offset.toFixed(2)}"
        transform="rotate(-90 56 56)" />
      <text x="56" y="54" text-anchor="middle" fill="var(--text-primary)" font-size="20" font-weight="700" class="tabular">${Math.round(p)}%</text>
      <text x="56" y="71" text-anchor="middle" fill="var(--text-muted)" font-size="10" font-weight="600">DONE</text>
    </svg>
  `;
}

/**
 * Generates an inline SVG bar chart for hours per week.
 */
export function renderWeeklyBarChartSvg(weeklyHours, weeklyTarget = 40) {
  if (!weeklyHours || weeklyHours.length === 0) {
    return `<div class="chart-empty">Log entries to see your weekly hours chart.</div>`;
  }
  const w = 340;
  const h = 156;
  const padL = 32;
  const padR = 12;
  const padT = 16;
  const padB = 28;
  const maxVal = Math.max(weeklyTarget, ...weeklyHours.map((d) => d.hours), 10);
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const slotW = plotW / weeklyHours.length;
  const barW = Math.min(28, slotW * 0.58);
  const targetY = padT + plotH - (weeklyTarget / maxVal) * plotH;

  const bars = weeklyHours
    .map((d, idx) => {
      const barH = (d.hours / maxVal) * plotH;
      const x = padL + idx * slotW + (slotW - barW) / 2;
      const y = padT + plotH - barH;
      const label = d.weekStart.slice(5); // MM-DD
      return `
        <g>
          <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(2, barH).toFixed(1)}" rx="4" fill="var(--accent)" opacity="0.9" />
          <text x="${(x + barW / 2).toFixed(1)}" y="${Math.max(11, y - 4).toFixed(1)}" text-anchor="middle" fill="var(--text-secondary)" font-size="9" font-weight="600">${d.hours}h</text>
          <text x="${(x + barW / 2).toFixed(1)}" y="${h - 8}" text-anchor="middle" fill="var(--text-muted)" font-size="9">${label}</text>
        </g>
      `;
    })
    .join('');

  return `
    <svg viewBox="0 0 ${w} ${h}" class="chart-svg" role="img" aria-label="Hours rendered per week">
      <line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="var(--border-subtle)" stroke-width="1" />
      <line x1="${padL}" y1="${targetY.toFixed(1)}" x2="${w - padR}" y2="${targetY.toFixed(1)}" stroke="var(--emerald)" stroke-dasharray="4 3" stroke-width="1.2" />
      <text x="${padL - 4}" y="${targetY.toFixed(1)}" text-anchor="end" dominant-baseline="middle" fill="var(--emerald)" font-size="8.5" font-weight="600">${weeklyTarget}h</text>
      ${bars}
    </svg>
  `;
}

/**
 * Generates an inline SVG line chart for cumulative progress toward required hours.
 */
export function renderCumulativeLineChartSvg(series, requiredHours) {
  if (!series || series.length === 0) {
    return `<div class="chart-empty">Your cumulative hours curve appears after your first log.</div>`;
  }
  const w = 340;
  const h = 156;
  const padL = 38;
  const padR = 14;
  const padT = 16;
  const padB = 28;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const maxY = Math.max(requiredHours, series[series.length - 1].hours, 10);

  const pts = series.map((pt, i) => {
    const x = series.length === 1 ? padL + plotW / 2 : padL + (i / (series.length - 1)) * plotW;
    const y = padT + plotH - (pt.hours / maxY) * plotH;
    return { x, y, ...pt };
  });

  const linePath = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
  const areaPath = `${linePath} L ${pts[pts.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${pts[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`;
  const reqY = padT + plotH - (requiredHours / maxY) * plotH;

  const dots = pts
    .map((p) => `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.2" fill="var(--surface)" stroke="var(--accent)" stroke-width="2" />`)
    .join('');

  return `
    <svg viewBox="0 0 ${w} ${h}" class="chart-svg" role="img" aria-label="Cumulative OJT hours progress">
      <line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="var(--border-subtle)" stroke-width="1" />
      <line x1="${padL}" y1="${reqY.toFixed(1)}" x2="${w - padR}" y2="${reqY.toFixed(1)}" stroke="var(--amber)" stroke-dasharray="4 3" stroke-width="1.2" />
      <text x="${padL - 4}" y="${reqY.toFixed(1)}" text-anchor="end" dominant-baseline="middle" fill="var(--amber)" font-size="8.5" font-weight="600">${requiredHours}h</text>
      <path d="${areaPath}" fill="var(--accent)" opacity="0.12" />
      <path d="${linePath}" fill="none" stroke="var(--accent)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />
      ${dots}
      <text x="${pts[0].x.toFixed(1)}" y="${h - 8}" text-anchor="start" fill="var(--text-muted)" font-size="9">${pts[0].date.slice(5)}</text>
      <text x="${pts[pts.length - 1].x.toFixed(1)}" y="${h - 8}" text-anchor="end" fill="var(--text-muted)" font-size="9">${pts[pts.length - 1].date.slice(5)}</text>
    </svg>
  `;
}
