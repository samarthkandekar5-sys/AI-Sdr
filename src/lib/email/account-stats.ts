import type { Client, GmailAccount } from "@/lib/supabase/types";

export const DEFAULT_INBOX_DAILY_LIMIT = 25;

/** Format a UTC timestamp as YYYY-MM-DD in the specified IANA timezone. */
export function getLocalDateString(timezone = "America/New_York", now = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(now);
    const year = parts.find((part) => part.type === "year")?.value;
    const month = parts.find((part) => part.type === "month")?.value;
    const day = parts.find((part) => part.type === "day")?.value;
    if (year && month && day) return `${year}-${month}-${day}`;
  } catch {
    // Fall back to UTC date if an invalid timezone identifier is saved.
  }
  return now.toISOString().slice(0, 10);
}

/** Return the configured daily send limit for an inbox, defaulting to 25/day. */
export function getAccountDailyLimit(account: Pick<GmailAccount, "daily_limit">): number {
  return account.daily_limit ?? DEFAULT_INBOX_DAILY_LIMIT;
}

/** Return how many emails this inbox has sent on the given local YYYY-MM-DD date. */
export function getAccountSentToday(
  account: Pick<GmailAccount, "sent_today_date" | "sent_today_count">,
  localDate: string,
): number {
  return account.sent_today_date === localDate ? (account.sent_today_count ?? 0) : 0;
}

/** Check whether an inbox is still below its daily send limit for the given local date. */
export function hasAccountDailyCapacity(account: GmailAccount, localDate: string): boolean {
  return getAccountSentToday(account, localDate) < getAccountDailyLimit(account);
}

/** Increment daily and lifetime send counters for one inbox inside sending_config. */
export function recordAccountSend(
  sendingConfig: Client["sending_config"],
  accountId: string,
  localDate: string,
  setActive = true,
): Client["sending_config"] {
  const accounts = (sendingConfig.accounts ?? []).map((account) => {
    if (account.id !== accountId) return account;
    return {
      ...account,
      sent_today_date: localDate,
      sent_today_count: getAccountSentToday(account, localDate) + 1,
      total_sent_count: (account.total_sent_count ?? 0) + 1,
    };
  });

  return {
    ...sendingConfig,
    ...(setActive ? { active_account_id: accountId } : {}),
    accounts,
  };
}
