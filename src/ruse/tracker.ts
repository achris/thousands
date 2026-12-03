import { MODULE_ID } from "../constants.js";
import {
  RUSE_BONUS_XP_THRESHOLD,
  RUSE_DEFAULT_DC,
  RUSE_EFFECT_MAX_VALUE,
  RUSE_EFFECT_SLUG,
  RUSE_SKILLS,
  RUSE_TRAITS,
  buildWorkneshRuseEffect,
  formatGp,
  formatRuseMatchOutcome,
  isRuseMatchOutcome,
  isRuseSkill,
  planRuse,
  planRuseDecay,
  ruseConditionValue,
  ruseMatchDelta,
  rusePoints,
  ruseTier,
  type DegreeOfSuccess,
  type RuseAdjustChange,
  type RuseConditionValue,
  type RuseDecayKind,
  type RuseMatchOutcome,
  type RuseOperation,
  type RuseState,
} from "../rules/index.js";
import type { StatisticLike } from "../study/roll.js";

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

export interface RuseEffectItem {
  id: string;
  type?: string;
  system: {
    slug?: string | null;
    badge?: { type?: string; value?: number | null } | null;
  };
  update?(data: Record<string, unknown>): Promise<unknown>;
}

export interface RuseEffectTarget {
  id?: string;
  uuid?: string;
  name: string;
  type?: string;
  items: Iterable<RuseEffectItem>;
  createEmbeddedDocuments(type: "Item", sources: object[]): Promise<unknown>;
  deleteEmbeddedDocuments(type: "Item", ids: string[]): Promise<unknown>;
  updateEmbeddedDocuments?(type: "Item", updates: object[]): Promise<unknown>;
}

export interface RuseMessageLike {
  flags: Record<string, Record<string, unknown> | undefined>;
  actor?: unknown;
  update(data: Record<string, unknown>): Promise<unknown>;
}

export interface CombatantLike {
  id?: string;
  actor?: unknown;
}

export interface CombatHistoryLike {
  round?: number | null;
  turn?: number | null;
  combatantId?: string | null;
}

export interface CombatLike {
  id: string;
  round?: number | null;
  turn?: number | null;
  previous?: CombatHistoryLike | null;
  turns?: readonly CombatantLike[];
  combatants?: Iterable<CombatantLike> & { get?(id: string): CombatantLike | undefined };
}

export interface CombatUpdateChanges {
  round?: number | null;
  turn?: number | null;
}

export interface AppliedRuseRecord {
  id: string;
  key: string;
  op: RuseOperation;
  summary: string;
}

export interface AppliedRuseDecayRecord {
  turnKey: string;
  kind: RuseDecayKind;
  previousValue: number;
  nextValue: RuseConditionValue;
  targetName: string;
  summary: string;
}

export interface StoredRuseState extends RuseState {
  base?: RuseState;
  history?: AppliedRuseRecord[];
  decays?: Record<string, AppliedRuseDecayRecord>;
}

export interface RuseStore {
  read(): StoredRuseState;
  write(state: StoredRuseState): Promise<unknown>;
}

export interface RuseFlag {
  id: string;
  op: RuseOperation;
}

export interface RuseEffectFlag {
  kind: "effect";
  id: string;
  value: RuseConditionValue;
  targetName: string;
  targetId?: string;
  targetUuid?: string;
}

export interface RuseEffectEntry extends RuseEffectFlag {
  applied: boolean;
}

export interface RuseDecayFlag {
  kind: "decay";
  turnKey: string;
  combatId: string;
  round: number;
  turn: number;
  value: number;
  targetName: string;
  targetId?: string;
  targetUuid?: string;
}

export interface RuseDecayEntry extends RuseDecayFlag {
  applied: boolean;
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

function isRuseConditionValue(value: unknown): value is RuseConditionValue {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= RUSE_EFFECT_MAX_VALUE
  );
}

export function isRuseEffectFlag(value: unknown): value is RuseEffectFlag {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<RuseEffectFlag>;
  return (
    candidate.kind === "effect" &&
    typeof candidate.id === "string" &&
    isRuseConditionValue(candidate.value) &&
    typeof candidate.targetName === "string"
  );
}

