import { describe, expect, it } from "@jest/globals";
import {
  calculateDifferentialRewards,
  PreviousDistribution,
  selectDifferentialResult,
} from "../src/helpers/differential-rewards";
import { Result } from "../src/types/results";

describe("calculateDifferentialRewards", () => {
  it("pays only the positive difference for beneficiaries of a reopened issue", () => {
    const previous: PreviousDistribution[] = [
      { username: "user1", amount: 100, paid: true, mode: "permit" },
      { username: "user2", amount: 50, paid: true, mode: "permit" },
    ];

    const differentials = calculateDifferentialRewards(previous, { user1: 150, user2: 50, user3: 25 }, "permit");

    expect(differentials).toEqual([
      { username: "user1", previousAmount: 100, newTotal: 150, difference: 50, previousMode: "permit", mode: "permit" },
      { username: "user3", previousAmount: 0, newTotal: 25, difference: 25, previousMode: null, mode: "permit" },
    ]);
  });

  it("skips beneficiaries whose new total does not exceed the previously paid amount", () => {
    const previous: PreviousDistribution[] = [{ username: "user1", amount: 100, paid: true, mode: "transfer" }];

    expect(calculateDifferentialRewards(previous, { user1: 100 }, "transfer")).toEqual([]);
    expect(calculateDifferentialRewards(previous, { user1: 80 }, "transfer")).toEqual([]);
  });

  it("owes the full new total when the original payment failed", () => {
    const previous: PreviousDistribution[] = [{ username: "user1", amount: 100, paid: false, mode: "permit" }];

    const differentials = calculateDifferentialRewards(previous, { user1: 120 }, "permit");

    expect(differentials).toEqual([
      { username: "user1", previousAmount: 0, newTotal: 120, difference: 120, previousMode: "permit", mode: "permit" },
    ]);
  });

  it("pays the difference with the current mode when the mode changed between distributions", () => {
    const previous: PreviousDistribution[] = [{ username: "user1", amount: 100, paid: true, mode: "permit" }];

    const differentials = calculateDifferentialRewards(previous, { user1: 130 }, "transfer");

    expect(differentials).toEqual([
      {
        username: "user1",
        previousAmount: 100,
        newTotal: 130,
        difference: 30,
        previousMode: "permit",
        mode: "transfer",
      },
    ]);
  });

  it("calculates fractional differences without floating point drift", () => {
    const previous: PreviousDistribution[] = [{ username: "user1", amount: 0.1, paid: true, mode: "permit" }];

    const differentials = calculateDifferentialRewards(previous, { user1: 0.3 }, "permit");

    expect(differentials).toHaveLength(1);
    expect(differentials[0].difference).toBe(0.2);
  });

  it("rejects malformed previous distribution history", () => {
    const duplicate: PreviousDistribution[] = [
      { username: "user1", amount: 100, paid: true, mode: "permit" },
      { username: "user1", amount: 100, paid: true, mode: "permit" },
    ];
    expect(() => calculateDifferentialRewards(duplicate, { user1: 150 }, "permit")).toThrow(/Duplicate/);

    const negative: PreviousDistribution[] = [{ username: "user1", amount: -5, paid: true, mode: "permit" }];
    expect(() => calculateDifferentialRewards(negative, { user1: 150 }, "permit")).toThrow(/Invalid previous/);

    const unknownMode = [
      { username: "user1", amount: 100, paid: true, mode: "check" },
    ] as unknown as PreviousDistribution[];
    expect(() => calculateDifferentialRewards(unknownMode, { user1: 150 }, "permit")).toThrow(/unknown payout mode/);
  });

  it("rejects invalid new reward amounts", () => {
    expect(() => calculateDifferentialRewards([], { user1: -1 }, "permit")).toThrow(/Invalid new/);
    expect(() => calculateDifferentialRewards([], { user1: Number.NaN }, "permit")).toThrow(/Invalid new/);
  });
});

describe("selectDifferentialResult", () => {
  it("keeps only payable beneficiaries and replaces their totals with the differences", () => {
    const result: Result = {
      user1: { total: 150, userId: 1 },
      user2: { total: 50, userId: 2 },
      user3: { total: 25, userId: 3 },
    };
    const differentials = calculateDifferentialRewards(
      [
        { username: "user1", amount: 100, paid: true, mode: "permit" },
        { username: "user2", amount: 50, paid: true, mode: "permit" },
      ],
      { user1: 150, user2: 50, user3: 25 },
      "permit"
    );

    const payable = selectDifferentialResult(result, differentials);

    expect(Object.keys(payable).sort((a, b) => a.localeCompare(b))).toEqual(["user1", "user3"]);
    expect(payable["user1"].total).toBe(50);
    expect(payable["user1"].userId).toBe(1);
    expect(payable["user3"].total).toBe(25);
    // the original result is left untouched
    expect(result["user1"].total).toBe(150);
  });
});
