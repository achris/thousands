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
  applyRuseEntry,
  describeRuseEntry,
  parseRuseOption,
  ruseEntryFromMessage,
  ruseOption,
  ruseSkillChoices,
  startRuse,
  type RuseActor,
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
});

describe("Combat Ruse Foundry adapter", () => {
  function stubFoundryEnv(opts: {
    isGM: boolean;
    character?: RuseActor | null;
    controlled?: { actor?: RuseActor | null }[];
    actors?: RuseActor[];
    initialState?: StoredRuseState;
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
    const created: { content: string; whisper: string[] }[] = [];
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
      utils: { randomID: () => "f-ruse-1", escapeHTML },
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
    // Player never sees other party members, hidden Ruse Points, or Chapter 3 spoilers.
    expect(dialogContent).not.toContain("Other Hero");
    expect(dialogContent).not.toContain("clumsy");
    expect(dialogContent).not.toContain("enfeebled");
    expect(dialogContent).not.toContain("Worknesh");
    expect(dialogContent).not.toContain("16");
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
});
