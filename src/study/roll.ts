import {
  BRANCHES,
  KIUTU_ACTIVITY_LABELS,
  KIUTU_DC,
  MAX_BRANCH_LEVEL,
  RESEARCH_SITES,
  STUDENTS,
  actorParticipation,
  applyStudyOutcome,
  canDoActivity,
  cramCheckCount,
  cramEligibility,
  dcForLevel,
  isKiutuBonusActive,
  isKiutuSkill,
  isResearchSiteId,
  kiutuMonthStatus,
  normalizeKiutuAdjustment,
  normalizeKiutuState,
  researchDc,
  researchSkills,
  siteTally,
  type BranchId,
  type BranchKind,
  type DegreeOfSuccess,
  type KiutuAdjustment,
  type KiutuOperation,
  type KiutuParticipationActivity,
  type KiutuState,
  type ResearchSiteId,
} from "../rules/index.js";
import {
  readState,
  type AcademiaState,
  type ActorLike,
  type StudyActivity,
  type StudyEntry,
} from "./academia.js";
import {
  advanceKiutuMonth,
  formatKiutuSummary,
  kiutuOption,
  resetKiutu,
  type KiutuFlag,
  type KiutuStore,
} from "./kiutu.js";

/** The slice of a PF2e `Statistic` this module uses. */
export interface StatisticLike {
  slug: string;
  label: string;
  lore?: boolean;
  roll(args: {
    dc: number;
    label: string;
    traits: string[];
    extraRollOptions: string[];
    modifiers?: object[];
    callback?: (roll: unknown, outcome: DegreeOfSuccess | null | undefined) => void;
  }): Promise<unknown>;
}

export type StudyActor = ActorLike & {
  id?: string;
  name: string;
  skills: Record<string, StatisticLike>;
};

export type CheckChoice = { kind: BranchKind; slug: string; label: string };
export type AllowedActivities = Partial<Record<StudyActivity, boolean>>;
export type StudySetting = "cramStrict" | "skipAppliesToCram" | "autoAdvance";

/** Everything the flow needs from Foundry, so tests can stand in for it. */
export interface StudyUi {
  /** Shows the picker with one button per key of `allowed`, disabled where false. */
  pick(
    title: string,
    choices: CheckChoice[],
    allowed: AllowedActivities,
    notes?: readonly string[],
  ): Promise<{ activity: StudyActivity; choice: CheckChoice } | null>;
  warn(text: string): void;
  postSkip(
    actor: StudyActor,
    id: string,
    activity?: "practical-research" | "kiutu",
    month?: number,
  ): Promise<unknown>;
  setting(key: StudySetting): boolean;
  newId(): string;
}

const KINDS: BranchKind[] = ["primary", "secondary"];
export const STUDY_OPTION =
  /^thousands:study:([\w-]+):(?:(fatigue)|(?:(study|cram|practical-research):)?(primary|secondary))$/;
export const RESEARCH_NOTE_PREFIX = "thousands:research-note:";
const RESEARCH_SITE_PREFIX = "thousands:research-site:";
const KIUTU_MONTH_PREFIX = "thousands:kiutu-month:";

/** Roll option that marks a check as a Study, Cram, or Practical Research roll; PF2e carries it over to rerolls. */
export const studyOption = (id: string, activity: StudyActivity, kind: BranchKind) =>
  `thousands:study:${id}:${activity}:${kind}`;

/** Roll option naming the branch of a `/study` check for PF2e predicates (such as Mariama's RollTwice). */
export const studyBranchOption = (branchId: BranchId) => `study-check:branch:${branchId}`;

/** Roll option that carries an optional Practical Research unique-reward note on a check roll. */
export const researchNoteOption = (note: string) =>
  `${RESEARCH_NOTE_PREFIX}${encodeURIComponent(note)}`;

/** Roll option that carries the Practical Research site (and any lack of telepathy) on a check roll. */
export const researchSiteOption = (site: ResearchSiteId, telepathy?: boolean) =>
  `${RESEARCH_SITE_PREFIX}${site}${telepathy === false ? ":no-telepathy" : ""}`;

