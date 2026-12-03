import { describe, expect, it } from "vitest";
import {
  KIUTU_DC,
  KIUTU_MONTHS,
  KIUTU_SKILLS,
  hasNextMonthBonus,
  isKiutuSkill,
  normalizeKiutuState,
  planKiutu,
  replayKiutu,
  type DegreeOfSuccess,
  type KiutuOperation,
} from "../../src/rules/index.js";

describe("Rebuild Kiutu rules", () => {
  it("defines printed constants: DC 24, Athletics/Crafting/Society, and 3-month window", () => {
    expect(KIUTU_DC).toBe(24);
    expect(KIUTU_SKILLS).toEqual(["athletics", "crafting", "society"]);
    expect(KIUTU_MONTHS).toBe(3);
    expect(isKiutuSkill("athletics")).toBe(true);
    expect(isKiutuSkill("crafting")).toBe(true);
    expect(isKiutuSkill("society")).toBe(true);
    expect(isKiutuSkill("arcana")).toBe(false);
    expect(normalizeKiutuState()).toEqual({ month: 1, rp: 0, critsByMonth: {} });
  });

  it("plans check outcomes across all four degrees of success with spoiler-free summaries", () => {
    const start = normalizeKiutuState({ month: 1, rp: 2 });
    const cases: [DegreeOfSuccess, number, number, boolean, string][] = [
      [
        "criticalSuccess",
        3,
        1,
        true,
        "Restoration Points 2 → 3 (+1); +1 circumstance bonus to Rebuild Kiutu checks next month.",
      ],
      ["success", 3, 1, false, "Restoration Points 2 → 3 (+1)."],
      ["failure", 2, 0, false, "Restoration Points 2 → 2 (no change)."],
      ["criticalFailure", 1, -1, false, "Restoration Points 2 → 1 (-1)."],
    ];

    for (const [degree, rpAfter, delta, grantsNextMonthBonus, summary] of cases) {
      const planned = planKiutu(start, { kind: "check", actorId: "a1", month: 1, degree });
      expect(planned.rpBefore).toBe(2);
      expect(planned.rpAfter).toBe(rpAfter);
      expect(planned.delta).toBe(delta);
      expect(planned.grantsNextMonthBonus).toBe(grantsNextMonthBonus);
      expect(planned.nextState.rp).toBe(rpAfter);
      expect(planned.nextState.critsByMonth[1] ?? 0).toBe(grantsNextMonthBonus ? 1 : 0);
      expect(planned.summary).toBe(summary);
      // No countdown or Chapter 2 spoilers in check summaries
      expect(planned.summary).not.toMatch(/month\s+\d|chapter\s+2|survivor|distress|xp/i);
    }
  });

  it("clamps Restoration Points at a minimum of 0 on critical failure", () => {
    const zero = normalizeKiutuState({ month: 1, rp: 0 });
    const planned = planKiutu(zero, {
      kind: "check",
      actorId: "a1",
      month: 1,
      degree: "criticalFailure",
    });
    expect(planned.rpBefore).toBe(0);
    expect(planned.rpAfter).toBe(0);
    expect(planned.delta).toBe(0);
    expect(planned.nextState.rp).toBe(0);
    expect(planned.summary).toBe("Restoration Points 0 → 0 (minimum 0).");
  });

  it("replays operations deterministically from base with step-by-step clamping and bonus tracking", () => {
    const base = normalizeKiutuState({ month: 1, rp: 0 });
    const ops: KiutuOperation[] = [
      { kind: "check", actorId: "a1", month: 1, degree: "criticalFailure" },
      { kind: "check", actorId: "a2", month: 1, degree: "criticalSuccess" },
      { kind: "check", actorId: "a3", month: 1, degree: "success" },
    ];
    const replayed = replayKiutu(base, ops);
    expect(replayed.state.rp).toBe(2);
    expect(hasNextMonthBonus(replayed.state, 1)).toBe(true);
    expect(replayed.plans).toHaveLength(3);
    expect(replayed.plans[0]!.rpAfter).toBe(0);
    expect(replayed.plans[1]!.rpAfter).toBe(1);
    expect(replayed.plans[2]!.rpAfter).toBe(2);

    // Replacing a2's criticalSuccess with failure removes the next-month bonus and recalculates RP
    const replaced = replayKiutu(base, [
      ops[0]!,
      { kind: "check", actorId: "a2", month: 1, degree: "failure" },
      ops[2]!,
    ]);
    expect(replaced.state.rp).toBe(1);
    expect(hasNextMonthBonus(replaced.state, 1)).toBe(false);
  });
});