export function isRuseEffectTarget(value: unknown): value is RuseEffectTarget {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<RuseEffectTarget>;
  return (
    typeof candidate.name === "string" &&
    candidate.items != null &&
    typeof candidate.createEmbeddedDocuments === "function" &&
    typeof candidate.deleteEmbeddedDocuments === "function"
  );
}

/** Returns all owned `effect-worknesh-combat-ruse` items on the actor, leaving other conditions untouched. */
export function findRuseEffectItems(actor: Pick<RuseEffectTarget, "items">): RuseEffectItem[] {
  return [...actor.items].filter(
    (item) =>
      item.system.slug === RUSE_EFFECT_SLUG && (item.type === undefined || item.type === "effect"),
  );
}

/** Returns the actor's active `effect-worknesh-combat-ruse` counter badge value, or 0 if absent. */
export function getRuseEffectValue(actor: Pick<RuseEffectTarget, "items">): number {
  const existing = findRuseEffectItems(actor)[0];
  const raw = existing?.system.badge?.value;
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 0;
}

/**
 * Idempotently sets an actor's `effect-worknesh-combat-ruse` counter badge (1–4) or removes it at 0.
 * Never mutates or deletes unrelated `clumsy` or `enfeebled` conditions.
 */
export async function applyWorkneshRuseEffect(
  actor: RuseEffectTarget,
  value: RuseConditionValue,
): Promise<{ changed: boolean; summary: string }> {
  const existing = findRuseEffectItems(actor);
  if (value === 0) {
    if (existing.length === 0) {
      return {
        changed: false,
        summary: `${actor.name} has no active Worknesh Combat Ruse effect.`,
      };
    }
    await actor.deleteEmbeddedDocuments(
      "Item",
      existing.map((item) => item.id),
    );
    return {
      changed: true,
      summary: `Removed Worknesh Combat Ruse from ${actor.name}.`,
    };
  }

  if (existing.length === 1) {
    const current = existing[0]!;
    if (current.system.badge?.value === value) {
      return {
        changed: false,
        summary: `${actor.name} already has Worknesh Combat Ruse (clumsy ${value}, enfeebled ${value}).`,
      };
    }
    if (current.update) {
      await current.update({ "system.badge.value": value });
      return {
        changed: true,
        summary: `Updated Worknesh Combat Ruse on ${actor.name} to clumsy ${value}, enfeebled ${value}.`,
      };
    }
    if (actor.updateEmbeddedDocuments) {
      await actor.updateEmbeddedDocuments("Item", [
        { _id: current.id, "system.badge.value": value },
      ]);
      return {
        changed: true,
        summary: `Updated Worknesh Combat Ruse on ${actor.name} to clumsy ${value}, enfeebled ${value}.`,
      };
    }
  }

  if (existing.length > 0) {
    await actor.deleteEmbeddedDocuments(
      "Item",
      existing.map((item) => item.id),
    );
  }
  await actor.createEmbeddedDocuments("Item", [buildWorkneshRuseEffect(value)]);
  return {
    changed: true,
    summary: `Applied Worknesh Combat Ruse (clumsy ${value}, enfeebled ${value}) to ${actor.name}.`,
  };
}

export function ruseEffectEntryFromMessage(message: RuseMessageLike): RuseEffectEntry | null {
  const mod = message.flags[MODULE_ID];
  const flag = mod?.ruseEffect;
  if (!isRuseEffectFlag(flag)) return null;
  return {
    ...flag,
    applied: typeof mod?.appliedAt === "number",
  };
}