export function parseResearchSiteOption(
  option: string,
): { site: ResearchSiteId; telepathy?: false } | null {
  if (!option.startsWith(RESEARCH_SITE_PREFIX)) return null;
  const [site, flag] = option.slice(RESEARCH_SITE_PREFIX.length).split(":");
  if (!isResearchSiteId(site)) return null;
  return { site, ...(flag === "no-telepathy" ? { telepathy: false as const } : {}) };
}

/** Roll option carrying the Bloodsalt downtime month on a Bloodsalt Practical Research check across PF2e rerolls. */
export const kiutuMonthOption = (month: number) => `${KIUTU_MONTH_PREFIX}${month}`;

export function parseKiutuMonthOption(option: string): number | null {
  if (!option.startsWith(KIUTU_MONTH_PREFIX)) return null;
  const month = Number(option.slice(KIUTU_MONTH_PREFIX.length));
  return Number.isInteger(month) && month >= 1 ? month : null;
}

/** Roll option that marks a flat check as a Cram daily fatigue roll. */
export const fatigueOption = (id: string) => `thousands:study:${id}:fatigue`;

export interface ResearchFlag {
  id: string;
  kind: BranchKind;
  degree: DegreeOfSuccess;
  site?: ResearchSiteId;
  telepathy?: boolean;
  month?: number;
  check?: string;
  dc?: number;
  note?: string;
}

export type ResearchActivity = "practical-research" | "kiutu";

export type KiutuDialogAction =
  | { kind: "next-month" }
  | { kind: "adjust"; change: KiutuAdjustment }
  | { kind: "reset" }
  | { kind: "summary" };

export interface KiutuActionPick {
  /** Party-wide GM Bloodsalt/Kiutu control action chosen instead of a character check. */
  kiutuAction: KiutuDialogAction;
}

export interface ResearchCheckPick {
  activity?: ResearchActivity;
  kiutuAction?: undefined;
  actor: StudyActor;
  kind?: BranchKind;
  site?: ResearchSiteId;
  telepathy?: boolean;
  skill?: string;
  dc?: number;
  outcome?: DegreeOfSuccess;
  note?: string;
}

export type ResearchPick = KiutuActionPick | ResearchCheckPick;

export interface ResearchPickOptions {
  initialActivity?: ResearchActivity;
  kiutuState?: KiutuState;
}

export interface StartResearchOptions {
  initialActivity?: ResearchActivity;
  kiutuStore?: KiutuStore;
}

export interface ResearchUi {
  pickResearch(
    actors: readonly StudyActor[],
    options?: ResearchPickOptions,
  ): Promise<ResearchPick | null>;
  warn(text: string): void;
  postResearch(actor: StudyActor, data: ResearchFlag): Promise<unknown>;
  postKiutu?(text: string, data: KiutuFlag): Promise<unknown>;
  postSkip: StudyUi["postSkip"];
  postKiutuSummary?(text: string): Promise<unknown>;
  /** A PF2e circumstance modifier to add to a single check. */
  circumstance(label: string, value: number, slug?: string): object;
  newId(): string;
}

export function parseStudyOption(option: string): Omit<StudyEntry, "degree"> | null {
  const match = STUDY_OPTION.exec(option);
  if (!match) return null;
  if (match[2] === "fatigue") return { id: match[1]!, activity: "fatigue" };
  return {
    id: match[1]!,
    activity: (match[3] ?? "study") as StudyActivity,
    kind: match[4] as BranchKind,
  };
}

/** Branch and skill pairs the character can roll, Lore skills included where the branch allows. */
export function studyChoices(
  actor: StudyActor,
  state: AcademiaState,
  kinds: readonly BranchKind[] = KINDS,
): CheckChoice[] {
  return kinds.flatMap((kind) => {
    const branch = state.branches[kind];
    if (!branch) return [];
    const info = BRANCHES[branch.id];
    const lores = Object.values(actor.skills).filter((s) => s.lore);
    return info.skills
      .flatMap((slug) => (slug === "lore" ? lores : [actor.skills[slug]]))
      .flatMap((s) => s ?? [])
      .map(({ slug, label }) => ({
        kind,
        slug,
        label: `${info.label} ${branch.level}: ${label} (DC ${dcForLevel(branch.level)})`,
      }));
  });
}

/** Branches Cram may use right now: at least two levels below their cap. */
export function cramKinds(state: AcademiaState): BranchKind[] {
  const at = (k: BranchKind) => state.branches[k] ?? { level: MAX_BRANCH_LEVEL, starred: false };
  const branches = { primary: at("primary"), secondary: at("secondary") };
  return cramEligibility(branches, state.characterLevel, state.rank).branches;
}

