import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hasNextMonthBonus,
  isKiutuBonusActive,
  monthParticipants,
  type DegreeOfSuccess,
} from "../src/rules/index.js";
import type { MessageLike } from "../src/study/chat.js";
import {
  KIUTU_STATE_KEY,
  registerStudy,
  renderKiutuCard,
  renderKiutuStatus,
  research,
} from "../src/study/foundry.js";
import {
  startResearch,
  type ResearchPick,
  type ResearchUi,
  type StudyActor,
} from "../src/study/roll.js";
import {
  advanceKiutuMonth,
  applyKiutuEntry,
  describeKiutuEntry,
  kiutuEntryFromMessage,
  kiutuOption,
  parseKiutuOption,
  type KiutuStore,
  type StoredKiutuState,
} from "../src/study/kiutu.js";

afterEach(() => vi.unstubAllGlobals());

function makePc(id = "pc-1", name = "Initiate PC") {
  const skill = (slug: string, label: string) => ({
    slug,
    label,
    roll: vi.fn(async () => undefined),
  });
  const actor: StudyActor = {
    id,
    name,
    type: "character",
    level: 9,
    items: [], // No rank feat (defaults to initiate) and no branch feat!
    skills: {
      athletics: skill("athletics", "Athletics"),
      crafting: skill("crafting", "Crafting"),
      society: skill("society", "Society"),
      arcana: skill("arcana", "Arcana"),
    },
    getFlag: () => undefined,
    setFlag: vi.fn(async () => undefined),
    createEmbeddedDocuments: vi.fn(async () => []),
    deleteEmbeddedDocuments: vi.fn(async () => []),
  };
  return { actor };
}

function makeResearchUi(
  pick: (Omit<ResearchPick, "actor"> & { actor?: StudyActor }) | null,
  id = "kiutu-1",
) {
  const ui = {
    warn: vi.fn<(text: string) => void>(),
    newId: () => id,
    circumstance: (label: string, value: number) => ({ label, value }),
    postSkip: vi.fn(async () => undefined),
    postResearch: vi.fn(async () => undefined),
    pickResearch: vi.fn(async (actors: readonly StudyActor[]) =>
      pick ? { actor: pick.actor ?? actors[0]!, ...pick } : null,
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
    expect(store.current().base).toEqual({ month: 1, rp: 0, critsByMonth: {}, participation: {} });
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
      kiutuState: { month: 2, rp: 1, critsByMonth: {}, participation: {} },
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
});
