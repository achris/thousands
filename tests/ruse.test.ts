import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RUSE_DEFAULT_DC,
  RUSE_ONCE_PER_ROUND_NOTE,
  RUSE_SKILLS,
  RUSE_TRAITS,
  type DegreeOfSuccess,
} from "../src/rules/index.js";
import {
  RUSE_STATE_KEY,
  registerRuse,
  renderRuseCard,
  runRuseCommand,
  ruse,
} from "../src/ruse/foundry.js";
import {
  RUSE_MATCH_OUTCOME_ID,
  applyRuseEntry,
  describeRuseEntry,
  formatRuseSummary,
  parseRuseOption,
  ruseEntryFromMessage,
  ruseOption,
  ruseSkillChoices,
  startRuse,
  type RuseActor,
  type RuseFlag,
  type RusePick,
  type RuseStatistic,
  type RuseStore,
  type RuseUi,
  type StoredRuseState,
} from "../src/ruse/tracker.js";
import type { MessageLike } from "../src/study/chat.js";

afterEach(() => vi.unstubAllGlobals());

function makeStore(initial: StoredRuseState = {}): RuseStore & { state: StoredRuseState } {
  const store = {
    state: structuredClone(initial),
    read: () => store.state,
    write: vi.fn(async (next: StoredRuseState) => {
      store.state = structuredClone(next);
    }),
  };
  return store;
}

function makeActor(id: string, name: string, type = "character"): RuseActor {
  const mk = (slug: string, label: string, lore = false): RuseStatistic => ({
    slug,
    label,
    ...(lore ? { lore: true } : {}),
    roll: vi.fn(async () => null),
  });
  return {
    id,
    name,
    type,
    skills: {
      acrobatics: mk("acrobatics", "Acrobatics"),
      arcana: mk("arcana", "Arcana"),
      athletics: mk("athletics", "Athletics"),
      deception: mk("deception", "Deception"),
      diplomacy: mk("diplomacy", "Diplomacy"),
      intimidation: mk("intimidation", "Intimidation"),
      nature: mk("nature", "Nature"),
      occultism: mk("occultism", "Occultism"),
      performance: mk("performance", "Performance"),
      religion: mk("religion", "Religion"),
      stealth: mk("stealth", "Stealth"),
      "gladiatorial-lore": mk("gladiatorial-lore", "Gladiatorial Lore", true),
      "warfare-lore": mk("warfare-lore", "Warfare Lore", true),
    },
  };
}

function checkMessage(id: string, outcome: DegreeOfSuccess, skill = "deception"): MessageLike {
  return {
    actor: null,
    flags: {
      pf2e: {
        context: {
          outcome,
          options: [ruseOption(id, skill), ...RUSE_TRAITS],
        },
      },
    },
    update: vi.fn(async () => undefined),
  };
}