async function rollStudy(
  actor: StudyActor,
  state: AcademiaState,
  activity: StudyActivity,
  id: string,
  choice: CheckChoice,
): Promise<DegreeOfSuccess | null> {
  const branch = state.branches[choice.kind];
  const statistic = actor.skills[choice.slug];
  if (!branch || !statistic) return null;
  let degree: DegreeOfSuccess | null = null;
  await statistic.roll({
    dc: dcForLevel(branch.level),
    label: `${activity === "cram" ? "Cram" : "Study"}: ${BRANCHES[branch.id].label} (${statistic.label})`,
    traits: ["downtime"],
    extraRollOptions: [
      studyOption(id, activity, choice.kind),
      studyBranchOption(branch.id),
      "downtime",
    ],
    callback: (_roll, outcome) => {
      degree = outcome ?? null;
    },
  });
  return degree;
}

function activeAdvantageNotes(state: AcademiaState): string[] {
  const branchIds = new Set(KINDS.flatMap((k) => state.branches[k]?.id ?? []));
  return (state.advantages ?? [])
    .filter((id) => branchIds.has(STUDENTS[id].branch))
    .map((id) => `${STUDENTS[id].label} (${BRANCHES[STUDENTS[id].branch].label})`);
}

/** Runs Study or Cram for a character: pick, roll at the engine's DC, leave the result in chat. */
export async function startStudy(actor: StudyActor, ui: StudyUi): Promise<void> {
  if (ui.setting("autoAdvance")) {
    return ui.warn(
      "Study and Cram are disabled while automatic even-level branch advancement is enabled.",
    );
  }
  const state = readState(actor);
  const choices = studyChoices(actor, state);
  if (!canDoActivity("study", state.rank) || choices.length === 0) {
    return ui.warn(`${actor.name} needs a branch feat and a rank that allows Study.`);
  }
  const skip = !!(state.flags.skipNext || state.flags.skipDowntime);
  const allowed: AllowedActivities = {
    study: !skip,
    cram:
      cramKinds(state).length > 0 &&
      !(state.flags.skipDowntime || (state.flags.skipNext && ui.setting("skipAppliesToCram"))),
  };
  const id = ui.newId();
  if (!allowed.study && !allowed.cram) {
    await ui.postSkip(actor, id);
    return;
  }
  const notes = activeAdvantageNotes(state);
  const first = await ui.pick("Study", choices, allowed, notes);
  if (!first || !allowed[first.activity]) return;
  if (first.activity === "study") {
    await rollStudy(actor, state, "study", id, first.choice);
    return;
  }
  // Cram is two Study checks (or three in Rain-Scribes with Haibram Thodja), priced sequentially.
  let current = state;
  let totalChecks = 2;
  for (let n = 1; n <= totalChecks; n++) {
    const baseOpen = ui.setting("cramStrict") ? cramKinds(current) : KINDS;
    const open =
      n === 3 ? baseOpen.filter((k) => current.branches[k]?.id === "rain-scribes") : baseOpen;
    const options = studyChoices(actor, current, open);
    if (n > 1 && options.length === 0) {
      const msg =
        n === 2
          ? "No branch is still 2 levels below its cap, so Cram ends after one check."
          : "Rain-Scribes is no longer 2 levels below its cap, so Cram ends after two checks.";
      return ui.warn(msg);
    }
    const title = n === 2 ? "Cram: second check" : "Cram: third check";
    const choice =
      n === 1 ? first.choice : (await ui.pick(title, options, { cram: true }, notes))?.choice;
    if (!choice) return;
    if (!open.includes(choice.kind)) {
      return ui.warn("Cram needs a branch at least 2 levels below its cap.");
    }
    const branch = current.branches[choice.kind];
    if (!branch) return;
    if (cramCheckCount(branch.id, current.advantages) > totalChecks) {
      totalChecks = cramCheckCount(branch.id, current.advantages);
    }
    const degree = await rollStudy(actor, current, "cram", `${id}-${n}`, choice);
    if (!degree) return;
    const next = applyStudyOutcome(branch, choice.kind, current.characterLevel, degree, {
      activity: "cram",
      branchId: branch.id,
      advantages: current.advantages,
    }).state;
    current = {
      ...current,
      branches: { ...current.branches, [choice.kind]: { ...branch, ...next } },
    };
  }
}

