import Decimal from "decimal.js";
import type { PayoutMode, Result } from "../types/results";

/**
 * One beneficiary's outcome from an earlier distribution of the same issue.
 *
 * `amount` is the reward total that was calculated for the beneficiary in that
 * distribution, `paid` records whether the payment actually went through (a
 * generated permit that was never claimed, or a failed transfer, is not a
 * payment), and `mode` is the payout mode that distribution used.
 */
export interface PreviousDistribution {
  username: string;
  amount: number;
  paid: boolean;
  mode: PayoutMode;
}

/**
 * The additional amount a beneficiary is owed after an issue is reopened and
 * closed again with higher rewards than were previously paid out.
 */
export interface DifferentialReward {
  username: string;
  /** Amount actually paid out previously (0 when the earlier payment failed or never happened). */
  previousAmount: number;
  /** Reward total from the new calculation. */
  newTotal: number;
  /** Positive amount still owed: `newTotal - previousAmount`. */
  difference: number;
  /** Payout mode of the earlier distribution, or null when there was none. */
  previousMode: PayoutMode | null;
  /** Payout mode the differential payment will use. May differ from `previousMode`. */
  mode: PayoutMode;
}

const PAYOUT_MODES: readonly PayoutMode[] = ["transfer", "permit"];

function assertValidAmount(username: string, amount: number, source: string) {
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) {
    throw new Error(`Invalid ${source} reward amount for ${username}: ${amount}`);
  }
}

/**
 * Validates recorded distribution history before it is trusted for a
 * differential calculation. Throws on malformed entries, negative or
 * non-finite amounts, unknown payout modes and duplicate beneficiaries,
 * because paying against incomplete or conflicting history risks paying a
 * beneficiary twice.
 */
export function validatePreviousDistributions(previousDistributions: PreviousDistribution[]): void {
  if (!Array.isArray(previousDistributions)) {
    throw new Error("Previous distribution history is not an array.");
  }
  const seen = new Set<string>();
  for (const record of previousDistributions) {
    if (!record || typeof record.username !== "string" || record.username.length === 0) {
      throw new Error("Previous distribution record is missing a beneficiary username.");
    }
    if (seen.has(record.username)) {
      throw new Error(`Duplicate previous distribution record for ${record.username}.`);
    }
    seen.add(record.username);
    assertValidAmount(record.username, record.amount, "previous");
    if (typeof record.paid !== "boolean") {
      throw new Error(`Previous distribution record for ${record.username} is missing its payment status.`);
    }
    if (!PAYOUT_MODES.includes(record.mode)) {
      throw new Error(`Previous distribution record for ${record.username} has an unknown payout mode: ${record.mode}`);
    }
  }
}

/**
 * Calculates which beneficiaries are owed additional rewards when an issue is
 * reopened and closed again.
 *
 * Only positive differences are returned: beneficiaries whose new total does
 * not exceed what they were already paid are skipped, and a beneficiary whose
 * earlier payment failed is owed the full new total. The payout mode is taken
 * from `currentMode`, so a mode change between distributions (e.g. permits
 * first, direct transfers later) is handled by paying the difference with the
 * current mode while `previousMode` keeps the audit trail of the original one.
 */
export function calculateDifferentialRewards(
  previousDistributions: PreviousDistribution[],
  newRewards: Record<string, number>,
  currentMode: PayoutMode
): DifferentialReward[] {
  validatePreviousDistributions(previousDistributions);
  if (!PAYOUT_MODES.includes(currentMode)) {
    throw new Error(`Unknown payout mode for differential rewards: ${currentMode}`);
  }

  const previousByUsername = new Map(previousDistributions.map((record) => [record.username, record]));
  const differentials: DifferentialReward[] = [];

  for (const [username, newTotal] of Object.entries(newRewards)) {
    assertValidAmount(username, newTotal, "new");
    const previous = previousByUsername.get(username);
    const previouslyPaid = previous?.paid ? previous.amount : 0;
    const difference = new Decimal(newTotal).minus(previouslyPaid);
    if (difference.lte(0)) {
      continue;
    }
    differentials.push({
      username,
      previousAmount: previouslyPaid,
      newTotal,
      difference: difference.toNumber(),
      previousMode: previous?.mode ?? null,
      mode: currentMode,
    });
  }

  return differentials;
}

/**
 * Reduces a freshly calculated result to the beneficiaries that are still owed
 * a differential payment, with each entry's `total` replaced by the positive
 * difference. Beneficiaries without a positive difference are dropped, so the
 * returned result can be handed to the existing distribution paths (direct
 * transfer or permit generation) unchanged.
 */
export function selectDifferentialResult(result: Result, differentials: DifferentialReward[]): Result {
  const payable: Result = {};
  for (const differential of differentials) {
    const entry = result[differential.username];
    if (!entry) {
      continue;
    }
    payable[differential.username] = { ...entry, total: differential.difference };
  }
  return payable;
}