describe("Combat Ruse tracker workflow", () => {
  it("lists the 8 Combat Ruse skills plus character Lore skills by default, and all skills when toggled", () => {
    const hero = makeActor("a1", "Nia");
    const defaultSlugs = ruseSkillChoices(hero, false).map((s) => s.slug);
    expect(defaultSlugs).toEqual([...RUSE_SKILLS, "gladiatorial-lore", "warfare-lore"]);
    expect(defaultSlugs).not.toContain("stealth");
    expect(defaultSlugs).not.toContain("diplomacy");

    const allSlugs = ruseSkillChoices(hero, true).map((s) => s.slug);
    expect(allSlugs).toEqual(
      expect.arrayContaining([
        ...RUSE_SKILLS,
        "stealth",
        "diplomacy",
        "intimidation",
        "gladiatorial-lore",
        "warfare-lore",
      ]),
    );
  });

  it("rolls Combat Ruse checks with default DC 33, editable DC, concentrate/visual traits, and action ID roll option", async () => {
    const nia = makeActor("a1", "Nia");
    const tunde = makeActor("a2", "Tunde");
    const store = makeStore({ points: 4 });
    const makeUi = (pick: RusePick | null): RuseUi => ({
      pickRuse: vi.fn(async () => pick),
      warn: vi.fn(),
      postRuse: vi.fn(async () => undefined),
      newId: () => "ruse-1",
    });

    // Player check with default DC 33 and Lore skill; player does not receive hidden GM state.
    const playerUi = makeUi({
      mode: "check",
      actor: nia,
      skill: "gladiatorial-lore",
    });
    await startRuse([nia], store, playerUi, { isGM: false });
    expect(playerUi.pickRuse).toHaveBeenCalledWith({ actors: [nia], isGM: false });
    expect(nia.skills["gladiatorial-lore"]?.roll).toHaveBeenCalledWith({
      dc: RUSE_DEFAULT_DC,
      label: "Combat Ruse (Gladiatorial Lore)",
      traits: ["concentrate", "visual"],
      extraRollOptions: ["thousands:ruse:ruse-1:gladiatorial-lore", "concentrate", "visual"],
    });

    // Off-list skill is rejected unless "All skills" is enabled.
    const blockedUi = makeUi({
      mode: "check",
      actor: nia,
      skill: "stealth",
      allSkills: false,
    });
    await startRuse([nia], store, blockedUi, { isGM: false });
    expect(blockedUi.warn).toHaveBeenCalledOnce();
    expect(nia.skills.stealth?.roll).not.toHaveBeenCalled();

    // GM picks another party member, enables "All skills", and overrides DC to 30.
    const gmUi = makeUi({
      mode: "check",
      actor: tunde,
      skill: "stealth",
      dc: 30,
      allSkills: true,
    });
    await startRuse([nia, tunde], store, gmUi, { isGM: true });
    expect(gmUi.pickRuse).toHaveBeenCalledWith({
      actors: [nia, tunde],
      isGM: true,
      state: { points: 4 },
    });
    expect(tunde.skills.stealth?.roll).toHaveBeenCalledWith({
      dc: 30,
      label: "Combat Ruse (Stealth)",
      traits: ["concentrate", "visual"],
      extraRollOptions: ["thousands:ruse:ruse-1:stealth", "concentrate", "visual"],
    });
  });

  it("parses check roll options, previews Apply Card deltas, applies idempotently, and replays Hero Point rerolls cleanly", async () => {
    const opt = ruseOption("chk-1", "performance");
    expect(parseRuseOption(opt)).toEqual({ id: "chk-1", skill: "performance" });
    expect(parseRuseOption("thousands:ruse:chk-2")).toEqual({ id: "chk-2" });
    expect(parseRuseOption("thousands:study:abc:study:primary")).toBeNull();

    const store = makeStore({});
    const postRuse = vi.fn(async () => undefined);

    // First roll: Critical Failure at 0 clamps to 0.
    const e1 = ruseEntryFromMessage(checkMessage("r1", "criticalFailure", "deception"))!;
    expect(describeRuseEntry(store.read(), e1)).toEqual({
      text: "-1 Ruse Point (remains 0, minimum 0).",
      done: false,
    });
    expect(await applyRuseEntry(store, e1, { postRuse })).toBe(true);
    expect(store.state.points).toBe(0);
    // Double-Apply is a no-op.
    expect(await applyRuseEntry(store, e1, { postRuse })).toBe(false);
    expect(store.write).toHaveBeenCalledTimes(1);
    expect(describeRuseEntry(store.read(), e1).done).toBe(true);

    // Second roll: Success (+1) -> total 1.
    const e2 = ruseEntryFromMessage(checkMessage("r2", "success", "athletics"))!;
    expect(describeRuseEntry(store.read(), e2)).toEqual({
      text: "+1 Ruse Point (0 → 1).",
      done: false,
    });
    expect(await applyRuseEntry(store, e2, { postRuse })).toBe(true);
    expect(store.state.points).toBe(1);

    // Hero Point reroll on r1: Critical Failure -> Critical Success (+2).
    // Replay from base (0): r1 (+2 -> 2), r2 (+1 -> 3) without stacking old -1.
    const e1Reroll = ruseEntryFromMessage(checkMessage("r1", "criticalSuccess", "deception"))!;
    expect(describeRuseEntry(store.read(), e1Reroll)).toEqual({
      text: "the result changed; Apply replaces the old one.",
      done: false,
    });
    expect(await applyRuseEntry(store, e1Reroll, { postRuse })).toBe(true);
    expect(store.state.points).toBe(3);
    expect(store.state.history).toHaveLength(2);
    expect(postRuse).toHaveBeenCalledWith(expect.stringContaining("Ruse Points: 1 → 3"));

    // Re-applying the rerolled card is a no-op.
    expect(await applyRuseEntry(store, e1Reroll, { postRuse })).toBe(false);

    // Reroll r1 down to failure (0): replay -> r1 (0), r2 (+1 -> 1).
    const e1Fail = ruseEntryFromMessage(checkMessage("r1", "failure", "deception"))!;
    expect(await applyRuseEntry(store, e1Fail, { postRuse })).toBe(true);
    expect(store.state.points).toBe(1);
  });

  it("records and flips match outcome (won ↔ lost) idempotently without stacking deltas, including after a reset", async () => {
    const store = makeStore({});
    const posted: { text: string; data?: RuseFlag }[] = [];
    let seq = 0;
    const makeUi = (pick: RusePick | null): RuseUi => ({
      pickRuse: vi.fn(async () => pick),
      warn: vi.fn(),
      postRuse: vi.fn(async (text: string, data?: RuseFlag) => {
        posted.push({ text, data });
      }),
      newId: () => `gm-${++seq}`,
    });
    const flagMsg = (data: RuseFlag): MessageLike => ({
      actor: null,
      flags: { thousands: { ruse: data } },
      update: vi.fn(async () => undefined),
    });

    // Seed two checks: +2, +2 => 4 Ruse Points.
    await applyRuseEntry(store, ruseEntryFromMessage(checkMessage("c1", "criticalSuccess"))!);
    await applyRuseEntry(store, ruseEntryFromMessage(checkMessage("c2", "criticalSuccess"))!);
    expect(store.state.points).toBe(4);

    // GM records Party Lost (+2) even with no actors selected.
    const lostUi = makeUi({ mode: "match", outcome: "lost" });
    await startRuse([], store, lostUi, { isGM: true });
    expect(lostUi.warn).not.toHaveBeenCalled();
    const lostFlag = posted.at(-1)?.data;
    expect(lostFlag).toEqual({
      id: RUSE_MATCH_OUTCOME_ID,
      op: { kind: "match", outcome: "lost" },
    });

    const lostEntry = ruseEntryFromMessage(flagMsg(lostFlag!))!;
    expect(describeRuseEntry(store.read(), lostEntry)).toEqual({
      text: "Match outcome (Party Lost): +2 Ruse Points (4 → 6).",
      done: false,
    });
    expect(await applyRuseEntry(store, lostEntry, lostUi)).toBe(true);
    expect(store.state.points).toBe(6);
    expect(store.state.matchOutcome).toBe("lost");
    expect(store.state.history).toHaveLength(3);

    // Double-Apply on the same match outcome is a no-op.
    expect(await applyRuseEntry(store, lostEntry, lostUi)).toBe(false);
    expect(describeRuseEntry(store.read(), lostEntry).done).toBe(true);
    expect(store.state.points).toBe(6);

    // GM flips match outcome to Party Won (-1): replaces prior match record without stacking.
    const wonUi = makeUi({ mode: "match", outcome: "won" });
    await startRuse([], store, wonUi, { isGM: true });
    const wonFlag = posted.at(-1)?.data;
    expect(wonFlag).toEqual({
      id: RUSE_MATCH_OUTCOME_ID,
      op: { kind: "match", outcome: "won" },
    });

    const wonEntry = ruseEntryFromMessage(flagMsg(wonFlag!))!;
    const replaceDesc = describeRuseEntry(store.read(), wonEntry);
    expect(replaceDesc.done).toBe(false);
    expect(replaceDesc.text).toContain("Party Lost");
    expect(replaceDesc.text).toContain("Party Won");
    expect(replaceDesc.text).toContain("6 → 3");

    expect(await applyRuseEntry(store, wonEntry, wonUi)).toBe(true);
    expect(store.state.points).toBe(3);
    expect(store.state.matchOutcome).toBe("won");
    expect(store.state.history).toHaveLength(3);
    expect(posted.at(-1)?.text).toContain("6 → 3");

    // Flipping back to Party Lost restores 6 without stacking.
    expect(await applyRuseEntry(store, lostEntry, lostUi)).toBe(true);
    expect(store.state.points).toBe(6);
    expect(store.state.matchOutcome).toBe("lost");
    expect(store.state.history).toHaveLength(3);

    // Reset clears points & matchOutcome, and a subsequent Party Lost applies cleanly after reset.
    const resetUi = makeUi({ mode: "adjust", change: { mode: "reset" } });
    await startRuse([], store, resetUi, { isGM: true });
    const resetEntry = ruseEntryFromMessage(flagMsg(posted.at(-1)!.data!))!;
    expect(await applyRuseEntry(store, resetEntry, resetUi)).toBe(true);
    expect(store.state.points).toBe(0);
    expect(store.state.matchOutcome).toBeUndefined();

    // Post-reset Party Lost (+2) applies cleanly even though pre-reset history had Party Lost.
    expect(await applyRuseEntry(store, lostEntry, lostUi)).toBe(true);
    expect(store.state.points).toBe(2);
    expect(store.state.matchOutcome).toBe("lost");
    // Flipping post-reset match outcome to Party Won (-1) clamps cleanly at 0 (from 0 base).
    expect(await applyRuseEntry(store, wonEntry, wonUi)).toBe(true);
    expect(store.state.points).toBe(0);
    expect(store.state.matchOutcome).toBe("won");
  });

  it("posts and applies direct GM adjustments (+1, -1, Set, Reset) idempotently with minimum-0 clamping", async () => {
    const store = makeStore({});
    const posted: { text: string; data?: RuseFlag }[] = [];
    let seq = 0;
    const runAdjust = async (pick: RusePick) => {
      const ui: RuseUi = {
        pickRuse: vi.fn(async () => pick),
        warn: vi.fn(),
        postRuse: vi.fn(async (text: string, data?: RuseFlag) => {
          posted.push({ text, data });
        }),
        newId: () => `adj-${++seq}`,
      };
      await startRuse([], store, ui, { isGM: true });
      const data = posted.at(-1)?.data;
      expect(data).toBeDefined();
      const entry = ruseEntryFromMessage({
        actor: null,
        flags: { thousands: { ruse: data } },
        update: vi.fn(async () => undefined),
      })!;
      expect(await applyRuseEntry(store, entry, ui)).toBe(true);
      // Re-clicking Apply is a no-op.
      expect(await applyRuseEntry(store, entry, ui)).toBe(false);
    };

    await runAdjust({ mode: "adjust", change: { mode: "delta", amount: -1 } });
    expect(store.state.points).toBe(0);

    await runAdjust({ mode: "adjust", change: { mode: "delta", amount: 1 } });
    expect(store.state.points).toBe(1);

    await runAdjust({ mode: "adjust", change: { mode: "set", value: 10 } });
    expect(store.state.points).toBe(10);

    await runAdjust({ mode: "adjust", change: { mode: "delta", amount: -1 } });
    expect(store.state.points).toBe(9);

    await runAdjust({ mode: "adjust", change: { mode: "set", value: -5 } });
    expect(store.state.points).toBe(0);

    await runAdjust({ mode: "adjust", change: { mode: "set", value: 14 } });
    expect(store.state.points).toBe(14);

    await runAdjust({ mode: "adjust", change: { mode: "reset" } });
    expect(store.state.points).toBe(0);
  });

  it("formats GM Chapter 3 summary across all tiers and blocks non-GM players from GM management actions", async () => {
    const s0 = formatRuseSummary({ points: 3 });
    expect(s0).toContain("Ruse Points: 3");
    expect(s0).toContain("0–3 Ruse Points");
    expect(s0).toContain("0");
    expect(s0).toContain("100 gp");
    expect(s0).not.toContain("30 XP");

    const s1 = formatRuseSummary({ points: 4 });
    expect(s1).toContain("4–7 Ruse Points");
    expect(s1).toContain("clumsy 1");
    expect(s1).toContain("enfeebled 1");
    expect(s1).toContain("500 gp");
    expect(s1).not.toContain("30 XP");

    const s2 = formatRuseSummary({ points: 8, matchOutcome: "won" });
    expect(s2).toContain("8–11 Ruse Points");
    expect(s2).toContain("Party Won");
    expect(s2).toContain("clumsy 2");
    expect(s2).toContain("enfeebled 2");
    expect(s2).toContain("1,000 gp");
    expect(s2).toContain("30 XP");

    const s3 = formatRuseSummary({ points: 15 });
    expect(s3).toContain("12–15 Ruse Points");
    expect(s3).toContain("clumsy 3");
    expect(s3).toContain("enfeebled 3");
    expect(s3).toContain("2,000 gp");
    expect(s3).toContain("30 XP");

    const s4 = formatRuseSummary({ points: 16, matchOutcome: "lost" });
    expect(s4).toContain("16+ Ruse Points");
    expect(s4).toContain("Party Lost");
    expect(s4).toContain("clumsy 4");
    expect(s4).toContain("enfeebled 4");
    expect(s4).toContain("5,000 gp");
    expect(s4).toContain("30 XP");

    // GM summary posts without an Apply Card flag.
    const store = makeStore({ points: 9, matchOutcome: "lost" });
    const gmPost = vi.fn(async () => undefined);
    await startRuse(
      [],
      store,
      {
        pickRuse: vi.fn(async (): Promise<RusePick> => ({ mode: "summary" })),
        warn: vi.fn(),
        postRuse: gmPost,
        newId: () => "x",
      },
      { isGM: true },
    );
    expect(gmPost).toHaveBeenCalledTimes(1);
    expect(gmPost).toHaveBeenCalledWith(expect.stringContaining("Ruse Points: 9"));
    expect(gmPost).toHaveBeenCalledWith(expect.stringContaining("1,000 gp"));
    expect(gmPost).toHaveBeenCalledWith(expect.stringContaining("30 XP"));
    // Second arg (Apply Card flag) must be undefined for summary whispers.
    expect((gmPost.mock.calls[0] as unknown[] | undefined)?.[1]).toBeUndefined();

    // Non-GM player is blocked from match, adjust, and summary modes.
    const hero = makeActor("a1", "Nia");
    const forbidden: RusePick[] = [
      { mode: "match", outcome: "lost" },
      { mode: "adjust", change: { mode: "delta", amount: 1 } },
      { mode: "summary" },
    ];
    for (const pick of forbidden) {
      const warn = vi.fn();
      const postRuse = vi.fn(async () => undefined);
      await startRuse(
        [hero],
        store,
        { pickRuse: vi.fn(async () => pick), warn, postRuse, newId: () => "p" },
        { isGM: false },
      );
      expect(warn).toHaveBeenCalledOnce();
      expect(postRuse).not.toHaveBeenCalled();
    }
  });
});

