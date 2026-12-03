import { MODULE_ID } from "../constants.js";
import {
  RUSE_BONUS_XP_THRESHOLD,
  RUSE_DEFAULT_DC,
  RUSE_SKILLS,
  RUSE_TRAITS,
  formatGp,
  formatRuseMatchOutcome,
  isRuseMatchOutcome,
  isRuseSkill,
  planRuse,
  ruseConditionValue,
  ruseMatchDelta,
  rusePoints,
  ruseTier,
  type DegreeOfSuccess,
  type RuseAdjustChange,
  type RuseMatchOutcome,
  type RuseOperation,
  type RuseState,
} from "../rules/index.js";
import type { StatisticLike } from "../study/roll.js";
import {
  ruseTargetRef,
  type RuseDecayFlag,
  type RuseDecayState,
  type RuseEffectFlag,
  type RuseEffectTarget,
  type RuseMessageLike,
} from "./effect.js";

/** Stable deterministic history ID for the exhibition match outcome record. */
export const RUSE_MATCH_OUTCOME_ID = "match-outcome";

export type RuseStatistic = Omit<StatisticLike, "roll"> & {
  roll(args: {
    dc: number;
    label: string;
    traits: string[];
    extraRollOptions: string[];
  }): Promise<unknown>;
};

export interface RuseActor {
  id?: string;
  name: string;
  type?: string;
  isOwner?: boolean;
  skills: Record<string, RuseStatistic>;
}

export interface AppliedRuseRecord {
  id: string;
  key: string;
  op: RuseOperation;
  summary: string;
}

export interface StoredRuseState extends RuseState, RuseDecayState {
  base?: RuseState;
  history?: AppliedRuseRecord[];
}

export interface RuseStore {
  read(): StoredRuseState;
  write(state: StoredRuseState): Promise<unknown>;
}

export interface RuseFlag {
  id: string;
  op: RuseOperation;
}

export type RuseMessageFlag = RuseFlag | RuseEffectFlag | RuseDecayFlag;

export interface RuseEntry {
  id: string;
  key: string;
  op: RuseOperation;
}

export type RusePick =
  | {
      mode: "check";
      actor?: RuseActor;
      skill?: string;
      dc?: number;
      allSkills?: boolean;
    }
  | {
      mode: "match";
      outcome: RuseMatchOutcome;
    }
  | {
      mode: "adjust";
      change: RuseAdjustChange;
    }
  | {
      mode: "effect";
      target?: RuseEffectTarget;
    }
  | {
      mode: "summary";
    };

export interface RuseUi {
  pickRuse(args: {
    actors: readonly RuseActor[];
    isGM: boolean;
    state?: StoredRuseState;
    effectTargets?: readonly RuseEffectTarget[];
  }): Promise<RusePick | null>;
  warn(text: string): void;
  postRuse(
    text: string,
    data?: RuseMessageFlag,
    actor?: RuseActor | RuseEffectTarget,
  ): Promise<unknown>;
  newId(): string;
}

export const RUSE_OPTION = /^thousands:ruse:([\w-]+)(?::([\w-]+))?$/;

const DEGREES: ReadonlySet<string> = new Set([
  "criticalSuccess",
  "success",
  "failure",
  "criticalFailure",
]);

function isDegree(value: unknown): value is DegreeOfSuccess {
  return typeof value === "string" && DEGREES.has(value);
}

function isRuseAdjustChange(value: unknown): value is RuseAdjustChange {
  if (!value || typeof value !== "object") return false;
  const c = value as { mode?: unknown; amount?: unknown; value?: unknown };
  if (c.mode === "reset") return true;
  if (c.mode === "delta") return typeof c.amount === "number" && Number.isFinite(c.amount);
  if (c.mode === "set") return typeof c.value === "number" && Number.isFinite(c.value);
  return false;
}

