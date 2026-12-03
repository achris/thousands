import { describe, expect, it } from "vitest";
import {
  RUSE_DEFAULT_DC,
  RUSE_ONCE_PER_ROUND_NOTE,
  RUSE_SKILLS,
  RUSE_TRAITS,
  isRuseSkill,
  planRuse,
  ruseCheckDelta,
  rusePoints,
  type RuseState,
} from "../../src/rules/index.js";

describe("Combat Ruse pure rules", () => {
  it("defines default DC 33, the 8 listed skill slugs, concentrate/visual traits, and reminder note", () => {
    expect(RUSE_DEFAULT_DC).toBe(33);
    expect(RUSE_SKILLS).toEqual([
      "athletics",
      "acrobatics",
      "arcana",
      "nature",
      "occultism",
      "religion",
      "deception",
      "performance",
    ]);
    expect(RUSE_TRAITS).toEqual(["concentrate", "visual"]);
    expect(RUSE_ONCE_PER_ROUND_NOTE.toLowerCase()).toContain("once per round");
    expect(isRuseSkill("athletics")).toBe(true);
    expect(isRuseSkill("performance")).toBe(true);
    expect(isRuseSkill("stealth")).toBe(false);
  });

  it("computes check deltas for all four degrees of success and clamps Ruse Points at 0", () => {
    expect(ruseCheckDelta("criticalSuccess")).toBe(2);
    expect(ruseCheckDelta("success")).toBe(1);
    expect(ruseCheckDelta("failure")).toBe(0);
    expect(ruseCheckDelta("criticalFailure")).toBe(-1);

    expect(rusePoints({})).toBe(0);
    expect(rusePoints({ points: -3 })).toBe(0);
    expect(rusePoints({ points: 5 })).toBe(5);

    const start: RuseState = { points: 3 };
    const crit = planRuse(start, { kind: "check", degree: "criticalSuccess" });
    expect(crit).toMatchObject({
      previousPoints: 3,
      nextPoints: 5,
      delta: 2,
      nextState: { points: 5 },
    });
    expect(crit.summary).toContain("+2");
    expect(crit.summary).toContain("3 → 5");
    // Input state is not mutated.
    expect(start).toEqual({ points: 3 });

    const ok = planRuse(start, { kind: "check", degree: "success" });
    expect(ok).toMatchObject({ previousPoints: 3, nextPoints: 4, delta: 1 });
    expect(ok.summary).toContain("+1");

    const fail = planRuse(start, { kind: "check", degree: "failure" });
    expect(fail).toMatchObject({ previousPoints: 3, nextPoints: 3, delta: 0 });
    expect(fail.summary).toContain("0");

    const critFail = planRuse(start, { kind: "check", degree: "criticalFailure" });
    expect(critFail).toMatchObject({ previousPoints: 3, nextPoints: 2, delta: -1 });
    expect(critFail.summary).toContain("-1");
    expect(critFail.summary).toContain("3 → 2");

    // Critical failure at 0 Ruse Points clamps at minimum 0.
    const clamped = planRuse({ points: 0 }, { kind: "check", degree: "criticalFailure" });
    expect(clamped).toMatchObject({
      previousPoints: 0,
      nextPoints: 0,
      delta: 0,
      nextState: { points: 0 },
    });
    expect(clamped.summary).toContain("-1");
    expect(clamped.summary).toContain("0");
  });
});