export function describeRuseEffectEntry(
  actor: Pick<RuseEffectTarget, "name" | "items">,
  entry: RuseEffectEntry,
): { text: string; done: boolean } {
  const existing = findRuseEffectItems(actor);
  if (entry.applied) {
    const label =
      entry.value > 0
        ? `Worknesh Combat Ruse (clumsy ${entry.value}, enfeebled ${entry.value}) on ${actor.name}`
        : `removed Worknesh Combat Ruse from ${actor.name}`;
    return { text: `applied (${label}).`, done: true };
  }
  if (entry.value === 0) {
    if (existing.length === 0) {
      return {
        text: `${actor.name} has no active Worknesh Combat Ruse effect (0 Ruse condition value).`,
        done: true,
      };
    }
    return {
      text: `Remove Worknesh Combat Ruse from ${actor.name} (0 Ruse condition value).`,
      done: false,
    };
  }
  if (existing.length === 1 && existing[0]!.system.badge?.value === entry.value) {
    return {
      text: `${actor.name} already has Worknesh Combat Ruse (clumsy ${entry.value}, enfeebled ${entry.value}).`,
      done: true,
    };
  }
  if (existing.length > 0) {
    return {
      text: `Update Worknesh Combat Ruse on ${actor.name} to clumsy ${entry.value}, enfeebled ${entry.value}.`,
      done: false,
    };
  }
  return {
    text: `Apply Worknesh Combat Ruse (clumsy ${entry.value}, enfeebled ${entry.value}) to ${actor.name}.`,
    done: false,
  };
}

export function isRuseDecayFlag(value: unknown): value is RuseDecayFlag {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<RuseDecayFlag>;
  return (
    candidate.kind === "decay" &&
    typeof candidate.turnKey === "string" &&
    typeof candidate.combatId === "string" &&
    typeof candidate.round === "number" &&
    Number.isInteger(candidate.round) &&
    candidate.round >= 1 &&
    typeof candidate.turn === "number" &&
    Number.isInteger(candidate.turn) &&
    candidate.turn >= 0 &&
    typeof candidate.value === "number" &&
    Number.isInteger(candidate.value) &&
    candidate.value > 0 &&
    typeof candidate.targetName === "string"
  );
}

export function ruseDecayEntryFromMessage(message: RuseMessageLike): RuseDecayEntry | null {
  const mod = message.flags[MODULE_ID];
  const flag = mod?.ruseDecay;
  if (!isRuseDecayFlag(flag)) return null;
  return {
    ...flag,
    applied: typeof mod?.appliedAt === "number",
  };
}

export function describeRuseDecayEntry(
  state: StoredRuseState,
  actor: Pick<RuseEffectTarget, "name" | "items">,
  entry: RuseDecayEntry,
): { text: string; done: boolean } {
  const recorded = state.decays?.[entry.turnKey];
  if (recorded) {
    return { text: `applied (${recorded.summary.replace(/\.$/, "")}).`, done: true };
  }
  const currentValue = getRuseEffectValue(actor);
  if (currentValue <= 0) {
    return { text: `${actor.name} has no active Worknesh Combat Ruse effect.`, done: true };
  }
  return {
    text: `${actor.name}'s turn ended (Round ${entry.round}, Turn ${entry.turn + 1}): Worknesh Combat Ruse is at ${currentValue} (clumsy ${currentValue}, enfeebled ${currentValue}).`,
    done: false,
  };
}

/**
 * Idempotently decrements `effect-worknesh-combat-ruse` for a combat turn key (-1 normal or -2
 * critical hit), deleting the embedded effect item at <= 0 without touching unrelated conditions.
 */
export async function applyRuseDecayEntry(
  store: RuseStore,
  actor: RuseEffectTarget,
  entry: RuseDecayEntry,
  kind: RuseDecayKind,
): Promise<boolean> {
  const current = store.read();
  if (current.decays?.[entry.turnKey]) return false;
  const currentValue = getRuseEffectValue(actor);
  if (currentValue <= 0) return false;
  const outcome = planRuseDecay(currentValue, kind);
  await applyWorkneshRuseEffect(actor, outcome.nextValue);
  const record: AppliedRuseDecayRecord = {
    turnKey: entry.turnKey,
    kind,
    previousValue: outcome.previousValue,
    nextValue: outcome.nextValue,
    targetName: actor.name,
    summary: outcome.summary,
  };
  await store.write({
    ...current,
    decays: { ...(current.decays ?? {}), [entry.turnKey]: record },
  });
  return true;
}