/** Skills offered for Practical Research: any when freeform, else the branch's and the site's. */
export function researchSkillChoices(
  actor: StudyActor,
  branchId: BranchId,
  site?: ResearchSiteId,
): StatisticLike[] {
  const all = Object.values(actor.skills);
  if (!site) return all;
  const slugs = researchSkills(branchId, site);
  return all.filter((s) => slugs.includes(s.slug) || (s.lore && slugs.includes("lore")));
}

function validateResearchActor(actor: StudyActor, ui: ResearchUi): AcademiaState | null {
  const state = readState(actor);
  if (!canDoActivity("practical-research", state.rank)) {
    ui.warn(
      `${actor.name} must hold Conversant or Lore-Speaker rank for Practical Research (current rank: ${state.rank}).`,
    );
    return null;
  }
  if (!state.branches.primary && !state.branches.secondary) {
    ui.warn(`${actor.name} needs a branch feat for Practical Research.`);
    return null;
  }
  return state;
}

function participationWarning(
  actorName: string,
  month: number,
  activity: KiutuParticipationActivity,
): string {
  return `${actorName} already participated in Month ${month} (${KIUTU_ACTIVITY_LABELS[activity]}). Only one Bloodsalt downtime activity is allowed per month; advance to the next month first.`;
}

/** Returns true if the actor's Bloodsalt monthly slot is open; warns and returns false if already used. */
function checkMonthlyParticipation(
  kiutu: KiutuState | undefined,
  actorId: string,
  actorName: string,
  ui: ResearchUi,
): boolean {
  const prior = kiutu ? actorParticipation(kiutu, actorId) : null;
  if (prior && kiutu) {
    ui.warn(participationWarning(actorName, kiutu.month, prior.activity));
    return false;
  }
  return true;
}

async function handleKiutuAction(
  action: KiutuDialogAction,
  ui: ResearchUi,
  kiutuStore?: KiutuStore,
): Promise<void> {
  if (action.kind === "next-month" && kiutuStore) {
    const next = await advanceKiutuMonth(kiutuStore, ui.newId());
    const { warning } = kiutuMonthStatus(next);
    if (warning) ui.warn(warning);
    return;
  }
  if (action.kind === "reset" && kiutuStore) {
    await resetKiutu(kiutuStore, ui.newId());
    return;
  }
  if (action.kind === "adjust") {
    const normalized = normalizeKiutuAdjustment(action.change);
    if (!normalized) {
      ui.warn("Enter a valid Restoration Points value.");
      return;
    }
    const op: KiutuOperation = { kind: "adjust", change: normalized };
    const label =
      normalized.mode === "delta"
        ? `GM adjusts Restoration Points (${normalized.amount >= 0 ? `+${normalized.amount}` : normalized.amount}).`
        : `GM sets Restoration Points to ${Math.max(0, normalized.rp)}.`;
    await ui.postKiutu?.(label, { id: ui.newId(), op });
    return;
  }
  if (action.kind === "summary") {
    await ui.postKiutuSummary?.(formatKiutuSummary(kiutuStore?.read()));
  }
}

