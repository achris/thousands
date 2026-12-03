import type { DegreeOfSuccess } from "./study.js";

/** Printed DC for Book 3 Rebuild Kiutu checks (Book 3 p. 25). */
export const KIUTU_DC = 24;

/** Skills allowed for Rebuild Kiutu checks (Book 3 p. 25). */
export const KIUTU_SKILLS = ["athletics", "crafting", "society"] as const;
export type KiutuSkill = (typeof KIUTU_SKILLS)[number];

/** Printed length of the Bloodsalt/Kiutu downtime window in months (Book 3 pp. 23, 25). */
export const KIUTU_MONTHS = 3;

export const isKiutuSkill = (value: unknown): value is KiutuSkill =>
  typeof value === "string" && (KIUTU_SKILLS as readonly string[]).includes(value);

/** Activity types that consume a character's shared Bloodsalt monthly downtime slot. */
export type KiutuParticipationActivity = "kiutu" | "bloodsalt-research" | "downtime-skip";

export const KIUTU_ACTIVITY_LABELS: Record<KiutuParticipationActivity, string> = {
  kiutu: "Rebuild Kiutu",
  "bloodsalt-research": "Bloodsalt Research",
  "downtime-skip": "Downtime Skip",
};

export interface KiutuParticipant {
  actorId: string;
  actorName?: string;
  activity: KiutuParticipationActivity;
}

const PARTICIPATION_ACTIVITIES = new Set<KiutuParticipationActivity>([
  "kiutu",
  "bloodsalt-research",
  "downtime-skip",
]);

/** Party-wide Bloodsalt/Kiutu tracker state (Book 3 pp. 23, 25–26). */
export interface KiutuState {
  month: number;
  rp: number;
  /** Number of Rebuild Kiutu critical successes recorded per month. */
  critsByMonth: Record<number, number>;
  /** Per-month actor participation keyed by month number, then actor ID. */
  participation: Record<number, Record<string, KiutuParticipant>>;
  /** Count of applied Bloodsalt Practical Research successes and critical successes (for Chapter 2 XP). */
  bloodsaltResearchSuccesses: number;
}

/** Direct GM Restoration Points adjustment payload. */
export type KiutuAdjustment = { mode: "delta"; amount: number } | { mode: "set"; rp: number };

/** Mutating operations replayed chronologically from base state. */
export type KiutuOperation =
  | {
      kind: "check";
      actorId: string;
      actorName?: string;
      month: number;
      degree: DegreeOfSuccess;
    }
  | {
      kind: "downtime-skip";
      actorId: string;
      actorName?: string;
      month: number;
    }
  | {
      kind: "bloodsalt-research";
      actorId: string;
      actorName?: string;
      month: number;
      degree: DegreeOfSuccess;
    }
  | {
      kind: "next-month";
    }
  | {
      kind: "adjust";
      change: KiutuAdjustment;
    }
  | {
      kind: "reset";
    };

export interface KiutuPlan {
  nextState: KiutuState;
  rpBefore: number;
  rpAfter: number;
  delta: number;
  grantsNextMonthBonus: boolean;
  summary: string;
}

export interface KiutuMonthStatus {
  month: number;
  windowMonths: number;
  isFinalMonth: boolean;
  isPastWindow: boolean;
  badge: string | null;
  warning: string | null;
}

export function normalizeKiutuState(raw?: Partial<KiutuState>): KiutuState {
  const month =
    typeof raw?.month === "number" && Number.isFinite(raw.month) && raw.month >= 1
      ? Math.floor(raw.month)
      : 1;
  const rp =
    typeof raw?.rp === "number" && Number.isFinite(raw.rp) && raw.rp > 0 ? Math.floor(raw.rp) : 0;
  const critsByMonth: Record<number, number> = {};
  if (raw?.critsByMonth && typeof raw.critsByMonth === "object") {
    for (const [k, v] of Object.entries(raw.critsByMonth)) {
      const m = Number(k);
      if (Number.isInteger(m) && m >= 1 && typeof v === "number" && v > 0) {
        critsByMonth[m] = Math.floor(v);
      }
    }
  }
  const participation: Record<number, Record<string, KiutuParticipant>> = {};
  if (raw?.participation && typeof raw.participation === "object") {
    for (const [monthKey, entries] of Object.entries(raw.participation)) {
      const m = Number(monthKey);
      if (!Number.isInteger(m) || m < 1 || !entries || typeof entries !== "object") continue;
      const bucket: Record<string, KiutuParticipant> = {};
      for (const [actorId, entry] of Object.entries(entries)) {
        if (!actorId || !entry || typeof entry !== "object") continue;
        if (!PARTICIPATION_ACTIVITIES.has(entry.activity)) continue;
        bucket[actorId] = {
          actorId,
          ...(typeof entry.actorName === "string" && entry.actorName
            ? { actorName: entry.actorName }
            : {}),
          activity: entry.activity,
        };
      }
      if (Object.keys(bucket).length > 0) participation[m] = bucket;
    }
  }
  const bloodsaltResearchSuccesses =
    typeof raw?.bloodsaltResearchSuccesses === "number" &&
    Number.isFinite(raw.bloodsaltResearchSuccesses) &&
    raw.bloodsaltResearchSuccesses > 0
      ? Math.floor(raw.bloodsaltResearchSuccesses)
      : 0;
  return { month, rp, critsByMonth, participation, bloodsaltResearchSuccesses };
}

