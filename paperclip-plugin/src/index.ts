// The five Al Khedivi agents run on Instinct. This adapter lets Paperclip hand
// a turn to one of them and wait for the answer, so a Paperclip agent needs no
// paid model provider.

export const type = "instinct_local";
export const label = "Instinct agent (mailbox relay)";

export const models = [
  { id: "instinct/nour", label: "نور" },
  { id: "instinct/siraj", label: "سراج" },
  { id: "instinct/hazem", label: "حازم" },
  { id: "instinct/hares", label: "حارس" },
  { id: "instinct/raseed", label: "راصد" }
];

export const agentConfigurationDoc = `# instinct_local configuration

Use when: the agent's work should be answered by an Instinct agent over the
mailbox protocol instead of a hosted model.

Keys:
- agentSlug   which Instinct agent answers ("nour", "siraj", ...).
- mailboxUrl  base URL of the mailbox service that reaches Instinct.
              Defaults to INSTINCT_MAILBOX_URL.
- token       app token for the mailbox. Defaults to INSTINCT_MAILBOX_TOKEN.
- timeoutSec  how long to wait for the answer (default 120).

If no mailbox is configured the adapter fails with \`no_transport\` instead of
pretending to answer.
`;

export { createServerAdapter } from "./server/index.js";