function isRuseOperation(op: unknown): op is RuseOperation {
  if (!op || typeof op !== "object") return false;
  const candidate = op as {
    kind?: unknown;
    degree?: unknown;
    outcome?: unknown;
    change?: unknown;
  };
  if (candidate.kind === "check") return isDegree(candidate.degree);
  if (candidate.kind === "match") return isRuseMatchOutcome(candidate.outcome);
  if (candidate.kind === "adjust") return isRuseAdjustChange(candidate.change);
  return false;
}

/** Encodes a Combat Ruse check action ID into a PF2e roll option carried across rerolls. */
export function ruseOption(id: string, skill?: string): string {
  return skill ? `thousands:ruse:${id}:${skill}` : `thousands:ruse:${id}`;
}

/** Parses a Combat Ruse roll option from PF2e roll context options. */
export function parseRuseOption(option: string): { id: string; skill?: string } | null {
  const m = RUSE_OPTION.exec(option);
  if (!m) return null;
  return { id: m[1]!, ...(m[2] ? { skill: m[2] } : {}) };
}

/**
 * Returns the actor's selectable skills for Combat Ruse: the 8 listed skills plus
 * character Lore skills by default, or all character skills when `allSkills` is true.
 */
export function ruseSkillChoices(actor: RuseActor, allSkills = false): RuseStatistic[] {
  const all = Object.values(actor.skills);
  if (allSkills) return all;
  const listed = RUSE_SKILLS.flatMap((slug) => {
    const stat = actor.skills[slug];
    return stat ? [stat] : [];
  });
  const lores = all.filter((s) => s.lore && !isRuseSkill(s.slug));
  return [...listed, ...lores];
}

function opKey(op: RuseOperation): string {
  if (op.kind === "check") return `check:${op.degree}`;
  if (op.kind === "match") return `match:${op.outcome}`;
  if (op.change.mode === "delta") return `adjust:delta:${Math.trunc(op.change.amount)}`;
  if (op.change.mode === "set") return `adjust:set:${Math.max(0, Math.trunc(op.change.value))}`;
  return "adjust:reset";
}

export function ruseEntryFromMessage(message: RuseMessageLike): RuseEntry | null {
  const flag = message.flags[MODULE_ID]?.ruse as RuseFlag | undefined;
  if (flag && typeof flag.id === "string" && isRuseOperation(flag.op)) {
    return { id: flag.id, key: opKey(flag.op), op: flag.op };
  }
  const ctx = message.flags.pf2e?.context as
    { options?: Iterable<string>; outcome?: DegreeOfSuccess | null } | undefined;
  if (!ctx?.options || !isDegree(ctx.outcome)) return null;
  const parsed = [...ctx.options].map(parseRuseOption).find((e) => e !== null);
  if (!parsed) return null;
  const op: RuseOperation = {
    kind: "check",
    degree: ctx.outcome,
    ...(parsed.skill ? { skill: parsed.skill } : {}),
  };
  return { id: parsed.id, key: opKey(op), op };
}

function findRecordIndex(history: readonly AppliedRuseRecord[], entry: RuseEntry): number {
  if (entry.op.kind === "match") {
    let lastResetIdx = -1;
    for (let i = history.length - 1; i >= 0; i--) {
      const op = history[i]!.op;
      if (op.kind === "adjust" && op.change.mode === "reset") {
        lastResetIdx = i;
        break;
      }
    }
    for (let i = history.length - 1; i > lastResetIdx; i--) {
      if (history[i]!.id === entry.id) return i;
    }
    return -1;
  }
  return history.findIndex((r) => r.id === entry.id);
}

function stripHistoryMeta(state: StoredRuseState): RuseState {
  return {
    ...(state.points !== undefined ? { points: rusePoints(state) } : {}),
    ...(state.matchOutcome !== undefined ? { matchOutcome: state.matchOutcome } : {}),
  };
}

