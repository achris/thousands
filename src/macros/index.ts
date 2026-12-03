import { MODULE_ID } from "../constants.js";
import { featIdFromSlug, sluggify } from "../feats/index.js";

export const MACRO_PACK_ID = "macros";

export interface FoundryMacroSource {
  _id: string;
  name: string;
  type: "script";
  scope: "global";
  command: string;
  img: string;
  folder: null;
  flags: Record<string, unknown>;
  ownership: { default: number };
  _stats: {
    compendiumSource: string;
    coreVersion: string;
    systemId: "pf2e";
    systemVersion: string;
  };
}

/** Deterministic 16-character FNV-1a ID derived from a macro slug (same contract as `featIdFromSlug`). */
export function macroIdFromSlug(slug: string): string {
  return featIdFromSlug(slug);
}

interface MacroSpec {
  name: string;
  apiMethod: "study" | "research" | "promote" | "befriend" | "influence" | "ruse";
  img: string;
}

const MACRO_SPECS: readonly MacroSpec[] = [
  {
    name: "Study",
    apiMethod: "study",
    img: "icons/sundries/books/book-red-exclamation.webp",
  },
  {
    name: "Practical Research",
    apiMethod: "research",
    img: "icons/sundries/books/book-embossed-blue.webp",
  },
  {
    name: "Promote Academic Rank",
    apiMethod: "promote",
    img: "icons/skills/movement/arrow-upward-yellow.webp",
  },
  {
    name: "Befriend Spire Dormitory",
    apiMethod: "befriend",
    img: "icons/skills/social/diplomacy-handshake-blue.webp",
  },
  {
    name: "Influence",
    apiMethod: "influence",
    img: "icons/skills/social/diplomacy-peace-alliance.webp",
  },
  {
    name: "Combat Ruse",
    apiMethod: "ruse",
    img: "icons/skills/melee/unarmed-punch-fist-white.webp",
  },
];

function makeMacro(spec: MacroSpec): FoundryMacroSource {
  const id = macroIdFromSlug(sluggify(spec.name));
  return {
    _id: id,
    name: spec.name,
    type: "script",
    scope: "global",
    command: `game.modules.get("${MODULE_ID}")?.api?.${spec.apiMethod}()`,
    img: spec.img,
    folder: null,
    flags: {},
    ownership: { default: 2 },
    _stats: {
      compendiumSource: `Compendium.${MODULE_ID}.${MACRO_PACK_ID}.Macro.${id}`,
      coreVersion: "14",
      systemId: "pf2e",
      systemVersion: "8.7.0",
    },
  };
}

export const THOUSANDS_MACROS: readonly FoundryMacroSource[] = MACRO_SPECS.map(makeMacro);
