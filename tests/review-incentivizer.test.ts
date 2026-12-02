import { afterAll, afterEach, beforeAll, describe, expect, it, jest } from "@jest/globals";
import { drop } from "@mswjs/data";
import { RestEndpointMethodTypes } from "@octokit/rest";
import { customOctokit as Octokit } from "@ubiquity-os/plugin-sdk/octokit";
import { Logs } from "@ubiquity-os/ubiquity-os-logger";
import { PullRequestData } from "../src/helpers/pull-request-data";
import { ReviewIncentivizerModule } from "../src/parser/review-incentivizer-module";
import { parseGitHubUrl } from "../src/start";
import { ContextPlugin } from "../src/types/plugin-input";
import { db, db as mockDb } from "./__mocks__/db";
import dbSeed from "./__mocks__/db-seed.json";
import { server } from "./__mocks__/node";
import cfg from "./__mocks__/results/valid-configuration.json";
import "./helpers/permit-mock";
import Mock = jest.Mock;
import { http, HttpResponse } from "msw";

const ctx = {
  eventName: "issues.closed",
  payload: {
    issue: {
      html_url: "https://github.com/ubiquity-os/conversation-rewards/issues/5",
      number: 1,
      state_reason: "completed",
      assignees: [
        {
          id: 1,
          login: "gentlementlegen",
        },
      ],
    },
    repository: {
      name: "conversation-rewards",
      owner: {
        login: "ubiquity-os",
        id: 5,
      },
    },
  },
  config: cfg,
  logger: new Logs("debug"),
  octokit: new Octokit({ auth: process.env.GITHUB_TOKEN }),
  env: {
    SUPABASE_KEY: "1234",
    SUPABASE_URL: "http://localhost:6543",
    X25519_PRIVATE_KEY: "1234",
  },
} as unknown as ContextPlugin;

beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe("Review Incentivizer", () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    jest.resetAllMocks();
    jest.resetModules();
    drop(db);
  });

  it("Should not run when no PR is linked to this issue", async () => {
    const collectLinkedPulls: Mock<() => Array<object>> = jest.fn(() => []);
    jest.mock("../src/data-collection/collect-linked-pulls", () => ({
      collectLinkedPulls: collectLinkedPulls,
    }));
    const { IssueActivity } = await import("../src/issue-activity");
    const issue = parseGitHubUrl("https://github.com/ubiquity-os/conversation-rewards/issues/5");
    const activity = new IssueActivity(ctx, issue);
    await activity.init();
    for (const item of dbSeed.users) {
      mockDb.users.create(item);
    }
    for (const item of dbSeed.wallets) {
      mockDb.wallets.create(item);
    }
    for (const item of dbSeed.locations) {
      mockDb.locations.create(item);
    }
    const { Processor } = await import("../src/parser/processor");
    const { ReviewIncentivizerModule } = await import("../src/parser/review-incentivizer-module");

    const spy = jest.spyOn(console, "warn");
    const processor = new Processor(ctx);
    // @ts-expect-error just for testing
    processor["_transformers"] = [new ReviewIncentivizerModule(ctx)];
    await processor.run(activity);
    expect(spy).toHaveBeenCalledWith(
      expect.stringMatching("No assignees or pull request found, won't run review incentivizer module")
    );
    spy.mockClear();
    spy.mockReset();
  });

  it("Should run on the linked pull-request", async () => {
    const pr = {
      id: "PR_kwDOLUK0B85soGlu",
      title: "feat: github comment generation and posting",
      number: 12,
      url: "https://github.com/ubiquity-os/conversation-rewards/pull/12",
      author: {
        login: "gentlementlegen",
        id: 9807008,
      },
      state: "MERGED",
      repository: {
        owner: {
          login: "ubiquity-os",
        },
        name: "conversation-rewards",
      },
    };
    const collectLinkedPulls: Mock<() => Array<object>> = jest.fn(() => [pr]);
    jest.mock("../src/data-collection/collect-linked-pulls", () => ({
      collectLinkedPulls: collectLinkedPulls,
    }));
    const { IssueActivity } = await import("../src/issue-activity");
    const issue = parseGitHubUrl("https://github.com/ubiquity-os/conversation-rewards/issues/5");
    const newCtx = { ...ctx };
    newCtx.payload = {
      ...structuredClone(ctx.payload),
      // @ts-expect-error pull_request in context
      pull_request: pr,
    };
    const activity = new IssueActivity(newCtx, issue);
    await activity.init();
    for (const item of dbSeed.users) {
      mockDb.users.create(item);
    }
    for (const item of dbSeed.wallets) {
      mockDb.wallets.create(item);
    }
    for (const item of dbSeed.locations) {
      mockDb.locations.create(item);
    }
    const { Processor } = await import("../src/parser/processor");
    const { ReviewIncentivizerModule } = await import("../src/parser/review-incentivizer-module");

    const spy = jest.spyOn(console, "warn");
    const processor = new Processor(newCtx);
    // @ts-expect-error just for testing
    processor["_transformers"] = [new ReviewIncentivizerModule(newCtx)];
    await processor.run(activity);
    expect(spy).not.toHaveBeenCalledWith(
      expect.stringMatching("No assignees or pull request found, won't run review incentivizer module")
    );
    spy.mockClear();
  });

  it("Should skip removed files in review incentives diff calculation", async () => {
    jest.spyOn(ctx.octokit.rest.repos, "compareCommits").mockImplementationOnce(async () => {
      return {
        data: {
          files: [
            {
              filename: "added.txt",
              additions: 10,
              deletions: 5,
              status: "added",
            },
            {
              filename: "modified.txt",
              additions: 20,
              deletions: 10,
              status: "modified",
            },
            {
              filename: "removed.txt",
              additions: 0,
              deletions: 30,
              status: "removed",
            },
          ],
        },
      } as unknown as ReturnType<Awaited<typeof ctx.octokit.rest.repos.compareCommits>>;
    });

    const { ReviewIncentivizerModule } = await import("../src/parser/review-incentivizer-module");
    const reviewIncentivizerModule = new ReviewIncentivizerModule(ctx);
    const prData = new PullRequestData({} as never, "owner", "repo", 0);

    server.use(
      http.get(
        "https://api.github.com/repos/ubiquity-os/conversation-rewards/compare/:baseHead",
        () => {
          return HttpResponse.json({
            files: [
              {
                filename: "added.txt",
                status: "added",
                additions: 10,
                deletions: 5,
                changes: 15,
                blob_url: "https://github.com/ubiquity-os/conversation-rewards/blob/base/added.txt",
                patch:
                  "@@ -0,0 +1,10 @@\n+line1\n+line2\n+line3\n+line4\n+line5\n+line6\n+line7\n+line8\n+line9\n+line10",
              },
              {
                filename: "modified.txt",
                status: "modified",
                additions: 2,
                deletions: 1,
                changes: 3,
                blob_url: "https://github.com/ubiquity-os/conversation-rewards/blob/base/modified.txt",
                patch: "@@ -1,2 +1,2 @@\n-hello\n+hello world",
              },
            ],
          });
        },
        { once: true }
      )
    );
    jest.spyOn(PullRequestData.prototype, "fileList", "get").mockReturnValue([
      {
        filename: "added.txt",
        additions: 10,
        deletions: 5,
        sha: "sha-added",
        status: "added",
        blob_url: "blob/added",
        raw_url: "raw/added",
      } as unknown as NonNullable<RestEndpointMethodTypes["repos"]["getCommit"]["response"]["data"]["files"]>[number],
      {
        filename: "modified.txt",
        additions: 20,
        deletions: 10,
        sha: "sha-modified",
        status: "modified",
        blob_url: "blob/modified",
        raw_url: "raw/modified",
      } as unknown as NonNullable<RestEndpointMethodTypes["repos"]["getCommit"]["response"]["data"]["files"]>[number],
    ]);

    const diff = await reviewIncentivizerModule.getTripleDotDiffAsObject(
      "ubiquity-os",
      "conversation-rewards",
      "base",
      "head",
      prData
    );

    expect(Object.keys(diff).length).toBe(2);
    expect(diff["added.txt"]).toEqual({ addition: 10, deletion: 5 });
    expect(diff["modified.txt"]).toEqual({ addition: 2, deletion: 1 });
    expect(diff["removed.txt"]).toEqual(undefined);
  });
});

