import type { DegreeOfSuccess } from "./study.js";

/** Default DC for Combat Ruse checks during Worknesh's Challenge (Book 4 pp. 24–25). */
export const RUSE_DEFAULT_DC = 33;

/** PF2e traits carried by the 1-action Combat Ruse activity. */
export const RUSE_TRAITS = ["concentrate", "visual"] as const;

/** Non-blocking reminder shown in the Combat Ruse roll picker. */
export const RUSE_ONCE_PER_ROUND_NOTE =
  "Reminder: Combat Ruse can only be used once per round (1 action, Concentrate, Visual).";

/** Eight listed Combat Ruse skill slugs (plus character Lore skills and GM-approved skills). */
// prettier-ignore
export const RUSE_SKILLS = [
  "athletics", "acrobatics", "arcana", "nature",
  "occultism", "religion", "deception", "performance",
] as const;

export type RuseSkillSlug = (typeof RUSE_SKILLS)[number];

const RUSE_SKILL_SET: ReadonlySet<string> = new Set(RUSE_SKILLS);

export function isRuseSkill(slug: unknown): slug is RuseSkillSlug {
  return typeof slug === "string" && RUSE_SKILL_SET.has(slug);
}

// prettier-ignore
const RUSE_CHECK_DELTA: Record<DegreeOfSuccess, number> = {
  criticalSuccess: 2, success: 1, failure: 0, criticalFailure: -1,
};

export interface RuseState {
  points?: number;
}

export type RuseOperation = {
  kind: "check";
  degree: DegreeOfSuccess;
  skill?: string;
};

export interface RuseOutcome {
  nextState: RuseState;
  previousPoints: number;
  nextPoints: number;
  delta: number;
  summary: string;
}

/** Reads the party's current Ruse Points total, clamped at minimum 0. */
export function rusePoints(state: RuseState): number {
  const raw = state.points ?? 0;
  return Number.isFinite(raw) ? Math.max(0, Math.trunc(raw)) : 0;
}

/** Returns the raw Ruse Points delta for a Combat Ruse check degree of success. */
export function ruseCheckDelta(degree: DegreeOfSuccess): number {
  return RUSE_CHECK_DELTA[degree];
}

function formatDeltaSummary(rawDelta: number, prev: number, next: number): string {
  const sign = rawDelta > 0 ? `+${rawDelta}` : `${rawDelta}`;
  const unit = Math.abs(rawDelta) === 1 ? "Ruse Point" : "Ruse Points";
  if (rawDelta === 0) return `0 Ruse Points (remains ${next}).`;
  if (next === prev && rawDelta < 0) return `${sign} ${unit} (remains ${next}, minimum 0).`;
  return `${sign} ${unit} (${prev} → ${next}).`;
}

/** Plans a Combat Ruse state transition without mutating the input state. */
export function planRuse(state: RuseState, op: RuseOperation): RuseOutcome {
  const previousPoints = rusePoints(state);
  const rawDelta = ruseCheckDelta(op.degree);
  const nextPoints = Math.max(0, previousPoints + rawDelta);
  const delta = nextPoints - previousPoints;
  return {
    nextState: { ...state, points: nextPoints },
    previousPoints,
    nextPoints,
    delta,
    summary: formatDeltaSummary(rawDelta, previousPoints, nextPoints),
  };
}