describe("Combat Ruse Foundry adapter", () => {
  function stubFoundryEnv(opts: {
    isGM: boolean;
    character?: RuseActor | null;
    controlled?: { actor?: RuseActor | null }[];
    actors?: RuseActor[];
    initialState?: StoredRuseState;
    randomID?: () => string;
    dialogResult?: unknown;
    onDialog?: (config: {
      window: { title: string };
      content: string;
      render?: (e: unknown, dialog: { element?: HTMLElement }) => void;
      buttons: { action: string; label: string; callback: (e: unknown, b: unknown) => unknown }[];
    }) => unknown;
  }) {
    const hooks: Record<string, (...args: unknown[]) => unknown> = {};
    const CHAT_COMMANDS: Record<string, { rgx: RegExp; fn: (...args: unknown[]) => boolean }> = {};
    const mod: { api?: Record<string, unknown> } = {};
    const created: {
      content: string;
      whisper: string[];
      flags?: Record<string, Record<string, unknown>>;
    }[] = [];
    const warnings: string[] = [];
    let worldState: StoredRuseState = structuredClone(opts.initialState ?? {});
    const register = vi.fn();
    const wait = vi.fn(async (config: Parameters<NonNullable<typeof opts.onDialog>>[0]) => {
      if (opts.onDialog) return opts.onDialog(config);
      return opts.dialogResult ?? null;
    });
    const escapeHTML = (s: string) =>
      s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

    vi.stubGlobal("game", {
      user: { isGM: opts.isGM, character: opts.character ?? null },
      actors: opts.actors ?? [],
      settings: {
        register,
        get: (_s: string, k: string) => (k === RUSE_STATE_KEY ? worldState : undefined),
        set: vi.fn(async (_s: string, k: string, v: unknown) => {
          if (k === RUSE_STATE_KEY) worldState = structuredClone(v as StoredRuseState);
        }),
      },
      modules: { get: () => mod },
    });
    vi.stubGlobal("canvas", { tokens: { controlled: opts.controlled ?? [] } });
    vi.stubGlobal("ui", { notifications: { warn: vi.fn((t: string) => warnings.push(t)) } });
    vi.stubGlobal("ChatMessage", {
      create: vi.fn(async (d: (typeof created)[number]) => created.push(d)),
      getSpeaker: (o?: { alias?: string; actor?: RuseActor }) => ({
        alias: o?.alias ?? o?.actor?.name ?? "Combat Ruse",
      }),
      getWhisperRecipients: () => [{ id: "gm1" }],
    });
    vi.stubGlobal("Hooks", {
      on: (n: string, fn: (...args: unknown[]) => unknown) => {
        hooks[n] = fn;
      },
    });
    vi.stubGlobal("foundry", {
      utils: { randomID: opts.randomID ?? (() => "f-ruse-1"), escapeHTML },
      applications: {
        api: { DialogV2: { wait } },
        sidebar: { tabs: { ChatLog: { CHAT_COMMANDS } } },
      },
    });

    return {
      hooks,
      CHAT_COMMANDS,
      mod,
      created,
      warnings,
      register,
      wait,
      getWorldState: () => worldState,
    };
  }

  it("registers hidden GM world setting, /ruse slash command, api.ruse, and renderChatMessageHTML hook", async () => {
    const hero = makeActor("a1", "Nia");
    const env = stubFoundryEnv({
      isGM: true,
      actors: [hero],
      dialogResult: { mode: "check", actor: hero, skill: "athletics", dc: 33, allSkills: false },
    });

    registerRuse();
    expect(env.register).toHaveBeenCalledWith(
      "thousands",
      RUSE_STATE_KEY,
      expect.objectContaining({ scope: "world", config: false }),
    );
    expect(env.mod.api?.ruse).toBe(ruse);
    expect(env.CHAT_COMMANDS.ruse?.rgx.test("/ruse")).toBe(true);
    expect(env.CHAT_COMMANDS.ruse?.rgx.test("/ruse extra")).toBe(false);
    expect(env.hooks.chatMessage?.({}, "<p>/ruse</p>")).toBe(false);
    expect(env.hooks.chatMessage?.({}, "hello world")).toBe(true);
    await vi.waitFor(() => expect(hero.skills.athletics?.roll).toHaveBeenCalledOnce());
    expect(runRuseCommand()).toBe(false);
  });

  it("renders player picker with escaped HTML, 8 listed skills + Lore, All skills toggle, DC 33, once-per-round note, and no GM spoilers", async () => {
    const hero = makeActor("a1", '<img src=x onerror="alert(1)"> & Co');
    hero.skills["secret-lore"] = {
      slug: "secret-lore",
      label: "<script>Lore</script>",
      lore: true,
      roll: vi.fn(async () => null),
    };
    const other = makeActor("a2", "Other Hero");
    let dialogContent = "";
    let toggledSkillHtml = "";

    const env = stubFoundryEnv({
      isGM: false,
      character: hero,
      actors: [hero, other],
      initialState: { points: 16 },
      onDialog: (config) => {
        dialogContent = config.content;
        // Simulate toggling "All skills" inside the dialog's render hook.
        const listeners: Record<string, () => void> = {};
        const skillEl = {
          value: "athletics",
          innerHTML: "",
          options: [{ value: "athletics" }],
        };
        const allSkillsEl = {
          checked: false,
          addEventListener: (ev: string, fn: () => void) => {
            listeners[ev] = fn;
          },
        };
        const root = {
          querySelector: (sel: string) => {
            if (sel === 'select[name="skill"]') return skillEl;
            if (sel === 'input[name="allSkills"]') return allSkillsEl;
            return null;
          },
        } as unknown as HTMLElement;
        config.render?.({}, { element: root });
        allSkillsEl.checked = true;
        listeners.change?.();
        toggledSkillHtml = skillEl.innerHTML;

        return config.buttons[0]!.callback(
          {},
          {
            form: {
              elements: {
                namedItem: (name: string) => {
                  if (name === "skill") return { value: "stealth" };
                  if (name === "dc") return { value: "35" };
                  if (name === "allSkills") return { checked: true };
                  return null;
                },
              },
            },
          },
        );
      },
    });

    await ruse();
    expect(env.warnings).toEqual([]);
    // HTML-escaped actor name and Lore label.
    expect(dialogContent).not.toContain("<img");
    expect(dialogContent).not.toContain("<script>");
    expect(dialogContent).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; Co");
    expect(dialogContent).toContain("&lt;script&gt;Lore&lt;/script&gt;");
    // Default DC 33 and non-blocking once-per-round reminder note.
    expect(dialogContent).toContain(`value="${RUSE_DEFAULT_DC}"`);
    expect(dialogContent).toContain(RUSE_ONCE_PER_ROUND_NOTE);
    // Default skill list excludes off-list skills like Stealth until "All skills" is toggled.
    expect(dialogContent).toContain('value="athletics"');
    expect(dialogContent).toContain('value="gladiatorial-lore"');
    expect(dialogContent).not.toContain('value="stealth"');
    expect(toggledSkillHtml).toContain('value="stealth"');
    // Player never sees other party members, hidden Ruse Points, GM controls, or Chapter 3 spoilers.
    expect(dialogContent).not.toContain("Other Hero");
    expect(dialogContent).not.toContain("clumsy");
    expect(dialogContent).not.toContain("enfeebled");
    expect(dialogContent).not.toContain("Worknesh");
    expect(dialogContent).not.toContain("16");
    expect(dialogContent).not.toContain('name="action"');
    expect(dialogContent).not.toContain("Record Match Outcome");
    expect(dialogContent).not.toContain("adj:set");
    expect(dialogContent).not.toContain("Summary");
    // Roll invoked with edited DC 35 and All skills enabled.
    expect(hero.skills.stealth?.roll).toHaveBeenCalledWith({
      dc: 35,
      label: "Combat Ruse (Stealth)",
      traits: ["concentrate", "visual"],
      extraRollOptions: ["thousands:ruse:f-ruse-1:stealth", "concentrate", "visual"],
    });
  });

  it("uses controlled character token over assigned character for players, and warns when none is available", async () => {
    const assigned = makeActor("a1", "Assigned");
    const controlled = makeActor("a2", "Controlled");
    const npc = makeActor("n1", "Worknesh", "npc");

    // Controlled character token takes precedence over assigned character.
    stubFoundryEnv({
      isGM: false,
      character: assigned,
      controlled: [{ actor: controlled }],
      dialogResult: { mode: "check", actor: controlled, skill: "deception", dc: 33 },
    });
    await ruse();
    expect(controlled.skills.deception?.roll).toHaveBeenCalledOnce();
    expect(assigned.skills.deception?.roll).not.toHaveBeenCalled();

    // Non-character controlled token is ignored and falls back to warning when no character assigned.
    const envNoChar = stubFoundryEnv({
      isGM: false,
      character: null,
      controlled: [{ actor: npc }],
    });
    await ruse();
    expect(envNoChar.warnings).toHaveLength(1);
    expect(envNoChar.wait).not.toHaveBeenCalled();

    // Passing an unowned explicit actor as a player warns rather than rolling another character.
    const unowned = { ...makeActor("a3", "Unowned"), isOwner: false };
    const envUnowned = stubFoundryEnv({
      isGM: false,
      character: assigned,
    });
    await ruse(unowned);
    expect(envUnowned.warnings).toHaveLength(1);
    expect(envUnowned.wait).not.toHaveBeenCalled();
  });

  it("lets GMs choose among party characters and refreshes skills for the chosen character", async () => {
    const nia = makeActor("a1", "Nia");
    const tunde = makeActor("a2", "Tunde");
    tunde.skills["mzali-lore"] = {
      slug: "mzali-lore",
      label: "Mzali Lore",
      lore: true,
      roll: vi.fn(async () => null),
    };
    let updatedSkillsHtml = "";

    stubFoundryEnv({
      isGM: true,
      actors: [nia, tunde],
      onDialog: (config) => {
        expect(config.content).toContain('<select name="actor">');
        expect(config.content).toContain("Nia");
        expect(config.content).toContain("Tunde");
        const listeners: Record<string, () => void> = {};
        const actorEl = {
          value: "0",
          addEventListener: (ev: string, fn: () => void) => {
            listeners[`actor:${ev}`] = fn;
          },
        };
        const skillEl = { value: "athletics", innerHTML: "", options: [{ value: "athletics" }] };
        const allSkillsEl = { checked: false, addEventListener: vi.fn() };
        const root = {
          querySelector: (sel: string) => {
            if (sel === 'select[name="actor"]') return actorEl;
            if (sel === 'select[name="skill"]') return skillEl;
            if (sel === 'input[name="allSkills"]') return allSkillsEl;
            return null;
          },
        } as unknown as HTMLElement;
        config.render?.({}, { element: root });
        actorEl.value = "1";
        listeners["actor:change"]?.();
        updatedSkillsHtml = skillEl.innerHTML;
        return config.buttons[0]!.callback(
          {},
          {
            form: {
              elements: {
                namedItem: (name: string) => {
                  if (name === "actor") return { value: "1" };
                  if (name === "skill") return { value: "mzali-lore" };
                  if (name === "dc") return { value: "33" };
                  if (name === "allSkills") return { checked: false };
                  return null;
                },
              },
            },
          },
        );
      },
    });

    await ruse();
    expect(updatedSkillsHtml).toContain('value="mzali-lore"');
    expect(tunde.skills["mzali-lore"]?.roll).toHaveBeenCalledWith({
      dc: 33,
      label: "Combat Ruse (Mzali Lore)",
      traits: ["concentrate", "visual"],
      extraRollOptions: ["thousands:ruse:f-ruse-1:mzali-lore", "concentrate", "visual"],
    });
  });

  it("hides Apply Cards from players and lets GMs apply check rolls and rerolls idempotently", async () => {
    const env = stubFoundryEnv({ isGM: true });
    const listeners: Record<string, () => Promise<void>> = {};
    const cardTexts: string[] = [];
    let buttonCount = 0;

    vi.stubGlobal("document", {
      createElement: (tag: string) => ({
        tag,
        className: "",
        textContent: "",
        type: "",
        disabled: false,
        append(...children: { tag?: string; textContent?: string }[]) {
          if (tag === "div") {
            for (const c of children) {
              if (c.tag === "p") cardTexts.push(c.textContent ?? "");
              if (c.tag === "button") buttonCount++;
            }
          }
        },
        addEventListener(e: string, fn: () => Promise<void>) {
          listeners[e] = fn;
        },
      }),
    });
    const html = { querySelector: () => ({ append: vi.fn() }) } as unknown as HTMLElement;
    const msg = checkMessage("card-1", "criticalSuccess", "performance");

    // Non-GM player sees nothing on the check card.
    renderRuseCard(msg, html, false);
    expect(cardTexts).toEqual([]);
    expect(buttonCount).toBe(0);

    // GM sees delta preview and Apply button.
    renderRuseCard(msg, html, true);
    expect(cardTexts.at(-1)).toBe("Combat Ruse: +2 Ruse Points (0 → 2).");
    expect(buttonCount).toBe(1);

    // Clicking Apply persists Ruse Points in world setting and updates the message.
    await listeners.click?.();
    expect(env.getWorldState().points).toBe(2);
    expect(env.getWorldState().history).toHaveLength(1);
    expect(msg.update).toHaveBeenCalledOnce();

    // Re-rendering after Apply shows applied state and no Apply button.
    renderRuseCard(msg, html, true);
    expect(cardTexts.at(-1)).toBe("Combat Ruse: applied (+2 Ruse Points (0 → 2)).");
    expect(buttonCount).toBe(1);

    // Still hidden for non-GM player after Apply.
    renderRuseCard(msg, html, false);
    expect(cardTexts).toHaveLength(2);

    // Hero Point reroll message with same action ID replaces the applied value on click.
    const rerollMsg = checkMessage("card-1", "success", "performance");
    renderRuseCard(rerollMsg, html, true);
    expect(cardTexts.at(-1)).toBe("Combat Ruse: the result changed; Apply replaces the old one.");
    expect(buttonCount).toBe(2);
    await listeners.click?.();
    expect(env.getWorldState().points).toBe(1);
    expect(env.created[0]?.whisper).toEqual(["gm1"]);
    expect(env.created[0]?.content).toContain("Ruse Points: 2 → 1");
  });

  it("renders GM dialog with current Ruse Points status, management actions, and dynamic field visibility", async () => {
    const hero = makeActor("a1", "Nia");
    let dialogContent = "";
    const rollFields = { style: { display: "" } };
    const setPointsFields = { style: { display: "none" } };
    const visibilityLog: { action: string; roll: string; setPts: string }[] = [];

    const env = stubFoundryEnv({
      isGM: true,
      actors: [hero],
      initialState: { points: 8, matchOutcome: "lost" },
      onDialog: (config) => {
        dialogContent = config.content;
        const listeners: Record<string, () => void> = {};
        const actionEl = {
          value: "check",
          addEventListener: (ev: string, fn: () => void) => {
            listeners[`action:${ev}`] = fn;
          },
        };
        const skillEl = { value: "athletics", innerHTML: "", options: [{ value: "athletics" }] };
        const allSkillsEl = { checked: false, addEventListener: vi.fn() };
        const root = {
          querySelector: (sel: string) => {
            if (sel === 'select[name="action"]') return actionEl;
            if (sel === 'select[name="skill"]') return skillEl;
            if (sel === 'input[name="allSkills"]') return allSkillsEl;
            if (sel === ".thousands-roll-fields") return rollFields;
            if (sel === ".thousands-set-points") return setPointsFields;
            return null;
          },
        } as unknown as HTMLElement;
        config.render?.({}, { element: root });
        visibilityLog.push({
          action: actionEl.value,
          roll: rollFields.style.display,
          setPts: setPointsFields.style.display,
        });
        for (const next of ["match:won", "adj:set", "summary"]) {
          actionEl.value = next;
          listeners["action:change"]?.();
          visibilityLog.push({
            action: next,
            roll: rollFields.style.display,
            setPts: setPointsFields.style.display,
          });
        }
        return config.buttons[0]!.callback(
          {},
          {
            form: {
              elements: {
                namedItem: (name: string) => (name === "action" ? { value: "summary" } : null),
              },
            },
          },
        );
      },
    });

    await ruse();
    expect(env.warnings).toEqual([]);
    // GM dialog shows party status and Chapter 3 payoff info.
    expect(dialogContent).toContain("8");
    expect(dialogContent).toContain("8–11 Ruse Points");
    expect(dialogContent).toContain("Party Lost");
    expect(dialogContent).toContain("clumsy 2");
    expect(dialogContent).toContain("enfeebled 2");
    expect(dialogContent).toContain("1,000 gp");
    expect(dialogContent).toContain("30 XP");
    // GM dialog exposes Record Match Outcome, direct adjustments, and summary actions.
    expect(dialogContent).toContain('name="action"');
    expect(dialogContent).toContain('value="match:won"');
    expect(dialogContent).toContain('value="match:lost"');
    expect(dialogContent).toContain('value="adj:1"');
    expect(dialogContent).toContain('value="adj:-1"');
    expect(dialogContent).toContain('value="adj:set"');
    expect(dialogContent).toContain('value="adj:reset"');
    expect(dialogContent).toContain('value="summary"');
    // Dynamic visibility toggles roll fields and Set input cleanly.
    expect(visibilityLog).toEqual([
      { action: "check", roll: "", setPts: "none" },
      { action: "match:won", roll: "none", setPts: "none" },
      { action: "adj:set", roll: "none", setPts: "" },
      { action: "summary", roll: "none", setPts: "none" },
    ]);
    // Selecting summary whispers ONLY to GM without an Apply Card flag.
    expect(env.created).toHaveLength(1);
    expect(env.created[0]?.whisper).toEqual(["gm1"]);
    expect(env.created[0]?.flags).toBeUndefined();
    expect(env.created[0]?.content).toContain("Ruse Points: 8");
    expect(env.created[0]?.content).toContain("clumsy 2");
    expect(env.created[0]?.content).toContain("1,000 gp");
    expect(env.created[0]?.content).toContain("30 XP");
  });

  it("lets GMs record/flip match outcomes and apply direct adjustments through GM Apply Cards even with no party actors", async () => {
    let nextAction = "match:lost";
    let nextSetPoints = "0";
    let seq = 0;

    const env = stubFoundryEnv({
      isGM: true,
      actors: [],
      initialState: { points: 4 },
      randomID: () => `gm-card-${++seq}`,
      onDialog: (config) => {
        // With no party actors, dialog still opens and allows management actions.
        expect(config.content).toContain('name="action"');
        return config.buttons[0]!.callback(
          {},
          {
            form: {
              elements: {
                namedItem: (name: string) => {
                  if (name === "action") return { value: nextAction };
                  if (name === "setPoints") return { value: nextSetPoints };
                  return null;
                },
              },
            },
          },
        );
      },
    });

    const clickHandlers: (() => Promise<void>)[] = [];
    const cardTexts: string[] = [];
    vi.stubGlobal("document", {
      createElement: (tag: string) => ({
        tag,
        className: "",
        textContent: "",
        type: "",
        disabled: false,
        append(...children: { tag?: string; textContent?: string }[]) {
          if (tag === "div") {
            for (const c of children) {
              if (c.tag === "p") cardTexts.push(c.textContent ?? "");
            }
          }
        },
        addEventListener(e: string, fn: () => Promise<void>) {
          if (e === "click") clickHandlers.push(fn);
        },
      }),
    });
    const html = { querySelector: () => ({ append: vi.fn() }) } as unknown as HTMLElement;

    const triggerAndApply = async (action: string, setPoints = "0") => {
      nextAction = action;
      nextSetPoints = setPoints;
      const beforeCount = env.created.length;
      await ruse();
      expect(env.warnings).toEqual([]);
      expect(env.created.length).toBe(beforeCount + 1);
      const posted = env.created.at(-1)!;
      expect(posted.whisper).toEqual(["gm1"]);
      const msg: MessageLike = {
        actor: null,
        flags: posted.flags ?? {},
        update: vi.fn(async () => undefined),
      };
      // Non-GM player sees nothing on management Apply Cards.
      const textsBefore = cardTexts.length;
      renderRuseCard(msg, html, false);
      expect(cardTexts.length).toBe(textsBefore);

      // GM renders card and clicks Apply.
      renderRuseCard(msg, html, true);
      await clickHandlers.at(-1)?.();
      return msg;
    };

    // Record Match Outcome: Party Lost (+2 => 6).
    await triggerAndApply("match:lost");
    expect(env.getWorldState().points).toBe(6);
    expect(env.getWorldState().matchOutcome).toBe("lost");

    // Flip Match Outcome: Party Won (-1 from 4 => 3, not 5).
    await triggerAndApply("match:won");
    expect(cardTexts.at(-1)).toContain("6 → 3");
    expect(env.getWorldState().points).toBe(3);
    expect(env.getWorldState().matchOutcome).toBe("won");

    // Direct adjustments: +1 (4), -1 (3), Set 12 (12), Reset (0).
    await triggerAndApply("adj:1");
    expect(env.getWorldState().points).toBe(4);

    await triggerAndApply("adj:-1");
    expect(env.getWorldState().points).toBe(3);

    await triggerAndApply("adj:set", "12");
    expect(env.getWorldState().points).toBe(12);

    await triggerAndApply("adj:reset");
    expect(env.getWorldState().points).toBe(0);
    expect(env.getWorldState().matchOutcome).toBeUndefined();
  });
});
