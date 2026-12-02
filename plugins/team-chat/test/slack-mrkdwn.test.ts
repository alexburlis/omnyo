import { describe, expect, it } from "vitest";
import {
  convertMarkdownToSlackMrkdwn,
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
        text: "Hello <@U_OMNYO> and <@U_PLACEHOLDER|bob> in <#C_ENG|eng> <!here> <!channel> <!everyone> *bold* ~strike~ <https://example.com|Docs> `keep *code*` &amp;\n```\n*keep* <https://x>\n```",
      },
      context,
    );

    expect(result.body).toContain("@alice");
    expect(result.body).toContain("@bob");
    expect(result.body).toContain("#engineering");
    expect(result.body).toContain("@here");
    expect(result.body).toContain("@channel");
    expect(result.body).toContain("@everyone");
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

  it("handles blockquotes, enterprise IDs, subteam/date tokens, nested delimiters, file comments, shared unfurls, rich_text lists, and bidirectional round-trip", () => {
    const extContext = {
      ...context,
      usersBySlackId: new Map([
        ...context.usersBySlackId,
        [
          "W_ENT",
          {
            teamChatUserId: "usr_alice",
            handle: "alice",
            source: "omnyo" as const,
          },
        ],
      ]),
      userGroupsBySlackId: new Map([["S_ENG", "eng-oncall"]]),
      reverseUsersByOmnyoId: new Map([["usr_alice", "U_OMNYO"]]),
      reverseChannelsBySlug: new Map([["engineering", "C_ENG"]]),
      reverseUserGroupsByHandle: new Map([["eng-oncall", "S_ENG"]]),
    };

    const quoteMsg = convertSlackMessageContent(
      {
        type: "message",
        text: "&gt; single line\n&gt;&gt;&gt; multi\nline quote",
      },
      extContext,
    );

    expect(quoteMsg.body).toContain("> single line");
    expect(quoteMsg.body).toContain("> multi\n> line quote");

    const tokensMsg = convertSlackMessageContent(
      {
        type: "message",
        text: "Hi <@W_ENT> <!subteam^S_ENG|@eng> <!subteam^S_UNKNOWN|@ops> <!date^1700000000^{date_short}|Nov 14> _*bold italic*_ ~*bold strike*~ <https://example.com/q?a=1&amp;b=2|Query>",
      },
      extContext,
    );

    expect(tokensMsg.body).toContain("@alice");
    expect(tokensMsg.body).toContain("@eng-oncall");
    expect(tokensMsg.body).toContain("@ops");
    expect(tokensMsg.body).toContain("Nov 14");
    expect(tokensMsg.body).toContain("_**bold italic**_");
    expect(tokensMsg.body).toContain("~~**bold strike**~~");
    expect(tokensMsg.body).toContain("[Query](https://example.com/q?a=1&b=2)");

    const commentMsg = convertSlackMessageContent(
      {
        type: "message",
        subtype: "file_comment",
        text: "<@U_OMNYO> commented",
        comment: { comment: "Looks great :rocket:" },
      },
      extContext,
    );

    expect(commentMsg.body).toContain("Looks great 🚀");

    const fileShareMsg = convertSlackMessageContent(
      {
        type: "message",
        subtype: "file_share",
        text: "<@U_OMNYO> uploaded a file: <https://files.slack.com/x|spec.pdf>",
        file: { initial_comment: { comment: "Please review today" } },
      },
      extContext,
    );

    expect(fileShareMsg.body).toBe("Please review today");

    const shareMsg = convertSlackMessageContent(
      {
        type: "message",
        text: "See this",
        attachments: [
          {
            is_msg_unfurl: true,
            author_name: "Alice",
            channel_name: "general",
            from_url: "https://example.slack.com/archives/C1/p1",
            text: "Original thread note",
          },
        ],
      },
      extContext,
    );

    expect(shareMsg.body).toContain("**Alice** in #general");
    expect(shareMsg.body).toContain("Original thread note");

    const richMsg = convertSlackMessageContent(
      {
        type: "message",
        text: "",
        blocks: [
          {
            type: "rich_text",
            elements: [
              {
                type: "rich_text_list",
                style: "ordered",
                elements: [
                  {
                    type: "rich_text_section",
                    elements: [
                      { type: "text", text: "First", style: { bold: true } },
                    ],
                  },
                  {
                    type: "rich_text_section",
                    elements: [{ type: "usergroup", usergroup_id: "S_ENG" }],
                  },
                ],
              },
            ],
          },
        ],
      },
      extContext,
    );

    expect(richMsg.body).toContain("1. **First**");
    expect(richMsg.body).toContain("2. @eng-oncall");

    const backToSlack = convertMarkdownToSlackMrkdwn(
      "Hi @alice in #engineering notify @eng-oncall and @here **bold** ~~gone~~ [Docs](https://example.com) > quote",
      {
        slackUserIdByHandle: new Map([["alice", "U_OMNYO"]]),
        slackChannelIdBySlug: new Map([["engineering", "C_ENG"]]),
        slackUserGroupIdByHandle: new Map([["eng-oncall", "S_ENG"]]),
      },
    );

    expect(backToSlack).toContain("<@U_OMNYO>");
    expect(backToSlack).toContain("<#C_ENG|engineering>");
    expect(backToSlack).toContain("<!subteam^S_ENG|@eng-oncall>");
    expect(backToSlack).toContain("<!here>");
    expect(backToSlack).toContain("*bold*");
    expect(backToSlack).toContain("~gone~");
    expect(backToSlack).toContain("<https://example.com|Docs>");
  });
});
