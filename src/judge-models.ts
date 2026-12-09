/** Curated Vercel AI Gateway model IDs (`provider/model`) selectable in the UI. */
export const JUDGE_MODELS: { id: string; label: string }[] = [
  { id: "openai/gpt-6-luna", label: "GPT-6 Luna (default)" },
  { id: "openai/gpt-5.4-mini", label: "GPT-5.4 Mini" },
  { id: "openai/gpt-5.4", label: "GPT-5.4" },
  { id: "openai/gpt-4.1", label: "GPT-4.1" },
  { id: "openai/gpt-4.1-mini", label: "GPT-4.1 Mini" },
  { id: "anthropic/claude-sonnet-5.5", label: "Claude Sonnet 5.5" },
  { id: "anthropic/claude-sonnet-4.6", label: "Claude Sonnet 4.6" },
  { id: "google/gemini-3.8-flash", label: "Gemini 3.8 Flash" },
  { id: "google/gemini-2.5-pro", label: "Gemini 2.5 Pro" },
  { id: "deepseek/deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash" },
];

export const DEFAULT_JUDGE_MODEL = "openai/gpt-6-luna";

const MODEL_ID_RE = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/i;

export function isValidGatewayModel(id: string): boolean {
  return MODEL_ID_RE.test(id.trim());
}