describe("Review credit filtering and capping (#260)", () => {
  const makeCtx = (pullMeta: { additions: number; deletions: number }) =>
    ({
      ...ctx,
      octokit: {
        ...ctx.octokit,
        rest: {
          ...ctx.octokit.rest,
          repos: {
            ...ctx.octokit.rest.repos,
            getContent: jest.fn().mockRejectedValue(Object.assign(new Error("Not Found"), { status: 404 }) as never),
          },
          pulls: { get: jest.fn().mockResolvedValue({ data: pullMeta } as never) },
        },
      },
    }) as unknown as ContextPlugin;

  const review = (id: number, state: string, body: string, commitId: string) =>
    ({
      id,
      state,
      body,
      commit_id: commitId,
      user: { login: "bob" },
      pull_request_url: "https://api.github.com/repos/ubiquity-os/conversation-rewards/pulls/12",
    }) as never;

  const setup = (module: ReviewIncentivizerModule, diffs: Record<string, { addition: number; deletion: number }>[]) => {
    jest.spyOn(PullRequestData.prototype, "fetchData").mockResolvedValue(undefined);
    jest
      .spyOn(PullRequestData.prototype, "pullCommits", "get")
      .mockReturnValue([{ sha: "c0", parentCount: 1, parents: [{ sha: "base1" }] }] as never);
    jest
      .spyOn(PullRequestData.prototype, "fileList", "get")
      .mockReturnValue([{ filename: "src/a.ts", additions: 10, deletions: 1 }] as never);
    let call = 0;
    jest
      .spyOn(ReviewIncentivizerModule.prototype, "getTripleDotDiffAsObject")
      .mockImplementation(async () => diffs[Math.min(call++, diffs.length - 1)]);
  };

  it("skips non-conclusive reviews and empty follow-up approvals (no double credit)", async () => {
    const module = new ReviewIncentivizerModule(makeCtx({ additions: 1000, deletions: 500 }));
    setup(module, [{ "src/a.ts": { addition: 400, deletion: 100 } }]);

    const reviews =
      (await module.fetchReviewDiffRewards(
        "ubiquity-os",
        "conversation-rewards",
        "main",
        "fork/repo",
        [
          review(1, "CHANGES_REQUESTED", "fix X", "c1"),
          review(2, "COMMENTED", "ping", "c1b"),
          review(3, "APPROVED", "", "c2"),
        ],
        100
      )) ?? [];

    expect(reviews.map((r) => r.reviewId)).toEqual([1]);
    expect(reviews[0].effect).toEqual({ addition: 400, deletion: 100 });
  });

  it("caps cumulative credit to the pull request net diff", async () => {
    const module = new ReviewIncentivizerModule(makeCtx({ additions: 3000, deletions: 2000 }));
    setup(module, [
      { "src/a.ts": { addition: 5000, deletion: 4000 } },
      { "src/a.ts": { addition: 2000, deletion: 1000 } },
    ]);

    const reviews =
      (await module.fetchReviewDiffRewards(
        "ubiquity-os",
        "conversation-rewards",
        "main",
        "fork/repo",
        [review(1, "APPROVED", "LGTM", "c1"), review(2, "CHANGES_REQUESTED", "rework", "c2")],
        100
      )) ?? [];

    expect(reviews).toHaveLength(2);
    expect(reviews[0].effect).toEqual({ addition: 3000, deletion: 2000 });
    expect(reviews[1].effect).toEqual({ addition: 0, deletion: 0 });
  });

  it("credits a lone empty approval since it is the only conclusive review", async () => {
    const module = new ReviewIncentivizerModule(makeCtx({ additions: 1000, deletions: 500 }));
    setup(module, [{ "src/a.ts": { addition: 600, deletion: 200 } }]);

    const reviews =
      (await module.fetchReviewDiffRewards(
        "ubiquity-os",
        "conversation-rewards",
        "main",
        "fork/repo",
        [review(1, "APPROVED", "", "c1")],
        100
      )) ?? [];

    expect(reviews.map((r) => r.reviewId)).toEqual([1]);
  });
});
