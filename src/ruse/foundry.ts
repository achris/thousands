import { MODULE_ID } from "../constants.js";
import {
  RUSE_DEFAULT_DC,
  RUSE_ONCE_PER_ROUND_NOTE,
  formatGp,
  formatRuseMatchOutcome,
  ruseConditionValue,
  rusePoints,
  ruseTier,
  type RuseAdjustChange,
  type RuseState,
} from "../rules/index.js";
import {
  applyRuseDecayEntry,
  applyRuseEntry,
  applyWorkneshRuseEffect,
  describeRuseDecayEntry,
  describeRuseEffectEntry,
  describeRuseEntry,
  handleRuseCombatUpdate,
  isRuseDecayFlag,
  isRuseEffectFlag,
  isRuseEffectTarget,
  ruseDecayEntryFromMessage,
  ruseEffectEntryFromMessage,
  ruseEntryFromMessage,
  ruseSkillChoices,
  startRuse,
  type CombatLike,
  type CombatUpdateChanges,
  type RuseActor,
  type RuseEffectEntry,
  type RuseEffectTarget,
  type RuseMessageLike,
  type RusePick,
  type RuseStore,
  type RuseUi,
  type StoredRuseState,
} from "./tracker.js";

type Hook = (...args: never[]) => unknown;
type FormEl = { value?: string; checked?: boolean };
type PickButton = {
  form: {
    elements: { namedItem(name: string): FormEl | null };
  };
};

declare const Hooks: { on(hook: string, callback: Hook): number };
declare const ChatMessage: {
  create(data: object): Promise<unknown>;
  getSpeaker(o?: { actor?: unknown; alias?: string }): object;
  getWhisperRecipients(name: string): { id: string }[];
};
declare const game: {
  user: {
    isGM: boolean;
    isActiveGM?: boolean;
    character?: RuseActor | null;
    targets?: Iterable<{ actor?: unknown }>;
  };
  actors?: Iterable<RuseActor | RuseEffectTarget>;
  combats?: Iterable<CombatLike>;
  settings: {
    register(scope: string, key: string, config: object): void;
    get(scope: string, key: string): unknown;
    set(scope: string, key: string, value: unknown): Promise<unknown>;
  };
  modules: { get(id: string): { api?: Record<string, unknown> } | undefined };
};
declare const ui: { notifications: { warn(text: string): void } };
declare const canvas: {
  tokens?: {
    controlled: { actor?: unknown }[];
    placeables?: { actor?: unknown }[];
  };
};
declare const foundry: {
  utils: { randomID(): string; escapeHTML(text: string): string };
  applications: {
    api: { DialogV2: { wait(config: object): Promise<unknown> } };
    sidebar?: {
      tabs?: {
        ChatLog?: {
          CHAT_COMMANDS?: Record<string, { rgx: RegExp; fn: (...args: unknown[]) => boolean }>;
        };
      };
    };
  };
};

const RUSE_COMMAND = /^\s*\/ruse\s*$/i;
export const RUSE_STATE_KEY = "ruseState";

export const worldRuseStore: RuseStore = {
  read: () => {
    const raw = game.settings.get(MODULE_ID, RUSE_STATE_KEY);
    return raw && typeof raw === "object" ? (raw as StoredRuseState) : {};
  },
  write: (state) => game.settings.set(MODULE_ID, RUSE_STATE_KEY, state),
};

function buildSkillOptions(actor: RuseActor, allSkills: boolean): string {
  const esc = (s: string) => foundry.utils.escapeHTML(s);
  return ruseSkillChoices(actor, allSkills)
    .map((s) => `<option value="${esc(s.slug)}">${esc(s.label)}</option>`)
    .join("");
}

function buildGmStatusHtml(state: RuseState): string {
  const esc = (s: string) => foundry.utils.escapeHTML(s);
  const points = rusePoints(state);
  const tier = ruseTier(points);
  const matchText = state.matchOutcome
    ? formatRuseMatchOutcome(state.matchOutcome)
    : "Not recorded";
  const condText =
    tier.conditionValue > 0
      ? `clumsy ${tier.conditionValue}, enfeebled ${tier.conditionValue}`
      : "None (0)";
  const payoutText = formatGp(tier.bettingPayoutGp);
  const xpText = tier.bonusXp > 0 ? `${tier.bonusXp} XP` : "None";
  return [
    `<div class="thousands-befriend-standings"><table class="thousands-standings"><tbody>`,
    `<tr><th>Ruse Points</th><td>${esc(`${points} (Tier ${tier.tier}: ${tier.label})`)}</td></tr>`,
    `<tr><th>Match Outcome</th><td>${esc(matchText)}</td></tr>`,
    `<tr><th>Chapter 3 Conditions</th><td>${esc(condText)}</td></tr>`,
    `<tr><th>Betting / Bonus XP</th><td>${esc(`${payoutText} | ${xpText}`)}</td></tr>`,
    `</tbody></table></div>`,
  ].join("");
}