/** Runs Practical Research or Rebuild Kiutu: GM picks character, activity, and check options. */
export async function startResearch(
  actors: StudyActor | readonly StudyActor[],
  ui: ResearchUi,
  options?: StartResearchOptions,
): Promise<void> {
  const list = Array.isArray(actors) ? (actors as readonly StudyActor[]) : [actors as StudyActor];
  if (list.length === 0) {
    return ui.warn("Select a token or assign a character for Practical Research.");
  }
  const pickOptions: ResearchPickOptions = {
    ...(options?.initialActivity ? { initialActivity: options.initialActivity } : {}),
    ...(options?.kiutuStore ? { kiutuState: normalizeKiutuState(options.kiutuStore.read()) } : {}),
  };
  const picked =
    Object.keys(pickOptions).length > 0
      ? await ui.pickResearch(list, pickOptions)
      : await ui.pickResearch(list);
  if (!picked) return;
  if (picked.kiutuAction) {
    await handleKiutuAction(picked.kiutuAction, ui, options?.kiutuStore);
    return;
  }
  const activity: ResearchActivity = picked.activity ?? "practical-research";
  const kiutu = options?.kiutuStore ? normalizeKiutuState(options.kiutuStore.read()) : undefined;
  const actorId = picked.actor.id ?? picked.actor.name;
  if (activity === "kiutu") {
    if (!checkMonthlyParticipation(kiutu, actorId, picked.actor.name, ui)) return;
    const kiutuState = kiutu ?? normalizeKiutuState();
    if (readState(picked.actor).flags.skipDowntime) {
      await ui.postSkip(picked.actor, ui.newId(), "kiutu", kiutuState.month);
      return;
    }
    const statistic =
      picked.skill && isKiutuSkill(picked.skill) ? picked.actor.skills[picked.skill] : undefined;
    if (!statistic) {
      return ui.warn("Choose Athletics, Crafting, or Society for Rebuild Kiutu.");
    }
    const dc =
      picked.dc !== undefined && Number.isFinite(picked.dc) && picked.dc > 0 ? picked.dc : KIUTU_DC;
    const id = ui.newId();
    await statistic.roll({
      dc,
      label: `Rebuild Kiutu (${statistic.label})`,
      ...(isKiutuBonusActive(kiutuState)
        ? { modifiers: [ui.circumstance("Rebuild Kiutu (previous month)", 1, "rebuild-kiutu")] }
        : {}),
      traits: ["downtime"],
      extraRollOptions: [kiutuOption(id, kiutuState.month, actorId), "downtime"],
    });
    return;
  }
  const state = validateResearchActor(picked.actor, ui);
  if (!state) return;
  const { site } = picked;
  if (site === "bloodsalt" && !checkMonthlyParticipation(kiutu, actorId, picked.actor.name, ui)) {
    return;
  }
  if (state.flags.skipDowntime) {
    if (site === "bloodsalt" && kiutu) {
      await ui.postSkip(picked.actor, ui.newId(), "practical-research", kiutu.month);
    } else {
      await ui.postSkip(picked.actor, ui.newId(), "practical-research");
    }
    return;
  }
  const kind = picked.kind;
  const branch = kind ? state.branches[kind] : undefined;
  if (!kind || !branch) {
    return ui.warn(`${picked.actor.name} has no ${kind ?? "selected"} branch feat.`);
  }
  const note = picked.note?.trim() || undefined;
  const info = site && RESEARCH_SITES[site];
  const telepathy = info?.needsTelepathy && picked.telepathy === false ? false : undefined;
  const tally = site && siteTally(Object.values(state.flags.applied ?? {}), site);
  const id = ui.newId();
  const dc =
    picked.dc !== undefined && Number.isFinite(picked.dc) && picked.dc > 0 ? picked.dc : undefined;
  if (picked.outcome) {
    const check = (picked.skill && picked.actor.skills[picked.skill]?.label) || picked.skill;
    await ui.postResearch(picked.actor, {
      id,
      kind,
      degree: picked.outcome,
      ...(site ? { site } : {}),
      ...(telepathy === false ? { telepathy } : {}),
      ...(site === "bloodsalt" && kiutu ? { month: kiutu.month } : {}),
      ...(check ? { check } : {}),
      ...(dc !== undefined ? { dc } : {}),
      ...(note ? { note } : {}),
    });
    return;
  }
  const statistic = picked.skill ? picked.actor.skills[picked.skill] : undefined;
  if (!statistic) {
    return ui.warn("Choose a skill to roll or select an outcome to record.");
  }
  await statistic.roll({
    dc: dc ?? researchDc(branch.level, site),
    label: `Practical Research${info ? ` at ${info.label}` : ""}: ${BRANCHES[branch.id].label} (${statistic.label})`,
    ...(info && tally?.penalty ? { modifiers: [ui.circumstance(info.label, tally.penalty)] } : {}),
    traits: ["downtime"],
    extraRollOptions: [
      studyOption(id, "practical-research", kind),
      ...(site ? [researchSiteOption(site, telepathy)] : []),
      ...(site === "bloodsalt" && kiutu ? [kiutuMonthOption(kiutu.month)] : []),
      ...(note ? [researchNoteOption(note)] : []),
      "downtime",
    ],
  });
}
