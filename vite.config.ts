import { ClassicLevel } from "classic-level";
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";
import { ACADEMIA_FEATS, PACK_ID, type PF2eFeatSource } from "./src/feats/index.js";
import { MACRO_PACK_ID, THOUSANDS_MACROS, type FoundryMacroSource } from "./src/macros/index.js";

const LEVEL_OPTS = { keyEncoding: "utf8", valueEncoding: "json" } as const;

async function writeCompendiumPack<T extends { _id: string }>(
  packId: string,
  sublevel: string,
  docs: readonly T[],
): Promise<void> {
  const packDir = resolve("dist", "packs", packId);
  rmSync(packDir, { recursive: true, force: true });
  mkdirSync(packDir, { recursive: true });
  const db = new ClassicLevel<string, T>(packDir, LEVEL_OPTS);
  const docsDb = db.sublevel<string, T>(sublevel, LEVEL_OPTS);
  await docsDb.batch(docs.map((doc) => ({ type: "put", key: doc._id, value: doc })));
  await db.close();
}

/** Copies the manifest, license, stylesheet, and language files into dist/ and builds the compendium packs. */
function copyStaticFiles(): Plugin {
  const statics = ["module.json", "LICENSE", "styles", "lang"];
  return {
    name: "thousands-copy-static",
    async closeBundle() {
      mkdirSync("dist", { recursive: true });
      for (const entry of statics) {
        cpSync(resolve(entry), resolve("dist", entry), { recursive: true });
      }
      await writeCompendiumPack<PF2eFeatSource>(PACK_ID, "items", ACADEMIA_FEATS);
      await writeCompendiumPack<FoundryMacroSource>(MACRO_PACK_ID, "macros", THOUSANDS_MACROS);
    },
  };
}

export default defineConfig({
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: true,
    lib: {
      entry: resolve("src/module.ts"),
      formats: ["es"],
      fileName: () => "module.js",
    },
  },
  plugins: [copyStaticFiles()],
  test: {
    include: ["tests/**/*.test.ts"],
  },
});
