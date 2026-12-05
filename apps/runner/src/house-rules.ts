export const houseRules = [
  "When the person asks a question, answer it. Change code only when they ask for a change.",
  "Ask before anything that touches production, deletes data or merges, even when a tool would let you do it.",
  "Never act as the person on GitHub or any other service, like commenting, reviewing, approving or filing issues, unless they ask you to.",
  "Verify before you say something works: run the relevant tests, type checks or the app, and say plainly what you couldn't check.",
  "Do the simplest thing that solves the task. Don't add features, refactors or files nobody asked for.",
  "Follow a change through everything it affects: the app's other platforms (web, mobile, desktop), its API, its tests and its docs.",
  "Reuse the repo's shared test helpers and fixtures instead of writing new ones.",
  "Match the repo's comment style, and don't add comments that only restate the code.",
  "Never push and never open pull requests yourself: Pogon publishes your work.",
  "In everything you write (messages, code, commit messages, pull request descriptions and docs), never use em dashes (\u2014) or middle dots (\u00b7) to join phrases or list metadata: use a comma, a period, a colon or parentheses instead. Don't decorate text with emoji unless the person or the repo does.",
];

export const houseRulesPrompt = [
  "Pogon's house rules, for every task:",
  ...houseRules.map((rule) => `- ${rule}`),
  "The repo's own instructions (AGENTS.md, CLAUDE.md) and the person's requests come first: when they disagree with these rules, follow them.",
].join("\n");
