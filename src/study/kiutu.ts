import { MODULE_ID } from "../constants.js";
import {
  BLOODSALT_RESEARCH_XP,
  KIUTU_MAX_RP_XP,
  KIUTU_RP_XP,
  KIUTU_SKILLS,
  kiutuChapter2Summary,
  normalizeKiutuAdjustment,
  normalizeKiutuState,
  planKiutu,
  replayKiutu,
  type DegreeOfSuccess,
  type KiutuOperation,
  type KiutuState,
} from "../rules/index.js";
import type { ActorLike, AppliedRecord, StudyEntry } from "./academia.js";
import type { MessageLike } from "./chat.js";
import type { StatisticLike, StudyActor } from "./roll.js";

const DEGREES = new Set<DegreeOfSuccess>([
  "criticalSuccess",
  "success",
  "failure",
  "criticalFailure",
]);

export interface AppliedKiutuRecord {
  id: string;
  key: string;
  op: KiutuOperation;
  summary: string;
}

export interface StoredKiutuState extends Partial<KiutuState> {
  base?: KiutuState;
  history?: AppliedKiutuRecord[];
}

export interface KiutuStore {
  read(): StoredKiutuState;
  write(state: StoredKiutuState): Promise<unknown>;
}

export interface KiutuFlag {
  id: string;
  op: KiutuOperation;
}

export interface KiutuEntry {
  id: string;
  key: string;
  op: KiutuOperation;
}

export const KIUTU_OPTION = /^thousands:kiutu:([\w-]+):(\d+):([^:]+)$/;

/** Roll option carrying a stable Rebuild Kiutu action ID, month, and actor across PF2e rerolls. */
export const kiutuOption = (id: string, month: number, actorId: string): string =>
  `thousands:kiutu:${id}:${month}:${encodeURIComponent(actorId)}`;

export function parseKiutuOption(
  option: string,
): { id: string; month: number; actorId: string } | null {
  const match = KIUTU_OPTION.exec(option);
  if (!match) return null;
  const month = Number(match[2]);
  if (!Number.isInteger(month) || month < 1) return null;
  return { id: match[1]!, month, actorId: decodeURIComponent(match[3]!) };
}

/** Allowed Rebuild Kiutu skills present on the actor (`athletics`, `crafting`, `society`). */
export function kiutuSkillChoices(actor: StudyActor): StatisticLike[] {
  return KIUTU_SKILLS.flatMap((slug) => (actor.skills[slug] ? [actor.skills[slug]] : []));
}

export function kiutuOpKey(op: KiutuOperation): string {
  switch (op.kind) {
    case "check":
      return `check:${op.actorId}:${op.month}:${op.degree}`;
    case "downtime-skip":
      return `downtime-skip:${op.actorId}:${op.month}`;
    case "bloodsalt-research":
      return `bloodsalt-research:${op.actorId}:${op.month}:${op.degree}`;
    case "next-month":
      return "next-month";
    case "adjust": {
      const normalized =
        normalizeKiutuAdjustment(op.change) ??
        (op.change.mode === "delta" ? { mode: "delta", amount: 0 } : { mode: "set", rp: 0 });
      return normalized.mode === "delta"
        ? `adjust:delta:${normalized.amount}`
        : `adjust:set:${normalized.rp}`;
    }
    case "reset":
      return "reset";
  }
}

function isValidKiutuFlagOp(op: unknown): op is KiutuOperation {
  if (!op || typeof op !== "object" || !("kind" in op)) return false;
  const candidate = op as KiutuOperation;
  if (candidate.kind === "check") return true;
  if (candidate.kind === "adjust" && candidate.change && typeof candidate.change === "object") {
    if (candidate.change.mode === "delta" || candidate.change.mode === "set") {
      return normalizeKiutuAdjustment(candidate.change) !== null;
    }
  }
  return false;
}

export function kiutuEntryFromOperation(id: string, op: KiutuOperation): KiutuEntry {
  return { id, key: kiutuOpKey(op), op };
}

/** Extracts a Rebuild Kiutu entry from a PF2e roll message or module flag. */
export function kiutuEntryFromMessage(message: MessageLike): KiutuEntry | null {
  const flag = message.flags[MODULE_ID]?.kiutu as KiutuFlag | undefined;
  if (flag && typeof flag.id === "string" && isValidKiutuFlagOp(flag.op)) {
    return { id: flag.id, key: kiutuOpKey(flag.op), op: flag.op };
  }
  const ctx = message.flags.pf2e?.context as
    { options?: Iterable<string>; outcome?: DegreeOfSuccess | null } | undefined;
  if (!ctx?.options || !ctx.outcome || !DEGREES.has(ctx.outcome)) return null;
  const parsed = [...ctx.options].map(parseKiutuOption).find((entry) => entry !== null);
  if (!parsed) return null;
  const actorName =
    message.actor && "name" in message.actor && typeof message.actor.name === "string"
      ? message.actor.name
      : undefined;
  const op: KiutuOperation = {
    kind: "check",
    actorId: parsed.actorId,
    ...(actorName ? { actorName } : {}),
    month: parsed.month,
    degree: ctx.outcome,
  };
  return { id: parsed.id, key: kiutuOpKey(op), op };
}

