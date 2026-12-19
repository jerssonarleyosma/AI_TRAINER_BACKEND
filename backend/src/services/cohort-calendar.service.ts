import { AppError } from '../errors/app-error.js';

export interface GeneratedDaySlot {
  dayNumber: number;
  scheduledDate: string;
  title: string;
}

export interface DayItemRecord {
  id: string;
  scheduleDayId: string;
  documentId: string;
  documentTitle: string;
  itemOrder: number;
  isRequired: boolean;
}

export interface ScheduleDayRecord {
  id: string;
  cohortId: string;
  dayNumber: number;
  scheduledDate: string;
  startTime: string;
  endTime: string;
  title: string;
  notes: string | null;
  isAiEnabled: boolean;
  isFutureUnlocked: boolean;
  items: DayItemRecord[];
}

export interface AdvisorExamStatus {
  advisorId: string;
  documentId: string;
  passed: boolean;
  latestStatus: string | null;
  bestGrade: number | null;
  passingGrade: number;
}

export type ComputedDayVisualStatus =
  | 'completed'
  | 'live_formador'
  | 'ai_autonomous'
  | 'catch_up'
  | 'locked_previous_day'
  | 'locked_future';

export interface ComputedCalendarItem extends DayItemRecord {
  passed: boolean;
  latestExamStatus: string | null;
  bestGrade: number | null;
  passingGrade: number;
  canAccess: boolean;
}

export interface ComputedCalendarDay extends Omit<ScheduleDayRecord, 'items'> {
  visualStatus: ComputedDayVisualStatus;
  isCompleted: boolean;
  isUnlocked: boolean;
  blockingDayNumber: number | null;
  items: ComputedCalendarItem[];
}

export interface AdvisorProgressSummary {
  asesorId: string;
  asesorName: string;
  entryDate: string;
  currentDayNumber: number;
  completedDays: number;
  totalDays: number;
  pendingCatchupDays: number;
  progressPercent: number;
  status: 'up_to_date' | 'catching_up' | 'behind' | 'completed';
  nextRequiredDayNumber: number | null;
  nextRequiredDocumentId: string | null;
}

