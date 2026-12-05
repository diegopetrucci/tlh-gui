export const TLH_USAGE_PROVIDERS = ["anthropic", "openai-codex"] as const;
export type TlhUsageProvider = (typeof TLH_USAGE_PROVIDERS)[number];
