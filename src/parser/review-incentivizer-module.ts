import { Value } from "@sinclair/typebox/value";
import {
  ReviewIncentivizerConfiguration,
  reviewIncentivizerConfigurationType,
} from "../configuration/review-incentivizer-config";
import { GitHubPullRequestReviewState } from "../github-types";
import { getExcludedFiles, shouldExcludeFile } from "../helpers/excluded-files";
import { PullRequestData } from "../helpers/pull-request-data";
import { IssueActivity } from "../issue-activity";
import { BaseModule } from "../types/module";
import { ContextPlugin } from "../types/plugin-input";
import { Result, ReviewScore } from "../types/results";
import { isUserAllowedToGenerateRewards } from "../helpers/permissions";

interface CommitDiff {
  [fileName: string]: {
    addition: number;
    deletion: number;
  };
}

/**
 * Only conclusive review submissions (approval or changes requested) are eligible
 * for review diff credit. Reviews left as "commented" do not receive review credit,
 * and an approval carrying no review body (e.g. an empty click-through approval
 * issued after a previous comment review) must not double-credit the same diff.
 * See https://github.com/ubiquity-os-marketplace/text-conversation-rewards/issues/260
 */
const CREDITABLE_REVIEW_STATES = new Set(["APPROVED", "CHANGES_REQUESTED"]);

interface NetDiff {
  additions: number;
  deletions: number;
}

export class ReviewIncentivizerModule extends BaseModule {
  private readonly _configuration: ReviewIncentivizerConfiguration | null =
    this.context.config.incentives.reviewIncentivizer;
  private readonly _baseRate: number;

  constructor(context: ContextPlugin) {
    super(context);
    this._baseRate = this._configuration?.baseRate ?? 100;
  }

  async transform(data: Readonly<IssueActivity>, result: Result) {
    if (!data.self?.assignees || !this.isPullRequest()) {
      this.context.logger.warn("No assignees or pull request found, won't run review incentivizer module");
      return result;
    }

    const priority = await this.computePriority(data);
    for (const username of Object.keys(result)) {
      const reward = result[username];
      reward.reviewRewards = [];

      for (const linkedPullReviews of data.linkedMergedPullRequests) {
        if (linkedPullReviews.reviews && linkedPullReviews.self && username !== linkedPullReviews.self.user.login) {
          if (!(await isUserAllowedToGenerateRewards(this.context, username))) {
            this.context.logger.warn("The user is not allowed to receive rewards for a review", { username });
            continue;
          }
          const reviewsByUser = linkedPullReviews.reviews.filter((v) => v.user?.login === username);
          const headOwnerRepo = linkedPullReviews.self.head.repo?.full_name;
          const baseOwner = linkedPullReviews.self.base.repo.owner.login;
          const baseRepo = linkedPullReviews.self.base.repo.name;
          const baseRef = linkedPullReviews.self.base.ref;
          const reviewDiffs = await this.fetchReviewDiffRewards(
            baseOwner,
            baseRepo,
            baseRef,
            headOwnerRepo ?? "",
            reviewsByUser,
            priority
          );
          reward.reviewRewards.push({ reviews: reviewDiffs, url: linkedPullReviews.self.html_url });
        }
      }
    }
    return result;
  }

  async getTripleDotDiffAsObject(
    owner: string,
    repo: string,
    baseSha: string,
    headSha: string,
    prData: PullRequestData
  ): Promise<CommitDiff> {
    const fileList = prData.fileList;

    const response = await this.context.octokit.rest.repos.compareCommitsWithBasehead({
      owner,
      repo,
      basehead: `${baseSha}...${headSha}`,
    });

    const files = response.data.files || [];
    const allowedFiles = fileList;
    const diff: CommitDiff = {};

    for (const file of files) {
      if (file.status === "removed" || !allowedFiles.some((o) => o.filename === file.filename)) continue;
      diff[file.filename] = {
        addition: file.additions || 0,
        deletion: file.deletions || 0,
      };
    }

    return diff;
  }

  async getReviewableDiff(
    owner: string,
    repo: string,
    baseSha: string,
    headSha: string,
    prData: PullRequestData,
    excludedFilePatterns?: string[] | null
  ) {
    const diff = await this.getTripleDotDiffAsObject(owner, repo, baseSha, headSha, prData);
    const reviewEffect = { addition: 0, deletion: 0 };
    for (const [fileName, changes] of Object.entries(diff)) {
      if (!shouldExcludeFile(fileName, excludedFilePatterns)) {
        reviewEffect.addition += changes.addition;
        reviewEffect.deletion += changes.deletion;
      }
    }
    return reviewEffect;
  }