export function getBogotaToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export function generateCohortDaySlots(
  startDate: string,
  endDate: string,
  includeWeekends: boolean,
): GeneratedDaySlot[] {
  const start = new Date(`${startDate}T12:00:00Z`);
  const end = new Date(`${endDate}T12:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    throw new AppError(400, 'INVALID_DATES', 'Fechas inválidas para la ola.');
  }
  const diffDays = Math.round((end.getTime() - start.getTime()) / 86_400_000) + 1;
  if (diffDays < 1 || diffDays > 90) {
    throw new AppError(
      400,
      'INVALID_DATE_RANGE',
      'La duración de una ola debe estar entre 1 y 90 días.',
    );
  }

  const slots: GeneratedDaySlot[] = [];
  let dayNumber = 1;
  for (let i = 0; i < diffDays; i++) {
    const cursor = new Date(start.getTime() + i * 86_400_000);
    const weekday = cursor.getUTCDay();
    if (!includeWeekends && (weekday === 0 || weekday === 6)) {
      continue;
    }
    const iso = cursor.toISOString().slice(0, 10);
    slots.push({
      dayNumber,
      scheduledDate: iso,
      title: `Día ${dayNumber}`,
    });
    dayNumber += 1;
  }

  if (slots.length === 0) {
    throw new AppError(
      400,
      'NO_VALID_DAYS',
      'El rango seleccionado no contiene días hábiles.',
    );
  }
  return slots;
}

export function computeAdvisorCalendar(
  days: ScheduleDayRecord[],
  examStatuses: AdvisorExamStatus[],
  advisorId: string,
  todayBogota = getBogotaToday(),
): ComputedCalendarDay[] {
  const statusByDoc = new Map<string, AdvisorExamStatus>();
  for (const row of examStatuses) {
    if (row.advisorId === advisorId) {
      statusByDoc.set(row.documentId, row);
    }
  }

  const sorted = [...days].sort((a, b) => a.dayNumber - b.dayNumber);
  let firstIncompleteDayNumber: number | null = null;

  return sorted.map((day) => {
    const items: ComputedCalendarItem[] = [...day.items]
      .sort((a, b) => a.itemOrder - b.itemOrder)
      .map((item) => {
        const st = statusByDoc.get(item.documentId);
        return {
          ...item,
          passed: st?.passed ?? false,
          latestExamStatus: st?.latestStatus ?? null,
          bestGrade: st?.bestGrade ?? null,
          passingGrade: st?.passingGrade ?? 7.0,
          canAccess: false,
        };
      });

    const requiredItems = items.filter((item) => item.isRequired);
    const isCompleted =
      requiredItems.length > 0
        ? requiredItems.every((item) => item.passed)
        : items.every((item) => item.passed);

    const blockedByPrevious =
      firstIncompleteDayNumber !== null && day.dayNumber > firstIncompleteDayNumber;
    const isFuture = day.scheduledDate > todayBogota;
    const lockedFuture =
      isFuture && !day.isFutureUnlocked && !day.isAiEnabled;

    const isUnlocked = !blockedByPrevious && !lockedFuture;

    let visualStatus: ComputedDayVisualStatus;
    if (isCompleted && items.length > 0) {
      visualStatus = 'completed';
    } else if (blockedByPrevious) {
      visualStatus = 'locked_previous_day';
    } else if (lockedFuture) {
      visualStatus = 'locked_future';
    } else if (day.scheduledDate < todayBogota && !isCompleted) {
      visualStatus = 'catch_up';
    } else if (day.isAiEnabled) {
      visualStatus = 'ai_autonomous';
    } else {
      visualStatus = 'live_formador';
    }

    if (!isCompleted && firstIncompleteDayNumber === null && requiredItems.length > 0) {
      firstIncompleteDayNumber = day.dayNumber;
    }

    return {
      id: day.id,
      cohortId: day.cohortId,
      dayNumber: day.dayNumber,
      scheduledDate: day.scheduledDate,
      startTime: day.startTime,
      endTime: day.endTime,
      title: day.title,
      notes: day.notes,
      isAiEnabled: day.isAiEnabled,
      isFutureUnlocked: day.isFutureUnlocked,
      visualStatus,
      isCompleted,
      isUnlocked,
      blockingDayNumber: blockedByPrevious ? firstIncompleteDayNumber : null,
      items: items.map((item) => ({
        ...item,
        canAccess: isUnlocked,
      })),
    };
  });
}

export function summarizeAdvisorProgress(
  asesorId: string,
  asesorName: string,
  entryDate: string,
  computedDays: ComputedCalendarDay[],
  todayBogota = getBogotaToday(),
): AdvisorProgressSummary {
  const daysWithItems = computedDays.filter((d) => d.items.length > 0);
  const totalDays = daysWithItems.length || computedDays.length;
  const completedDays = daysWithItems.filter((d) => d.isCompleted).length;
  const pendingCatchupDays = daysWithItems.filter(
    (d) => !d.isCompleted && d.scheduledDate < todayBogota,
  ).length;

  const firstPending = daysWithItems.find((d) => !d.isCompleted);
  const currentDayNumber = firstPending
    ? firstPending.dayNumber
    : (computedDays[computedDays.length - 1]?.dayNumber ?? 1);

  const nextRequiredItem = firstPending?.items.find((i) => !i.passed) ?? null;
  const progressPercent =
    totalDays > 0 ? Math.round((completedDays / totalDays) * 100) : 0;

  let status: AdvisorProgressSummary['status'];
  if (totalDays > 0 && completedDays >= totalDays) {
    status = 'completed';
  } else if (pendingCatchupDays >= 2) {
    status = 'behind';
  } else if (pendingCatchupDays === 1) {
    status = 'catching_up';
  } else {
    status = 'up_to_date';
  }

  return {
    asesorId,
    asesorName,
    entryDate,
    currentDayNumber,
    completedDays,
    totalDays,
    pendingCatchupDays,
    progressPercent,
    status,
    nextRequiredDayNumber: firstPending?.dayNumber ?? null,
    nextRequiredDocumentId: nextRequiredItem?.documentId ?? null,
  };
}
