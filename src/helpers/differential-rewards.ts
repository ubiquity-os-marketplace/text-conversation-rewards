import Decimal from "decimal.js";
import { Result } from "../types/results";

export type DistributionAmountRow = {
  beneficiary_id: number;
  amount: string | number;
  nonce?: string | null;
};

export type RewardDifference = {
  username: string;
  userId: number;
  previous: number;
  current: number;
  difference: number;
};

/**
 * Sums previously distributed amounts per beneficiary.
 * Invalid or non-positive rows are ignored so incomplete history cannot
 * silently reduce a payout.
 */
export function sumAmountsByBeneficiary(rows: readonly DistributionAmountRow[]): Map<number, Decimal> {
  const totals = new Map<number, Decimal>();
  for (const row of rows) {
    let amount: Decimal;
    try {
      amount = new Decimal(row.amount);
    } catch {
      continue;
    }
    if (!amount.isFinite() || amount.lte(0)) {
      continue;
    }
    const current = totals.get(row.beneficiary_id) ?? new Decimal(0);
    totals.set(row.beneficiary_id, current.add(amount));
  }
  return totals;
}

/**
 * Combines the previous distributions stored in the new history table with the
 * legacy permit records. Legitimate rows that are present in both sources must
 * be de-duplicated before this function is called.
 */
export function mergePreviousAmounts(
  historyTotals: ReadonlyMap<number, Decimal>,
  legacyTotals: ReadonlyMap<number, Decimal>
): Map<number, Decimal> {
  const merged = new Map<number, Decimal>(historyTotals);
  for (const [beneficiaryId, amount] of legacyTotals) {
    const current = merged.get(beneficiaryId) ?? new Decimal(0);
    merged.set(beneficiaryId, current.add(amount));
  }
  return merged;
}

/**
 * Calculates how much each beneficiary is still owed. Only positive differences
 * survive, which is the core safety property for reopened issues: a second run
 * can never re-pay an amount that was already granted.
 */
export function calculateRewardDifferences(
  result: Result,
  previousByUserId: ReadonlyMap<number, Decimal>
): { differentialResult: Result; differences: RewardDifference[] } {
  const differentialResult: Result = {};
  const differences: RewardDifference[] = [];

  for (const [username, reward] of Object.entries(result)) {
    const previous = previousByUserId.get(reward.userId) ?? new Decimal(0);
    const current = new Decimal(reward.total);
    const difference = current.minus(previous).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

    differences.push({
      username,
      userId: reward.userId,
      previous: previous.toNumber(),
      current: current.toNumber(),
      difference: difference.toNumber(),
    });

    if (difference.lte(0)) {
      continue;
    }

    differentialResult[username] = {
      ...reward,
      total: difference.toNumber(),
    };
  }

  return { differentialResult, differences };
}

export function hasPositiveDifference(differences: readonly RewardDifference[]): boolean {
  return differences.some((difference) => difference.difference > 0);
}
