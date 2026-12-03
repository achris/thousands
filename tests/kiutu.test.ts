import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hasNextMonthBonus,
  isKiutuBonusActive,
  monthParticipants,
  type DegreeOfSuccess,
} from "../src/rules/index.js";
import {
  applyStudy,
  featFor,
  levelOption,
  type ItemLike,
  type StudyFlags,
} from "../src/study/academia.js";
import { describeEntry, entryFromMessage, type MessageLike } from "../src/study/chat.js";
import {
  KIUTU_STATE_KEY,
  registerStudy,
  renderKiutuCard,
  renderKiutuStatus,
  renderKiutuSummaryHtml,
  research,
} from "../src/study/foundry.js";
import {
  kiutuMonthOption,
  researchSiteOption,
  startResearch,
  studyOption,
  type KiutuActionPick,
  type ResearchCheckPick,
  type ResearchUi,
  type StudyActor,
} from "../src/study/roll.js";
import {
  advanceKiutuMonth,
  applyKiutuEntry,
  describeKiutuEntry,
  formatKiutuSummary,
  kiutuEntryFromMessage,
  kiutuEntryFromOperation,
  kiutuOption,
  parseKiutuOption,
  resetKiutu,
  type KiutuFlag,
  type KiutuStore,
  type StoredKiutuState,
} from "../src/study/kiutu.js";

afterEach(() => vi.unstubAllGlobals());

function makePc(id = "pc-1", name = "Initiate PC", initialFlags: StudyFlags = {}) {
  const skill = (slug: string, label: string) => ({
    slug,
    label,
    roll: vi.fn(async () => undefined),
  });
  let studyFlag: StudyFlags = structuredClone(initialFlags);
  const items: ItemLike[] = [];
  const actor: StudyActor = {
    id,
    name,
    type: "character",
    level: 9,
    items, // No rank feat (defaults to initiate) and no branch feat!
    skills: {
      athletics: skill("athletics", "Athletics"),
      crafting: skill("crafting", "Crafting"),
      society: skill("society", "Society"),
      arcana: skill("arcana", "Arcana"),
      diplomacy: skill("diplomacy", "Diplomacy"),
    },
    getFlag: (_scope: string, key: string) =>
      key === "study" ? structuredClone(studyFlag) : undefined,
    setFlag: vi.fn(async (_scope: string, key: string, value: unknown) => {
      if (key === "study") studyFlag = structuredClone(value as StudyFlags);
    }),
    createEmbeddedDocuments: vi.fn(async (_type: "Item", sources: object[]) => {
      for (const source of sources as { _id?: string; system?: { slug?: string } }[]) {
        items.push({
          id: source._id ?? `item-${items.length + 1}`,
          system: { slug: source.system?.slug ?? null },
        });
      }
      return [];
    }),
    deleteEmbeddedDocuments: vi.fn(async (_type: "Item", ids: string[]) => {
      for (const removeId of ids) {
        const idx = items.findIndex((item) => item.id === removeId);
        if (idx >= 0) items.splice(idx, 1);
      }
      return [];
    }),
  };
  return { actor, flags: () => studyFlag, items };
}

function makeResearchPc(id = "pc-res", name = "Conversant PC", initialFlags: StudyFlags = {}) {
  const pc = makePc(id, name, initialFlags);
  const feats = [
    featFor("academia:rank:conversant"),
    featFor("academia:branch:primary:uzunjati"),
    featFor(levelOption("uzunjati", 1)),
    featFor(levelOption("uzunjati", 2)),
  ];
  for (const feat of feats) {
    pc.items.push({ id: feat._id, system: { slug: feat.system.slug } });
  }
  return pc;
}

function makeResearchUi(
  pick: KiutuActionPick | (Omit<ResearchCheckPick, "actor"> & { actor?: StudyActor }) | null,
  id = "kiutu-1",
) {
  const ui = {
    warn: vi.fn<(text: string) => void>(),
    newId: () => id,
    circumstance: (label: string, value: number) => ({ label, value }),
    postSkip: vi.fn(async () => undefined),
    postResearch: vi.fn(async () => undefined),
    postKiutu: vi.fn<(text: string, data: KiutuFlag) => Promise<void>>(async () => undefined),
    postKiutuSummary: vi.fn<(text: string) => Promise<void>>(async () => undefined),
    pickResearch: vi.fn(async (actors: readonly StudyActor[]) =>
      pick
        ? "kiutuAction" in pick && pick.kiutuAction
          ? pick
          : { actor: pick.actor ?? actors[0]!, ...pick }
        : null,
    ),
  } satisfies ResearchUi;
  return ui;
}

function makeStore(initial: StoredKiutuState = {}) {
  let state: StoredKiutuState = structuredClone(initial);
  const store = {
    read: () => structuredClone(state),
    write: vi.fn(async (next: StoredKiutuState) => {
      state = structuredClone(next);
    }),
    current: () => state,
  } satisfies KiutuStore & { current(): StoredKiutuState };
  return store;
}

function makeRollMessage(
  options: string[],
  outcome: DegreeOfSuccess,
  actor?: { id?: string; name?: string },
): MessageLike {
  return {
    actor: actor as MessageLike["actor"],
    flags: { pf2e: { context: { options, outcome } } },
    update: vi.fn(async () => undefined),
  };
}

interface FakeEl {
  tag: string;
  className: string;
  type: string;
  textContent: string;
  disabled: boolean;
  children: FakeEl[];
  append(...nodes: FakeEl[]): void;
  addEventListener(event: string, fn: () => unknown): void;
  click(): Promise<void>;
  querySelector(selector: string): FakeEl | null;
}

function createFakeEl(tag: string): FakeEl {
  const listeners = new Map<string, (() => unknown)[]>();
  const children: FakeEl[] = [];
  const el: FakeEl = {
    tag,
    className: "",
    type: "",
    textContent: "",
    disabled: false,
    children,
    append(...nodes: FakeEl[]) {
      children.push(...nodes);
    },
    addEventListener(event: string, fn: () => unknown) {
      (listeners.get(event) ?? listeners.set(event, []).get(event)!).push(fn);
    },
    async click() {
      for (const fn of listeners.get("click") ?? []) await fn();
    },
    querySelector(selector: string) {
      return selector === ".message-content" ? el : null;
    },
  };
  return el;
}