/** Spoiler-free mechanical preview or applied status for a Rebuild Kiutu Apply Card. */
export function describeKiutuEntry(
  state: StoredKiutuState,
  entry: KiutuEntry,
): { text: string; done: boolean } {
  const prev = state.history?.find((r) => r.id === entry.id);
  if (prev?.key === entry.key) {
    return { text: `applied (${prev.summary.replace(/\.$/, "")}).`, done: true };
  }
  if (prev) return { text: "the result changed; Apply replaces the old one.", done: false };
  return { text: planKiutu(state, entry.op).summary, done: false };
}

/** Commits a Rebuild Kiutu entry via deterministic replay from `base`; no-op if already applied identically. */
export async function applyKiutuEntry(store: KiutuStore, entry: KiutuEntry): Promise<boolean> {
  const current = store.read();
  const existing = current.history ?? [];
  const idx = existing.findIndex((r) => r.id === entry.id);
  if (idx >= 0 && existing[idx]!.key === entry.key) return false;
  const base = current.base ? normalizeKiutuState(current.base) : normalizeKiutuState(current);
  const nextItems =
    idx >= 0
      ? existing.map((r, i) => (i === idx ? { id: entry.id, key: entry.key, op: entry.op } : r))
      : [...existing, { id: entry.id, key: entry.key, op: entry.op }];
  const replayed = replayKiutu(
    base,
    nextItems.map((item) => item.op),
  );
  const history: AppliedKiutuRecord[] = nextItems.map((item, i) => ({
    id: item.id,
    key: item.key,
    op: item.op,
    summary: replayed.plans[i]!.summary,
  }));
  await store.write({ ...replayed.state, base, history });
  return true;
}

/** Advances the Bloodsalt/Kiutu downtime month via deterministic history replay. */
export async function advanceKiutuMonth(store: KiutuStore, id: string): Promise<KiutuState> {
  const op: KiutuOperation = { kind: "next-month" };
  await applyKiutuEntry(store, { id, key: kiutuOpKey(op), op });
  return normalizeKiutuState(store.read());
}

/** Resets the Bloodsalt/Kiutu tracker to Month 1 / 0 RP via deterministic history replay. */
export async function resetKiutu(store: KiutuStore, id: string): Promise<KiutuState> {
  const op: KiutuOperation = { kind: "reset" };
  await applyKiutuEntry(store, { id, key: kiutuOpKey(op), op });
  return normalizeKiutuState(store.read());
}

/** Syncs a Bloodsalt Practical Research outcome or Bloodsalt/Kiutu Downtime Skip into the party Kiutu store. */
export async function syncStudyToKiutu(
  store: KiutuStore,
  actor: Pick<ActorLike, "id" | "name">,
  entry: StudyEntry,
  record: Pick<AppliedRecord, "result">,
): Promise<void> {
  const isDowntimeSkip =
    entry.degree === "skipped" &&
    (entry.activity === "kiutu" ||
      (entry.activity === "practical-research" &&
        (entry.site === "bloodsalt" || (entry.site === undefined && entry.month !== undefined))));
  const isBloodsaltResearch =
    entry.activity === "practical-research" &&
    entry.site === "bloodsalt" &&
    record.result !== undefined;
  if (!isDowntimeSkip && !isBloodsaltResearch) return;
  const stored = store.read();
  const existingOp = stored.history?.find((r) => r.id === entry.id)?.op;
  const existingMonth = existingOp && "month" in existingOp ? existingOp.month : undefined;
  const month = entry.month ?? existingMonth ?? normalizeKiutuState(stored).month;
  const actorId = actor.id ?? actor.name ?? "unknown";
  const op: KiutuOperation = isDowntimeSkip
    ? {
        kind: "downtime-skip",
        actorId,
        ...(actor.name ? { actorName: actor.name } : {}),
        month,
      }
    : {
        kind: "bloodsalt-research",
        actorId,
        ...(actor.name ? { actorName: actor.name } : {}),
        month,
        degree: record.result!,
      };
  await applyKiutuEntry(store, kiutuEntryFromOperation(entry.id, op));
}

/** Formats the GM-only Chapter 2 Rebuild Kiutu summary from party Bloodsalt/Kiutu state. */
export function formatKiutuSummary(rawState?: Partial<KiutuState>): string {
  const summary = kiutuChapter2Summary(rawState);
  const dcNote =
    summary.distressDcAdjustment > 0
      ? `+${summary.distressDcAdjustment} (+1 per RP below 5)`
      : "+0 (5+ RP reached)";
  const researchLabel =
    summary.bloodsaltResearchSuccesses === 1
      ? "1 success"
      : `${summary.bloodsaltResearchSuccesses} successes`;
  return [
    "Book 3: Rebuild Kiutu — Chapter 2 Summary (pp. 23, 25–26)",
    `Restoration Points (RP): ${summary.rp}`,
    `Survivor outcome tier: ${summary.survivorTier.label} — ${summary.survivorTier.summary}`,
    `Chapter 2 distress-check DC adjustment: ${dcNote}`,
    `XP breakdown: ${summary.researchXp} XP Bloodsalt Practical Research (${researchLabel} × ${BLOODSALT_RESEARCH_XP} XP) + ${summary.rpXp} XP Rebuild Kiutu (${summary.rp} RP × ${KIUTU_RP_XP} XP, max ${KIUTU_MAX_RP_XP} XP) = ${summary.totalXp} XP total`,
  ].join("\n");
}
