import { PF2E_SCHEMA_VERSION } from "../constants.js";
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

export type RuseMatchOutcome = "won" | "lost";

// prettier-ignore
const RUSE_MATCH_DELTA: Record<RuseMatchOutcome, number> = {
  won: -1, lost: 2,
};

export function isRuseMatchOutcome(value: unknown): value is RuseMatchOutcome {
  return value === "won" || value === "lost";
}

export function ruseMatchDelta(outcome: RuseMatchOutcome): number {
  return RUSE_MATCH_DELTA[outcome];
}

export function formatRuseMatchOutcome(outcome: RuseMatchOutcome): string {
  return outcome === "won" ? "Party Won" : "Party Lost";
}

/** Bonus XP earned by the party at 8 or more Ruse Points (Book 4 p. 25). */
export const RUSE_BONUS_XP = 30;

/** Minimum Ruse Points required for the 30 XP bonus. */
export const RUSE_BONUS_XP_THRESHOLD = 8;

export interface RuseTier {
  /** Tier index 0–4 matching Worknesh's starting Chapter 3 clumsy/enfeebled condition value. */
  tier: 0 | 1 | 2 | 3 | 4;
  label: string;
  minPoints: number;
  maxPoints: number | null;
  conditionValue: 0 | 1 | 2 | 3 | 4;
  bettingPayoutGp: 100 | 500 | 1000 | 2000 | 5000;
  bonusXp: 0 | 30;
}

// prettier-ignore
export const RUSE_TIERS: readonly RuseTier[] = [
  { tier: 0, label: "0–3 Ruse Points", minPoints: 0, maxPoints: 3, conditionValue: 0, bettingPayoutGp: 100, bonusXp: 0 },
  { tier: 1, label: "4–7 Ruse Points", minPoints: 4, maxPoints: 7, conditionValue: 1, bettingPayoutGp: 500, bonusXp: 0 },
  { tier: 2, label: "8–11 Ruse Points", minPoints: 8, maxPoints: 11, conditionValue: 2, bettingPayoutGp: 1000, bonusXp: 30 },
  { tier: 3, label: "12–15 Ruse Points", minPoints: 12, maxPoints: 15, conditionValue: 3, bettingPayoutGp: 2000, bonusXp: 30 },
  { tier: 4, label: "16+ Ruse Points", minPoints: 16, maxPoints: null, conditionValue: 4, bettingPayoutGp: 5000, bonusXp: 30 },
];

export type RuseAdjustChange =
  { mode: "delta"; amount: number } | { mode: "set"; value: number } | { mode: "reset" };

export interface RuseState {
  points?: number;
  matchOutcome?: RuseMatchOutcome;
}

export type RuseOperation =
  | { kind: "check"; degree: DegreeOfSuccess; skill?: string }
  | { kind: "match"; outcome: RuseMatchOutcome }
  | { kind: "adjust"; change: RuseAdjustChange };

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

/** Returns the active Combat Ruse payoff tier for a Ruse Points total. */
export function ruseTier(points: number): RuseTier {
  const clamped = Number.isFinite(points) ? Math.max(0, Math.trunc(points)) : 0;
  for (let i = RUSE_TIERS.length - 1; i >= 0; i--) {
    const tier = RUSE_TIERS[i]!;
    if (clamped >= tier.minPoints) return tier;
  }
  return RUSE_TIERS[0]!;
}

/** Returns the active Combat Ruse payoff tier for a RuseState snapshot. */
export function ruseTierForState(state: RuseState): RuseTier {
  return ruseTier(rusePoints(state));
}

/** Returns Worknesh's starting Chapter 3 clumsy/enfeebled condition value (0–4). */
export function ruseConditionValue(points: number): 0 | 1 | 2 | 3 | 4 {
  return ruseTier(points).conditionValue;
}

/** Returns the exhibition betting payout in gp if the party wins their wager. */
export function ruseBettingPayoutGp(points: number): 100 | 500 | 1000 | 2000 | 5000 {
  return ruseTier(points).bettingPayoutGp;
}

/** Returns the bonus XP earned from Combat Ruse (30 XP at 8+ Ruse Points, else 0). */
export function ruseBonusXp(points: number): 0 | 30 {
  return ruseTier(points).bonusXp;
}

