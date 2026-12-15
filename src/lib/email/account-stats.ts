import type { Client, GmailAccount, Json } from "@/lib/supabase/types";

export const DEFAULT_INBOX_DAILY_LIMIT = 25;

export type LeadSendRecord = {
  sent_at?: string | null;
  follow_up_sent_at?: string | null;
  research_summary?: Json | null;
};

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

/** Reconcile stored inbox counters against actual sent lead touch timestamps so numbers never drift behind leads. */
export function reconcileSendingConfigFromLeads(
  sendingConfig: Client["sending_config"],
  leads: LeadSendRecord[],
  timezone = "America/New_York",
  localDate = getLocalDateString(timezone),
): Client["sending_config"] {
  const accounts = sendingConfig.accounts ?? [];
  if (!accounts.length || !leads.length) return sendingConfig;

  const todayByAccount = new Map<string, number>();
  const totalByAccount = new Map<string, number>();

  for (const lead of leads) {
    const summary = lead.research_summary && typeof lead.research_summary === "object" && !Array.isArray(lead.research_summary)
      ? (lead.research_summary as Record<string, unknown>)
      : {};
    const tracking = summary.campaign_tracking && typeof summary.campaign_tracking === "object" && !Array.isArray(summary.campaign_tracking)
      ? (summary.campaign_tracking as Record<string, unknown>)
      : {};
    const accountId = typeof tracking.sent_from_account_id === "string" ? tracking.sent_from_account_id : "";
    if (!accountId) continue;

    const touchTimestamps = [
      lead.sent_at,
      lead.follow_up_sent_at,
      typeof tracking.touch3_sent_at === "string" ? tracking.touch3_sent_at : null,
      typeof tracking.touch4_sent_at === "string" ? tracking.touch4_sent_at : null,
    ].filter((value): value is string => Boolean(value));

    if (!touchTimestamps.length) continue;

    let todayHits = 0;
    for (const ts of touchTimestamps) {
      const parsed = new Date(ts);
      if (!Number.isNaN(parsed.getTime()) && getLocalDateString(timezone, parsed) === localDate) {
        todayHits += 1;
      }
    }

    todayByAccount.set(accountId, (todayByAccount.get(accountId) ?? 0) + todayHits);
    totalByAccount.set(accountId, (totalByAccount.get(accountId) ?? 0) + touchTimestamps.length);
  }

  let changed = false;
  const reconciled = accounts.map((account) => {
    const leadToday = todayByAccount.get(account.id) ?? 0;
    const leadTotal = totalByAccount.get(account.id) ?? 0;
    const storedToday = getAccountSentToday(account, localDate);
    const storedTotal = account.total_sent_count ?? 0;
    const nextToday = Math.max(storedToday, leadToday);
    const nextTotal = Math.max(storedTotal, leadTotal);

    if (
      nextToday === storedToday &&
      nextTotal === storedTotal &&
      (account.sent_today_date === localDate || nextToday === 0)
    ) {
      return account;
    }

    changed = true;
    return {
      ...account,
      sent_today_date: localDate,
      sent_today_count: nextToday,
      total_sent_count: nextTotal,
    };
  });

  return changed ? { ...sendingConfig, accounts: reconciled } : sendingConfig;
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
