/** How to add PostBus in each app. Shown in the dashboard and on /developers/mcp. */
// Menu names checked on 2026-12-25 in the OpenAI and Claude help centres.
export const AI_CONNECT_STEPS = [
  {
    name: "ChatGPT",
    steps: [
      "Open ChatGPT in your web browser and go to Plugins.",
      "Select the plus button, then “Add custom MCP server”.",
      "Name it PostBus and paste the link under Connection. Choose OAuth for authentication.",
      "Tick “I understand and want to continue”, then select “Create as a plugin”.",
      "Sign in to PostBus and choose Allow.",
      "Start a new chat, type @ and pick PostBus.",
    ],
    note: "If you do not see “Add custom MCP server”, your ChatGPT plan or workspace does not allow it. On ChatGPT Business, an admin adds it.",
  },
  {
    name: "Claude",
    steps: [
      "Open Claude and go to the Connectors page.",
      "Select “+ Add”, then “Add custom connector”.",
      "Paste the link and select Continue. Name it PostBus.",
      "Keep OAuth and “Claude's OAuth client (CIMD)”, then select Add.",
      "Select Connect, sign in to PostBus and choose Allow.",
    ],
    note: "The free Claude plan allows one custom connector. On Team and Enterprise, an owner adds it first.",
  },
];