const CHECK_RP_DELTA: Record<DegreeOfSuccess, number> = {
  criticalSuccess: 1,
  success: 1,
  failure: 0,
  criticalFailure: -1,
};

function recordParticipation(
  state: KiutuState,
  month: number,
  actorId: string,
  activity: KiutuParticipationActivity,
  actorName?: string,
): Record<number, Record<string, KiutuParticipant>> {
  return {
    ...state.participation,
    [month]: {
      ...state.participation[month],
      [actorId]: {
        actorId,
        ...(actorName ? { actorName } : {}),
        activity,
      },
    },
  };
}

/** Normalizes a direct Restoration Points adjustment to integer values, or null if non-finite. */
export function normalizeKiutuAdjustment(change: KiutuAdjustment): KiutuAdjustment | null {
  if (change.mode === "delta") {
    return Number.isFinite(change.amount)
      ? { mode: "delta", amount: Math.trunc(change.amount) }
      : null;
  }
  return Number.isFinite(change.rp) ? { mode: "set", rp: Math.floor(change.rp) } : null;
}

export function planKiutu(rawState: Partial<KiutuState>, op: KiutuOperation): KiutuPlan {
  const state = normalizeKiutuState(rawState);
  if (op.kind === "next-month") {
    const nextMonth = state.month + 1;
    const nextState: KiutuState = { ...state, month: nextMonth };
    const bonusActive = isKiutuBonusActive(nextState);
    const baseLabel =
      nextMonth <= KIUTU_MONTHS
        ? `Advanced to Month ${nextMonth}/${KIUTU_MONTHS}`
        : `Advanced to Month ${nextMonth} (past the ${KIUTU_MONTHS}-month Bloodsalt downtime window)`;
    const bonusNote = bonusActive ? "; +1 circumstance bonus active for Rebuild Kiutu checks" : "";
    return {
      nextState,
      rpBefore: state.rp,
      rpAfter: state.rp,
      delta: 0,
      grantsNextMonthBonus: false,
      summary: `${baseLabel}${bonusNote}.`,
    };
  }
  if (op.kind === "adjust") {
    const rpBefore = state.rp;
    const normalized =
      normalizeKiutuAdjustment(op.change) ??
      (op.change.mode === "delta" ? { mode: "delta", amount: 0 } : { mode: "set", rp: 0 });
    if (normalized.mode === "delta") {
      const { amount } = normalized;
      const rawAfter = rpBefore + amount;
      const rpAfter = Math.max(0, rawAfter);
      const delta = rpAfter - rpBefore;
      const nextState: KiutuState = { ...state, rp: rpAfter };
      const summary =
        amount > 0
          ? `Restoration Points ${rpBefore} → ${rpAfter} (+${delta}).`
          : amount < 0
            ? rpBefore === 0
              ? "Restoration Points 0 → 0 (minimum 0)."
              : rawAfter < 0
                ? `Restoration Points ${rpBefore} → 0 (${delta}, minimum 0).`
                : `Restoration Points ${rpBefore} → ${rpAfter} (${delta}).`
            : `Restoration Points ${rpBefore} → ${rpAfter} (no change).`;
      return { nextState, rpBefore, rpAfter, delta, grantsNextMonthBonus: false, summary };
    }
    const rawTarget = normalized.rp;
    const clamped = rawTarget < 0;
    const rpAfter = Math.max(0, rawTarget);
    const delta = rpAfter - rpBefore;
    const nextState: KiutuState = { ...state, rp: rpAfter };
    const summary = clamped
      ? `Restoration Points ${rpBefore} → 0 (set to 0, minimum 0).`
      : `Restoration Points ${rpBefore} → ${rpAfter} (set to ${rpAfter}).`;
    return { nextState, rpBefore, rpAfter, delta, grantsNextMonthBonus: false, summary };
  }
  if (op.kind === "reset") {
    return {
      nextState: normalizeKiutuState(),
      rpBefore: state.rp,
      rpAfter: 0,
      delta: -state.rp,
      grantsNextMonthBonus: false,
      summary: "Reset Bloodsalt/Kiutu tracker to Month 1 and 0 Restoration Points.",
    };
  }
  if (op.kind === "downtime-skip") {
    const participation = recordParticipation(
      state,
      op.month,
      op.actorId,
      "downtime-skip",
      op.actorName,
    );
    return {
      nextState: { ...state, participation },
      rpBefore: state.rp,
      rpAfter: state.rp,
      delta: 0,
      grantsNextMonthBonus: false,
      summary: "Downtime Skip applied; monthly slot used.",
    };
  }
  if (op.kind === "bloodsalt-research") {
    const succeeded = op.degree === "success" || op.degree === "criticalSuccess";
    const participation = recordParticipation(
      state,
      op.month,
      op.actorId,
      "bloodsalt-research",
      op.actorName,
    );
    return {
      nextState: {
        ...state,
        participation,
        bloodsaltResearchSuccesses: state.bloodsaltResearchSuccesses + (succeeded ? 1 : 0),
      },
      rpBefore: state.rp,
      rpAfter: state.rp,
      delta: 0,
      grantsNextMonthBonus: false,
      summary: succeeded
        ? "Bloodsalt Practical Research recorded (+1 research success)."
        : "Bloodsalt Practical Research recorded.",
    };
  }
  const rpBefore = state.rp;
  const rawDelta = CHECK_RP_DELTA[op.degree];
  const rpAfter = Math.max(0, rpBefore + rawDelta);
  const delta = rpAfter - rpBefore;
  const grantsNextMonthBonus = op.degree === "criticalSuccess";
  const critsByMonth = { ...state.critsByMonth };
  if (grantsNextMonthBonus) {
    critsByMonth[op.month] = (critsByMonth[op.month] ?? 0) + 1;
  }
  const participation = recordParticipation(state, op.month, op.actorId, "kiutu", op.actorName);
  const nextState: KiutuState = { ...state, rp: rpAfter, critsByMonth, participation };
  const summary = formatCheckSummary(op.degree, rpBefore, rpAfter);
  return { nextState, rpBefore, rpAfter, delta, grantsNextMonthBonus, summary };
}

