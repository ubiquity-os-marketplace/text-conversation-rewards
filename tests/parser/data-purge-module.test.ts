import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { CommentAssociation, CommentKind } from "../../src/configuration/comment-types";
import { DataPurgeModule } from "../../src/parser/data-purge-module";
import { ContextPlugin } from "../../src/types/plugin-input";
import { Result } from "../../src/types/results";

type TestableDataPurgeModule = {
  _cleanCommentBody(body: string): string;
  _processComment(comment: Record<string, unknown>, result: Result): Promise<void>;
};

const mockContext = {
  config: {
    incentives: {
      dataPurge: {
        skipCommentsWhileAssigned: "none",
      },
    },
  },
  logger: {
    debug: jest.fn(),
    error: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
  },
} as unknown as ContextPlugin;

describe("DataPurgeModule", () => {
  let module: TestableDataPurgeModule;

  beforeEach(() => {
    module = new DataPurgeModule(mockContext) as unknown as TestableDataPurgeModule;
  });

  describe("_cleanCommentBody", () => {
    it("should remove a single line command", () => {
      expect(module._cleanCommentBody("/start")).toBe("");
    });

    it("should remove a command together with the multiline content it carries", () => {
      const body = [
        "/ask now write a sequence for every role/persona",
        "",
        "Persona Fit,,,,",
        ",,Role,Department,Influence Level",
        ",DAO Community/DevRel Managers,developers",
      ].join("\n");
      expect(module._cleanCommentBody(body)).toBe("");
    });

    it("should remove a command that follows a quoted line", () => {
      expect(module._cleanCommentBody("> a quoted line\n/ask explain this\nsecond line")).toBe("");
    });

    it("should keep a regular comment untouched", () => {
      const body = "Here is my analysis of the bug, with the steps to reproduce it.";
      expect(module._cleanCommentBody(body)).toBe(body);
    });

    it("should keep the commenter's own words while stripping the quote", () => {
      expect(module._cleanCommentBody("> a quoted line\nMy own answer")).toBe("My own answer");
    });
  });

  describe("_processComment", () => {
    it("should not add a command comment to the results", async () => {
      const result = { alice: { total: 0, userId: 1, comments: [] } } as unknown as Result;
      await module._processComment(
        {
          id: 1,
          body: "/ask what is left to do?\nHere is the generated plan:",
          user: { login: "alice", type: "User" },
          html_url: "https://github.com/owner/repo/issues/1#issuecomment-1",
          created_at: "2026-01-01T00:00:00Z",
          commentType: CommentKind.ISSUE | CommentAssociation.CONTRIBUTOR,
        },
        result
      );
      expect(result["alice"].comments ?? []).toEqual([]);
    });

    it("should keep a regular comment in the results", async () => {
      const result = { alice: { total: 0, userId: 1, comments: [] } } as unknown as Result;
      await module._processComment(
        {
          id: 2,
          body: "I reproduced the issue on the latest release.",
          user: { login: "alice", type: "User" },
          html_url: "https://github.com/owner/repo/issues/1#issuecomment-2",
          created_at: "2026-01-01T00:00:00Z",
          commentType: CommentKind.ISSUE | CommentAssociation.CONTRIBUTOR,
        },
        result
      );
      expect(result["alice"].comments?.length).toBe(1);
      expect(result["alice"].comments?.[0].content).toBe("I reproduced the issue on the latest release.");
    });
  });
});
