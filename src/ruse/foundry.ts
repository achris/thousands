import { MODULE_ID } from "../constants.js";
import {
  RUSE_DEFAULT_DC,
  RUSE_ONCE_PER_ROUND_NOTE,
  formatGp,
  formatRuseMatchOutcome,
  rusePoints,
  ruseTier,
  type RuseAdjustChange,
  type RuseState,
} from "../rules/index.js";
import type { MessageLike } from "../study/chat.js";
import {
  applyRuseEntry,
  describeRuseEntry,
  ruseEntryFromMessage,
  ruseSkillChoices,
  startRuse,
  type RuseActor,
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
  user: { isGM: boolean; character?: RuseActor | null };
  actors?: Iterable<RuseActor>;
  settings: {
    register(scope: string, key: string, config: object): void;
    get(scope: string, key: string): unknown;
    set(scope: string, key: string, value: unknown): Promise<unknown>;
  };
  modules: { get(id: string): { api?: Record<string, unknown> } | undefined };
};
declare const ui: { notifications: { warn(text: string): void } };
declare const canvas: { tokens?: { controlled: { actor?: RuseActor | null }[] } };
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

function parseGmAdjust(action: string, setPoints: number): RuseAdjustChange | null {
  if (action === "adj:1") return { mode: "delta", amount: 1 };
  if (action === "adj:-1") return { mode: "delta", amount: -1 };
  if (action === "adj:set") return { mode: "set", value: setPoints };
  if (action === "adj:reset") return { mode: "reset" };
  return null;
}

const foundryRuseUi: RuseUi = {
  async pickRuse({ actors, isGM, state }) {
    const esc = (s: string) => foundry.utils.escapeHTML(s);
    const first = actors[0];
    if (!isGM && !first) return null;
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
        `<option value="summary"${first ? "" : " selected"}>Whisper Chapter 3 Summary to GM</option>`,
      ].join("");
      content = [
        buildGmStatusHtml(gmState),
        `<label>Action <select name="action">${actionOpts}</select></label>`,
        ...(first ? [`<div class="thousands-roll-fields">${rollFieldsHtml}</div>`] : []),
        `<div class="thousands-set-points" style="display:none"><label>Set Ruse Points <input type="number" name="setPoints" value="${currentPoints}" min="0"></label></div>`,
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
    return ChatMessage.create({
      speaker,
      content: html,
      whisper: ChatMessage.getWhisperRecipients("GM").map((u) => u.id),
      ...(data ? { flags: { [MODULE_ID]: { ruse: data } } } : {}),
    });
  },
  newId: () => foundry.utils.randomID(),
};

const isCharacter = (a?: RuseActor | null): a is RuseActor =>
  !!a && (!a.type || a.type === "character");

const canPlayerControl = (a?: RuseActor | null): a is RuseActor =>
  isCharacter(a) && a.isOwner !== false;

/** Opens the Combat Ruse roll picker for a player's character or a GM's party characters. */
export async function ruse(actor?: RuseActor | null): Promise<void> {
  const isGM = game.user.isGM;
  let candidates: RuseActor[];
  if (isGM) {
    const controlled = canvas.tokens?.controlled.find((t) => isCharacter(t.actor))?.actor ?? null;
    const assigned = isCharacter(game.user.character) ? game.user.character : null;
    const selected = controlled ?? assigned;
    candidates = actor
      ? isCharacter(actor)
        ? [actor]
        : []
      : [
          ...(selected ? [selected] : []),
          ...[...(game.actors ?? [])].filter((a) => isCharacter(a) && a !== selected),
        ];
  } else {
    const controlled =
      canvas.tokens?.controlled.find((t) => canPlayerControl(t.actor))?.actor ?? null;
    const assigned = canPlayerControl(game.user.character) ? game.user.character : null;
    const target = actor ? (canPlayerControl(actor) ? actor : null) : (controlled ?? assigned);
    candidates = target ? [target] : [];
  }
  await startRuse(candidates, worldRuseStore, foundryRuseUi, { isGM });
}

export function renderRuseCard(
  message: MessageLike,
  html: HTMLElement,
  isGM: boolean,
  store: RuseStore = worldRuseStore,
): void {
  if (!isGM) return;
  const entry = ruseEntryFromMessage(message);
  if (!entry) return;
  const { text, done } = describeRuseEntry(store.read(), entry);
  const card = document.createElement("div");
  card.className = "thousands-study thousands-ruse";
  card.append(Object.assign(document.createElement("p"), { textContent: `Combat Ruse: ${text}` }));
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
  Hooks.on("renderChatMessageHTML", (message: MessageLike, html: HTMLElement) =>
    renderRuseCard(message, html, game.user.isGM),
  );
}