function findEndedCombatant(
  combat: CombatLike,
  prevTurn: number,
  combatantId: string | null | undefined,
): CombatantLike | undefined {
  if (combatantId) {
    const fromGet = combat.combatants?.get?.(combatantId);
    if (fromGet) return fromGet;
    if (combat.combatants) {
      for (const c of combat.combatants) {
        if (c.id === combatantId) return c;
      }
    }
    const fromTurns = combat.turns?.find((c) => c.id === combatantId);
    if (fromTurns) return fromTurns;
  }
  return combat.turns?.[prevTurn];
}

/**
 * Handles Foundry's `updateCombat` hook on the active GM client only: detects forward turn
 * advancement (round increased, or same round and turn increased) and whispers a GM decay
 * Apply Card keyed by `<combatId>:<round>:<turn>` when the ended combatant carries
 * `effect-worknesh-combat-ruse` with badge value > 0.
 */
export async function handleRuseCombatUpdate(
  combat: CombatLike,
  changed: CombatUpdateChanges | undefined,
  store: RuseStore,
  ui: Pick<RuseUi, "postRuse">,
  options: { isActiveGM: boolean },
): Promise<boolean> {
  if (!options.isActiveGM) return false;
  if (changed && changed.round === undefined && changed.turn === undefined) return false;
  if (!combat.id) return false;

  const prevRound = combat.previous?.round;
  const prevTurn = combat.previous?.turn;
  const nextRound = combat.round;
  const nextTurn = combat.turn;

  if (
    typeof prevRound !== "number" ||
    !Number.isInteger(prevRound) ||
    prevRound < 1 ||
    typeof prevTurn !== "number" ||
    !Number.isInteger(prevTurn) ||
    prevTurn < 0 ||
    typeof nextRound !== "number" ||
    !Number.isInteger(nextRound) ||
    nextRound < 1
  ) {
    return false;
  }

  const movedForward =
    nextRound > prevRound ||
    (nextRound === prevRound &&
      typeof nextTurn === "number" &&
      Number.isInteger(nextTurn) &&
      nextTurn > prevTurn);
  if (!movedForward) return false;

  const endedCombatant = findEndedCombatant(combat, prevTurn, combat.previous?.combatantId);
  const actor = endedCombatant?.actor;
  if (!isRuseEffectTarget(actor)) return false;

  const value = getRuseEffectValue(actor);
  if (value <= 0) return false;

  const turnKey = `${combat.id}:${prevRound}:${prevTurn}`;
  if (store.read().decays?.[turnKey]) return false;

  const flag: RuseDecayFlag = {
    kind: "decay",
    turnKey,
    combatId: combat.id,
    round: prevRound,
    turn: prevTurn,
    value,
    targetName: actor.name,
    ...(actor.id ? { targetId: actor.id } : {}),
    ...(actor.uuid ? { targetUuid: actor.uuid } : {}),
  };
  const text = `Turn ended for ${actor.name} (Round ${prevRound}, Turn ${prevTurn + 1}): Worknesh Combat Ruse is at ${value} (clumsy ${value}, enfeebled ${value}).`;
  await ui.postRuse(text, flag, actor);
  return true;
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
      const base = state.base ?? stripHistoryMeta(state);
      const nextEntries = history.map((r, i) =>
        i === idx ? { id: entry.id, key: entry.key, op: entry.op } : r,
      );
      const projected = replayRuse(base, nextEntries).state;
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
  const base = current.base ?? stripHistoryMeta(current);
  const nextEntries =
    idx >= 0
      ? existing.map((r, i) => (i === idx ? { id: entry.id, key: entry.key, op: entry.op } : r))
      : [...existing, { id: entry.id, key: entry.key, op: entry.op }];
  const replayed = replayRuse(base, nextEntries);
  await store.write({
    ...replayed.state,
    base,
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
      targetName: target.name,
      ...(target.id ? { targetId: target.id } : {}),
      ...(target.uuid ? { targetUuid: target.uuid } : {}),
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
