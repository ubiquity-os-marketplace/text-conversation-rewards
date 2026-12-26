import { ContentEvaluatorModule } from "../../src/parser/content-evaluator-module";
import { AllComments } from "../../src/types/content-evaluator-module-type";
import { ContextPlugin } from "../../src/types/plugin-input";

/**
 * Regression tests for ubiquity-os-marketplace/text-conversation-rewards#223.
 *
 * Background: comments that were meta-conversation about the reward/relevance
 * scoring itself (e.g. "Relevance scoring could have done so much better here
 * for you", "Perhaps this conversation should be saved as a unit test of sorts
 * so that we can improve the relevance scoring prompt") earned high relevance
 * scores even though they were not relevant to the task at hand. The scoring
 * prompt must explicitly instruct the LLM to score such comments low without
 * hard-coding any specific username (per maintainer feedback in the issue).
 */
function buildModule(): ContentEvaluatorModule {
  const context = {
    config: { incentives: { contentEvaluator: {} } },
    logger: {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      fatal: jest.fn(),
    },
  } as unknown as ContextPlugin;
  return new ContentEvaluatorModule(context);
}

describe("ContentEvaluatorModule relevance scoring prompt (#223)", () => {
  const module = buildModule();

  describe("_generatePromptForComments (issue comments)", () => {
    const issue = "Use this as an example to adjust the prompt to catch irrelevant comments.";
    const username = "gentlementlegen";
    // Reproduction of the exact low-relevance comment pattern from issue #223
    const metaComments: AllComments = [
      {
        id: 1,
        author: username,
        comment:
          "Relevance scoring could have done so much better here for you @gentlementlegen  Perhaps this conversation should be saved as a unit test of sorts so that we can improve the relevance scoring prompt",
      },
      {
        id: 2,
        author: username,
        comment: "The fix looks great, thanks for the hard work!",
      },
      {
        id: 3,
        author: username,
        comment: "Implemented caching for the embeddings to resolve the reported duplication bug.",
      },
    ];

    const prompt = module._generatePromptForComments(issue, username, metaComments);

    it("instructs the LLM to score meta-conversation about the reward/relevance-scoring system low", () => {
      expect(prompt).toMatch(/meta-conversation/i);
      expect(prompt).toMatch(/reward\/relevance-scoring system/i);
      expect(prompt).toMatch(/must never score high/);
    });

    it("instructs the LLM to score spam and social chatter low", () => {
      expect(prompt).toMatch(/spam/i);
      expect(prompt).toMatch(/social chatter/i);
    });

    it("offers a partial-relevance tier between 0 and 1", () => {
      expect(prompt).toMatch(/0\.5: Partially relevant/);
    });

    it("does not hard-code any specific username as the scoring criterion", () => {
      // The username may appear as the evaluation target, but the scoring
      // criteria must not single out a user (maintainer: "No definitely not").
      const criteria = prompt.slice(prompt.indexOf("Instructions:"));
      expect(criteria).not.toMatch(/comments? from @?gentlementlegen/i);
      expect(criteria).not.toMatch(/specific user/i);
    });

    it("still targets only the evaluated user's comments", () => {
      expect(prompt).toContain(`Focus exclusively on the comments authored by ${username}`);
      expect(prompt).toContain(`Their comment IDs are: 1, 2, 3.`);
    });

    it("keeps all target comment ids present in the example output format", () => {
      expect(prompt).toContain(`{"1": <score>, "2": <score>, "3": <score>}`);
      expect(prompt).toContain("The number of entries in the JSON response MUST equal 3.");
    });
  });

  describe("_generatePromptForPrComments (PR comments)", () => {
    const prompt = module._generatePromptForPrComments("Fix the relevance scoring prompt", [
      { id: 11, comment: "Relevance scoring could have done so much better here, this should be a unit test." },
      { id: 12, comment: "Added a null check to prevent the crash on empty comment lists." },
    ]);

    it("instructs the LLM to score meta-conversation about the review/reward process as noise", () => {
      expect(prompt).toMatch(/meta-conversation/i);
      expect(prompt).toMatch(/review\/reward process/i);
      expect(prompt).toMatch(/0\.0: Not relevant/);
    });

    it("preserves the existing scoring tiers and target comment ids", () => {
      expect(prompt).toMatch(/1\.0: Strongly advances/);
      expect(prompt).toMatch(/0\.5: Somewhat helpful/);
      expect(prompt).toContain(`{"11": <score>, "12": <score>}`);
      expect(prompt).toContain("The number of entries in the JSON response MUST equal 2.");
    });
  });
});
