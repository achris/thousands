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

/** Party-wide Bloodsalt/Kiutu tracker state (Book 3 pp. 23, 25–26). */
export interface KiutuState {
  month: number;
  rp: number;
  /** Number of Rebuild Kiutu critical successes recorded per month. */
  critsByMonth: Record<number, number>;
}

/** Mutating operations replayed chronologically from base state. */
export type KiutuOperation = {
  kind: "check";
  actorId: string;
  actorName?: string;
  month: number;
  degree: DegreeOfSuccess;
};

export interface KiutuPlan {
  nextState: KiutuState;
  rpBefore: number;
  rpAfter: number;
  delta: number;
  grantsNextMonthBonus: boolean;
  summary: string;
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
  return { month, rp, critsByMonth };
}

const CHECK_RP_DELTA: Record<DegreeOfSuccess, number> = {
  criticalSuccess: 1,
  success: 1,
  failure: 0,
  criticalFailure: -1,
};

export function planKiutu(rawState: Partial<KiutuState>, op: KiutuOperation): KiutuPlan {
  const state = normalizeKiutuState(rawState);
  const rpBefore = state.rp;
  const rawDelta = CHECK_RP_DELTA[op.degree];
  const rpAfter = Math.max(0, rpBefore + rawDelta);
  const delta = rpAfter - rpBefore;
  const grantsNextMonthBonus = op.degree === "criticalSuccess";
  const critsByMonth = { ...state.critsByMonth };
  if (grantsNextMonthBonus) {
    critsByMonth[op.month] = (critsByMonth[op.month] ?? 0) + 1;
  }
  const nextState: KiutuState = { ...state, rp: rpAfter, critsByMonth };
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