function buildGmEffectFieldsHtml(targets: readonly RuseEffectTarget[], state: RuseState): string {
  const esc = (s: string) => foundry.utils.escapeHTML(s);
  const points = rusePoints(state);
  const value = ruseConditionValue(points);
  const targetHtml =
    targets.length > 1
      ? `<label>Target <select name="effectTarget">${targets.map((t, i) => `<option value="${i}">${esc(t.name)}</option>`).join("")}</select></label>`
      : targets[0]
        ? `<p class="thousands-character">Target: <strong>${esc(targets[0].name)}</strong></p>`
        : `<p class="thousands-note">Select or target a token to post the Chapter 3 Ruse Effect.</p>`;
  const effectNote =
    value > 0
      ? `Posts GM Apply Card for clumsy ${value} and enfeebled ${value} (${points} Ruse Points).`
      : `Posts GM Apply Card to remove active Combat Ruse effect (0 at ${points} Ruse Points).`;
  return `${targetHtml}<p class="thousands-note">${esc(effectNote)}</p>`;
}

function parseGmAdjust(action: string, setPoints: number): RuseAdjustChange | null {
  if (action === "adj:1") return { mode: "delta", amount: 1 };
  if (action === "adj:-1") return { mode: "delta", amount: -1 };
  if (action === "adj:set") return { mode: "set", value: setPoints };
  if (action === "adj:reset") return { mode: "reset" };
  return null;
}