/** Replays applied entries chronologically from base so rerolling or revising an earlier entry preserves later changes. */
function replayRuse(
  base: RuseState,
  entries: readonly { id: string; key: string; op: RuseOperation }[],
): { state: RuseState; history: AppliedRuseRecord[] } {
  let state: RuseState = structuredClone(base);
  const history: AppliedRuseRecord[] = [];
  for (const item of entries) {
    const planned = planRuse(state, item.op);
    state = planned.nextState;
    history.push({ id: item.id, key: item.key, op: item.op, summary: planned.summary });
  }
  return { state, history };
}

function projectRuseEntry(
  state: StoredRuseState,
  entry: RuseEntry,
  idx: number,
): { base: RuseState; state: RuseState; history: AppliedRuseRecord[] } {
  const existing = state.history ?? [];
  const base = state.base ?? stripHistoryMeta(state);
  const nextEntry = { id: entry.id, key: entry.key, op: entry.op };
  const nextEntries =
    idx >= 0 ? existing.map((r, i) => (i === idx ? nextEntry : r)) : [...existing, nextEntry];
  return { base, ...replayRuse(base, nextEntries) };
}

export function describeRuseEntry(
  state: StoredRuseState,
  entry: RuseEntry,
): { text: string; done: boolean } {
  const history = state.history ?? [];
  const idx = findRecordIndex(history, entry);
  const prev = idx >= 0 ? history[idx] : undefined;
  if (prev?.key === entry.key)
    return { text: `applied (${prev.summary.replace(/\.$/, "")}).`, done: true };
  if (prev) {
    if (entry.op.kind === "match" && prev.op.kind === "match") {
      const projected = projectRuseEntry(state, entry, idx).state;
      const prevPts = rusePoints(state);
      const nextPts = rusePoints(projected);
      return {
        text: `replaces ${formatRuseMatchOutcome(prev.op.outcome)} with ${formatRuseMatchOutcome(entry.op.outcome)} (${prevPts} → ${nextPts} Ruse Points).`,
        done: false,
      };
    }
    return { text: "the result changed; Apply replaces the old one.", done: false };
  }
  return { text: planRuse(state, entry.op).summary, done: false };
}

export async function applyRuseEntry(
  store: RuseStore,
  entry: RuseEntry,
  ui?: Pick<RuseUi, "postRuse">,
): Promise<boolean> {
  const current = store.read();
  const existing = current.history ?? [];
  const idx = findRecordIndex(existing, entry);
  if (idx >= 0 && existing[idx]!.key === entry.key) return false;
  const replayed = projectRuseEntry(current, entry, idx);
  await store.write({
    ...replayed.state,
    base: replayed.base,
    history: replayed.history,
    ...(current.decays ? { decays: current.decays } : {}),
  });
  if (idx >= 0 && ui) {
    const prevPoints = rusePoints(current);
    const nextPoints = rusePoints(replayed.state);
    if (prevPoints !== nextPoints) {
      const label =
        entry.op.kind === "match" ? "Match outcome replaced" : "Reroll replaced an applied result";
      await ui.postRuse(`${label}: Ruse Points: ${prevPoints} → ${nextPoints}.`);
    }
  }
  return true;
}

/** Formats the GM-only Combat Ruse status and Chapter 3 payoff summary (Book 4 pp. 24–25, 58–59). */
export function formatRuseSummary(state: RuseState): string {
  const points = rusePoints(state);
  const tier = ruseTier(points);
  const matchText = state.matchOutcome
    ? formatRuseMatchOutcome(state.matchOutcome)
    : "Not recorded";
  const condText =
    tier.conditionValue > 0
      ? `clumsy ${tier.conditionValue} and enfeebled ${tier.conditionValue}`
      : "none (0 — no starting clumsy/enfeebled)";
  const xpText =
    tier.bonusXp > 0
      ? `${tier.bonusXp} XP earned (${RUSE_BONUS_XP_THRESHOLD}+ Ruse Points)`
      : `none (requires ${RUSE_BONUS_XP_THRESHOLD}+ Ruse Points)`;
  return [
    "Combat Ruse Summary (Book 4 pp. 24–25, 58–59)",
    `Ruse Points: ${points} (Tier ${tier.tier}: ${tier.label})`,
    `Match Outcome: ${matchText}`,
    `Chapter 3 Worknesh starting conditions: ${condText}`,
    `Betting payout (if won): ${formatGp(tier.bettingPayoutGp)}`,
    `Bonus XP: ${xpText}`,
  ].join("\n");
}

