export function redactSendingConfig(value: unknown) {
  const config = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const accounts = Array.isArray(config.accounts) ? config.accounts.map((item) => {
    const account = item && typeof item === "object" && !Array.isArray(item) ? item as Record<string, unknown> : {};
    return { ...account, app_password: "", app_password_configured: Boolean(account.app_password) };
  }) : config.accounts;
  return { ...config, api_key: "", api_key_configured: Boolean(config.api_key), smtp_pass: "", smtp_pass_configured: Boolean(config.smtp_pass), ...(accounts !== undefined ? { accounts } : {}) };
}

export function redactCampaignConfig(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const config = value as Record<string, unknown>;
  return {
    ...config,
    telegram_bot_token: "",
    telegram_bot_configured: Boolean(config.telegram_bot_token),
  };
}

export function redactClientSecrets<T extends { sending_config: unknown; campaign_config?: unknown }>(client: T) {
  return {
    ...client,
    sending_config: redactSendingConfig(client.sending_config),
    ...(client.campaign_config !== undefined ? { campaign_config: redactCampaignConfig(client.campaign_config) } : {}),
  };
}