const foundryRuseUi: RuseUi = {
  async pickRuse({ actors, isGM, state, effectTargets }) {
    const esc = (s: string) => foundry.utils.escapeHTML(s);
    const first = actors[0];
    if (!isGM && !first) return null;
    const targets = effectTargets ?? [];
    const showActorSelect = actors.length > 1;
    const actorOpts = actors.map((a, i) => `<option value="${i}">${esc(a.name)}</option>`).join("");
    const rollFieldsHtml = first
      ? [
          ...(showActorSelect
            ? [`<label>Character <select name="actor">${actorOpts}</select></label>`]
            : [
                `<p class="thousands-character">Character: <strong>${esc(first.name)}</strong></p>`,
              ]),
          `<label>Skill <select name="skill">${buildSkillOptions(first, false)}</select></label>`,
          `<label><input type="checkbox" name="allSkills"> All skills</label>`,
          `<label>DC <input type="number" name="dc" value="${RUSE_DEFAULT_DC}" min="1"></label>`,
          `<p class="thousands-note">${esc(RUSE_ONCE_PER_ROUND_NOTE)}</p>`,
        ].join("")
      : "";

    let content: string;
    if (isGM) {
      const gmState = state ?? {};
      const currentPoints = rusePoints(gmState);
      const actionOpts = [
        `<option value="check"${first ? "" : " disabled"}>Roll Combat Ruse Check</option>`,
        `<option value="match:won">Record Match Outcome: Party Won (-1)</option>`,
        `<option value="match:lost">Record Match Outcome: Party Lost (+2)</option>`,
        `<option value="adj:1">GM: +1 Ruse Point</option>`,
        `<option value="adj:-1">GM: -1 Ruse Point</option>`,
        `<option value="adj:set">GM: Set Ruse Points</option>`,
        `<option value="adj:reset">GM: Reset Ruse Points</option>`,
        `<option value="effect">Post Chapter 3 Ruse Effect</option>`,
        `<option value="summary"${first ? "" : " selected"}>Whisper Chapter 3 Summary to GM</option>`,
      ].join("");
      content = [
        buildGmStatusHtml(gmState),
        `<label>Action <select name="action">${actionOpts}</select></label>`,
        ...(first ? [`<div class="thousands-roll-fields">${rollFieldsHtml}</div>`] : []),
        `<div class="thousands-set-points" style="display:none"><label>Set Ruse Points <input type="number" name="setPoints" value="${currentPoints}" min="0"></label></div>`,
        `<div class="thousands-effect-fields" style="display:none">${buildGmEffectFieldsHtml(targets, gmState)}</div>`,
      ].join("");
    } else {
      content = rollFieldsHtml;
    }

    const val = (b: PickButton, name: string) => b.form.elements.namedItem(name)?.value ?? "";
    const result = await foundry.applications.api.DialogV2.wait({
      window: { title: "Combat Ruse" },
      content,
      render: (_e: unknown, dialog: { element?: HTMLElement }) => {
        const root = dialog?.element;
        if (!root) return;
        const actorEl = root.querySelector<HTMLSelectElement>('select[name="actor"]');
        const skillEl = root.querySelector<HTMLSelectElement>('select[name="skill"]');
        const allSkillsEl = root.querySelector<HTMLInputElement>('input[name="allSkills"]');
        const actionEl = root.querySelector<HTMLSelectElement>('select[name="action"]');
        const show = (sel: string, visible: boolean) => {
          const el = root.querySelector<HTMLElement>(sel);
          if (el) el.style.display = visible ? "" : "none";
        };
        if (first && skillEl) {
          const syncSkills = () => {
            const currentActor = (actorEl ? actors[Number(actorEl.value)] : undefined) ?? first;
            const prev = skillEl.value;
            skillEl.innerHTML = buildSkillOptions(currentActor, !!allSkillsEl?.checked);
            if ([...(skillEl.options ?? [])].some((o) => o.value === prev)) skillEl.value = prev;
          };
          actorEl?.addEventListener("change", syncSkills);
          allSkillsEl?.addEventListener("change", syncSkills);
        }
        if (isGM && actionEl) {
          const syncAction = () => {
            const act = actionEl.value;
            show(".thousands-roll-fields", act === "check");
            show(".thousands-set-points", act === "adj:set");
            show(".thousands-effect-fields", act === "effect");
          };
          actionEl.addEventListener("change", syncAction);
          syncAction();
        }
      },
      buttons: [
        {
          action: isGM ? "submit" : "roll",
          label: isGM ? "Continue" : "Roll Combat Ruse",
          callback: (_e: unknown, b: PickButton): RusePick | null => {
            if (isGM) {
              const action = val(b, "action") || (first ? "check" : "summary");
              if (action === "summary") return { mode: "summary" };
              if (action === "effect") {
                const target =
                  targets.length > 1
                    ? (targets[Number(val(b, "effectTarget"))] ?? targets[0])
                    : targets[0];
                return target ? { mode: "effect", target } : { mode: "effect" };
              }
              if (action === "match:won") return { mode: "match", outcome: "won" };
              if (action === "match:lost") return { mode: "match", outcome: "lost" };
              if (action.startsWith("adj:")) {
                const change = parseGmAdjust(action, Number(val(b, "setPoints")) || 0);
                return change ? { mode: "adjust", change } : null;
              }
              if (action !== "check") return null;
            }
            const actor = first
              ? showActorSelect
                ? (actors[Number(val(b, "actor"))] ?? first)
                : first
              : undefined;
            const skill = val(b, "skill") || undefined;
            const dc = Number(val(b, "dc")) || undefined;
            const allSkills = !!b.form.elements.namedItem("allSkills")?.checked;
            return { mode: "check", actor, skill, dc, allSkills };
          },
        },
      ],
      rejectClose: false,
    });
    return (result as RusePick | null) ?? null;
  },
  warn: (text) => ui.notifications.warn(text),
  postRuse: (text, data, actor) => {
    const esc = (s: string) => foundry.utils.escapeHTML(s);
    const html = text
      .split("\n")
      .map((line) => `<p>${esc(line)}</p>`)
      .join("");
    const speaker = actor
      ? ChatMessage.getSpeaker({ actor })
      : ChatMessage.getSpeaker({ alias: "Combat Ruse" });
    const flagPayload = data
      ? isRuseEffectFlag(data)
        ? { ruseEffect: data }
        : isRuseDecayFlag(data)
          ? { ruseDecay: data }
          : { ruse: data }
      : undefined;
    return ChatMessage.create({
      speaker,
      content: html,
      whisper: ChatMessage.getWhisperRecipients("GM").map((u) => u.id),
      ...(flagPayload ? { flags: { [MODULE_ID]: flagPayload } } : {}),
    });
  },
  newId: () => foundry.utils.randomID(),
};

const isCharacter = (a?: unknown): a is RuseActor => {
  if (!a || typeof a !== "object") return false;
  const candidate = a as Partial<RuseActor>;
  return (
    typeof candidate.name === "string" &&
    !!candidate.skills &&
    (!candidate.type || candidate.type === "character")
  );
};