function formatCheckSummary(degree: DegreeOfSuccess, rpBefore: number, rpAfter: number): string {
  if (degree === "criticalSuccess") {
    return `Restoration Points ${rpBefore} → ${rpAfter} (+1); +1 circumstance bonus to Rebuild Kiutu checks next month.`;
  }
  if (degree === "success") {
    return `Restoration Points ${rpBefore} → ${rpAfter} (+1).`;
  }
  if (degree === "failure") {
    return `Restoration Points ${rpBefore} → ${rpAfter} (no change).`;
  }
  if (rpBefore === 0) {
    return `Restoration Points 0 → 0 (minimum 0).`;
  }
  return `Restoration Points ${rpBefore} → ${rpAfter} (-1).`;
}

/** True when at least one Rebuild Kiutu critical success was recorded in `month` (defaulting to current month). */
export function hasNextMonthBonus(rawState: Partial<KiutuState>, month?: number): boolean {
  const state = normalizeKiutuState(rawState);
  const target = month ?? state.month;
  return (state.critsByMonth[target] ?? 0) > 0;
}

/** True when the +1 circumstance bonus from a previous-month Critical Success is active in `month` (defaulting to current month). */
export function isKiutuBonusActive(rawState: Partial<KiutuState>, month?: number): boolean {
  const state = normalizeKiutuState(rawState);
  const target = month ?? state.month;
  return target > 1 && (state.critsByMonth[target - 1] ?? 0) > 0;
}

/** Derives the Bloodsalt downtime month badge and post-Month-3 soft warning for GM status displays. */
export function kiutuMonthStatus(rawState: Partial<KiutuState>): KiutuMonthStatus {
  const { month } = normalizeKiutuState(rawState);
  const isFinalMonth = month === KIUTU_MONTHS;
  const isPastWindow = month > KIUTU_MONTHS;
  return {
    month,
    windowMonths: KIUTU_MONTHS,
    isFinalMonth,
    isPastWindow,
    badge: isFinalMonth ? `Month ${KIUTU_MONTHS}/${KIUTU_MONTHS} — Chapter 2 ready` : null,
    warning: isPastWindow
      ? `Month ${month} exceeds the ${KIUTU_MONTHS}-month Bloodsalt downtime window; additional rolls are still allowed.`
      : null,
  };
}

/** Actors who have already participated in `month` (defaulting to the current month). */
export function monthParticipants(
  rawState: Partial<KiutuState>,
  month?: number,
): KiutuParticipant[] {
  const state = normalizeKiutuState(rawState);
  const target = month ?? state.month;
  return Object.values(state.participation[target] ?? {});
}

