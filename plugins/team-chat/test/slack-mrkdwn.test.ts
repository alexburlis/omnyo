import { describe, expect, it } from "vitest";
import {
  convertSlackMessageContent,
  normalizeSlackEmoji,
} from "../server/slack/mrkdwn.js";
import { isChurnSlackMessage } from "../server/slack/zip-reader.js";

describe("plugins/team-chat slack mrkdwn fidelity", () => {
  const context = {
    usersBySlackId: new Map([
      [
        "U_OMNYO",
        {
          teamChatUserId: "usr_alice",
          handle: "alice",
          source: "omnyo" as const,
        },
      ],
      [
        "U_PLACEHOLDER",
        {
          teamChatUserId: "slack:T1:U_PLACEHOLDER",
          handle: "bob",
          source: "slack_import" as const,
        },
      ],
    ]),
    channelSlugsBySlackId: new Map([["C_ENG", "engineering"]]),
  };

  it("converts formatting, tokens, code blocks, emoji, and prevents placeholder @mention hijacking", () => {
    const result = convertSlackMessageContent(
      {
        type: "message",
        ts: "1700000001.000100",
        text: "Hello <@U_OMNYO> and <@U_PLACEHOLDER|bob> in <#C_ENG|eng> <!here> *bold* ~strike~ <https://example.com|Docs> `keep *code*` &amp;\n```\n*keep* <https://x>\n```",
      },
      context,
    );

    expect(result.body).toContain("@alice");
    expect(result.body).toContain("@bob");
    expect(result.body).toContain("#engineering");
    expect(result.body).toContain("@channel");
    expect(result.body).toContain("**bold**");
    expect(result.body).toContain("~~strike~~");
    expect(result.body).toContain("[Docs](https://example.com)");
    expect(result.body).toContain("`keep *code*`");
    expect(result.body).toContain("\n```\n*keep* <https://x>\n```");
    expect(result.body).toContain("&");
    expect(result.mentionsChannel).toBe(true);
    expect(result.mentionUserIds).toEqual(["usr_alice"]);
  });

  it("renders legacy attachments and Block Kit blocks cleanly", () => {
    const botMsg = convertSlackMessageContent(
      {
        type: "message",
        ts: "1700000002.000100",
        attachments: [
          {
            title: "Build #42 passed",
            title_link: "https://ci.example.com/42",
            text: "All checks green",
            fields: [{ title: "Branch", value: "main" }],
          },
        ],
      },
      context,
    );

    expect(botMsg.body).toContain(
      "**[Build #42 passed](https://ci.example.com/42)**",
    );
    expect(botMsg.body).toContain("All checks green");
    expect(botMsg.body).toContain("**Branch:** main");

    const blockMsg = convertSlackMessageContent(
      {
        type: "message",
        ts: "1700000003.000100",
        blocks: [
          {
            type: "header",
            text: { type: "plain_text", text: "Deploy Summary" },
          },
          {
            type: "section",
            text: { type: "mrkdwn", text: "Rolled out to <!channel>" },
          },
        ],
      },
      context,
    );

    expect(blockMsg.body).toContain("**Deploy Summary**");
    expect(blockMsg.body).toContain("Rolled out to @channel");
    expect(blockMsg.mentionsChannel).toBe(true);
  });

  it("maps standard emoji shortcodes, strips skin tones, and identifies churn subtypes", () => {
    expect(normalizeSlackEmoji("+1")).toBe("👍");
    expect(normalizeSlackEmoji("+1::skin-tone-4")).toBe("👍");
    expect(normalizeSlackEmoji("white_check_mark")).toBe("✅");
    expect(normalizeSlackEmoji("shipit-custom-badge")).toBe(
      ":shipit-custom-badge:",
    );

    expect(isChurnSlackMessage({ subtype: "channel_join" })).toBe(true);
    expect(isChurnSlackMessage({ subtype: "channel_leave" })).toBe(true);
    expect(isChurnSlackMessage({ subtype: "thread_broadcast" })).toBe(false);

    const broadcast = convertSlackMessageContent(
      { type: "message", subtype: "thread_broadcast", text: "FYI all" },
      context,
    );

    expect(broadcast.broadcastToChannel).toBe(true);
  });
});