const canPlayerControl = (a?: unknown): a is RuseActor => isCharacter(a) && a.isOwner !== false;

function collectEffectTargets(explicit?: unknown): RuseEffectTarget[] {
  const seen = new Set<RuseEffectTarget>();
  const explicitList: RuseEffectTarget[] = [];
  const tokenTargets: RuseEffectTarget[] = [];
  const add = (dest: RuseEffectTarget[], candidate: unknown) => {
    if (!isRuseEffectTarget(candidate) || seen.has(candidate)) return;
    seen.add(candidate);
    dest.push(candidate);
  };
  add(explicitList, explicit);
  for (const token of canvas.tokens?.controlled ?? []) add(tokenTargets, token.actor);
  for (const token of game.user.targets ?? []) add(tokenTargets, token.actor);
  // Prefer non-character tokens (e.g. Worknesh) before PCs when both a PC is selected and an NPC is targeted.
  const nonCharacters = tokenTargets.filter((a) => a.type && a.type !== "character");
  const rest = tokenTargets.filter((a) => !a.type || a.type === "character");
  return [...explicitList, ...nonCharacters, ...rest];
}

function resolveRuseEffectTarget(
  message: RuseMessageLike,
  entry: Pick<RuseEffectEntry, "targetId" | "targetUuid">,
): RuseEffectTarget | null {
  if (isRuseEffectTarget(message.actor)) return message.actor;
  const pool: RuseEffectTarget[] = [];
  const seen = new Set<RuseEffectTarget>();
  const add = (candidate: unknown) => {
    if (!isRuseEffectTarget(candidate) || seen.has(candidate)) return;
    seen.add(candidate);
    pool.push(candidate);
  };
  for (const token of canvas.tokens?.placeables ?? []) add(token.actor);
  for (const token of canvas.tokens?.controlled ?? []) add(token.actor);
  for (const token of game.user.targets ?? []) add(token.actor);
  for (const combat of game.combats ?? []) {
    for (const c of combat.combatants ?? []) add(c.actor);
    for (const c of combat.turns ?? []) add(c.actor);
  }
  for (const actor of game.actors ?? []) add(actor);
  if (entry.targetUuid) {
    const byUuid = pool.find((a) => a.uuid === entry.targetUuid);
    if (byUuid) return byUuid;
  }
  if (entry.targetId) {
    const byId = pool.find((a) => a.id === entry.targetId);
    if (byId) return byId;
  }
  return null;
}

/** Opens the Combat Ruse roll picker for a player's character or a GM's party & Chapter 3 controls. */
export async function ruse(actor?: RuseActor | RuseEffectTarget | null): Promise<void> {
  const isGM = game.user.isGM;
  let candidates: RuseActor[];
  if (isGM) {
    const controlled = canvas.tokens?.controlled.find((t) => isCharacter(t.actor))?.actor ?? null;
    const assigned = isCharacter(game.user.character) ? game.user.character : null;
    const selected = (isCharacter(controlled) ? controlled : null) ?? assigned;
    candidates = actor
      ? isCharacter(actor)
        ? [actor]
        : []
      : [
          ...(selected ? [selected] : []),
          ...[...(game.actors ?? [])].filter(
            (a): a is RuseActor => isCharacter(a) && a !== selected,
          ),
        ];
    const effectTargets = collectEffectTargets(actor);
    await startRuse(candidates, worldRuseStore, foundryRuseUi, { isGM: true, effectTargets });
    return;
  }
  const controlled =
    canvas.tokens?.controlled.find((t) => canPlayerControl(t.actor))?.actor ?? null;
  const assigned = canPlayerControl(game.user.character) ? game.user.character : null;
  const target = actor
    ? canPlayerControl(actor)
      ? actor
      : null
    : ((canPlayerControl(controlled) ? controlled : null) ?? assigned);
  candidates = target ? [target] : [];
  await startRuse(candidates, worldRuseStore, foundryRuseUi, { isGM: false });
}

