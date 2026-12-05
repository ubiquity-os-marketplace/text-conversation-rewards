import Decimal from "decimal.js";
import {
  calculateRewardDifferences,
  hasPositiveDifference,
  mergePreviousAmounts,
  sumAmountsByBeneficiary,
} from "../../src/helpers/differential-rewards";
import { Result } from "../../src/types/results";

function createResult(entries: { username: string; userId: number; total: number }[]): Result {
  const result: Result = {};
  for (const entry of entries) {
    result[entry.username] = {
      total: entry.total,
      userId: entry.userId,
    } as Result[string];
  }
  return result;
}

describe("differential rewards", () => {
  describe("sumAmountsByBeneficiary()", () => {
    it("sums every valid distribution per beneficiary", () => {
      const totals = sumAmountsByBeneficiary([
        { beneficiary_id: 1, amount: "10" },
        { beneficiary_id: 1, amount: 2.5 },
        { beneficiary_id: 2, amount: "0.25" },
      ]);

      expect(totals.get(1)?.toNumber()).toEqual(12.5);
      expect(totals.get(2)?.toNumber()).toEqual(0.25);
    });

    it("ignores invalid, zero and negative amounts", () => {
      const totals = sumAmountsByBeneficiary([
        { beneficiary_id: 1, amount: "not-a-number" },
        { beneficiary_id: 1, amount: "0" },
        { beneficiary_id: 1, amount: "-5" },
        { beneficiary_id: 1, amount: "3" },
      ]);

      expect(totals.get(1)?.toNumber()).toEqual(3);
    });
  });

  describe("mergePreviousAmounts()", () => {
    it("adds legacy permit totals to the recorded history", () => {
      const merged = mergePreviousAmounts(
        new Map([[1, new Decimal(10)]]),
        new Map([
          [1, new Decimal(5)],
          [2, new Decimal(1)],
        ])
      );

      expect(merged.get(1)?.toNumber()).toEqual(15);
      expect(merged.get(2)?.toNumber()).toEqual(1);
    });
  });

  describe("calculateRewardDifferences()", () => {
    it("only keeps positive differences, including brand new beneficiaries", () => {
      const result = createResult([
        { username: "increased", userId: 1, total: 150 },
        { username: "unchanged", userId: 2, total: 50 },
        { username: "new", userId: 3, total: 25 },
        { username: "reduced", userId: 4, total: 70 },
      ]);

      const { differentialResult, differences } = calculateRewardDifferences(
        result,
        new Map([
          [1, new Decimal(100)],
          [2, new Decimal(50)],
          [4, new Decimal(80)],
        ])
      );

      expect(Object.keys(differentialResult).sort((a, b) => a.localeCompare(b))).toEqual(["increased", "new"]);
      expect(differentialResult.increased.total).toEqual(50);
      expect(differentialResult.new.total).toEqual(25);
      expect(hasPositiveDifference(differences)).toEqual(true);

      expect(differences.find((difference) => difference.username === "reduced")).toMatchObject({
        previous: 80,
        current: 70,
        difference: -10,
      });
    });

    it("rounds differences to two decimals", () => {
      const result = createResult([{ username: "user", userId: 1, total: 10.005 }]);
      const { differentialResult, differences } = calculateRewardDifferences(result, new Map());

      expect(differentialResult.user.total).toEqual(10.01);
      expect(differences[0].difference).toEqual(10.01);
    });

    it("reports no positive difference when every beneficiary was fully paid", () => {
      const result = createResult([
        { username: "first", userId: 1, total: 100 },
        { username: "second", userId: 2, total: 10 },
      ]);
      const { differentialResult, differences } = calculateRewardDifferences(
        result,
        new Map([
          [1, new Decimal(100)],
          [2, new Decimal(10)],
        ])
      );

      expect(differentialResult).toEqual({});
      expect(hasPositiveDifference(differences)).toEqual(false);
    });
  });
});