/** Formats a gold-piece amount with comma grouping (e.g. 1000 -> "1,000 gp"). */
export function formatGp(gp: number): string {
  const clamped = Number.isFinite(gp) ? Math.max(0, Math.trunc(gp)) : 0;
  return `${String(clamped).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} gp`;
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
  if (op.kind === "check") {
    const rawDelta = ruseCheckDelta(op.degree);
    const nextPoints = Math.max(0, previousPoints + rawDelta);
    return {
      nextState: { ...state, points: nextPoints },
      previousPoints,
      nextPoints,
      delta: nextPoints - previousPoints,
      summary: formatDeltaSummary(rawDelta, previousPoints, nextPoints),
    };
  }
  if (op.kind === "match") {
    const rawDelta = ruseMatchDelta(op.outcome);
    const nextPoints = Math.max(0, previousPoints + rawDelta);
    return {
      nextState: { ...state, points: nextPoints, matchOutcome: op.outcome },
      previousPoints,
      nextPoints,
      delta: nextPoints - previousPoints,
      summary: `Match outcome (${formatRuseMatchOutcome(op.outcome)}): ${formatDeltaSummary(rawDelta, previousPoints, nextPoints)}`,
    };
  }
  if (op.change.mode === "delta") {
    const rawDelta = Number.isFinite(op.change.amount) ? Math.trunc(op.change.amount) : 0;
    const nextPoints = Math.max(0, previousPoints + rawDelta);
    return {
      nextState: { ...state, points: nextPoints },
      previousPoints,
      nextPoints,
      delta: nextPoints - previousPoints,
      summary: formatDeltaSummary(rawDelta, previousPoints, nextPoints),
    };
  }
  if (op.change.mode === "set") {
    const target = Number.isFinite(op.change.value) ? Math.max(0, Math.trunc(op.change.value)) : 0;
    const summary =
      target === previousPoints
        ? `Set Ruse Points to ${target} (unchanged).`
        : `Set Ruse Points to ${target} (${previousPoints} → ${target}).`;
    return {
      nextState: { ...state, points: target },
      previousPoints,
      nextPoints: target,
      delta: target - previousPoints,
      summary,
    };
  }
  const summary =
    previousPoints === 0 && !state.matchOutcome
      ? "Reset Ruse Points to 0 (already 0)."
      : `Reset Ruse Points to 0 (${previousPoints} → 0).`;
  return {
    nextState: { points: 0 },
    previousPoints,
    nextPoints: 0,
    delta: -previousPoints,
    summary,
  };
}

/** Slug for the dynamically created Chapter 3 isolated counter-badge PF2e effect (ADR-0005). */
export const RUSE_EFFECT_SLUG = "effect-worknesh-combat-ruse";
export const RUSE_EFFECT_MIN_VALUE = 1;
export const RUSE_EFFECT_MAX_VALUE = 4;

/** Verified PF2e 8.7.0 compendium UUIDs in `pf2e.conditionitems` for Worknesh's Combat Ruse debuff. */
export const PF2E_CONDITION_UUIDS = {
  clumsy: "Compendium.pf2e.conditionitems.Item.i3OJZU2nk64Df3xm",
  enfeebled: "Compendium.pf2e.conditionitems.Item.MIRkyAjyBeXivMa7",
} as const;

export type RuseConditionValue = 0 | 1 | 2 | 3 | 4;
export type RuseEffectBadgeValue = 1 | 2 | 3 | 4;

export interface WorkneshRuseGrantRule {
  key: "GrantItem";
  uuid: (typeof PF2E_CONDITION_UUIDS)[keyof typeof PF2E_CONDITION_UUIDS];
  inMemoryOnly: true;
  onDeleteActions: { grantee: "restrict" };
  alterations: [{ mode: "override"; property: "badge-value"; value: "@item.badge.value" }];
}

export interface WorkneshRuseEffectSource {
  name: string;
  type: "effect";
  img: string;
  effects: [];
  system: {
    slug: typeof RUSE_EFFECT_SLUG;
    _migration: { version: number; previous: null };
    description: { value: string };
    level: { value: number };
    traits: { value: string[] };
    duration: { expiry: null; sustained: false; unit: "unlimited"; value: -1 };
    start: { initiative: null; value: 0 };
    tokenIcon: { show: true };
    badge: {
      type: "counter";
      value: RuseEffectBadgeValue;
      min: typeof RUSE_EFFECT_MIN_VALUE;
      max: typeof RUSE_EFFECT_MAX_VALUE;
    };
    rules: [WorkneshRuseGrantRule, WorkneshRuseGrantRule];
  };
}