/** Runs the Combat Ruse workflow for a player's character or a GM's party & exhibition controls. */
export async function startRuse(
  actors: readonly RuseActor[],
  store: RuseStore,
  ui: RuseUi,
  options?: { isGM?: boolean; effectTargets?: readonly RuseEffectTarget[] },
): Promise<void> {
  const isGM = options?.isGM === true;
  if (!isGM && actors.length === 0) {
    return ui.warn("Select a token or assign a character to roll Combat Ruse.");
  }
  const state = isGM ? store.read() : undefined;
  const picked = await ui.pickRuse({
    actors,
    isGM,
    ...(state !== undefined ? { state } : {}),
    ...(isGM && options?.effectTargets !== undefined
      ? { effectTargets: options.effectTargets }
      : {}),
  });
  if (!picked) return;
  if (!isGM && picked.mode !== "check") {
    return ui.warn("Only the GM can perform Combat Ruse management actions.");
  }
  if (picked.mode === "summary") {
    await ui.postRuse(formatRuseSummary(store.read()));
    return;
  }
  if (picked.mode === "effect") {
    const target = picked.target ?? options?.effectTargets?.[0];
    if (!target) {
      return ui.warn("Select or target an actor to post the Chapter 3 Ruse Effect.");
    }
    const points = rusePoints(store.read());
    const value = ruseConditionValue(points);
    const flag: RuseEffectFlag = {
      kind: "effect",
      id: ui.newId(),
      value,
      ...ruseTargetRef(target),
    };
    const text =
      value > 0
        ? `Chapter 3 Ruse Effect for ${target.name} (${points} Ruse Points): clumsy ${value} and enfeebled ${value}.`
        : `Chapter 3 Ruse Effect for ${target.name} (${points} Ruse Points): none (0 — removes active Combat Ruse effect).`;
    await ui.postRuse(text, flag, target);
    return;
  }
  if (picked.mode === "match") {
    const op: RuseOperation = { kind: "match", outcome: picked.outcome };
    const delta = ruseMatchDelta(picked.outcome);
    const sign = delta > 0 ? `+${delta}` : `${delta}`;
    const unit = Math.abs(delta) === 1 ? "Ruse Point" : "Ruse Points";
    await ui.postRuse(
      `Record Match Outcome: ${formatRuseMatchOutcome(picked.outcome)} (${sign} ${unit}).`,
      { id: RUSE_MATCH_OUTCOME_ID, op },
    );
    return;
  }
  if (picked.mode === "adjust") {
    const op: RuseOperation = { kind: "adjust", change: picked.change };
    const planned = planRuse(store.read(), op);
    await ui.postRuse(`GM Adjustment: ${planned.summary}`, { id: ui.newId(), op });
    return;
  }
  const actor = picked.actor ?? actors[0];
  if (!actor) return ui.warn("Select a character to roll Combat Ruse.");
  const allowed = ruseSkillChoices(actor, !!picked.allSkills);
  const stat = allowed.find((s) => s.slug === picked.skill);
  if (!stat) return ui.warn("Choose a skill the character can roll.");
  const dc =
    picked.dc !== undefined && Number.isFinite(picked.dc) && picked.dc > 0
      ? Math.trunc(picked.dc)
      : RUSE_DEFAULT_DC;
  const id = ui.newId();
  await stat.roll({
    dc,
    label: `Combat Ruse (${stat.label})`,
    traits: [...RUSE_TRAITS],
    extraRollOptions: [ruseOption(id, stat.slug), ...RUSE_TRAITS],
  });
}
