# Slack message

Source: the `slack-messaging` skill, which reads the `mcp__claude_ai_Slack__*` tool schemas; that skill also governs drafting, the target, and sending. Lines marked "(unverified)" come from memory, not an installed file.

## Can

- can emphasize: `**bold**`, `_italic_`, `~~strikethrough~~`, `` `code` `` (standard markdown, per the `message` field schema).
- can make a list, a blockquote, a code block with a language tag.
- can make a table and headers (`slack_send_message` spells these out; the draft and schedule tools only say standard markdown).
- can link with `[label](url)`; unfurl previews only with `unfurl_app_links=true`.
- can thread a reply under its parent (`thread_ts`).

## Lacks

- lacks room: 5000 characters per text element, and the reader's habit is short lines -- one idea per line, the point first, about 25 characters per message as the user's median.
- lacks images and diagrams: no tool in the installed bundle attaches a file (unverified); a flow goes in a code block, a picture goes behind a link.
- lacks edit and delete: a sent message is permanent, so the slack-messaging draft path applies.
- lacks bare URLs: a bare URL swallows the next line; write every link as `[label](url)`.