/**
 * Dynamically builds the PF2e `effect-worknesh-combat-ruse` item source with a counter badge (1–4)
 * and isolated `inMemoryOnly` GrantItem rules for Clumsy and Enfeebled (ADR-0005).
 */
export function buildWorkneshRuseEffect(value: number): WorkneshRuseEffectSource {
  if (!Number.isInteger(value) || value < RUSE_EFFECT_MIN_VALUE || value > RUSE_EFFECT_MAX_VALUE) {
    throw new RangeError(
      `Worknesh Combat Ruse effect badge value must be an integer from ${RUSE_EFFECT_MIN_VALUE} to ${RUSE_EFFECT_MAX_VALUE}; got ${value}.`,
    );
  }
  const badgeValue = value as RuseEffectBadgeValue;
  const grantCondition = (
    uuid: (typeof PF2E_CONDITION_UUIDS)[keyof typeof PF2E_CONDITION_UUIDS],
  ): WorkneshRuseGrantRule => ({
    key: "GrantItem",
    uuid,
    inMemoryOnly: true,
    onDeleteActions: { grantee: "restrict" },
    alterations: [{ mode: "override", property: "badge-value", value: "@item.badge.value" }],
  });
  return {
    name: "Effect: Worknesh Combat Ruse",
    type: "effect",
    img: "systems/pf2e/icons/conditions/clumsy.webp",
    effects: [],
    system: {
      slug: RUSE_EFFECT_SLUG,
      _migration: { version: PF2E_SCHEMA_VERSION, previous: null },
      description: {
        value:
          "<p>From Combat Ruse (Book 4 pp. 24–25, 58–59): clumsy and enfeebled equal to badge value; decreases by 1 at turn end (2 after a critical hit).</p>",
      },
      level: { value: 1 },
      traits: { value: [] },
      duration: { expiry: null, sustained: false, unit: "unlimited", value: -1 },
      start: { initiative: null, value: 0 },
      tokenIcon: { show: true },
      badge: {
        type: "counter",
        value: badgeValue,
        min: RUSE_EFFECT_MIN_VALUE,
        max: RUSE_EFFECT_MAX_VALUE,
      },
      rules: [
        grantCondition(PF2E_CONDITION_UUIDS.clumsy),
        grantCondition(PF2E_CONDITION_UUIDS.enfeebled),
      ],
    },
  };
}

export type RuseDecayKind = "normal" | "crit";

// prettier-ignore
const RUSE_DECAY_AMOUNT: Record<RuseDecayKind, 1 | 2> = {
  normal: 1, crit: 2,
};

export interface RuseDecayOutcome {
  previousValue: number;
  amount: 1 | 2;
  nextValue: RuseConditionValue;
  shouldDelete: boolean;
  summary: string;
}

export function isRuseDecayKind(value: unknown): value is RuseDecayKind {
  return value === "normal" || value === "crit";
}

export function ruseDecayAmount(kind: RuseDecayKind): 1 | 2 {
  return RUSE_DECAY_AMOUNT[kind];
}

/**
 * Computes a Chapter 3 Combat Ruse turn-end decay transition (-1 normal, -2 after a critical hit),
 * marking the embedded effect for deletion when the new counter value reaches 0 or below.
 */
export function planRuseDecay(
  currentValue: number,
  kind: RuseDecayKind = "normal",
): RuseDecayOutcome {
  const previousValue = Number.isFinite(currentValue) ? Math.max(0, Math.trunc(currentValue)) : 0;
  const amount = ruseDecayAmount(kind);
  const label = kind === "crit" ? "Decay -2 (Crit Hit)" : "Decay -1";
  if (previousValue === 0) {
    return {
      previousValue: 0,
      amount,
      nextValue: 0,
      shouldDelete: true,
      summary: `${label}: no active Combat Ruse effect (0).`,
    };
  }
  const rawNext = previousValue - amount;
  const clamped = Math.max(0, Math.min(RUSE_EFFECT_MAX_VALUE, rawNext)) as RuseConditionValue;
  const shouldDelete = clamped === 0;
  const summary = shouldDelete
    ? `${label}: ${previousValue} → 0 (removed Worknesh Combat Ruse).`
    : `${label}: ${previousValue} → ${clamped} (clumsy ${clamped}, enfeebled ${clamped}).`;
  return {
    previousValue,
    amount,
    nextValue: clamped,
    shouldDelete,
    summary,
  };
}