describe("Rebuild Kiutu workflow & store", () => {
  it("parses thousands:kiutu roll options, applies outcomes once, and replaces prior outcomes cleanly on reroll", async () => {
    const opt1 = kiutuOption("k-1", 1, "actor-1");
    expect(opt1).toMatch(/^thousands:kiutu:k-1:/);
    expect(parseKiutuOption(opt1)).toEqual({ id: "k-1", month: 1, actorId: "actor-1" });

    const store = makeStore();
    const firstMsg = makeRollMessage([opt1, "downtime"], "criticalSuccess", {
      id: "actor-1",
      name: "Nia",
    });
    const firstEntry = kiutuEntryFromMessage(firstMsg)!;
    expect(firstEntry).not.toBeNull();
    expect(describeKiutuEntry(store.read(), firstEntry)).toEqual({
      text: "Restoration Points 0 → 1 (+1); +1 circumstance bonus to Rebuild Kiutu checks next month.",
      done: false,
    });

    // Apply first check (Critical Success -> +1 RP + next-month bonus)
    expect(await applyKiutuEntry(store, firstEntry)).toBe(true);
    expect(store.current().rp).toBe(1);
    expect(hasNextMonthBonus(store.current(), 1)).toBe(true);
    expect(store.current().base).toEqual({
      month: 1,
      rp: 0,
      critsByMonth: {},
      participation: {},
      bloodsaltResearchSuccesses: 0,
    });
    expect(store.current().history).toHaveLength(1);
    expect(describeKiutuEntry(store.read(), firstEntry)).toEqual({
      text: "applied (Restoration Points 0 → 1 (+1); +1 circumstance bonus to Rebuild Kiutu checks next month).",
      done: true,
    });

    // Duplicate Apply click is a no-op
    store.write.mockClear();
    expect(await applyKiutuEntry(store, firstEntry)).toBe(false);
    expect(store.write).not.toHaveBeenCalled();
    expect(store.current().rp).toBe(1);

    // Second actor applies a Success -> 2 RP total
    const opt2 = kiutuOption("k-2", 1, "actor-2");
    const secondEntry = kiutuEntryFromMessage(makeRollMessage([opt2, "downtime"], "success"))!;
    expect(await applyKiutuEntry(store, secondEntry)).toBe(true);
    expect(store.current().rp).toBe(2);
    expect(store.current().history).toHaveLength(2);

    // Native PF2e Hero Point / fortune reroll keeps the same action ID ("k-1") with a new outcome
    const rerolled = kiutuEntryFromMessage(
      makeRollMessage([opt1, "downtime"], "criticalFailure", { id: "actor-1", name: "Nia" }),
    )!;
    expect(describeKiutuEntry(store.read(), rerolled)).toEqual({
      text: "the result changed; Apply replaces the old one.",
      done: false,
    });
    expect(await applyKiutuEntry(store, rerolled)).toBe(true);
    // Replayed from base (0 RP): k-1 critFail clamps to 0 RP (no bonus), then k-2 success -> 1 RP
    expect(store.current().rp).toBe(1);
    expect(hasNextMonthBonus(store.current(), 1)).toBe(false);
    expect(store.current().history).toHaveLength(2);
    expect(describeKiutuEntry(store.read(), rerolled)).toEqual({
      text: "applied (Restoration Points 0 → 0 (minimum 0)).",
      done: true,
    });
  });

  it("allows any PC (without Conversant rank or branch feat) to roll Rebuild Kiutu at DC 24 or an overridden DC", async () => {
    const { actor } = makePc("pc-init", "Branchless Initiate");
    const store = makeStore({ month: 2, rp: 1 });
    const ui = makeResearchUi({ activity: "kiutu", skill: "crafting" });

    await startResearch(actor, ui, { initialActivity: "kiutu", kiutuStore: store });

    expect(ui.warn).not.toHaveBeenCalled();
    expect(ui.pickResearch).toHaveBeenCalledWith([actor], {
      initialActivity: "kiutu",
      kiutuState: {
        month: 2,
        rp: 1,
        critsByMonth: {},
        participation: {},
        bloodsaltResearchSuccesses: 0,
      },
    });
    expect(actor.skills.crafting!.roll).toHaveBeenCalledWith({
      dc: 24,
      label: "Rebuild Kiutu (Crafting)",
      traits: ["downtime"],
      extraRollOptions: [kiutuOption("kiutu-1", 2, "pc-init"), "downtime"],
    });

    // Respects GM DC override and accepts athletics / society as well
    const overrideUi = makeResearchUi({ activity: "kiutu", skill: "society", dc: 27 });
    await startResearch(actor, overrideUi, { kiutuStore: store });
    expect(actor.skills.society!.roll).toHaveBeenCalledWith({
      dc: 27,
      label: "Rebuild Kiutu (Society)",
      traits: ["downtime"],
      extraRollOptions: [kiutuOption("kiutu-1", 2, "pc-init"), "downtime"],
    });

    // Rejects non-Kiutu skills
    const badSkillUi = makeResearchUi({ activity: "kiutu", skill: "arcana" });
    await startResearch(actor, badSkillUi, { kiutuStore: store });
    expect(actor.skills.arcana!.roll).not.toHaveBeenCalled();
    expect(badSkillUi.warn).toHaveBeenCalledWith(
      "Choose Athletics, Crafting, or Society for Rebuild Kiutu.",
    );
  });

  it("attaches +1 circumstance modifier only when previous month had a Critical Success, recalculates on reroll, and soft-warns past Month 3 without blocking rolls", async () => {
    const { actor } = makePc("pc-1", "Nia");
    const store = makeStore();

    // Month 1: no active bonus yet; roll omits modifiers
    await startResearch(actor, makeResearchUi({ activity: "kiutu", skill: "athletics" }, "k-m1"), {
      kiutuStore: store,
    });
    expect(actor.skills.athletics!.roll).toHaveBeenLastCalledWith({
      dc: 24,
      label: "Rebuild Kiutu (Athletics)",
      traits: ["downtime"],
      extraRollOptions: [kiutuOption("k-m1", 1, "pc-1"), "downtime"],
    });

    // Apply Month 1 Critical Success
    const m1Opt = kiutuOption("k-m1", 1, "pc-1");
    await applyKiutuEntry(
      store,
      kiutuEntryFromMessage(makeRollMessage([m1Opt, "downtime"], "criticalSuccess", actor))!,
    );
    expect(monthParticipants(store.current())).toHaveLength(1);
    expect(isKiutuBonusActive(store.current())).toBe(false);

    // Advance to Month 2 via Next Month dialog action -> activates +1 bonus & opens fresh monthly slots
    const nextTo2Ui = makeResearchUi({ kiutuAction: { kind: "next-month" } }, "nm-2");
    await startResearch(actor, nextTo2Ui, { kiutuStore: store });
    expect(nextTo2Ui.warn).not.toHaveBeenCalled();
    expect(store.current().month).toBe(2);
    expect(isKiutuBonusActive(store.current())).toBe(true);
    expect(monthParticipants(store.current())).toEqual([]);

    // Month 2 Rebuild Kiutu roll automatically attaches +1 circumstance modifier
    await startResearch(actor, makeResearchUi({ activity: "kiutu", skill: "crafting" }, "k-m2"), {
      kiutuStore: store,
    });
    expect(actor.skills.crafting!.roll).toHaveBeenLastCalledWith({
      dc: 24,
      label: "Rebuild Kiutu (Crafting)",
      modifiers: [{ label: "Rebuild Kiutu (previous month)", value: 1 }],
      traits: ["downtime"],
      extraRollOptions: [kiutuOption("k-m2", 2, "pc-1"), "downtime"],
    });

    // Rerolling Month 1 check from criticalSuccess -> success loses the Month 2 +1 bonus
    await applyKiutuEntry(
      store,
      kiutuEntryFromMessage(makeRollMessage([m1Opt, "downtime"], "success", actor))!,
    );
    expect(store.current().month).toBe(2);
    expect(isKiutuBonusActive(store.current())).toBe(false);
    await startResearch(
      actor,
      makeResearchUi({ activity: "kiutu", skill: "society" }, "k-m2-after-loss"),
      { kiutuStore: store },
    );
    expect(actor.skills.society!.roll).toHaveBeenLastCalledWith({
      dc: 24,
      label: "Rebuild Kiutu (Society)",
      traits: ["downtime"],
      extraRollOptions: [kiutuOption("k-m2-after-loss", 2, "pc-1"), "downtime"],
    });

    // Rerolling Month 1 check back to criticalSuccess restores the Month 2 +1 bonus
    await applyKiutuEntry(
      store,
      kiutuEntryFromMessage(makeRollMessage([m1Opt, "downtime"], "criticalSuccess", actor))!,
    );
    expect(isKiutuBonusActive(store.current())).toBe(true);

    // Advance to Month 3 (no warning), then Month 4 (soft warning, rolls still allowed)
    const nextTo3Ui = makeResearchUi({ kiutuAction: { kind: "next-month" } }, "nm-3");
    await startResearch(actor, nextTo3Ui, { kiutuStore: store });
    expect(store.current().month).toBe(3);
    expect(nextTo3Ui.warn).not.toHaveBeenCalled();

    const nextTo4Ui = makeResearchUi({ kiutuAction: { kind: "next-month" } }, "nm-4");
    await startResearch(actor, nextTo4Ui, { kiutuStore: store });
    expect(store.current().month).toBe(4);
    expect(nextTo4Ui.warn).toHaveBeenCalledWith(expect.stringContaining("Month 4"));

    // Idempotent advanceKiutuMonth with duplicate ID is a no-op
    expect((await advanceKiutuMonth(store, "nm-4")).month).toBe(4);

    // Rolling in Month 4 is still permitted (not hard-blocked) and omits bonus since Month 3 had no crit
    await startResearch(actor, makeResearchUi({ activity: "kiutu", skill: "athletics" }, "k-m4"), {
      kiutuStore: store,
    });
    expect(actor.skills.athletics!.roll).toHaveBeenLastCalledWith({
      dc: 24,
      label: "Rebuild Kiutu (Athletics)",
      traits: ["downtime"],
      extraRollOptions: [kiutuOption("k-m4", 4, "pc-1"), "downtime"],
    });
  });

  it("posts Apply Cards for GM direct RP adjustments (+1, -1, Set), clamps at 0, and applies idempotently", async () => {
    const { actor } = makePc("pc-1", "Nia");
    const store = makeStore();

    const makeFlagMsg = (flag: unknown): MessageLike => ({
      flags: { thousands: { kiutu: flag } },
      update: vi.fn(async () => undefined),
    });

    // -1 at 0 RP posts an Apply Card without mutating store yet, previews minimum 0, and clamps on Apply
    const minusZeroUi = makeResearchUi(
      { kiutuAction: { kind: "adjust", change: { mode: "delta", amount: -1 } } },
      "adj-1",
    );
    await startResearch(actor, minusZeroUi, { kiutuStore: store });
    expect(store.write).not.toHaveBeenCalled();
    expect(minusZeroUi.postKiutu).toHaveBeenCalledWith("GM adjusts Restoration Points (-1).", {
      id: "adj-1",
      op: { kind: "adjust", change: { mode: "delta", amount: -1 } },
    });
    const minusZeroFlag = minusZeroUi.postKiutu.mock.calls[0]![1];
    const minusZeroEntry = kiutuEntryFromMessage(makeFlagMsg(minusZeroFlag))!;
    expect(minusZeroEntry).not.toBeNull();
    expect(describeKiutuEntry(store.read(), minusZeroEntry)).toEqual({
      text: "Restoration Points 0 → 0 (minimum 0).",
      done: false,
    });
    expect(await applyKiutuEntry(store, minusZeroEntry)).toBe(true);
    expect(store.current().rp).toBe(0);
    // Idempotent duplicate Apply is a no-op
    store.write.mockClear();
    expect(await applyKiutuEntry(store, minusZeroEntry)).toBe(false);
    expect(store.write).not.toHaveBeenCalled();

    // +1 raises RP from 0 -> 1 after Apply (previous clamped -1 does not carry negative debt)
    const plusUi = makeResearchUi(
      { kiutuAction: { kind: "adjust", change: { mode: "delta", amount: 1 } } },
      "adj-2",
    );
    await startResearch(actor, plusUi, { kiutuStore: store });
    expect(store.current().rp).toBe(0);
    const plusEntry = kiutuEntryFromMessage(makeFlagMsg(plusUi.postKiutu.mock.calls[0]![1]))!;
    expect(describeKiutuEntry(store.read(), plusEntry)).toEqual({
      text: "Restoration Points 0 → 1 (+1).",
      done: false,
    });
    expect(await applyKiutuEntry(store, plusEntry)).toBe(true);
    expect(store.current().rp).toBe(1);
    expect(describeKiutuEntry(store.read(), plusEntry)).toEqual({
      text: "applied (Restoration Points 0 → 1 (+1)).",
      done: true,
    });

    // Set 5 posts Apply Card, commits 1 -> 5, and is idempotent on repeat Apply
    const setUi = makeResearchUi(
      { kiutuAction: { kind: "adjust", change: { mode: "set", rp: 5 } } },
      "adj-3",
    );
    await startResearch(actor, setUi, { kiutuStore: store });
    expect(store.current().rp).toBe(1);
    const setEntry = kiutuEntryFromMessage(makeFlagMsg(setUi.postKiutu.mock.calls[0]![1]))!;
    expect(describeKiutuEntry(store.read(), setEntry)).toEqual({
      text: "Restoration Points 1 → 5 (set to 5).",
      done: false,
    });
    expect(await applyKiutuEntry(store, setEntry)).toBe(true);
    expect(store.current().rp).toBe(5);
    expect(await applyKiutuEntry(store, setEntry)).toBe(false);

    // -1 lowers 5 -> 4
    const minusUi = makeResearchUi(
      { kiutuAction: { kind: "adjust", change: { mode: "delta", amount: -1 } } },
      "adj-4",
    );
    await startResearch(actor, minusUi, { kiutuStore: store });
    const minusEntry = kiutuEntryFromMessage(makeFlagMsg(minusUi.postKiutu.mock.calls[0]![1]))!;
    expect(await applyKiutuEntry(store, minusEntry)).toBe(true);
    expect(store.current().rp).toBe(4);

    // Set negative clamps at 0
    const setNegUi = makeResearchUi(
      { kiutuAction: { kind: "adjust", change: { mode: "set", rp: -2 } } },
      "adj-5",
    );
    await startResearch(actor, setNegUi, { kiutuStore: store });
    const setNegEntry = kiutuEntryFromMessage(makeFlagMsg(setNegUi.postKiutu.mock.calls[0]![1]))!;
    expect(describeKiutuEntry(store.read(), setNegEntry)).toEqual({
      text: "Restoration Points 4 → 0 (set to 0, minimum 0).",
      done: false,
    });
    expect(await applyKiutuEntry(store, setNegEntry)).toBe(true);
    expect(store.current().rp).toBe(0);

    // Non-finite Set warns and posts nothing
    const badSetUi = makeResearchUi(
      { kiutuAction: { kind: "adjust", change: { mode: "set", rp: Number.NaN } } },
      "adj-bad",
    );
    await startResearch(actor, badSetUi, { kiutuStore: store });
    expect(badSetUi.warn).toHaveBeenCalledWith("Enter a valid Restoration Points value.");
    expect(badSetUi.postKiutu).not.toHaveBeenCalled();
  });

  it("resets Bloodsalt/Kiutu tracker cleanly through the party store without corrupting subsequent rolls, rerolls, or month transitions", async () => {
    const { actor } = makePc("pc-1", "Nia");
    const store = makeStore();

    // Populate Month 1 crit, Bloodsalt research success, advance to Month 2 (+1 bonus active), apply Month 2 crit and +1 adjustment
    const preOpt = kiutuOption("pre-1", 1, "pc-1");
    await applyKiutuEntry(
      store,
      kiutuEntryFromMessage(makeRollMessage([preOpt, "downtime"], "criticalSuccess", actor))!,
    );
    await applyKiutuEntry(
      store,
      kiutuEntryFromOperation("pre-bs", {
        kind: "bloodsalt-research",
        actorId: "pc-2",
        actorName: "Tarek",
        month: 1,
        degree: "success",
      }),
    );
    await advanceKiutuMonth(store, "pre-nm-2");
    await applyKiutuEntry(
      store,
      kiutuEntryFromMessage(
        makeRollMessage([kiutuOption("pre-2", 2, "pc-1"), "downtime"], "criticalSuccess", actor),
      )!,
    );
    await applyKiutuEntry(
      store,
      kiutuEntryFromMessage({
        flags: {
          thousands: {
            kiutu: { id: "pre-adj", op: { kind: "adjust", change: { mode: "delta", amount: 1 } } },
          },
        },
        update: vi.fn(async () => undefined),
      })!,
    );
    expect(store.current().month).toBe(2);
    expect(store.current().rp).toBe(3);
    expect(store.current().bloodsaltResearchSuccesses).toBe(1);
    expect(isKiutuBonusActive(store.current())).toBe(true);
    expect(hasNextMonthBonus(store.current())).toBe(true);
    expect(monthParticipants(store.current())).toHaveLength(1);

    // Trigger Reset via dialog action -> restores Month 1, 0 RP, no active/pending bonus, empty participation and counts
    const resetUi = makeResearchUi({ kiutuAction: { kind: "reset" } }, "rst-1");
    await startResearch(actor, resetUi, { kiutuStore: store });
    expect(resetUi.warn).not.toHaveBeenCalled();
    expect(store.current().month).toBe(1);
    expect(store.current().rp).toBe(0);
    expect(store.current().bloodsaltResearchSuccesses).toBe(0);
    expect(isKiutuBonusActive(store.current())).toBe(false);
    expect(hasNextMonthBonus(store.current())).toBe(false);
    expect(monthParticipants(store.current())).toEqual([]);
    expect(monthParticipants(store.current(), 1)).toEqual([]);
    expect(monthParticipants(store.current(), 2)).toEqual([]);

    // Idempotent duplicate resetKiutu with same ID is a no-op
    store.write.mockClear();
    expect((await resetKiutu(store, "rst-1")).month).toBe(1);
    expect(store.write).not.toHaveBeenCalled();

    // Subsequent roll after Reset targets Month 1 with NO +1 circumstance modifier
    await startResearch(
      actor,
      makeResearchUi({ activity: "kiutu", skill: "athletics" }, "post-1"),
      {
        kiutuStore: store,
      },
    );
    expect(actor.skills.athletics!.roll).toHaveBeenLastCalledWith({
      dc: 24,
      label: "Rebuild Kiutu (Athletics)",
      traits: ["downtime"],
      extraRollOptions: [kiutuOption("post-1", 1, "pc-1"), "downtime"],
    });

    // Applying post-reset Month 1 crit + advancing to Month 2 works cleanly, and rerolling post-reset check updates Month 2 bonus cleanly
    const postOpt = kiutuOption("post-1", 1, "pc-1");
    await applyKiutuEntry(
      store,
      kiutuEntryFromMessage(makeRollMessage([postOpt, "downtime"], "criticalSuccess", actor))!,
    );
    await startResearch(
      actor,
      makeResearchUi({ kiutuAction: { kind: "next-month" } }, "post-nm-2"),
      {
        kiutuStore: store,
      },
    );
    expect(store.current().month).toBe(2);
    expect(store.current().rp).toBe(1);
    expect(isKiutuBonusActive(store.current())).toBe(true);

    // Reroll post-1 from criticalSuccess -> failure
    await applyKiutuEntry(
      store,
      kiutuEntryFromMessage(makeRollMessage([postOpt, "downtime"], "failure", actor))!,
    );
    expect(store.current().month).toBe(2);
    expect(store.current().rp).toBe(0);
    expect(isKiutuBonusActive(store.current())).toBe(false);
  });

  it("blocks a second Bloodsalt/Kiutu activity in the same month across all three activity types, allows other sites, and unlocks on Next Month", async () => {
    const { actor: nia } = makeResearchPc("pc-nia", "Nia");
    const { actor: tarek } = makeResearchPc("pc-tarek", "Tarek");
    const { actor: cara } = makeResearchPc("pc-cara", "Cara");
    const store = makeStore();

    // Record one Month 1 participation of each type in the party store
    await applyKiutuEntry(
      store,
      kiutuEntryFromOperation("m1-kiutu", {
        kind: "check",
        actorId: "pc-nia",
        actorName: "Nia",
        month: 1,
        degree: "success",
      }),
    );
    await applyKiutuEntry(
      store,
      kiutuEntryFromOperation("m1-bloodsalt", {
        kind: "bloodsalt-research",
        actorId: "pc-tarek",
        actorName: "Tarek",
        month: 1,
        degree: "success",
      }),
    );
    await applyKiutuEntry(
      store,
      kiutuEntryFromOperation("m1-skip", {
        kind: "downtime-skip",
        actorId: "pc-cara",
        actorName: "Cara",
        month: 1,
      }),
    );

    // Nia (did Rebuild Kiutu) is blocked from Bloodsalt Practical Research AND a second Rebuild Kiutu
    const niaBloodsaltUi = makeResearchUi({
      activity: "practical-research",
      kind: "primary",
      site: "bloodsalt",
      skill: "diplomacy",
    });
    await startResearch(nia, niaBloodsaltUi, { kiutuStore: store });
    expect(niaBloodsaltUi.warn).toHaveBeenCalledWith(expect.stringContaining("Nia"));
    expect(niaBloodsaltUi.warn).toHaveBeenCalledWith(expect.stringContaining("Rebuild Kiutu"));
    expect(nia.skills.diplomacy!.roll).not.toHaveBeenCalled();

    const niaKiutuUi = makeResearchUi({ activity: "kiutu", skill: "athletics" });
    await startResearch(nia, niaKiutuUi, { kiutuStore: store });
    expect(niaKiutuUi.warn).toHaveBeenCalledWith(expect.stringContaining("Month 1"));
    expect(nia.skills.athletics!.roll).not.toHaveBeenCalled();

    // Non-Bloodsalt Practical Research is NOT blocked by the Bloodsalt monthly lock
    const niaOsibuUi = makeResearchUi({
      activity: "practical-research",
      kind: "primary",
      site: "osibu",
      skill: "diplomacy",
    });
    await startResearch(nia, niaOsibuUi, { kiutuStore: store });
    expect(niaOsibuUi.warn).not.toHaveBeenCalled();
    expect(nia.skills.diplomacy!.roll).toHaveBeenCalledTimes(1);

    // Tarek (did Bloodsalt Practical Research) is blocked from Rebuild Kiutu and Bloodsalt direct outcome
    const tarekKiutuUi = makeResearchUi({ activity: "kiutu", skill: "crafting" });
    await startResearch(tarek, tarekKiutuUi, { kiutuStore: store });
    expect(tarekKiutuUi.warn).toHaveBeenCalledWith(expect.stringContaining("Bloodsalt Research"));
    expect(tarek.skills.crafting!.roll).not.toHaveBeenCalled();

    const tarekDirectUi = makeResearchUi({
      activity: "practical-research",
      kind: "primary",
      site: "bloodsalt",
      outcome: "success",
    });
    await startResearch(tarek, tarekDirectUi, { kiutuStore: store });
    expect(tarekDirectUi.warn).toHaveBeenCalledWith(expect.stringContaining("Tarek"));
    expect(tarekDirectUi.postResearch).not.toHaveBeenCalled();

    // Cara (used Bloodsalt Downtime Skip) is blocked from both Rebuild Kiutu and Bloodsalt Practical Research
    const caraKiutuUi = makeResearchUi({ activity: "kiutu", skill: "society" });
    await startResearch(cara, caraKiutuUi, { kiutuStore: store });
    expect(caraKiutuUi.warn).toHaveBeenCalledWith(expect.stringContaining("Downtime Skip"));
    expect(cara.skills.society!.roll).not.toHaveBeenCalled();

    const caraBloodsaltUi = makeResearchUi({
      activity: "practical-research",
      kind: "primary",
      site: "bloodsalt",
      skill: "diplomacy",
    });
    await startResearch(cara, caraBloodsaltUi, { kiutuStore: store });
    expect(caraBloodsaltUi.warn).toHaveBeenCalledWith(expect.stringContaining("Downtime Skip"));
    expect(cara.skills.diplomacy!.roll).not.toHaveBeenCalled();

    // Rerolling Nia's existing Month 1 Rebuild Kiutu check (same action ID) replaces history without tripping the lock
    const rerolled = kiutuEntryFromMessage(
      makeRollMessage([kiutuOption("m1-kiutu", 1, "pc-nia"), "downtime"], "criticalSuccess", nia),
    )!;
    expect(await applyKiutuEntry(store, rerolled)).toBe(true);
    expect(hasNextMonthBonus(store.current(), 1)).toBe(true);

    // Advancing to Month 2 unlocks fresh slots for Nia, Tarek, and Cara
    await advanceKiutuMonth(store, "nm-2");
    const niaM2Ui = makeResearchUi({
      activity: "practical-research",
      kind: "primary",
      site: "bloodsalt",
      skill: "diplomacy",
    });
    await startResearch(nia, niaM2Ui, { kiutuStore: store });
    expect(niaM2Ui.warn).not.toHaveBeenCalled();
    expect(nia.skills.diplomacy!.roll).toHaveBeenCalledTimes(2);

    const tarekM2Ui = makeResearchUi({ activity: "kiutu", skill: "crafting" });
    await startResearch(tarek, tarekM2Ui, { kiutuStore: store });
    expect(tarekM2Ui.warn).not.toHaveBeenCalled();
    expect(tarek.skills.crafting!.roll).toHaveBeenCalledTimes(1);

    const caraM2Ui = makeResearchUi({ activity: "kiutu", skill: "society" });
    await startResearch(cara, caraM2Ui, { kiutuStore: store });
    expect(caraM2Ui.warn).not.toHaveBeenCalled();
    expect(cara.skills.society!.roll).toHaveBeenCalledTimes(1);
  });

  it("posts a Rebuild Kiutu Downtime Skip Apply Card when skipDowntime is set, preserves Study Skip, and records monthly participation idempotently", async () => {
    // Unrelated Study Skip (skipNext) alone does NOT block Rebuild Kiutu
    const { actor: studySkipped } = makePc("pc-study-skip", "Sora", { skipNext: true });
    const store = makeStore({ month: 2, rp: 1 });
    const rollUi = makeResearchUi({ activity: "kiutu", skill: "athletics" }, "k-roll-1");
    await startResearch(studySkipped, rollUi, { kiutuStore: store });
    expect(rollUi.postSkip).not.toHaveBeenCalled();
    expect(studySkipped.skills.athletics!.roll).toHaveBeenCalledTimes(1);

    // Character with BOTH skipDowntime and skipNext starting Rebuild Kiutu gets a kiutu-tagged skip card
    const { actor, flags } = makePc("pc-skip", "Kofi", { skipDowntime: true, skipNext: true });
    const skipUi = makeResearchUi({ activity: "kiutu", skill: "crafting" }, "k-skip-1");
    await startResearch(actor, skipUi, { kiutuStore: store });
    expect(actor.skills.crafting!.roll).not.toHaveBeenCalled();
    expect(skipUi.postSkip).toHaveBeenCalledWith(actor, "k-skip-1", "kiutu", 2);

    // Message parsing & preview
    const skipMsg: MessageLike = {
      actor,
      flags: { thousands: { skip: "k-skip-1", skipActivity: "kiutu", skipMonth: 2 } },
      update: vi.fn(async () => undefined),
    };
    const skipEntry = entryFromMessage(skipMsg)!;
    expect(skipEntry).toEqual({ id: "k-skip-1", activity: "kiutu", degree: "skipped", month: 2 });
    expect(describeEntry(actor, skipEntry)).toEqual({
      text: "this Rebuild Kiutu opportunity is skipped and the pending Downtime Skip is cleared.",
      done: false,
    });

    // Applying clears skipDowntime, preserves skipNext, and records Month 2 downtime-skip slot
    expect(await applyStudy(actor, skipEntry, store)).toBe(true);
    expect(flags()).toMatchObject({ skipDowntime: false, skipNext: true });
    expect(monthParticipants(store.current(), 2)).toEqual([
      { actorId: "pc-skip", actorName: "Kofi", activity: "downtime-skip" },
    ]);
    expect(describeEntry(actor, skipEntry).done).toBe(true);

    // Duplicate Apply is an idempotent no-op
    store.write.mockClear();
    expect(await applyStudy(actor, skipEntry, store)).toBe(false);
    expect(store.write).not.toHaveBeenCalled();

    // Kofi is now blocked from starting another Bloodsalt/Kiutu activity in Month 2
    const blockedUi = makeResearchUi({ activity: "kiutu", skill: "society" }, "k-after-skip");
    await startResearch(actor, blockedUi, { kiutuStore: store });
    expect(blockedUi.warn).toHaveBeenCalledWith(expect.stringContaining("Downtime Skip"));
    expect(actor.skills.society!.roll).not.toHaveBeenCalled();

    // Bloodsalt Practical Research skip card also carries month and records downtime-skip on Apply
    const { actor: resActor, flags: resFlags } = makeResearchPc("pc-bs-skip", "Mina", {
      skipDowntime: true,
      skipNext: true,
    });
    const bsSkipUi = makeResearchUi(
      { activity: "practical-research", kind: "primary", site: "bloodsalt", skill: "diplomacy" },
      "bs-skip-1",
    );
    await startResearch(resActor, bsSkipUi, { kiutuStore: store });
    expect(resActor.skills.diplomacy!.roll).not.toHaveBeenCalled();
    expect(bsSkipUi.postSkip).toHaveBeenCalledWith(resActor, "bs-skip-1", "practical-research", 2);

    const bsSkipEntry = entryFromMessage({
      actor: resActor,
      flags: {
        thousands: { skip: "bs-skip-1", skipActivity: "practical-research", skipMonth: 2 },
      },
      update: vi.fn(async () => undefined),
    })!;
    expect(await applyStudy(resActor, bsSkipEntry, store)).toBe(true);
    expect(resFlags()).toMatchObject({ skipDowntime: false, skipNext: true });
    expect(monthParticipants(store.current(), 2)).toContainEqual({
      actorId: "pc-bs-skip",
      actorName: "Mina",
      activity: "downtime-skip",
    });
  });

  it("does not attach a Bloodsalt month or mutate kiutuStore when non-Bloodsalt Practical Research clears skipDowntime", async () => {
    const store = makeStore({ month: 2, rp: 1 });

    // Actor who already completed Rebuild Kiutu in Month 2 and also has skipDowntime pending
    const { actor: nia, flags: niaFlags } = makeResearchPc("pc-nia", "Nia", {
      skipDowntime: true,
      skipNext: true,
    });
    await applyKiutuEntry(
      store,
      kiutuEntryFromOperation("k-nia-m2", {
        kind: "check",
        actorId: "pc-nia",
        actorName: "Nia",
        month: 2,
        degree: "success",
      }),
    );

    // Non-Bloodsalt site ("osibu") bypasses the Bloodsalt monthly lock and posts skip WITHOUT a Bloodsalt month
    const osibuSkipUi = makeResearchUi(
      { activity: "practical-research", kind: "primary", site: "osibu", skill: "diplomacy" },
      "osibu-skip-1",
    );
    await startResearch(nia, osibuSkipUi, { kiutuStore: store });
    expect(osibuSkipUi.warn).not.toHaveBeenCalled();
    expect(osibuSkipUi.postSkip).toHaveBeenCalledWith(nia, "osibu-skip-1", "practical-research");

    store.write.mockClear();
    const osibuSkipEntry = entryFromMessage({
      actor: nia,
      flags: { thousands: { skip: "osibu-skip-1", skipActivity: "practical-research" } },
      update: vi.fn(async () => undefined),
    })!;
    expect(osibuSkipEntry).toEqual({
      id: "osibu-skip-1",
      activity: "practical-research",
      degree: "skipped",
    });
    expect(await applyStudy(nia, osibuSkipEntry, store)).toBe(true);
    expect(niaFlags()).toMatchObject({ skipDowntime: false, skipNext: true });
    expect(store.write).not.toHaveBeenCalled();
    expect(monthParticipants(store.current(), 2)).toEqual([
      { actorId: "pc-nia", actorName: "Nia", activity: "kiutu" },
    ]);

    // Freeform Practical Research with skipDowntime also omits Bloodsalt month and leaves kiutuStore untouched
    const { actor: tarek, flags: tarekFlags } = makeResearchPc("pc-tarek", "Tarek", {
      skipDowntime: true,
    });
    const freeformSkipUi = makeResearchUi(
      { activity: "practical-research", kind: "primary", skill: "diplomacy" },
      "freeform-skip-1",
    );
    await startResearch(tarek, freeformSkipUi, { kiutuStore: store });
    expect(freeformSkipUi.postSkip).toHaveBeenCalledWith(
      tarek,
      "freeform-skip-1",
      "practical-research",
    );

    store.write.mockClear();
    const freeformSkipEntry = entryFromMessage({
      actor: tarek,
      flags: { thousands: { skip: "freeform-skip-1", skipActivity: "practical-research" } },
      update: vi.fn(async () => undefined),
    })!;
    expect(await applyStudy(tarek, freeformSkipEntry, store)).toBe(true);
    expect(tarekFlags()).toMatchObject({ skipDowntime: false });
    expect(store.write).not.toHaveBeenCalled();
    expect(monthParticipants(store.current(), 2)).toEqual([
      { actorId: "pc-nia", actorName: "Nia", activity: "kiutu" },
    ]);

    // Explicit non-Bloodsalt site entry passed to applyStudy never mutates kiutuStore even if month is set
    const { actor: cara } = makeResearchPc("pc-cara", "Cara", { skipDowntime: true });
    store.write.mockClear();
    expect(
      await applyStudy(
        cara,
        {
          id: "osibu-explicit-skip",
          activity: "practical-research",
          site: "osibu",
          degree: "skipped",
          month: 2,
        },
        store,
      ),
    ).toBe(true);
    expect(store.write).not.toHaveBeenCalled();
  });

  it("synchronizes Bloodsalt Practical Research participation and success counts into kiutuStore and recalculates cleanly on reroll", async () => {
    const { actor: nia, flags: niaFlags } = makeResearchPc("pc-nia", "Nia");
    const { actor: tarek } = makeResearchPc("pc-tarek", "Tarek");
    const store = makeStore();

    // Rolled Bloodsalt Practical Research carries original action ID + kiutuMonthOption
    const rollUi = makeResearchUi(
      { activity: "practical-research", kind: "primary", site: "bloodsalt", skill: "diplomacy" },
      "bs-1",
    );
    await startResearch(nia, rollUi, { kiutuStore: store });
    const expectedOptions = [
      studyOption("bs-1", "practical-research", "primary"),
      researchSiteOption("bloodsalt"),
      kiutuMonthOption(1),
      "downtime",
    ];
    expect(nia.skills.diplomacy!.roll).toHaveBeenCalledWith(
      expect.objectContaining({ extraRollOptions: expectedOptions }),
    );

    // Apply rolled Success -> records Month 1 participation and 1 Bloodsalt research success
    const successEntry = entryFromMessage(makeRollMessage(expectedOptions, "success", nia))!;
    expect(successEntry.month).toBe(1);
    expect(await applyStudy(nia, successEntry, store)).toBe(true);
    expect(store.current().bloodsaltResearchSuccesses).toBe(1);
    expect(monthParticipants(store.current(), 1)).toEqual([
      { actorId: "pc-nia", actorName: "Nia", activity: "bloodsalt-research" },
    ]);

    // Duplicate Apply is a no-op
    store.write.mockClear();
    expect(await applyStudy(nia, successEntry, store)).toBe(false);
    expect(store.write).not.toHaveBeenCalled();

    // Direct-outcome Bloodsalt Practical Research (Critical Failure) records participation, 0 research successes, and sets skipDowntime
    const directUi = makeResearchUi(
      {
        activity: "practical-research",
        kind: "primary",
        site: "bloodsalt",
        outcome: "criticalFailure",
      },
      "bs-2",
    );
    await startResearch(tarek, directUi, { kiutuStore: store });
    expect(directUi.postResearch).toHaveBeenCalledWith(
      tarek,
      expect.objectContaining({
        id: "bs-2",
        site: "bloodsalt",
        degree: "criticalFailure",
        month: 1,
      }),
    );
    const critFailEntry = entryFromMessage({
      actor: tarek,
      flags: {
        thousands: {
          research: {
            id: "bs-2",
            kind: "primary",
            site: "bloodsalt",
            degree: "criticalFailure",
            month: 1,
          },
        },
      },
      update: vi.fn(async () => undefined),
    })!;
    expect(await applyStudy(tarek, critFailEntry, store)).toBe(true);
    expect(store.current().bloodsaltResearchSuccesses).toBe(1);
    expect(monthParticipants(store.current(), 1)).toHaveLength(2);

    // Non-Bloodsalt Practical Research does NOT mutate kiutuStore
    store.write.mockClear();
    const osibuEntry = entryFromMessage({
      actor: nia,
      flags: {
        thousands: {
          research: { id: "os-1", kind: "primary", site: "osibu", degree: "success" },
        },
      },
      update: vi.fn(async () => undefined),
    })!;
    expect(await applyStudy(nia, osibuEntry, store)).toBe(true);
    expect(store.write).not.toHaveBeenCalled();
    expect(store.current().bloodsaltResearchSuccesses).toBe(1);

    // Advance to Month 2, then reroll Nia's Month 1 Bloodsalt check from success -> failure
    // (same action ID & month preserved in PF2e extraRollOptions; does NOT pollute Month 2 or trip the lock)
    await advanceKiutuMonth(store, "nm-2");
    const rerolledFail = entryFromMessage(makeRollMessage(expectedOptions, "failure", nia))!;
    expect(await applyStudy(nia, rerolledFail, store)).toBe(true);
    expect(store.current().bloodsaltResearchSuccesses).toBe(0);
    expect(monthParticipants(store.current(), 2)).toEqual([]);
    expect(monthParticipants(store.current(), 1)).toHaveLength(2);

    // Rerolling Nia's Month 1 check from failure -> criticalSuccess adds it back cleanly
    const rerolledCrit = entryFromMessage(
      makeRollMessage(expectedOptions, "criticalSuccess", nia),
    )!;
    expect(await applyStudy(nia, rerolledCrit, store)).toBe(true);
    expect(store.current().bloodsaltResearchSuccesses).toBe(1);
    expect(niaFlags().skipDowntime).toBeFalsy();

    // Rerolling Tarek's Month 1 critFailure -> success clears skipDowntime and raises count to 2
    const tarekReroll = { ...critFailEntry, degree: "success" as const };
    expect(await applyStudy(tarek, tarekReroll, store)).toBe(true);
    expect(store.current().bloodsaltResearchSuccesses).toBe(2);
    expect(monthParticipants(store.current(), 2)).toEqual([]);
  });

  it("posts formatted Chapter 2 GM summary from live store state, reflecting rerolled Bloodsalt research and RP XP caps", async () => {
    const { actor: nia } = makeResearchPc("pc-nia", "Nia");
    const store = makeStore();

    // Build live state: 3 RP across Rebuild Kiutu checks + 2 Bloodsalt Practical Research successes
    for (let i = 1; i <= 3; i++) {
      await applyKiutuEntry(
        store,
        kiutuEntryFromOperation(`k-${i}`, {
          kind: "check",
          actorId: `pc-${i}`,
          month: 1,
          degree: "success",
        }),
      );
    }
    const bsOpts1 = [
      studyOption("bs-s1", "practical-research", "primary"),
      researchSiteOption("bloodsalt"),
      kiutuMonthOption(1),
      "downtime",
    ];
    const bsOpts2 = [
      studyOption("bs-s2", "practical-research", "primary"),
      researchSiteOption("bloodsalt"),
      kiutuMonthOption(2),
      "downtime",
    ];
    await applyStudy(nia, entryFromMessage(makeRollMessage(bsOpts1, "success", nia))!, store);
    await applyStudy(
      nia,
      entryFromMessage(makeRollMessage(bsOpts2, "criticalSuccess", nia))!,
      store,
    );

    const ui1 = makeResearchUi({ kiutuAction: { kind: "summary" } });
    await startResearch(nia, ui1, { kiutuStore: store });
    expect(ui1.warn).not.toHaveBeenCalled();
    expect(ui1.postKiutuSummary).toHaveBeenCalledTimes(1);
    const firstSummary = ui1.postKiutuSummary.mock.calls[0]![0];
    expect(firstSummary).toBe(formatKiutuSummary(store.read()));
    expect(firstSummary).toContain("Restoration Points (RP): 3");
    expect(firstSummary).toContain("3–4 RP");
    expect(firstSummary).toContain("+2");
    expect(firstSummary).toContain("20 XP");
    expect(firstSummary).toContain("90 XP");
    expect(firstSummary).toContain("110 XP");

    // Reroll bs-s1 from success -> failure and add 3 more RP (6 RP total -> RP XP capped at 150 XP)
    await applyStudy(nia, entryFromMessage(makeRollMessage(bsOpts1, "failure", nia))!, store);
    for (let i = 4; i <= 6; i++) {
      await applyKiutuEntry(
        store,
        kiutuEntryFromOperation(`k-${i}`, {
          kind: "check",
          actorId: `pc-${i}`,
          month: 2,
          degree: "success",
        }),
      );
    }

    const ui2 = makeResearchUi({ kiutuAction: { kind: "summary" } });
    await startResearch(nia, ui2, { kiutuStore: store });
    expect(ui2.postKiutuSummary).toHaveBeenCalledTimes(1);
    const secondSummary = ui2.postKiutuSummary.mock.calls[0]![0];
    expect(secondSummary).toContain("Restoration Points (RP): 6");
    expect(secondSummary).toContain("5+ RP");
    expect(secondSummary).toContain("+0");
    expect(secondSummary).toContain("10 XP");
    expect(secondSummary).toContain("150 XP");
    expect(secondSummary).toContain("160 XP");
  });
});