export function renderRuseCard(
  message: RuseMessageLike,
  html: HTMLElement,
  isGM: boolean,
  store: RuseStore = worldRuseStore,
): void {
  if (!isGM) return;
  const entry = ruseEntryFromMessage(message);
  if (entry) {
    const { text, done } = describeRuseEntry(store.read(), entry);
    const card = document.createElement("div");
    card.className = "thousands-study thousands-ruse";
    card.append(
      Object.assign(document.createElement("p"), { textContent: `Combat Ruse: ${text}` }),
    );
    if (!done) {
      const button = Object.assign(document.createElement("button"), { textContent: "Apply" });
      button.type = "button";
      button.addEventListener("click", async () => {
        button.disabled = true;
        await applyRuseEntry(store, entry, foundryRuseUi);
        await message.update({ [`flags.${MODULE_ID}.appliedAt`]: Date.now() });
      });
      card.append(button);
    }
    html.querySelector(".message-content")?.append(card);
    return;
  }

  const effectEntry = ruseEffectEntryFromMessage(message);
  if (effectEntry) {
    const target = resolveRuseEffectTarget(message, effectEntry);
    const card = document.createElement("div");
    card.className = "thousands-study thousands-ruse";
    if (!target) {
      card.append(
        Object.assign(document.createElement("p"), {
          textContent: `Combat Ruse: target actor (${effectEntry.targetName}) could not be found.`,
        }),
      );
      html.querySelector(".message-content")?.append(card);
      return;
    }
    const { text, done } = describeRuseEffectEntry(target, effectEntry);
    card.append(
      Object.assign(document.createElement("p"), { textContent: `Combat Ruse: ${text}` }),
    );
    if (!done) {
      const button = Object.assign(document.createElement("button"), { textContent: "Apply" });
      button.type = "button";
      button.addEventListener("click", async () => {
        button.disabled = true;
        await applyWorkneshRuseEffect(target, effectEntry.value);
        await message.update({ [`flags.${MODULE_ID}.appliedAt`]: Date.now() });
      });
      card.append(button);
    }
    html.querySelector(".message-content")?.append(card);
    return;
  }

  const decayEntry = ruseDecayEntryFromMessage(message);
  if (!decayEntry) return;
  const target = resolveRuseEffectTarget(message, decayEntry);
  const card = document.createElement("div");
  card.className = "thousands-study thousands-ruse";
  if (!target) {
    card.append(
      Object.assign(document.createElement("p"), {
        textContent: `Combat Ruse: target actor (${decayEntry.targetName}) could not be found.`,
      }),
    );
    html.querySelector(".message-content")?.append(card);
    return;
  }
  const { text, done } = describeRuseDecayEntry(store.read(), target, decayEntry);
  card.append(Object.assign(document.createElement("p"), { textContent: `Combat Ruse: ${text}` }));
  if (!done) {
    const normalButton = Object.assign(document.createElement("button"), {
      textContent: "Decay -1",
    });
    normalButton.type = "button";
    const critButton = Object.assign(document.createElement("button"), {
      textContent: "Decay -2 (Crit Hit)",
    });
    critButton.type = "button";
    const runDecay = async (kind: "normal" | "crit") => {
      normalButton.disabled = true;
      critButton.disabled = true;
      await applyRuseDecayEntry(store, target, decayEntry, kind);
      await message.update({ [`flags.${MODULE_ID}.appliedAt`]: Date.now() });
    };
    normalButton.addEventListener("click", () => runDecay("normal"));
    critButton.addEventListener("click", () => runDecay("crit"));
    card.append(normalButton, critButton);
  }
  html.querySelector(".message-content")?.append(card);
}

export function runRuseCommand(): false {
  void ruse();
  return false;
}

export function registerRuse(): void {
  game.settings.register(MODULE_ID, RUSE_STATE_KEY, {
    name: "Combat Ruse State",
    scope: "world",
    config: false,
    type: Object,
    default: {},
  });
  const module = game.modules.get(MODULE_ID);
  if (module) module.api = { ...module.api, ruse };
  const commands =
    typeof foundry !== "undefined"
      ? foundry.applications?.sidebar?.tabs?.ChatLog?.CHAT_COMMANDS
      : undefined;
  if (commands) {
    commands.ruse = {
      rgx: RUSE_COMMAND,
      fn: () => runRuseCommand(),
    };
  }
  Hooks.on("chatMessage", (_log: unknown, text: string) =>
    RUSE_COMMAND.test(text.trim().replace(/^<p>|<\/p>$/gi, "")) ? runRuseCommand() : true,
  );
  Hooks.on("renderChatMessageHTML", (message: RuseMessageLike, html: HTMLElement) =>
    renderRuseCard(message, html, game.user.isGM),
  );
  Hooks.on("updateCombat", (combat: CombatLike, changed?: CombatUpdateChanges) => {
    void handleRuseCombatUpdate(combat, changed, worldRuseStore, foundryRuseUi, {
      isActiveGM: game.user.isActiveGM === true,
    });
  });
}
