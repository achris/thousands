import { describe, expect, it, vi } from "vitest";
import { featIdFromSlug, sluggify } from "../src/feats/index.js";
import { MACRO_PACK_ID, THOUSANDS_MACROS, macroIdFromSlug } from "../src/macros/index.js";

const EXPECTED_MACROS = [
  { name: "Study", method: "study", id: "N2x2Na3AVYPuPePe" },
  { name: "Practical Research", method: "research", id: "jqXYVOHOnQvCdcBK" },
  { name: "Promote Academic Rank", method: "promote", id: "h8nKZwLodCnk9C12" },
  { name: "Befriend Spire Dormitory", method: "befriend", id: "Vod6RahEPqTENAl0" },
  { name: "Influence", method: "influence", id: "LiZGFAT4zOt0Lcpq" },
  { name: "Combat Ruse", method: "ruse", id: "23QNeXutuv6pqPmH" },
] as const;

describe("hotbar macro compendium definitions", () => {
  it("defines all six module script macros with deterministic FNV-1a IDs and Foundry VTT 14 metadata", () => {
    expect(THOUSANDS_MACROS).toHaveLength(6);
    expect(THOUSANDS_MACROS.map((m) => ({ name: m.name, id: m._id }))).toEqual(
      EXPECTED_MACROS.map(({ name, id }) => ({ name, id })),
    );

    const ids = new Set<string>();
    for (const macro of THOUSANDS_MACROS) {
      const slug = sluggify(macro.name);
      expect(macro._id).toMatch(/^[A-Za-z0-9]{16}$/);
      expect(macro._id).toBe(macroIdFromSlug(slug));
      expect(macro._id).toBe(featIdFromSlug(slug));
      expect(ids.has(macro._id)).toBe(false);
      ids.add(macro._id);

      expect(macro.type).toBe("script");
      expect(macro.scope).toBe("global");
      expect(macro.folder).toBeNull();
      expect(macro.flags).toEqual({});
      expect(macro.ownership).toEqual({ default: 2 });
      expect(macro.img).toMatch(/^icons\/.+\.(?:webp|svg)$/);
      expect(macro._stats).toEqual({
        compendiumSource: `Compendium.thousands.${MACRO_PACK_ID}.Macro.${macro._id}`,
        coreVersion: "14",
        systemId: "pf2e",
        systemVersion: "8.7.0",
      });
    }
  });

  it("executes each macro command against the matching game.modules.get('thousands').api method", () => {
    const api = {
      study: vi.fn(),
      research: vi.fn(),
      promote: vi.fn(),
      befriend: vi.fn(),
      influence: vi.fn(),
      ruse: vi.fn(),
    };
    const activeGame = {
      modules: {
        get: (id: string) => (id === "thousands" ? { api } : undefined),
      },
    };
    const inactiveGame = {
      modules: {
        get: () => undefined,
      },
    };

    for (const { name, method } of EXPECTED_MACROS) {
      const macro = THOUSANDS_MACROS.find((m) => m.name === name);
      expect(macro, name).toBeDefined();
      expect(macro?.command).toBe(`game.modules.get("thousands")?.api?.${method}()`);

      const run = new Function("game", macro!.command) as (game: unknown) => void;
      run(activeGame);
      expect(api[method]).toHaveBeenCalledTimes(1);

      expect(() => run(inactiveGame)).not.toThrow();
    }
  });
});