/** Existing participation record for `actorId` in `month` (defaulting to the current month), or null if slot is open. */
export function actorParticipation(
  rawState: Partial<KiutuState>,
  actorId: string,
  month?: number,
): KiutuParticipant | null {
  const state = normalizeKiutuState(rawState);
  const target = month ?? state.month;
  return state.participation[target]?.[actorId] ?? null;
}

/** Replays Rebuild Kiutu operations chronologically from `base` so rerolls cleanly replace earlier results. */
export function replayKiutu(
  base: Partial<KiutuState>,
  ops: readonly KiutuOperation[],
): { state: KiutuState; plans: KiutuPlan[] } {
  let state = normalizeKiutuState(base);
  const plans: KiutuPlan[] = [];
  for (const op of ops) {
    const plan = planKiutu(state, op);
    state = plan.nextState;
    plans.push(plan);
  }
  return { state, plans };
}

/** XP awarded per Restoration Point in Chapter 2 (Book 3 p. 26). */
export const KIUTU_RP_XP = 30;

/** Maximum XP awarded from Restoration Points in Chapter 2 (Book 3 p. 26). */
export const KIUTU_MAX_RP_XP = 150;

/** XP awarded per applied Bloodsalt Practical Research success or critical success (Book 3 p. 23). */
export const BLOODSALT_RESEARCH_XP = 10;

/** Restoration Point target for +0 Chapter 2 distress-check DC adjustment (Book 3 pp. 25–26). */
export const KIUTU_DISTRESS_RP_TARGET = 5;

export type KiutuSurvivorTierId = "0" | "1-2" | "3-4" | "5+";

export interface KiutuSurvivorTier {
  id: KiutuSurvivorTierId;
  minRp: number;
  maxRp: number | null;
  label: string;
  summary: string;
}

/** Paraphrased Chapter 2 survivor outcome tiers by total Restoration Points (Book 3 pp. 25–26). */
// prettier-ignore
export const KIUTU_SURVIVOR_TIERS: readonly KiutuSurvivorTier[] = [
  { id: "0", minRp: 0, maxRp: 0, label: "0 RP", summary: "No shelter restored; worst Chapter 2 survivor outcome (Book 3 pp. 25–26)." },
  { id: "1-2", minRp: 1, maxRp: 2, label: "1–2 RP", summary: "Minimal repairs; limited survivor support in Chapter 2 (Book 3 pp. 25–26)." },
  { id: "3-4", minRp: 3, maxRp: 4, label: "3–4 RP", summary: "Substantial repairs; most survivors endure Chapter 2 (Book 3 pp. 25–26)." },
  { id: "5+", minRp: 5, maxRp: null, label: "5+ RP", summary: "Full restoration; best Chapter 2 survivor outcome with no distress-check DC penalty (Book 3 pp. 25–26)." },
];

export interface KiutuChapter2Summary {
  month: number;
  rp: number;
  survivorTier: KiutuSurvivorTier;
  distressDcAdjustment: number;
  bloodsaltResearchSuccesses: number;
  rpXp: number;
  researchXp: number;
  totalXp: number;
}

/** Resolves the Chapter 2 survivor outcome tier for a Restoration Point total (clamped at 0). */
export function kiutuSurvivorTier(rawRp: number): KiutuSurvivorTier {
  const rp =
    typeof rawRp === "number" && Number.isFinite(rawRp) && rawRp > 0 ? Math.floor(rawRp) : 0;
  if (rp >= 5) return KIUTU_SURVIVOR_TIERS[3]!;
  if (rp >= 3) return KIUTU_SURVIVOR_TIERS[2]!;
  if (rp >= 1) return KIUTU_SURVIVOR_TIERS[1]!;
  return KIUTU_SURVIVOR_TIERS[0]!;
}

/** Computes Chapter 2 transition values (survivor tier, distress-check DC adjustment, and XP breakdown). */
export function kiutuChapter2Summary(rawState?: Partial<KiutuState>): KiutuChapter2Summary {
  const state = normalizeKiutuState(rawState);
  const survivorTier = kiutuSurvivorTier(state.rp);
  const distressDcAdjustment = Math.max(0, KIUTU_DISTRESS_RP_TARGET - state.rp);
  const rpXp = Math.min(KIUTU_MAX_RP_XP, state.rp * KIUTU_RP_XP);
  const researchXp = state.bloodsaltResearchSuccesses * BLOODSALT_RESEARCH_XP;
  return {
    month: state.month,
    rp: state.rp,
    survivorTier,
    distressDcAdjustment,
    bloodsaltResearchSuccesses: state.bloodsaltResearchSuccesses,
    rpXp,
    researchXp,
    totalXp: rpXp + researchXp,
  };
}
