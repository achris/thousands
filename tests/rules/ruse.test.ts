import { describe, expect, it } from "vitest";
import { PF2E_SCHEMA_VERSION } from "../../src/constants.js";
import {
  PF2E_CONDITION_UUIDS,
  RUSE_BONUS_XP,
  RUSE_BONUS_XP_THRESHOLD,
  RUSE_DEFAULT_DC,
  RUSE_EFFECT_SLUG,
  RUSE_ONCE_PER_ROUND_NOTE,
  RUSE_SKILLS,
  RUSE_TIERS,
  RUSE_TRAITS,
  buildWorkneshRuseEffect,
  formatGp,
  formatRuseMatchOutcome,
  isRuseDecayKind,
  isRuseMatchOutcome,
  isRuseSkill,
  planRuse,
  planRuseDecay,
  ruseBettingPayoutGp,
  ruseBonusXp,
  ruseCheckDelta,
  ruseConditionValue,
  ruseDecayAmount,
  ruseMatchDelta,
  rusePoints,
  ruseTier,
  ruseTierForState,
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

  it("computes all five tier boundaries, Chapter 3 condition values (0–4), betting payouts, and 30 XP bonus", () => {
    expect(RUSE_TIERS).toHaveLength(5);
    expect(RUSE_BONUS_XP).toBe(30);
    expect(RUSE_BONUS_XP_THRESHOLD).toBe(8);

    const cases: [number, 0 | 1 | 2 | 3 | 4, 100 | 500 | 1000 | 2000 | 5000, 0 | 30][] = [
      [-5, 0, 100, 0],
      [0, 0, 100, 0],
      [3, 0, 100, 0],
      [4, 1, 500, 0],
      [7, 1, 500, 0],
      [8, 2, 1000, 30],
      [11, 2, 1000, 30],
      [12, 3, 2000, 30],
      [15, 3, 2000, 30],
      [16, 4, 5000, 30],
      [25, 4, 5000, 30],
    ];

    for (const [pts, cond, gp, xp] of cases) {
      const tier = ruseTier(pts);
      expect(tier.tier).toBe(cond);
      expect(tier.conditionValue).toBe(cond);
      expect(tier.bettingPayoutGp).toBe(gp);
      expect(tier.bonusXp).toBe(xp);
      expect(ruseConditionValue(pts)).toBe(cond);
      expect(ruseBettingPayoutGp(pts)).toBe(gp);
      expect(ruseBonusXp(pts)).toBe(xp);
    }

    expect(ruseTierForState({ points: 12 })).toMatchObject({
      tier: 3,
      conditionValue: 3,
      bettingPayoutGp: 2000,
      bonusXp: 30,
    });
    expect(formatGp(100)).toBe("100 gp");
    expect(formatGp(500)).toBe("500 gp");
    expect(formatGp(1000)).toBe("1,000 gp");
    expect(formatGp(2000)).toBe("2,000 gp");
    expect(formatGp(5000)).toBe("5,000 gp");
  });

  it("computes match outcomes (Party Won: -1, Party Lost: +2) with minimum-0 clamping", () => {
    expect(isRuseMatchOutcome("won")).toBe(true);
    expect(isRuseMatchOutcome("lost")).toBe(true);
    expect(isRuseMatchOutcome("draw")).toBe(false);
    expect(ruseMatchDelta("won")).toBe(-1);
    expect(ruseMatchDelta("lost")).toBe(2);
    expect(formatRuseMatchOutcome("won")).toBe("Party Won");
    expect(formatRuseMatchOutcome("lost")).toBe("Party Lost");

    const start: RuseState = { points: 6 };
    const won = planRuse(start, { kind: "match", outcome: "won" });
    expect(won).toMatchObject({
      previousPoints: 6,
      nextPoints: 5,
      delta: -1,
      nextState: { points: 5, matchOutcome: "won" },
    });
    expect(won.summary).toContain("Party Won");
    expect(won.summary).toContain("-1");
    expect(won.summary).toContain("6 → 5");
    expect(start).toEqual({ points: 6 });

    const lost = planRuse(start, { kind: "match", outcome: "lost" });
    expect(lost).toMatchObject({
      previousPoints: 6,
      nextPoints: 8,
      delta: 2,
      nextState: { points: 8, matchOutcome: "lost" },
    });
    expect(lost.summary).toContain("Party Lost");
    expect(lost.summary).toContain("+2");
    expect(lost.summary).toContain("6 → 8");

    const wonAtZero = planRuse({ points: 0 }, { kind: "match", outcome: "won" });
    expect(wonAtZero).toMatchObject({
      previousPoints: 0,
      nextPoints: 0,
      delta: 0,
      nextState: { points: 0, matchOutcome: "won" },
    });
    expect(wonAtZero.summary).toContain("minimum 0");
  });

  it("computes direct adjustments (+1, -1, Set, Reset) with minimum-0 clamping", () => {
    const start: RuseState = { points: 4, matchOutcome: "lost" };

    const plus1 = planRuse(start, { kind: "adjust", change: { mode: "delta", amount: 1 } });
    expect(plus1).toMatchObject({
      previousPoints: 4,
      nextPoints: 5,
      delta: 1,
      nextState: { points: 5, matchOutcome: "lost" },
    });
    expect(plus1.summary).toContain("+1");
    expect(plus1.summary).toContain("4 → 5");

    const minus1 = planRuse(start, { kind: "adjust", change: { mode: "delta", amount: -1 } });
    expect(minus1).toMatchObject({
      previousPoints: 4,
      nextPoints: 3,
      delta: -1,
      nextState: { points: 3, matchOutcome: "lost" },
    });
    expect(minus1.summary).toContain("-1");
    expect(minus1.summary).toContain("4 → 3");

    const minusAtZero = planRuse(
      { points: 0 },
      { kind: "adjust", change: { mode: "delta", amount: -1 } },
    );
    expect(minusAtZero).toMatchObject({
      previousPoints: 0,
      nextPoints: 0,
      delta: 0,
      nextState: { points: 0 },
    });

    const setHigher = planRuse(start, { kind: "adjust", change: { mode: "set", value: 12 } });
    expect(setHigher).toMatchObject({
      previousPoints: 4,
      nextPoints: 12,
      delta: 8,
      nextState: { points: 12, matchOutcome: "lost" },
    });
    expect(setHigher.summary).toContain("12");
    expect(setHigher.summary).toContain("4 → 12");

    const setNegative = planRuse(start, { kind: "adjust", change: { mode: "set", value: -7 } });
    expect(setNegative).toMatchObject({
      previousPoints: 4,
      nextPoints: 0,
      delta: -4,
      nextState: { points: 0, matchOutcome: "lost" },
    });

    const reset = planRuse(start, { kind: "adjust", change: { mode: "reset" } });
    expect(reset).toMatchObject({
      previousPoints: 4,
      nextPoints: 0,
      delta: -4,
      nextState: { points: 0 },
    });
    expect(reset.nextState.matchOutcome).toBeUndefined();
    expect(reset.summary).toContain("Reset");
    expect(reset.summary).toContain("4 → 0");
    // Input state is not mutated.
    expect(start).toEqual({ points: 4, matchOutcome: "lost" });
  });

  it("builds effect-worknesh-combat-ruse with counter badge (1–4), PF2E_SCHEMA_VERSION, and isolated inMemoryOnly GrantItem rules", () => {
    expect(RUSE_EFFECT_SLUG).toBe("effect-worknesh-combat-ruse");
    expect(PF2E_CONDITION_UUIDS).toEqual({
      clumsy: "Compendium.pf2e.conditionitems.Item.i3OJZU2nk64Df3xm",
      enfeebled: "Compendium.pf2e.conditionitems.Item.MIRkyAjyBeXivMa7",
    });

    for (const value of [1, 2, 3, 4] as const) {
      const effect = buildWorkneshRuseEffect(value);
      expect(effect).toMatchObject({
        name: "Effect: Worknesh Combat Ruse",
        type: "effect",
        effects: [],
        system: {
          slug: "effect-worknesh-combat-ruse",
          _migration: { version: PF2E_SCHEMA_VERSION, previous: null },
          level: { value: 1 },
          traits: { value: [] },
          duration: { expiry: null, sustained: false, unit: "unlimited", value: -1 },
          start: { initiative: null, value: 0 },
          tokenIcon: { show: true },
          badge: { type: "counter", value, min: 1, max: 4 },
          rules: [
            {
              key: "GrantItem",
              uuid: "Compendium.pf2e.conditionitems.Item.i3OJZU2nk64Df3xm",
              inMemoryOnly: true,
              onDeleteActions: { grantee: "restrict" },
              alterations: [
                { mode: "override", property: "badge-value", value: "@item.badge.value" },
              ],
            },
            {
              key: "GrantItem",
              uuid: "Compendium.pf2e.conditionitems.Item.MIRkyAjyBeXivMa7",
              inMemoryOnly: true,
              onDeleteActions: { grantee: "restrict" },
              alterations: [
                { mode: "override", property: "badge-value", value: "@item.badge.value" },
              ],
            },
          ],
        },
      });
      expect(effect.system.description.value).toContain("Book 4");
      expect(effect.img).toBeTruthy();
    }

    // Returns fresh objects so callers cannot mutate shared rule arrays.
    const a = buildWorkneshRuseEffect(2);
    const b = buildWorkneshRuseEffect(2);
    expect(a).not.toBe(b);
    expect(a.system.rules).not.toBe(b.system.rules);

    // Rejects out-of-range or non-integer badge values.
    for (const bad of [0, -1, 5, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => buildWorkneshRuseEffect(bad)).toThrow(RangeError);
    }
  });

  it("computes turn-end decay transitions (-1 normal, -2 critical hit, and deletion at <= 0)", () => {
    expect(isRuseDecayKind("normal")).toBe(true);
    expect(isRuseDecayKind("crit")).toBe(true);
    expect(isRuseDecayKind("other")).toBe(false);
    expect(ruseDecayAmount("normal")).toBe(1);
    expect(ruseDecayAmount("crit")).toBe(2);

    // Normal turn-end decay (-1) across 4 -> 3 -> 2 -> 1 -> 0 (delete).
    expect(planRuseDecay(4, "normal")).toMatchObject({
      previousValue: 4,
      amount: 1,
      nextValue: 3,
      shouldDelete: false,
    });
    expect(planRuseDecay(3, "normal")).toMatchObject({
      previousValue: 3,
      amount: 1,
      nextValue: 2,
      shouldDelete: false,
    });
    expect(planRuseDecay(2, "normal")).toMatchObject({
      previousValue: 2,
      amount: 1,
      nextValue: 1,
      shouldDelete: false,
    });
    const oneNormal = planRuseDecay(1, "normal");
    expect(oneNormal).toMatchObject({
      previousValue: 1,
      amount: 1,
      nextValue: 0,
      shouldDelete: true,
    });
    expect(oneNormal.summary).toContain("1 → 0");

    // Critical hit turn-end decay (-2) across 4 -> 2, 3 -> 1, 2 -> 0 (delete), 1 -> 0 (delete).
    const fourCrit = planRuseDecay(4, "crit");
    expect(fourCrit).toMatchObject({
      previousValue: 4,
      amount: 2,
      nextValue: 2,
      shouldDelete: false,
    });
    expect(fourCrit.summary).toContain("4 → 2");

    expect(planRuseDecay(3, "crit")).toMatchObject({
      previousValue: 3,
      amount: 2,
      nextValue: 1,
      shouldDelete: false,
    });
    const twoCrit = planRuseDecay(2, "crit");
    expect(twoCrit).toMatchObject({
      previousValue: 2,
      amount: 2,
      nextValue: 0,
      shouldDelete: true,
    });
    expect(twoCrit.summary).toContain("2 → 0");

    const oneCrit = planRuseDecay(1, "crit");
    expect(oneCrit).toMatchObject({
      previousValue: 1,
      amount: 2,
      nextValue: 0,
      shouldDelete: true,
    });
    expect(oneCrit.summary).toContain("1 → 0");

    // Non-positive or non-finite values clamp to 0 and request deletion.
    for (const bad of [0, -2, Number.NaN]) {
      expect(planRuseDecay(bad, "normal")).toMatchObject({
        previousValue: 0,
        amount: 1,
        nextValue: 0,
        shouldDelete: true,
      });
    }
  });
});