  async fetchReviewDiffRewards(
    baseOwner: string,
    baseRepo: string,
    baseRef: string,
    headOwnerRepo: string,
    reviewsByUser: GitHubPullRequestReviewState[],
    priority: number
  ) {
    if (reviewsByUser.length == 0) {
      this.context.logger.debug("No reviews found for this pull request", { baseOwner, baseRepo, baseRef });
      return;
    }
    const reviews: ReviewScore[] = [];
    const pullNumber = Number(reviewsByUser[0].pull_request_url.split("/").slice(-1)[0]);

    const prData = new PullRequestData(this.context, baseOwner, baseRepo, pullNumber);
    await prData.fetchData();

    // Get the first commit of the PR
    const firstCommitSha = prData.pullCommits[0]?.parents?.[0]?.sha || prData.pullCommits[0]?.sha;
    if (!firstCommitSha) {
      throw this.context.logger.error("Could not fetch base commit for this pull request");
    }
    const excludedFilePatterns = await getExcludedFiles(this.context, baseOwner, baseRepo, baseRef);

    // Cap the cumulative credit per reviewer to the net diff of the pull request so that
    // reworked/reviewed-again lines are not counted multiple times (e.g. 9000 lines credited
    // on a 6000-line pull request). If the metadata fetch fails we fall back to uncapped.
    const netLimits = await this.getPullNetDiff(baseOwner, baseRepo, pullNumber);
    let creditedAdditions = 0;
    let creditedDeletions = 0;

    // Track the last commit for which credit was granted so skipped or inconclusive
    // reviews neither create calculation gaps nor re-credit an already-reviewed range.
    let lastCreditedCommitSha = firstCommitSha;

    for (const currentReview of reviewsByUser) {
      if (!currentReview.commit_id) continue;

      if (!this.isCreditableReview(currentReview, reviews.length > 0)) continue;

      const baseSha = lastCreditedCommitSha;
      const headSha = `${headOwnerRepo.replace("/", ":")}:${currentReview.commit_id}`;

      if (headSha && baseSha !== currentReview.commit_id) {
        try {
          const reviewEffect = await this.getReviewableDiff(
            baseOwner,
            baseRepo,
            baseSha,
            headSha,
            prData,
            excludedFilePatterns
          );
          const addition = Math.min(reviewEffect.addition, Math.max(0, netLimits.additions - creditedAdditions));
          const deletion = Math.min(reviewEffect.deletion, Math.max(0, netLimits.deletions - creditedDeletions));
          creditedAdditions += addition;
          creditedDeletions += deletion;
          this.context.logger.debug("Fetched diff between commits", {
            baseOwner,
            baseRepo,
            baseSha,
            headSha,
            reviewEffect,
            addition,
            deletion,
          });
          reviews.push({
            reviewId: currentReview.id,
            effect: { addition, deletion },
            reward: ((addition + deletion) * priority) / this._baseRate,
            priority: priority,
          });
          lastCreditedCommitSha = currentReview.commit_id;
        } catch (e) {
          this.context.logger.error(`Failed to get diff between commits ${baseSha} and ${headSha}:`, { e });
        }
      }
    }

    return reviews;
  }

  /**
   * A review earns diff credit only when it is conclusive (approval or changes
   * requested). An approval without a review body adds no new review work once
   * the user already has credit on the pull request, so it is skipped to prevent
   * the same diff being credited twice.
   */
  private isCreditableReview(review: GitHubPullRequestReviewState, hasPriorCredit: boolean): boolean {
    if (!CREDITABLE_REVIEW_STATES.has(review.state)) {
      this.context.logger.debug("Review is not conclusive (APPROVED/CHANGES_REQUESTED), skipping review credit", {
        reviewId: review.id,
        state: review.state,
      });
      return false;
    }
    if (hasPriorCredit && !review.body?.trim()) {
      this.context.logger.debug("Empty approval after a previous credited review, skipping to avoid double credit", {
        reviewId: review.id,
      });
      return false;
    }
    return true;
  }

  /**
   * Net additions/deletions for the whole pull request, used to cap cumulative
   * review diff credit per reviewer. Returns Infinity limits when unavailable.
   */
  private async getPullNetDiff(owner: string, repo: string, pullNumber: number): Promise<NetDiff> {
    try {
      const response = await this.context.octokit.rest.pulls.get({ owner, repo, pull_number: pullNumber });
      return {
        additions: response.data.additions ?? Number.POSITIVE_INFINITY,
        deletions: response.data.deletions ?? Number.POSITIVE_INFINITY,
      };
    } catch (e) {
      this.context.logger.warn("Could not fetch pull request net diff limits, review credit will not be capped", {
        owner,
        repo,
        pullNumber,
        e,
      });
      return { additions: Number.POSITIVE_INFINITY, deletions: Number.POSITIVE_INFINITY };
    }
  }

  get enabled(): boolean {
    if (!Value.Check(reviewIncentivizerConfigurationType, this._configuration)) {
      this.context.logger.warn(
        "The configuration for the module ReviewIncentivizerModule is invalid or missing, disabling."
      );
      return false;
    }
    return true;
  }
}
