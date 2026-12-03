import { describe, expect, it } from "vitest";
import {
  BLOODSALT_RESEARCH_XP,
  KIUTU_ACTIVITY_LABELS,
  KIUTU_DC,
  KIUTU_DISTRESS_RP_TARGET,
  KIUTU_MAX_RP_XP,
  KIUTU_MONTHS,
  KIUTU_RP_XP,
  KIUTU_SKILLS,
  KIUTU_SURVIVOR_TIERS,
  actorParticipation,
  hasNextMonthBonus,
  isKiutuBonusActive,
  isKiutuSkill,
  kiutuChapter2Summary,
  kiutuMonthStatus,
  kiutuSurvivorTier,
  monthParticipants,
  normalizeKiutuAdjustment,
  normalizeKiutuState,
  planKiutu,
  replayKiutu,
  type DegreeOfSuccess,
  type KiutuOperation,
  type KiutuSurvivorTierId,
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
    expect(KIUTU_ACTIVITY_LABELS).toEqual({
      kiutu: "Rebuild Kiutu",
      "bloodsalt-research": "Bloodsalt Research",
      "downtime-skip": "Downtime Skip",
    });
    expect(normalizeKiutuState()).toEqual({
      month: 1,
      rp: 0,
      critsByMonth: {},
      participation: {},
      bloodsaltResearchSuccesses: 0,
    });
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
      const planned = planKiutu(start, {
        kind: "check",
        actorId: "a1",
        actorName: "Nia",
        month: 1,
        degree,
      });
      expect(planned.rpBefore).toBe(2);
      expect(planned.rpAfter).toBe(rpAfter);
      expect(planned.delta).toBe(delta);
      expect(planned.grantsNextMonthBonus).toBe(grantsNextMonthBonus);
      expect(planned.nextState.rp).toBe(rpAfter);
      expect(planned.nextState.critsByMonth[1] ?? 0).toBe(grantsNextMonthBonus ? 1 : 0);
      expect(monthParticipants(planned.nextState, 1)).toEqual([
        { actorId: "a1", actorName: "Nia", activity: "kiutu" },
      ]);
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

  it("tracks month progression, Month 3 readiness indicator, and post-Month-3 soft warning without blocking rolls", () => {
    const m1 = normalizeKiutuState();
    expect(kiutuMonthStatus(m1)).toEqual({
      month: 1,
      windowMonths: 3,
      isFinalMonth: false,
      isPastWindow: false,
      badge: null,
      warning: null,
    });

    const m2 = planKiutu(m1, { kind: "next-month" });
    expect(m2.nextState.month).toBe(2);
    expect(m2.delta).toBe(0);
    expect(kiutuMonthStatus(m2.nextState)).toMatchObject({
      month: 2,
      isFinalMonth: false,
      isPastWindow: false,
      badge: null,
      warning: null,
    });

    const m3 = planKiutu(m2.nextState, { kind: "next-month" });
    expect(m3.nextState.month).toBe(3);
    expect(kiutuMonthStatus(m3.nextState)).toEqual({
      month: 3,
      windowMonths: 3,
      isFinalMonth: true,
      isPastWindow: false,
      badge: "Month 3/3 — Chapter 2 ready",
      warning: null,
    });

    const m4 = planKiutu(m3.nextState, { kind: "next-month" });
    expect(m4.nextState.month).toBe(4);
    const status4 = kiutuMonthStatus(m4.nextState);
    expect(status4.isFinalMonth).toBe(false);
    expect(status4.isPastWindow).toBe(true);
    expect(status4.badge).toBeNull();
    expect(status4.warning).toContain("Month 4");
    expect(status4.warning).toContain("3-month");

    // Additional checks in Month 4+ are still planned cleanly (soft warning only)
    const m4Check = planKiutu(m4.nextState, {
      kind: "check",
      actorId: "a1",
      actorName: "Nia",
      month: 4,
      degree: "success",
    });
    expect(m4Check.nextState.rp).toBe(1);
    expect(monthParticipants(m4Check.nextState)).toEqual([
      { actorId: "a1", actorName: "Nia", activity: "kiutu" },
    ]);
  });

  it("activates +1 bonus only in the month following a Critical Success, opens fresh monthly slots, and recalculates cleanly on reroll", () => {
    const base = normalizeKiutuState();
    const afterM1Crit = replayKiutu(base, [
      { kind: "check", actorId: "a1", actorName: "Nia", month: 1, degree: "criticalSuccess" },
    ]);
    // Bonus earned in Month 1 is NOT active during Month 1 itself
    expect(isKiutuBonusActive(afterM1Crit.state)).toBe(false);
    expect(hasNextMonthBonus(afterM1Crit.state, 1)).toBe(true);
    expect(monthParticipants(afterM1Crit.state)).toHaveLength(1);

    // Advancing to Month 2 activates the +1 bonus and opens fresh monthly slots
    const m2 = replayKiutu(base, [
      { kind: "check", actorId: "a1", actorName: "Nia", month: 1, degree: "criticalSuccess" },
      { kind: "next-month" },
    ]);
    expect(m2.state.month).toBe(2);
    expect(isKiutuBonusActive(m2.state)).toBe(true);
    expect(monthParticipants(m2.state)).toEqual([]);
    expect(monthParticipants(m2.state, 1)).toHaveLength(1);

    // Advancing to Month 3 with no Month 2 crits clears the active bonus
    const m3 = replayKiutu(base, [
      { kind: "check", actorId: "a1", actorName: "Nia", month: 1, degree: "criticalSuccess" },
      { kind: "next-month" },
      { kind: "check", actorId: "a1", actorName: "Nia", month: 2, degree: "success" },
      { kind: "next-month" },
    ]);
    expect(m3.state.month).toBe(3);
    expect(isKiutuBonusActive(m3.state)).toBe(false);

    // Rerolling Month 1 check from criticalSuccess -> success removes Month 2 bonus
    const lostCrit = replayKiutu(base, [
      { kind: "check", actorId: "a1", actorName: "Nia", month: 1, degree: "success" },
      { kind: "next-month" },
    ]);
    expect(isKiutuBonusActive(lostCrit.state)).toBe(false);

    // Rerolling Month 1 check from failure -> criticalSuccess grants Month 2 bonus
    const gainedCrit = replayKiutu(base, [
      { kind: "check", actorId: "a1", actorName: "Nia", month: 1, degree: "criticalSuccess" },
      { kind: "next-month" },
    ]);
    expect(isKiutuBonusActive(gainedCrit.state)).toBe(true);

    // If two actors crit in Month 1 and one rerolls to failure, Month 2 still keeps the bonus
    const stillHasCrit = replayKiutu(base, [
      { kind: "check", actorId: "a1", month: 1, degree: "failure" },
      { kind: "check", actorId: "a2", month: 1, degree: "criticalSuccess" },
      { kind: "next-month" },
    ]);
    expect(isKiutuBonusActive(stillHasCrit.state)).toBe(true);
  });

  it("plans and replays direct RP adjustments (+1, -1, Set) clamped at minimum 0 without altering month, bonuses, or participation", () => {
    const start = normalizeKiutuState({
      month: 2,
      rp: 2,
      critsByMonth: { 1: 1 },
      participation: { 2: { a1: { actorId: "a1", actorName: "Nia", activity: "kiutu" } } },
    });

    const plus = planKiutu(start, { kind: "adjust", change: { mode: "delta", amount: 1 } });
    expect(plus.rpBefore).toBe(2);
    expect(plus.rpAfter).toBe(3);
    expect(plus.delta).toBe(1);
    expect(plus.grantsNextMonthBonus).toBe(false);
    expect(plus.summary).toBe("Restoration Points 2 → 3 (+1).");
    expect(plus.nextState).toEqual({ ...start, rp: 3 });

    const minus = planKiutu(start, { kind: "adjust", change: { mode: "delta", amount: -1 } });
    expect(minus.rpBefore).toBe(2);
    expect(minus.rpAfter).toBe(1);
    expect(minus.delta).toBe(-1);
    expect(minus.summary).toBe("Restoration Points 2 → 1 (-1).");
    expect(minus.nextState).toEqual({ ...start, rp: 1 });

    const clampedMinus = planKiutu(normalizeKiutuState({ rp: 0 }), {
      kind: "adjust",
      change: { mode: "delta", amount: -1 },
    });
    expect(clampedMinus.rpBefore).toBe(0);
    expect(clampedMinus.rpAfter).toBe(0);
    expect(clampedMinus.delta).toBe(0);
    expect(clampedMinus.summary).toBe("Restoration Points 0 → 0 (minimum 0).");

    const setHigh = planKiutu(start, { kind: "adjust", change: { mode: "set", rp: 5 } });
    expect(setHigh.rpBefore).toBe(2);
    expect(setHigh.rpAfter).toBe(5);
    expect(setHigh.delta).toBe(3);
    expect(setHigh.summary).toBe("Restoration Points 2 → 5 (set to 5).");
    expect(setHigh.nextState).toEqual({ ...start, rp: 5 });

    const setZero = planKiutu(start, { kind: "adjust", change: { mode: "set", rp: 0 } });
    expect(setZero.rpAfter).toBe(0);
    expect(setZero.delta).toBe(-2);
    expect(setZero.summary).toBe("Restoration Points 2 → 0 (set to 0).");

    const setNegative = planKiutu(start, { kind: "adjust", change: { mode: "set", rp: -3 } });
    expect(setNegative.rpAfter).toBe(0);
    expect(setNegative.delta).toBe(-2);
    expect(setNegative.summary).toBe("Restoration Points 2 → 0 (set to 0, minimum 0).");

    // Step-by-step clamping during replay: 0 -> -1 (clamps to 0) -> +1 (becomes 1) -> set 4 -> -1 (becomes 3)
    const replayed = replayKiutu(normalizeKiutuState(), [
      { kind: "adjust", change: { mode: "delta", amount: -1 } },
      { kind: "adjust", change: { mode: "delta", amount: 1 } },
      { kind: "adjust", change: { mode: "set", rp: 4 } },
      { kind: "adjust", change: { mode: "delta", amount: -1 } },
    ]);
    expect(replayed.state.rp).toBe(3);
    expect(replayed.plans.map((p) => p.rpAfter)).toEqual([0, 1, 4, 3]);

    expect(normalizeKiutuAdjustment({ mode: "delta", amount: -1.9 })).toEqual({
      mode: "delta",
      amount: -1,
    });
    expect(normalizeKiutuAdjustment({ mode: "set", rp: 3.8 })).toEqual({ mode: "set", rp: 3 });
    expect(normalizeKiutuAdjustment({ mode: "set", rp: -2.2 })).toEqual({ mode: "set", rp: -3 });
    expect(normalizeKiutuAdjustment({ mode: "delta", amount: Number.NaN })).toBeNull();
    expect(normalizeKiutuAdjustment({ mode: "set", rp: Number.POSITIVE_INFINITY })).toBeNull();
  });

  it("plans and replays Reset to Month 1, 0 RP, no active or pending bonus, and empty participation/counts without corrupting later transitions", () => {
    const dirtyBase = normalizeKiutuState({
      month: 3,
      rp: 4,
      critsByMonth: { 2: 1, 3: 1 },
      participation: {
        2: { a1: { actorId: "a1", actorName: "Nia", activity: "kiutu" } },
        3: { a2: { actorId: "a2", actorName: "Bob", activity: "bloodsalt-research" } },
      },
      bloodsaltResearchSuccesses: 2,
    });

    const resetPlan = planKiutu(dirtyBase, { kind: "reset" });
    expect(resetPlan.rpBefore).toBe(4);
    expect(resetPlan.rpAfter).toBe(0);
    expect(resetPlan.delta).toBe(-4);
    expect(resetPlan.grantsNextMonthBonus).toBe(false);
    expect(resetPlan.nextState).toEqual({
      month: 1,
      rp: 0,
      critsByMonth: {},
      participation: {},
      bloodsaltResearchSuccesses: 0,
    });
    expect(isKiutuBonusActive(resetPlan.nextState)).toBe(false);
    expect(hasNextMonthBonus(resetPlan.nextState)).toBe(false);
    expect(monthParticipants(resetPlan.nextState)).toEqual([]);
    expect(monthParticipants(resetPlan.nextState, 2)).toEqual([]);
    expect(monthParticipants(resetPlan.nextState, 3)).toEqual([]);

    // Deterministic replay across pre-reset activity, reset, and post-reset check + month transition
    const replayed = replayKiutu(dirtyBase, [
      { kind: "adjust", change: { mode: "delta", amount: 1 } },
      { kind: "bloodsalt-research", actorId: "a3", actorName: "Cara", month: 3, degree: "success" },
      { kind: "reset" },
      { kind: "check", actorId: "a1", actorName: "Nia", month: 1, degree: "criticalSuccess" },
      { kind: "next-month" },
    ]);
    expect(replayed.state).toEqual({
      month: 2,
      rp: 1,
      critsByMonth: { 1: 1 },
      participation: {
        1: { a1: { actorId: "a1", actorName: "Nia", activity: "kiutu" } },
      },
      bloodsaltResearchSuccesses: 0,
    });
    expect(isKiutuBonusActive(replayed.state)).toBe(true);
    expect(monthParticipants(replayed.state)).toEqual([]);
  });

  it("tracks per-month participation across all three activity types and replays Bloodsalt Practical Research success counts", () => {
    const base = normalizeKiutuState();
    const ops: KiutuOperation[] = [
      { kind: "check", actorId: "a1", actorName: "Nia", month: 1, degree: "success" },
      {
        kind: "bloodsalt-research",
        actorId: "a2",
        actorName: "Tarek",
        month: 1,
        degree: "criticalSuccess",
      },
      { kind: "downtime-skip", actorId: "a3", actorName: "Cara", month: 1 },
      {
        kind: "bloodsalt-research",
        actorId: "a4",
        actorName: "Dara",
        month: 1,
        degree: "failure",
      },
      { kind: "next-month" },
      {
        kind: "bloodsalt-research",
        actorId: "a1",
        actorName: "Nia",
        month: 2,
        degree: "success",
      },
    ];
    const replayed = replayKiutu(base, ops);
    expect(replayed.state.rp).toBe(1);
    expect(replayed.state.month).toBe(2);
    expect(replayed.state.bloodsaltResearchSuccesses).toBe(2);

    // Month 1 records all three activity types without clobbering RP
    expect(actorParticipation(replayed.state, "a1", 1)).toEqual({
      actorId: "a1",
      actorName: "Nia",
      activity: "kiutu",
    });
    expect(actorParticipation(replayed.state, "a2", 1)).toEqual({
      actorId: "a2",
      actorName: "Tarek",
      activity: "bloodsalt-research",
    });
    expect(actorParticipation(replayed.state, "a3", 1)).toEqual({
      actorId: "a3",
      actorName: "Cara",
      activity: "downtime-skip",
    });

    // Current month (Month 2) unlocks fresh slots for actors who only acted in Month 1
    expect(actorParticipation(replayed.state, "a1")).toEqual({
      actorId: "a1",
      actorName: "Nia",
      activity: "bloodsalt-research",
    });
    expect(actorParticipation(replayed.state, "a2")).toBeNull();
    expect(actorParticipation(replayed.state, "a3")).toBeNull();

    // Rerolling a2's Bloodsalt research from criticalSuccess -> criticalFailure decrements the count;
    // rerolling a4 from failure -> success increments it back.
    const rerolledLoss = replayKiutu(base, [
      ops[0]!,
      {
        kind: "bloodsalt-research",
        actorId: "a2",
        actorName: "Tarek",
        month: 1,
        degree: "criticalFailure",
      },
      ops[2]!,
      ops[3]!,
      ops[4]!,
      ops[5]!,
    ]);
    expect(rerolledLoss.state.bloodsaltResearchSuccesses).toBe(1);
    expect(actorParticipation(rerolledLoss.state, "a2", 1)?.activity).toBe("bloodsalt-research");

    const rerolledGain = replayKiutu(base, [
      ops[0]!,
      ops[1]!,
      ops[2]!,
      {
        kind: "bloodsalt-research",
        actorId: "a4",
        actorName: "Dara",
        month: 1,
        degree: "success",
      },
      ops[4]!,
      ops[5]!,
    ]);
    expect(rerolledGain.state.bloodsaltResearchSuccesses).toBe(3);
  });

  it("computes Chapter 2 survivor tiers, distress-check DC adjustments, and XP totals with the 150 XP RP cap", () => {
    expect(KIUTU_RP_XP).toBe(30);
    expect(KIUTU_MAX_RP_XP).toBe(150);
    expect(BLOODSALT_RESEARCH_XP).toBe(10);
    expect(KIUTU_DISTRESS_RP_TARGET).toBe(5);
    expect(KIUTU_SURVIVOR_TIERS.map((tier) => tier.id)).toEqual(["0", "1-2", "3-4", "5+"]);

    const cases: [number, number, KiutuSurvivorTierId, string, number, number, number, number][] = [
      // [rp, bloodsaltResearchSuccesses, tierId, tierLabel, distressAdj, rpXp, researchXp, totalXp]
      [0, 0, "0", "0 RP", 5, 0, 0, 0],
      [1, 0, "1-2", "1–2 RP", 4, 30, 0, 30],
      [2, 1, "1-2", "1–2 RP", 3, 60, 10, 70],
      [3, 2, "3-4", "3–4 RP", 2, 90, 20, 110],
      [4, 3, "3-4", "3–4 RP", 1, 120, 30, 150],
      [5, 2, "5+", "5+ RP", 0, 150, 20, 170],
      [6, 4, "5+", "5+ RP", 0, 150, 40, 190],
      [9, 5, "5+", "5+ RP", 0, 150, 50, 200],
    ];

    for (const [
      rp,
      bloodsaltResearchSuccesses,
      tierId,
      tierLabel,
      distressDcAdjustment,
      rpXp,
      researchXp,
      totalXp,
    ] of cases) {
      expect(kiutuSurvivorTier(rp)).toMatchObject({ id: tierId, label: tierLabel });
      const summary = kiutuChapter2Summary({ month: 3, rp, bloodsaltResearchSuccesses });
      expect(summary).toMatchObject({
        month: 3,
        rp,
        survivorTier: expect.objectContaining({ id: tierId, label: tierLabel }),
        distressDcAdjustment,
        bloodsaltResearchSuccesses,
        rpXp,
        researchXp,
        totalXp,
      });
    }

    // Negative or missing inputs normalize safely to 0 RP / 0 research successes
    expect(kiutuSurvivorTier(-2).id).toBe("0");
    expect(kiutuChapter2Summary()).toMatchObject({
      month: 1,
      rp: 0,
      survivorTier: expect.objectContaining({ id: "0", label: "0 RP" }),
      distressDcAdjustment: 5,
      bloodsaltResearchSuccesses: 0,
      rpXp: 0,
      researchXp: 0,
      totalXp: 0,
    });
  });
});