describe("Rebuild Kiutu Foundry adapter", () => {
  it("registers hidden kiutuState world setting, /research kiutu command, api.research() activity option, and escapes dialog HTML", async () => {
    const { actor } = makePc("pc-1", 'Nia <"Hero">');
    const hooks: Record<string, ((...args: unknown[]) => unknown)[]> = {};
    const CHAT_COMMANDS: Record<string, { rgx: RegExp; fn: (...args: unknown[]) => boolean }> = {};
    const register = vi.fn();
    let storedKiutu: StoredKiutuState = {};
    const set = vi.fn(async (_scope: string, key: string, value: unknown) => {
      if (key === KIUTU_STATE_KEY) storedKiutu = structuredClone(value as StoredKiutuState);
    });
    const mod: { api?: { research?: typeof research } } = {};
    const dialogConfigs: { content: string }[] = [];
    const fields: Record<string, string> = {
      activity: "kiutu",
      actor: "0",
      skill: "athletics",
      dc: "24",
    };
    const wait = vi.fn(
      async (config: {
        content: string;
        buttons: {
          action: string;
          callback: (
            e: unknown,
            b: { form: { elements: { namedItem(n: string): { value: string } | null } } },
          ) => unknown;
        }[];
      }) => {
        dialogConfigs.push({ content: config.content });
        return config.buttons
          .find((b) => b.action === "research")!
          .callback(null, {
            form: {
              elements: { namedItem: (name: string) => ({ value: fields[name] ?? "" }) },
            },
          });
      },
    );

    vi.stubGlobal("game", {
      user: { isGM: true, character: null },
      actors: [actor],
      settings: {
        register,
        get: (_scope: string, key: string) => (key === KIUTU_STATE_KEY ? storedKiutu : undefined),
        set,
      },
      modules: { get: () => mod },
    });
    vi.stubGlobal("canvas", { tokens: { controlled: [] } });
    vi.stubGlobal("ui", { notifications: { warn: vi.fn() } });
    vi.stubGlobal("foundry", {
      utils: {
        randomID: () => "k-cmd-1",
        escapeHTML: (s: string) =>
          s
            .replaceAll("&", "&amp;")
            .replaceAll("<", "&lt;")
            .replaceAll(">", "&gt;")
            .replaceAll('"', "&quot;"),
      },
      applications: {
        api: { DialogV2: { wait } },
        sidebar: { tabs: { ChatLog: { CHAT_COMMANDS } } },
      },
    });
    vi.stubGlobal("Hooks", {
      on: (name: string, fn: (...args: unknown[]) => unknown) => {
        (hooks[name] ??= []).push(fn);
      },
    });

    registerStudy();

    // Hidden GM world setting registered
    expect(register).toHaveBeenCalledWith(
      "thousands",
      KIUTU_STATE_KEY,
      expect.objectContaining({
        scope: "world",
        config: false,
        type: Object,
        default: {},
      }),
    );

    // /research kiutu matches case-insensitively
    expect(CHAT_COMMANDS.research?.rgx.test("/research")).toBe(true);
    expect(CHAT_COMMANDS.research?.rgx.test("/research kiutu")).toBe(true);
    expect(CHAT_COMMANDS.research?.rgx.test("/RESEARCH KIUTU")).toBe(true);

    // Executing /research kiutu via chatMessage hook preselects kiutu, escapes HTML, and rolls Athletics at DC 24
    expect(hooks.chatMessage?.[0]?.({}, "<p>/research KIUTU</p>")).toBe(false);
    await vi.waitFor(() => expect(actor.skills.athletics!.roll).toHaveBeenCalledTimes(1));
    expect(dialogConfigs[0]!.content).toContain(
      '<option value="kiutu" selected>Rebuild Kiutu</option>',
    );
    expect(dialogConfigs[0]!.content).toContain("Nia &lt;&quot;Hero&quot;&gt;");
    expect(dialogConfigs[0]!.content).not.toContain('Nia <"Hero">');
    expect(dialogConfigs[0]!.content).toContain('value="24"');
    expect(actor.skills.athletics!.roll).toHaveBeenCalledWith({
      dc: 24,
      label: "Rebuild Kiutu (Athletics)",
      traits: ["downtime"],
      extraRollOptions: [kiutuOption("k-cmd-1", 1, "pc-1"), "downtime"],
    });

    // api.research() accepts an optional initial activity parameter
    fields.skill = "society";
    await mod.api?.research?.(actor, { activity: "kiutu" });
    expect(dialogConfigs[1]!.content).toContain(
      '<option value="kiutu" selected>Rebuild Kiutu</option>',
    );
    expect(actor.skills.society!.roll).toHaveBeenCalledTimes(1);

    // renderChatMessageHTML hook renders the Apply Card and writes to the hidden kiutuState world setting on click
    vi.stubGlobal("document", { createElement: createFakeEl });
    const msg = makeRollMessage([kiutuOption("k-cmd-1", 1, "pc-1"), "downtime"], "success", {
      id: "pc-1",
      name: actor.name,
    });
    const html = createFakeEl("div");
    hooks.renderChatMessageHTML?.[0]?.(msg, html);
    expect(html.children).toHaveLength(1);
    await html.children[0]!.children[1]!.click();
    expect(set).toHaveBeenCalledWith(
      "thousands",
      KIUTU_STATE_KEY,
      expect.objectContaining({ month: 1, rp: 1 }),
    );
    expect(storedKiutu.rp).toBe(1);
    expect(storedKiutu.history).toHaveLength(1);
  });

  it("renders spoiler-free Rebuild Kiutu Apply Cards, shows Apply to GM only, commits on click, and supports rerolls", async () => {
    vi.stubGlobal("document", { createElement: createFakeEl });
    const store = makeStore();
    const opt = kiutuOption("k-card-1", 1, "pc-1");
    const msg = makeRollMessage([opt, "downtime"], "criticalSuccess", { id: "pc-1", name: "Nia" });

    // Player sees spoiler-free mechanical preview with NO Apply button
    const playerHtml = createFakeEl("div");
    renderKiutuCard(msg, playerHtml as unknown as HTMLElement, false, store);
    expect(playerHtml.children).toHaveLength(1);
    const playerCard = playerHtml.children[0]!;
    expect(playerCard.children.map((c) => c.tag)).toEqual(["p"]);
    expect(playerCard.children[0]!.textContent).toBe(
      "Rebuild Kiutu: Restoration Points 0 → 1 (+1); +1 circumstance bonus to Rebuild Kiutu checks next month.",
    );

    // GM sees preview + Apply button; clicking Apply persists to store and touches message
    const gmHtml = createFakeEl("div");
    renderKiutuCard(msg, gmHtml as unknown as HTMLElement, true, store);
    const gmCard = gmHtml.children[0]!;
    expect(gmCard.children.map((c) => c.tag)).toEqual(["p", "button"]);
    const applyBtn = gmCard.children[1]!;
    await applyBtn.click();
    expect(applyBtn.disabled).toBe(true);
    expect(store.current().rp).toBe(1);
    expect(hasNextMonthBonus(store.current(), 1)).toBe(true);
    expect(msg.update).toHaveBeenCalledWith(
      expect.objectContaining({ "flags.thousands.appliedAt": expect.any(Number) }),
    );

    // Re-rendering after Apply shows applied state and hides Apply button
    const doneHtml = createFakeEl("div");
    renderKiutuCard(msg, doneHtml as unknown as HTMLElement, true, store);
    expect(doneHtml.children[0]!.children.map((c) => c.tag)).toEqual(["p"]);
    expect(doneHtml.children[0]!.children[0]!.textContent).toContain("applied (");

    // Rerolling to failure re-shows Apply button and replaces prior outcome cleanly on click
    const rerollMsg = makeRollMessage([opt, "downtime"], "failure", { id: "pc-1", name: "Nia" });
    const rerollHtml = createFakeEl("div");
    renderKiutuCard(rerollMsg, rerollHtml as unknown as HTMLElement, true, store);
    const rerollCard = rerollHtml.children[0]!;
    expect(rerollCard.children[0]!.textContent).toBe(
      "Rebuild Kiutu: the result changed; Apply replaces the old one.",
    );
    await rerollCard.children[1]!.click();
    expect(store.current().rp).toBe(0);
    expect(hasNextMonthBonus(store.current(), 1)).toBe(false);
  });

  it("renders GM-only Bloodsalt/Kiutu status and Next Month control in /research, attaches PF2e +1 modifier, and keeps player chat cards countdown-free", async () => {
    const { actor } = makePc("pc-1", 'Nia <"Hero">');
    let storedKiutu: StoredKiutuState = {};
    let nextButtonAction: "research" | "next-month" = "next-month";
    let idSeq = 0;
    const warn = vi.fn();
    const dialogContents: string[] = [];
    const createdModifiers: object[] = [];
    class FakeModifier {
      constructor(public data: object) {
        createdModifiers.push(data);
      }
    }
    const fields: Record<string, string> = {
      activity: "kiutu",
      actor: "0",
      skill: "crafting",
      dc: "24",
    };
    const wait = vi.fn(
      async (config: {
        content: string;
        buttons: {
          action: string;
          label: string;
          callback: (
            e: unknown,
            b: { form: { elements: { namedItem(n: string): { value: string } | null } } },
          ) => unknown;
        }[];
      }) => {
        dialogContents.push(config.content);
        const button = config.buttons.find((b) => b.action === nextButtonAction);
        expect(button).toBeDefined();
        return button!.callback(null, {
          form: {
            elements: { namedItem: (name: string) => ({ value: fields[name] ?? "" }) },
          },
        });
      },
    );

    vi.stubGlobal("game", {
      user: { isGM: true, character: null },
      actors: [actor],
      pf2e: { Modifier: FakeModifier },
      settings: {
        register: vi.fn(),
        get: (_scope: string, key: string) => (key === KIUTU_STATE_KEY ? storedKiutu : undefined),
        set: vi.fn(async (_scope: string, key: string, value: unknown) => {
          if (key === KIUTU_STATE_KEY) storedKiutu = structuredClone(value as StoredKiutuState);
        }),
      },
      modules: { get: () => ({}) },
    });
    vi.stubGlobal("canvas", { tokens: { controlled: [] } });
    vi.stubGlobal("ui", { notifications: { warn } });
    vi.stubGlobal("foundry", {
      utils: {
        randomID: () => `id-${++idSeq}`,
        escapeHTML: (s: string) =>
          s
            .replaceAll("&", "&amp;")
            .replaceAll("<", "&lt;")
            .replaceAll(">", "&gt;")
            .replaceAll('"', "&quot;"),
      },
      applications: { api: { DialogV2: { wait } } },
    });
    vi.stubGlobal("document", { createElement: createFakeEl });

    // Record a Month 1 Critical Success so participation & next-month bonus populate
    const store: KiutuStore = {
      read: () => structuredClone(storedKiutu),
      write: async (next) => {
        storedKiutu = structuredClone(next);
      },
    };
    await applyKiutuEntry(
      store,
      kiutuEntryFromMessage(
        makeRollMessage([kiutuOption("m1-c1", 1, "pc-1"), "downtime"], "criticalSuccess", actor),
      )!,
    );

    // Month 1 dialog shows Month 1/3, RP 1, Inactive bonus (earned for Month 2), and escaped participant; clicking Next Month advances to Month 2
    nextButtonAction = "next-month";
    await research(actor, { activity: "kiutu" });
    expect(dialogContents[0]).toContain("Month 1/3");
    expect(dialogContents[0]).toContain("Restoration Points (RP): 1");
    expect(dialogContents[0]).toContain("Inactive");
    expect(dialogContents[0]).toContain("Nia &lt;&quot;Hero&quot;&gt; (Rebuild Kiutu)");
    expect(dialogContents[0]).not.toContain('Nia <"Hero">');
    expect(storedKiutu.month).toBe(2);
    expect(warn).not.toHaveBeenCalled();

    // Month 2 dialog shows active +1 bonus and cleared participation; rolling attaches PF2e +1 circumstance Modifier
    nextButtonAction = "research";
    await research(actor, { activity: "kiutu" });
    expect(dialogContents[1]).toContain("Month 2/3");
    expect(dialogContents[1]).toContain("Active");
    expect(dialogContents[1]).toContain("None");
    expect(createdModifiers).toEqual([
      {
        slug: "rebuild-kiutu",
        label: "Rebuild Kiutu (previous month)",
        modifier: 1,
        type: "circumstance",
      },
    ]);
    expect(actor.skills.crafting!.roll).toHaveBeenLastCalledWith(
      expect.objectContaining({
        dc: 24,
        modifiers: [expect.any(FakeModifier)],
        traits: ["downtime"],
      }),
    );

    // Advance Month 2 -> Month 3 (no warning); Month 3 dialog shows "Month 3/3 — Chapter 2 ready" badge
    nextButtonAction = "next-month";
    await research(actor, { activity: "kiutu" });
    expect(storedKiutu.month).toBe(3);
    expect(warn).not.toHaveBeenCalled();

    // Player-facing Apply Card during Month 3 hides the countdown and Chapter 2 readiness
    const m3Msg = makeRollMessage([kiutuOption("m3-c1", 3, "pc-1"), "downtime"], "success", actor);
    const playerHtml = createFakeEl("div");
    renderKiutuCard(m3Msg, playerHtml as unknown as HTMLElement, false, store);
    const playerText = playerHtml.children[0]!.children[0]!.textContent;
    expect(playerText).toBe("Rebuild Kiutu: Restoration Points 1 → 2 (+1).");
    expect(playerText).not.toMatch(/month\s+\d|chapter\s+2|ready/i);

    // Advance Month 3 -> Month 4 shows Month 3 badge in dialog, triggers soft warning on advance
    nextButtonAction = "next-month";
    await research(actor, { activity: "kiutu" });
    expect(dialogContents[3]).toContain("Month 3/3 — Chapter 2 ready");
    expect(storedKiutu.month).toBe(4);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Month 4"));

    // Month 4 dialog displays soft warning text AND still allows rolling Rebuild Kiutu
    nextButtonAction = "research";
    await research(actor, { activity: "kiutu" });
    expect(dialogContents[4]).toContain("Month 4 exceeds the 3-month Bloodsalt downtime window");
    expect(actor.skills.crafting!.roll).toHaveBeenCalledTimes(2);

    // renderKiutuStatus formats all three participation types and escapes actor names
    const html = renderKiutuStatus({
      month: 2,
      rp: 3,
      critsByMonth: { 1: 1 },
      participation: {
        2: {
          a1: { actorId: "a1", actorName: "<Alice>", activity: "kiutu" },
          a2: { actorId: "a2", actorName: "Bob", activity: "bloodsalt-research" },
          a3: { actorId: "a3", actorName: "Cara", activity: "downtime-skip" },
        },
      },
    });
    expect(html).toContain("&lt;Alice&gt; (Rebuild Kiutu)");
    expect(html).toContain("Bob (Bloodsalt Research)");
    expect(html).toContain("Cara (Downtime Skip)");
  });

  it("displays both active current-month and earned next-month +1 bonus indicators in renderKiutuStatus", () => {
    vi.stubGlobal("foundry", {
      utils: { escapeHTML: (s: string) => s },
    });

    const bothHtml = renderKiutuStatus({
      month: 2,
      rp: 2,
      critsByMonth: { 1: 1, 2: 1 },
    });
    expect(bothHtml).toContain(
      "+1 circumstance bonus: Active (from Month 1 Critical Success); earned for Month 3",
    );

    const activeOnlyHtml = renderKiutuStatus({
      month: 2,
      rp: 1,
      critsByMonth: { 1: 1 },
    });
    expect(activeOnlyHtml).toContain(
      "<p>+1 circumstance bonus: Active (from Month 1 Critical Success)</p>",
    );
  });

  it("warns instead of silently cancelling when a single branchless actor submits Practical Research", async () => {
    const { actor: branchlessConversant } = makePc("pc-conv", "Branchless Conversant");
    const convRank = featFor("academia:rank:conversant");
    (branchlessConversant.items as ItemLike[]).push({
      id: convRank._id,
      system: { slug: convRank.system.slug },
    });
    const { actor: branchlessInitiate } = makePc("pc-init", "Branchless Initiate");
    const warn = vi.fn();
    const fields: Record<string, string> = {
      activity: "practical-research",
      actor: "0",
      site: "",
      kind: "",
      skill: "arcana",
      dc: "20",
      outcome: "",
      note: "",
    };
    const wait = vi.fn(
      async (config: {
        buttons: {
          action: string;
          callback: (
            e: unknown,
            b: { form: { elements: { namedItem(n: string): { value: string } | null } } },
          ) => unknown;
        }[];
      }) =>
        config.buttons
          .find((b) => b.action === "research")!
          .callback(null, {
            form: {
              elements: { namedItem: (name: string) => ({ value: fields[name] ?? "" }) },
            },
          }),
    );

    vi.stubGlobal("game", {
      user: { isGM: true, character: null },
      actors: [branchlessConversant],
      settings: { register: vi.fn(), get: () => ({}), set: vi.fn() },
      modules: { get: () => ({}) },
    });
    vi.stubGlobal("canvas", { tokens: { controlled: [] } });
    vi.stubGlobal("ui", { notifications: { warn } });
    vi.stubGlobal("foundry", {
      utils: { randomID: () => "br-1", escapeHTML: (s: string) => s },
      applications: { api: { DialogV2: { wait } } },
    });

    await research(branchlessConversant);
    expect(warn).toHaveBeenCalledWith(
      "Branchless Conversant needs a branch feat for Practical Research.",
    );

    warn.mockClear();
    await research(branchlessInitiate);
    expect(warn).toHaveBeenCalledWith(
      "Branchless Initiate must hold Conversant or Lore-Speaker rank for Practical Research (current rank: initiate).",
    );
  });

  it("exposes +1/-1/Set RP and Reset controls in /research, posts GM-whispered Apply Cards, enforces GM-only visibility, and resets persisted state cleanly", async () => {
    const { actor } = makePc("pc-1", "Nia");
    let storedKiutu: StoredKiutuState = {};
    let nextButtonAction = "kiutu-rp-plus";
    let idSeq = 0;
    const warn = vi.fn();
    const dialogConfigs: {
      content: string;
      buttons: { action: string; label: string }[];
    }[] = [];
    const createdMessages: {
      speaker: unknown;
      content: string;
      whisper?: string[];
      flags?: Record<string, Record<string, unknown>>;
    }[] = [];
    const fields: Record<string, string> = {
      activity: "kiutu",
      actor: "0",
      skill: "athletics",
      dc: "24",
      kiutuSetRp: "5",
    };
    const wait = vi.fn(
      async (config: {
        content: string;
        buttons: {
          action: string;
          label: string;
          callback: (
            e: unknown,
            b: { form: { elements: { namedItem(n: string): { value: string } | null } } },
          ) => unknown;
        }[];
      }) => {
        dialogConfigs.push({
          content: config.content,
          buttons: config.buttons.map(({ action, label }) => ({ action, label })),
        });
        const button = config.buttons.find((b) => b.action === nextButtonAction);
        expect(button).toBeDefined();
        return button!.callback(null, {
          form: {
            elements: { namedItem: (name: string) => ({ value: fields[name] ?? "" }) },
          },
        });
      },
    );
    const set = vi.fn(async (_scope: string, key: string, value: unknown) => {
      if (key === KIUTU_STATE_KEY) storedKiutu = structuredClone(value as StoredKiutuState);
    });
    const escapeHTML = vi.fn((s: string) =>
      s
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;"),
    );

    vi.stubGlobal("game", {
      user: { isGM: true, character: null },
      actors: [actor],
      settings: {
        register: vi.fn(),
        get: (_scope: string, key: string) => (key === KIUTU_STATE_KEY ? storedKiutu : undefined),
        set,
      },
      modules: { get: () => ({}) },
    });
    vi.stubGlobal("canvas", { tokens: { controlled: [] } });
    vi.stubGlobal("ui", { notifications: { warn } });
    vi.stubGlobal("ChatMessage", {
      create: vi.fn(async (data: (typeof createdMessages)[number]) => {
        createdMessages.push(data);
        return data;
      }),
      getSpeaker: (opts: { alias?: string }) => ({ alias: opts.alias }),
      getWhisperRecipients: vi.fn((role: string) =>
        role === "GM" ? [{ id: "gm-1" }, { id: "gm-2" }] : [],
      ),
    });
    vi.stubGlobal("foundry", {
      utils: { randomID: () => `adj-id-${++idSeq}`, escapeHTML },
      applications: { api: { DialogV2: { wait } } },
    });
    vi.stubGlobal("document", { createElement: createFakeEl });

    // 1. Clicking -1 RP at 0 RP posts a GM-whispered Apply Card without mutating storedKiutu yet
    nextButtonAction = "kiutu-rp-minus";
    await research(actor, { activity: "kiutu" });
    expect(dialogConfigs[0]!.content).toContain('name="kiutuSetRp"');
    expect(dialogConfigs[0]!.buttons.map((b) => b.action)).toEqual(
      expect.arrayContaining([
        "research",
        "next-month",
        "kiutu-rp-plus",
        "kiutu-rp-minus",
        "kiutu-rp-set",
        "kiutu-reset",
      ]),
    );
    expect(set).not.toHaveBeenCalled();
    expect(createdMessages).toHaveLength(1);
    expect(createdMessages[0]!.whisper).toEqual(["gm-1", "gm-2"]);
    expect(createdMessages[0]!.content).toBe("<p>GM adjusts Restoration Points (-1).</p>");
    expect(escapeHTML).toHaveBeenCalledWith("GM adjusts Restoration Points (-1).");

    const minusMsg: MessageLike = {
      flags: createdMessages[0]!.flags ?? {},
      update: vi.fn(async () => undefined),
    };
    // Never visible to players (defense in depth even if renderKiutuCard is called as non-GM)
    const playerHtml = createFakeEl("div");
    renderKiutuCard(minusMsg, playerHtml as unknown as HTMLElement, false);
    expect(playerHtml.children).toHaveLength(0);

    // GM sees preview + Apply button; clicking Apply commits clamped 0 RP and touches message
    const gmMinusHtml = createFakeEl("div");
    renderKiutuCard(minusMsg, gmMinusHtml as unknown as HTMLElement, true);
    expect(gmMinusHtml.children).toHaveLength(1);
    expect(gmMinusHtml.children[0]!.children[0]!.textContent).toBe(
      "Rebuild Kiutu: Restoration Points 0 → 0 (minimum 0).",
    );
    await gmMinusHtml.children[0]!.children[1]!.click();
    expect(storedKiutu.rp).toBe(0);
    expect(minusMsg.update).toHaveBeenCalledWith(
      expect.objectContaining({ "flags.thousands.appliedAt": expect.any(Number) }),
    );
    // Re-rendering after Apply hides Apply button and duplicate apply is a no-op
    const doneMinusHtml = createFakeEl("div");
    renderKiutuCard(minusMsg, doneMinusHtml as unknown as HTMLElement, true);
    expect(doneMinusHtml.children[0]!.children.map((c) => c.tag)).toEqual(["p"]);
    expect(doneMinusHtml.children[0]!.children[0]!.textContent).toContain("applied (");

    // 2. Clicking +1 RP posts GM-whispered Apply Card; applying raises RP 0 -> 1
    nextButtonAction = "kiutu-rp-plus";
    await research(actor, { activity: "kiutu" });
    expect(createdMessages).toHaveLength(2);
    expect(createdMessages[1]!.whisper).toEqual(["gm-1", "gm-2"]);
    expect(storedKiutu.rp).toBe(0);
    const plusMsg: MessageLike = {
      flags: createdMessages[1]!.flags ?? {},
      update: vi.fn(async () => undefined),
    };
    const gmPlusHtml = createFakeEl("div");
    renderKiutuCard(plusMsg, gmPlusHtml as unknown as HTMLElement, true);
    await gmPlusHtml.children[0]!.children[1]!.click();
    expect(storedKiutu.rp).toBe(1);
    // Clicking Apply a second time does not double-count RP
    set.mockClear();
    await gmPlusHtml.children[0]!.children[1]!.click();
    expect(set).not.toHaveBeenCalled();
    expect(storedKiutu.rp).toBe(1);

    // 3. Clicking Set RP with value "5" posts GM-whispered Apply Card; applying sets RP to 5
    fields.kiutuSetRp = "5";
    nextButtonAction = "kiutu-rp-set";
    await research(actor, { activity: "kiutu" });
    expect(createdMessages).toHaveLength(3);
    expect(createdMessages[2]!.whisper).toEqual(["gm-1", "gm-2"]);
    expect(createdMessages[2]!.content).toBe("<p>GM sets Restoration Points to 5.</p>");
    const setMsg: MessageLike = {
      flags: createdMessages[2]!.flags ?? {},
      update: vi.fn(async () => undefined),
    };
    const gmSetHtml = createFakeEl("div");
    renderKiutuCard(setMsg, gmSetHtml as unknown as HTMLElement, true);
    await gmSetHtml.children[0]!.children[1]!.click();
    expect(storedKiutu.rp).toBe(5);

    // Empty Set RP input warns and posts no card
    fields.kiutuSetRp = "";
    nextButtonAction = "kiutu-rp-set";
    await research(actor, { activity: "kiutu" });
    expect(warn).toHaveBeenCalledWith("Enter a valid Restoration Points value.");
    expect(createdMessages).toHaveLength(3);

    // 4. Advance to Month 2, then click Reset -> restores Month 1, 0 RP, empty state/counts
    nextButtonAction = "next-month";
    await research(actor, { activity: "kiutu" });
    expect(storedKiutu.month).toBe(2);

    nextButtonAction = "kiutu-reset";
    await research(actor, { activity: "kiutu" });
    expect(storedKiutu.month).toBe(1);
    expect(storedKiutu.rp).toBe(0);
    expect(storedKiutu.critsByMonth).toEqual({});
    expect(storedKiutu.participation).toEqual({});
    expect(storedKiutu.bloodsaltResearchSuccesses).toBe(0);

    // Subsequent Rebuild Kiutu roll after Reset runs cleanly at Month 1
    nextButtonAction = "research";
    await research(actor, { activity: "kiutu" });
    expect(actor.skills.athletics!.roll).toHaveBeenCalledWith(
      expect.objectContaining({
        dc: 24,
        traits: ["downtime"],
        extraRollOptions: [expect.stringMatching(/^thousands:kiutu:[^:]+:1:pc-1$/), "downtime"],
      }),
    );
  });

  it("wires Rebuild Kiutu Downtime Skip cards, Bloodsalt Practical Research sync & rerolls, and cross-activity monthly lock through the Foundry adapter", async () => {
    const { actor: nia } = makeResearchPc("pc-nia", "Nia");
    const { actor: tarek } = makeResearchPc("pc-tarek", "Tarek");
    const { actor: cara, flags: caraFlags } = makePc("pc-cara", "Cara <Skip>", {
      skipDowntime: true,
      skipNext: true,
    });
    const hooks: Record<string, ((...args: unknown[]) => unknown)[]> = {};
    const createdMessages: {
      actor?: StudyActor;
      content: string;
      flags: Record<string, Record<string, unknown>>;
    }[] = [];
    let storedKiutu: StoredKiutuState = {};
    let idSeq = 0;
    const warn = vi.fn();
    const dialogContents: string[] = [];
    const fields: Record<string, string> = {
      activity: "kiutu",
      actor: "0",
      site: "",
      kind: "primary",
      skill: "athletics",
      dc: "24",
      outcome: "",
      note: "",
    };
    const wait = vi.fn(
      async (config: {
        content: string;
        buttons: {
          action: string;
          callback: (
            e: unknown,
            b: { form: { elements: { namedItem(n: string): { value: string } | null } } },
          ) => unknown;
        }[];
      }) => {
        dialogContents.push(config.content);
        return config.buttons
          .find((b) => b.action === "research")!
          .callback(null, {
            form: {
              elements: { namedItem: (name: string) => ({ value: fields[name] ?? "" }) },
            },
          });
      },
    );

    vi.stubGlobal("game", {
      user: { isGM: true, character: null },
      actors: [nia, tarek, cara],
      settings: {
        register: vi.fn(),
        get: (_scope: string, key: string) => (key === KIUTU_STATE_KEY ? storedKiutu : undefined),
        set: vi.fn(async (_scope: string, key: string, value: unknown) => {
          if (key === KIUTU_STATE_KEY) storedKiutu = structuredClone(value as StoredKiutuState);
        }),
      },
      modules: { get: () => ({}) },
    });
    vi.stubGlobal("canvas", { tokens: { controlled: [] } });
    vi.stubGlobal("ui", { notifications: { warn } });
    vi.stubGlobal("ChatMessage", {
      create: vi.fn(
        async (data: {
          speaker?: { actor?: StudyActor };
          content: string;
          flags: Record<string, Record<string, unknown>>;
        }) => {
          createdMessages.push({
            actor: data.speaker?.actor,
            content: data.content,
            flags: data.flags,
          });
        },
      ),
      getSpeaker: (opts: { actor?: StudyActor }) => ({ actor: opts.actor }),
    });
    vi.stubGlobal("foundry", {
      utils: {
        randomID: () => `adp-${++idSeq}`,
        escapeHTML: (s: string) =>
          s
            .replaceAll("&", "&amp;")
            .replaceAll("<", "&lt;")
            .replaceAll(">", "&gt;")
            .replaceAll('"', "&quot;"),
      },
      applications: { api: { DialogV2: { wait } } },
    });
    vi.stubGlobal("Hooks", {
      on: (name: string, fn: (...args: unknown[]) => unknown) => {
        (hooks[name] ??= []).push(fn);
      },
    });
    vi.stubGlobal("document", { createElement: createFakeEl });

    registerStudy();

    // 1. Cara (pending skipDowntime + skipNext) starts Rebuild Kiutu -> posts kiutu-tagged Downtime Skip card
    fields.activity = "kiutu";
    fields.actor = "0";
    await research(cara, { activity: "kiutu" });
    expect(createdMessages).toHaveLength(1);
    expect(createdMessages[0]!.content).toBe(
      "<p>Cara &lt;Skip&gt; must skip this Rebuild Kiutu opportunity after a critical failure.</p>",
    );
    expect(createdMessages[0]!.flags).toEqual({
      thousands: { skip: "adp-1", skipActivity: "kiutu", skipMonth: 1 },
    });

    // Render Cara's skip card -> exactly ONE Apply Card prefixed with "Rebuild Kiutu:"
    const skipMsg: MessageLike = {
      actor: cara,
      flags: createdMessages[0]!.flags,
      update: vi.fn(async () => undefined),
    };
    const skipHtml = createFakeEl("div");
    hooks.renderChatMessageHTML?.[0]?.(skipMsg, skipHtml);
    expect(skipHtml.children).toHaveLength(1);
    expect(skipHtml.children[0]!.children[0]!.textContent).toBe(
      "Rebuild Kiutu: this Rebuild Kiutu opportunity is skipped and the pending Downtime Skip is cleared.",
    );
    await skipHtml.children[0]!.children[1]!.click();
    expect(caraFlags()).toMatchObject({ skipDowntime: false, skipNext: true });
    expect(storedKiutu.participation?.[1]?.["pc-cara"]).toEqual({
      actorId: "pc-cara",
      actorName: "Cara <Skip>",
      activity: "downtime-skip",
    });

    // 2. Nia applies a Rebuild Kiutu check via renderChatMessageHTML
    const kiutuMsg = makeRollMessage(
      [kiutuOption("adp-k1", 1, "pc-nia"), "downtime"],
      "success",
      nia,
    );
    const kiutuHtml = createFakeEl("div");
    hooks.renderChatMessageHTML?.[0]?.(kiutuMsg, kiutuHtml);
    await kiutuHtml.children[0]!.children[1]!.click();

    // 3. Tarek rolls Bloodsalt Practical Research, applies Success -> syncs participation + bloodsaltResearchSuccesses = 1
    fields.activity = "practical-research";
    fields.site = "bloodsalt";
    fields.skill = "diplomacy";
    fields.dc = "16";
    fields.outcome = "";
    await research(tarek);
    const rollArgs = (tarek.skills.diplomacy!.roll as ReturnType<typeof vi.fn>).mock
      .calls[0]![0] as {
      extraRollOptions: string[];
    };
    expect(rollArgs.extraRollOptions).toContain(kiutuMonthOption(1));
    const bsMsg = makeRollMessage(rollArgs.extraRollOptions, "success", tarek);
    const bsHtml = createFakeEl("div");
    hooks.renderChatMessageHTML?.[0]?.(bsMsg, bsHtml);
    expect(bsHtml.children).toHaveLength(1);
    await bsHtml.children[0]!.children[1]!.click();
    expect(storedKiutu.bloodsaltResearchSuccesses).toBe(1);
    expect(storedKiutu.participation?.[1]?.["pc-tarek"]).toEqual({
      actorId: "pc-tarek",
      actorName: "Tarek",
      activity: "bloodsalt-research",
    });

    // 4. Rerolling Tarek's Bloodsalt Practical Research to Failure cleanly reverts bloodsaltResearchSuccesses to 0
    const bsRerollMsg = makeRollMessage(rollArgs.extraRollOptions, "failure", tarek);
    const bsRerollHtml = createFakeEl("div");
    hooks.renderChatMessageHTML?.[0]?.(bsRerollMsg, bsRerollHtml);
    await bsRerollHtml.children[0]!.children[1]!.click();
    expect(storedKiutu.bloodsaltResearchSuccesses).toBe(0);

    // 5. Re-opening /research shows all three participation types in GM status and blocks Tarek from a 2nd Month 1 activity
    fields.activity = "kiutu";
    fields.skill = "crafting";
    await research(tarek, { activity: "kiutu" });
    const latestDialog = dialogContents[dialogContents.length - 1]!;
    expect(latestDialog).toContain("Cara &lt;Skip&gt; (Downtime Skip)");
    expect(latestDialog).toContain("Nia (Rebuild Kiutu)");
    expect(latestDialog).toContain("Tarek (Bloodsalt Research)");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Tarek"));
    expect(tarek.skills.crafting!.roll).not.toHaveBeenCalled();
  });

  it("posts a GM-whispered Chapter 2 summary card from /research Post GM Summary using live reroll-adjusted state and escapes HTML", async () => {
    const { actor: nia } = makeResearchPc("pc-nia", "Nia");
    const hooks: Record<string, ((...args: unknown[]) => unknown)[]> = {};
    const createdMessages: {
      speaker?: object;
      content: string;
      whisper?: string[];
      flags?: Record<string, Record<string, unknown>>;
    }[] = [];
    let storedKiutu: StoredKiutuState = {};
    let buttonAction: "research" | "kiutu-summary" = "kiutu-summary";
    const summaryLabels: string[] = [];

    const wait = vi.fn(
      async (config: {
        buttons: {
          action: string;
          label: string;
          callback: (
            e: unknown,
            b: { form: { elements: { namedItem(n: string): { value: string } | null } } },
          ) => unknown;
        }[];
      }) => {
        const summaryBtn = config.buttons.find((b) => b.action === "kiutu-summary");
        if (summaryBtn) summaryLabels.push(summaryBtn.label);
        const target = config.buttons.find((b) => b.action === buttonAction);
        expect(target).toBeDefined();
        return target!.callback(null, {
          form: { elements: { namedItem: () => ({ value: "" }) } },
        });
      },
    );

    vi.stubGlobal("game", {
      user: { isGM: true, character: null },
      actors: [nia],
      settings: {
        register: vi.fn(),
        get: (_scope: string, key: string) => (key === KIUTU_STATE_KEY ? storedKiutu : undefined),
        set: vi.fn(async (_scope: string, key: string, value: unknown) => {
          if (key === KIUTU_STATE_KEY) storedKiutu = structuredClone(value as StoredKiutuState);
        }),
      },
      modules: { get: () => ({}) },
    });
    vi.stubGlobal("canvas", { tokens: { controlled: [] } });
    vi.stubGlobal("ui", { notifications: { warn: vi.fn() } });
    const getWhisperRecipients = vi.fn((role: string) =>
      role === "GM" ? [{ id: "gm-1" }, { id: "gm-2" }] : [],
    );
    vi.stubGlobal("ChatMessage", {
      create: vi.fn(async (data: (typeof createdMessages)[number]) => {
        createdMessages.push(data);
      }),
      getSpeaker: (opts: { alias?: string }) => ({ alias: opts.alias }),
      getWhisperRecipients,
    });
    vi.stubGlobal("foundry", {
      utils: {
        randomID: () => "sum-1",
        escapeHTML: (s: string) =>
          s
            .replaceAll("&", "&amp;")
            .replaceAll("<", "&lt;")
            .replaceAll(">", "&gt;")
            .replaceAll('"', "&quot;"),
      },
      applications: { api: { DialogV2: { wait } } },
    });
    vi.stubGlobal("Hooks", {
      on: (name: string, fn: (...args: unknown[]) => unknown) => {
        (hooks[name] ??= []).push(fn);
      },
    });
    vi.stubGlobal("document", { createElement: createFakeEl });

    registerStudy();

    // Seed live store via normal Apply flow: 2 RP + 1 Bloodsalt Practical Research Success
    const store: KiutuStore = {
      read: () => structuredClone(storedKiutu),
      write: async (next) => {
        storedKiutu = structuredClone(next);
      },
    };
    await applyKiutuEntry(
      store,
      kiutuEntryFromOperation("k-1", {
        kind: "check",
        actorId: "pc-1",
        month: 1,
        degree: "success",
      }),
    );
    await applyKiutuEntry(
      store,
      kiutuEntryFromOperation("k-2", {
        kind: "check",
        actorId: "pc-2",
        month: 1,
        degree: "success",
      }),
    );
    const bsOpts = [
      studyOption("bs-1", "practical-research", "primary"),
      researchSiteOption("bloodsalt"),
      kiutuMonthOption(1),
      "downtime",
    ];
    await applyStudy(nia, entryFromMessage(makeRollMessage(bsOpts, "success", nia))!, store);

    buttonAction = "kiutu-summary";
    await research(nia, { activity: "kiutu" });

    expect(summaryLabels).toEqual(["Post GM Summary"]);
    expect(getWhisperRecipients).toHaveBeenCalledWith("GM");
    expect(createdMessages).toHaveLength(1);
    const msg1 = createdMessages[0]!;
    expect(msg1.whisper).toEqual(["gm-1", "gm-2"]);
    expect(msg1.content).toContain("Restoration Points (RP): 2");
    expect(msg1.content).toContain("1–2 RP");
    expect(msg1.content).toContain("+3");
    expect(msg1.content).toContain("10 XP Bloodsalt Practical Research");
    expect(msg1.content).toContain("60 XP Rebuild Kiutu");
    expect(msg1.content).toContain("70 XP total");

    // Rendering the whispered summary message does not attach any stray Apply Card
    const summaryEl = createFakeEl("div");
    hooks.renderChatMessageHTML?.[0]?.(
      { flags: msg1.flags ?? {}, update: vi.fn(async () => undefined) },
      summaryEl,
    );
    expect(summaryEl.children).toHaveLength(0);

    // Reroll Bloodsalt Practical Research from success -> failure and post summary again -> reflects 0 research XP
    await applyStudy(nia, entryFromMessage(makeRollMessage(bsOpts, "failure", nia))!, store);
    await research(nia, { activity: "kiutu" });
    expect(createdMessages).toHaveLength(2);
    const msg2 = createdMessages[1]!;
    expect(msg2.whisper).toEqual(["gm-1", "gm-2"]);
    expect(msg2.content).toContain("0 XP Bloodsalt Practical Research");
    expect(msg2.content).toContain("60 XP total");

    // Escapes dynamically interpolated characters in summary HTML via foundry.utils.escapeHTML
    const escaped = renderKiutuSummaryHtml('Line <1> & "quote"\nLine 2');
    expect(escaped).toContain("&lt;1&gt; &amp; &quot;quote&quot;");
    expect(escaped).not.toContain("<1>");
  });
});
