import { MODULE_ID } from "../constants.js";
import {
  RUSE_DEFAULT_DC,
  RUSE_SKILLS,
  RUSE_TRAITS,
  isRuseSkill,
  planRuse,
  rusePoints,
  type DegreeOfSuccess,
  type RuseOperation,
  type RuseState,
} from "../rules/index.js";
import type { MessageLike } from "../study/chat.js";
import type { StatisticLike } from "../study/roll.js";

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

export interface StoredRuseState extends RuseState {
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

export interface RuseEntry {
  id: string;
  key: string;
  op: RuseOperation;
}

export type RusePick = {
  mode: "check";
  actor?: RuseActor;
  skill?: string;
  dc?: number;
  allSkills?: boolean;
};

export interface RuseUi {
  pickRuse(args: {
    actors: readonly RuseActor[];
    isGM: boolean;
    state?: StoredRuseState;
  }): Promise<RusePick | null>;
  warn(text: string): void;
  postRuse(text: string, data?: RuseFlag, actor?: RuseActor): Promise<unknown>;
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

function isRuseOperation(op: unknown): op is RuseOperation {
  if (!op || typeof op !== "object") return false;
  const candidate = op as { kind?: unknown; degree?: unknown };
  return candidate.kind === "check" && isDegree(candidate.degree);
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
  return `check:${op.degree}`;
}

export function ruseEntryFromMessage(message: MessageLike): RuseEntry | null {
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

export function describeRuseEntry(
  state: StoredRuseState,
  entry: RuseEntry,
): { text: string; done: boolean } {
  const prev = state.history?.find((r) => r.id === entry.id);
  if (prev?.key === entry.key)
    return { text: `applied (${prev.summary.replace(/\.$/, "")}).`, done: true };
  if (prev) return { text: "the result changed; Apply replaces the old one.", done: false };
  return { text: planRuse(state, entry.op).summary, done: false };
}

function stripHistoryMeta(state: StoredRuseState): RuseState {
  return state.points !== undefined ? { points: rusePoints(state) } : {};
}

/** Replays applied entries chronologically from base so rerolling an earlier entry preserves later changes. */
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

export async function applyRuseEntry(
  store: RuseStore,
  entry: RuseEntry,
  ui?: Pick<RuseUi, "postRuse">,
): Promise<boolean> {
  const current = store.read();
  const existing = current.history ?? [];
  const idx = existing.findIndex((r) => r.id === entry.id);
  if (idx >= 0 && existing[idx]!.key === entry.key) return false;
  const base = current.base ?? stripHistoryMeta(current);
  const nextEntries =
    idx >= 0
      ? existing.map((r, i) => (i === idx ? { id: entry.id, key: entry.key, op: entry.op } : r))
      : [...existing, { id: entry.id, key: entry.key, op: entry.op }];
  const replayed = replayRuse(base, nextEntries);
  await store.write({ ...replayed.state, base, history: replayed.history });
  if (idx >= 0 && ui) {
    const prevPoints = rusePoints(current);
    const nextPoints = rusePoints(replayed.state);
    if (prevPoints !== nextPoints) {
      await ui.postRuse(
        `Reroll replaced an applied result: Ruse Points: ${prevPoints} → ${nextPoints}.`,
      );
    }
  }
  return true;
}

/** Runs the Combat Ruse roll workflow for a player's character or a GM's party characters. */
export async function startRuse(
  actors: readonly RuseActor[],
  store: RuseStore,
  ui: RuseUi,
  options?: { isGM?: boolean },
): Promise<void> {
  const isGM = options?.isGM === true;
  if (actors.length === 0) {
    return ui.warn("Select a token or assign a character to roll Combat Ruse.");
  }
  const picked = await ui.pickRuse({
    actors,
    isGM,
    ...(isGM ? { state: store.read() } : {}),
  });
  if (!picked) return;
  if (picked.mode !== "check") {
    return ui.warn("Only the GM can perform Combat Ruse management actions.");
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
