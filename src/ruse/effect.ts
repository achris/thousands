import { MODULE_ID } from "../constants.js";
import {
  RUSE_EFFECT_MAX_VALUE,
  RUSE_EFFECT_SLUG,
  buildWorkneshRuseEffect,
  planRuseDecay,
  type RuseConditionValue,
  type RuseDecayKind,
} from "../rules/index.js";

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

export interface RuseTargetRef {
  targetName: string;
  targetId?: string;
  targetUuid?: string;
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
  combatant?: CombatantLike | null;
  previous?: CombatHistoryLike | null;
  turns?: readonly CombatantLike[];
  combatants?: Iterable<CombatantLike> & { get?(id: string): CombatantLike | undefined };
}

export interface CombatUpdateChanges {
  round?: number | null;
  turn?: number | null;
}

export interface AppliedRuseDecayRecord {
  turnKey: string;
  kind: RuseDecayKind;
  previousValue: number;
  nextValue: RuseConditionValue;
  targetName: string;
  summary: string;
}

export interface RuseDecayState {
  decays?: Record<string, AppliedRuseDecayRecord>;
}

export interface RuseDecayStore<S extends RuseDecayState = RuseDecayState> {
  read(): S;
  write(state: S): Promise<unknown>;
}

export interface RuseDecayPoster {
  postRuse(text: string, data?: RuseDecayFlag, actor?: RuseEffectTarget): Promise<unknown>;
}

export interface RuseEffectFlag extends RuseTargetRef {
  kind: "effect";
  id: string;
  value: RuseConditionValue;
}

export interface RuseEffectEntry extends RuseEffectFlag {
  applied: boolean;
}

export interface RuseDecayFlag extends RuseTargetRef {
  kind: "decay";
  turnKey: string;
  combatId: string;
  round: number;
  turn: number;
  value: number;
}

export interface RuseDecayEntry extends RuseDecayFlag {
  applied: boolean;
}

/** Captures the identifying target reference stored on Chapter 3 effect and decay Apply Card flags. */
export function ruseTargetRef(
  actor: Pick<RuseEffectTarget, "name" | "id" | "uuid">,
): RuseTargetRef {
  return {
    targetName: actor.name,
    ...(actor.id ? { targetId: actor.id } : {}),
    ...(actor.uuid ? { targetUuid: actor.uuid } : {}),
  };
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
    if (current.update || actor.updateEmbeddedDocuments) {
      if (current.update) {
        await current.update({ "system.badge.value": value });
      } else {
        await actor.updateEmbeddedDocuments!("Item", [
          { _id: current.id, "system.badge.value": value },
        ]);
      }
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
  state: RuseDecayState,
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
export async function applyRuseDecayEntry<S extends RuseDecayState>(
  store: RuseDecayStore<S>,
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

function isSameCombatant(a: CombatantLike, b: CombatantLike): boolean {
  return a === b || (Boolean(a.id) && a.id === b.id);
}

/**
 * Handles Foundry's `updateCombat` hook on the active GM client only: detects forward turn
 * advancement (round increased, or same round and turn increased with a new active combatant) and
 * whispers a GM decay Apply Card keyed by `<combatId>:<round>:<turn>` when the ended combatant
 * carries `effect-worknesh-combat-ruse` with badge value > 0.
 */
export async function handleRuseCombatUpdate(
  combat: CombatLike,
  changed: CombatUpdateChanges | undefined,
  store: Pick<RuseDecayStore, "read">,
  ui: RuseDecayPoster,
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
  if (!endedCombatant) return false;
  if (nextRound === prevRound) {
    const nextCombatant =
      combat.combatant ?? (typeof nextTurn === "number" ? combat.turns?.[nextTurn] : undefined);
    if (nextCombatant && isSameCombatant(endedCombatant, nextCombatant)) return false;
  }

  const actor = endedCombatant.actor;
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
    ...ruseTargetRef(actor),
  };
  const text = `Turn ended for ${actor.name} (Round ${prevRound}, Turn ${prevTurn + 1}): Worknesh Combat Ruse is at ${value} (clumsy ${value}, enfeebled ${value}).`;
  await ui.postRuse(text, flag, actor);
  return true;
}
