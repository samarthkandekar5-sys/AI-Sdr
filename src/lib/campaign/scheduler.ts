import { createAdminClient } from "@/lib/supabase/server";
import { sendViaMailbox } from "@/lib/email/gmail";
import { hasAccountDailyCapacity, reconcileSendingConfigFromLeads, recordAccountSend } from "@/lib/email/account-stats";
import { syncClientReplies } from "@/lib/email/imap-replies";
import { DEFAULT_CAMPAIGN_CONFIG, type CampaignConfig, type Client, type Json, type Lead } from "@/lib/supabase/types";

export type CampaignAction =
  | "sent_initial"
  | "sent_followup"
  | "sent_touch3"
  | "sent_touch4"
  | "waiting_gap"
  | "outside_window"
  | "daily_limit_reached"
  | "queue_empty"
  | "paused";

export type CampaignCycleStatus = {
  client_id: string;
  action: CampaignAction;
  local_time: string;
  next_send_after: string | null;
  replies_detected?: number;
  error?: string;
};

type SummaryMeta = {
  sequence_extras?: { touch3_body?: string; touch4_body?: string };
  campaign_tracking?: {
    sent_from_account_id?: string;
    touch3_sent_at?: string;
    touch4_sent_at?: string;
  };
  reply_info?: {
    sentiment?: string;
    pause_until?: string;
  };
};

function getBouncePauseEmailTarget(client: Client): string {
  const configured = client.campaign_config?.reply_forward_email;
  if (configured !== undefined) return configured.trim();
  return DEFAULT_CAMPAIGN_CONFIG.reply_forward_email?.trim() || "";
}

function asSummary(value: Lead["research_summary"]): Record<string, unknown> & SummaryMeta {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown> & SummaryMeta)
    : {};
}

export function getTimezoneClock(timezone: string, now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  const weekdays: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const localDate = `${get("year")}-${get("month")}-${get("day")}`;
  const time = `${get("hour")}:${get("minute")}`;
  const formatted = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(now);
  return { weekday: weekdays[get("weekday")] ?? now.getUTCDay(), time, date: localDate, formatted };
}

function configOf(client: Client): CampaignConfig {
  return { ...DEFAULT_CAMPAIGN_CONFIG, ...(client.campaign_config ?? {}) };
}

function localDateOf(value: string, timezone: string) {
  return getTimezoneClock(timezone, new Date(value)).date;
}

function isFollowUpEligible(lead: Lead, now: Date): boolean {
  const summary = asSummary(lead.research_summary);
  if (!summary.reply_info) return true;
  if (summary.reply_info.sentiment === "ooo" && summary.reply_info.pause_until) {
    return now >= new Date(summary.reply_info.pause_until);
  }
  return false;
}

export async function runDripCycle(options: { clientId?: string; forceSendOne?: boolean; source?: "cloud_cron" | "browser" } = {}): Promise<CampaignCycleStatus[]> {
  const admin = createAdminClient();
  let query = admin.from("clients").select("*");
  if (options.clientId) query = query.eq("id", options.clientId);
  const { data: foundClients, error } = await query;
  if (error) throw new Error(`Could not load campaign clients: ${error.message}`);

  const allClients = foundClients ?? [];
  const heartbeatNow = new Date().toISOString();

  // Record cloud cron heartbeat on paused/inactive clients (active clients record it inside their locked cycle).
  if (options.source === "cloud_cron") {
    const pausedTargets = allClients.filter((client) => {
      const cfg = configOf(client);
      const hasInbox = (client.sending_config?.accounts ?? []).some((account) => account.verified_at && account.app_password);
      return !cfg.is_active && hasInbox;
    });
    await Promise.all(
      pausedTargets.map((target) => {
        const currentCfg = (target.campaign_config ?? {}) as Record<string, unknown>;
        return admin
          .from("clients")
          .update({
            campaign_config: {
              ...DEFAULT_CAMPAIGN_CONFIG,
              ...currentCfg,
              last_cloud_cron_at: heartbeatNow,
              last_cloud_cron_source: "external",
            } as CampaignConfig,
          })
          .eq("id", target.id);
      }),
    );
  }

  const activeClients = allClients.filter((client) => {
    const config = configOf(client);
    return (
      (options.forceSendOne ? Boolean(options.clientId) : config.is_active) &&
      (client.sending_config?.accounts ?? []).some((account) => account.verified_at && account.app_password)
    );
  });

  // Also check replies for paused clients that already have sent leads so Zoho forwarding continues after pausing.
  if (!options.clientId) {
    const pausedWithInboxes = allClients.filter((client) => {
      const config = configOf(client);
      const raw = (client.campaign_config ?? {}) as Record<string, unknown>;
      const lastSync = typeof raw.last_reply_sync_at === "string" ? new Date(raw.last_reply_sync_at).getTime() : 0;
      const hasAccounts = (client.sending_config?.accounts ?? []).some((account) => account.verified_at && account.app_password);
      return !config.is_active && hasAccounts && Date.now() - lastSync >= 8 * 60_000;
    });

    if (pausedWithInboxes.length) {
      const { data: sentRows } = await admin
        .from("leads")
        .select("client_id")
        .in("client_id", pausedWithInboxes.map((c) => c.id))
        .eq("status", "sent");
      const sentClientSet = new Set((sentRows ?? []).map((row) => row.client_id));
      for (const pausedClient of pausedWithInboxes) {
        if (!sentClientSet.has(pausedClient.id)) continue;
        await syncClientReplies(pausedClient).catch(() => undefined);
        const { data: latestPaused } = await admin.from("clients").select("campaign_config").eq("id", pausedClient.id).maybeSingle();
        const latestCampaign = { ...configOf(pausedClient), ...((latestPaused?.campaign_config as Record<string, unknown> | undefined) ?? {}), last_reply_sync_at: new Date().toISOString() };
        await admin.from("clients").update({ campaign_config: latestCampaign as CampaignConfig }).eq("id", pausedClient.id);
      }
    }
  }

  const result: CampaignCycleStatus[] = [];

  for (const initialClient of activeClients) {
    const initialConfig = configOf(initialClient);
    const initialClock = getTimezoneClock(initialConfig.timezone);
    const now = new Date();
    const rawCampaign = (initialClient.campaign_config ?? {}) as Record<string, unknown>;
    const existingLockUntil = typeof rawCampaign.drip_lock_until === "string" ? new Date(rawCampaign.drip_lock_until) : null;

    if (existingLockUntil && !Number.isNaN(existingLockUntil.getTime()) && existingLockUntil > now) {
      result.push({
        client_id: initialClient.id,
        action: "waiting_gap",
        local_time: initialClock.formatted,
        next_send_after: initialConfig.next_send_after,
      });
      continue;
    }

    const lockUntil = new Date(now.getTime() + 90_000).toISOString();
    const prevUpdatedMs = initialClient.updated_at ? new Date(initialClient.updated_at).getTime() : 0;
    const lockUpdatedAt = new Date(Math.max(Date.now(), prevUpdatedMs + 1)).toISOString();
    const { data: lockedClient } = await admin
      .from("clients")
      .update({
        campaign_config: { ...rawCampaign, drip_lock_until: lockUntil } as CampaignConfig,
        updated_at: lockUpdatedAt,
      })
      .eq("id", initialClient.id)
      .eq("updated_at", initialClient.updated_at)
      .select("*")
      .maybeSingle();

    if (!lockedClient) {
      result.push({
        client_id: initialClient.id,
        action: "waiting_gap",
        local_time: initialClock.formatted,
        next_send_after: initialConfig.next_send_after,
      });
      continue;
    }

    let client = lockedClient;
    let activeConfig = configOf(client);
    const clock = getTimezoneClock(activeConfig.timezone, now);
    let repliesDetected = 0;

    const next = (action: CampaignAction, extra: Partial<CampaignCycleStatus> = {}): CampaignCycleStatus => ({
      client_id: client.id,
      action,
      local_time: clock.formatted,
      next_send_after: activeConfig.next_send_after,
      ...(repliesDetected ? { replies_detected: repliesDetected } : {}),
      ...extra,
    });

    try {
      // Sync IMAP replies at most once every 4 minutes per client (and before sending follow-ups).
      const lastSyncRaw = (client.campaign_config as Record<string, unknown> | undefined)?.last_reply_sync_at;
      const lastSyncAt = typeof lastSyncRaw === "string" ? new Date(lastSyncRaw).getTime() : 0;
      if (!options.forceSendOne && now.getTime() - lastSyncAt >= 4 * 60_000) {
        const replySummary = await syncClientReplies(client).catch(() => ({ checked_accounts: 0, replies_detected: 0, replies_forwarded: 0, bounces_detected: 0, errors: [] }));
        repliesDetected = replySummary.replies_detected;
        const { data: latestRow } = await admin.from("clients").select("campaign_config,sending_config").eq("id", client.id).maybeSingle();
        const mergedCampaign = {
          ...activeConfig,
          ...((latestRow?.campaign_config as Record<string, unknown> | undefined) ?? {}),
          last_reply_sync_at: now.toISOString(),
          drip_lock_until: lockUntil,
        };
        activeConfig = mergedCampaign as CampaignConfig;
        if (latestRow?.sending_config) client = { ...client, sending_config: latestRow.sending_config as Client["sending_config"] };
        await admin
          .from("clients")
          .update({ campaign_config: mergedCampaign as CampaignConfig })
          .eq("id", client.id);
      }

      if (!options.forceSendOne && !activeConfig.is_active) {
        result.push(next("paused"));
        continue;
      }
      if (!options.forceSendOne && (!activeConfig.active_days.includes(clock.weekday) || clock.time < activeConfig.window_start || clock.time > activeConfig.window_end)) {
        result.push(next("outside_window"));
        continue;
      }
      if (!options.forceSendOne && activeConfig.next_send_after && now < new Date(activeConfig.next_send_after)) {
        result.push(next("waiting_gap"));
        continue;
      }

      const leads: Lead[] = [];
      let loadFailed = false;
      for (let offset = 0; ; offset += 1000) {
        const { data: candidates, error: leadError } = await admin
          .from("leads")
          .select("*")
          .eq("client_id", client.id)
          .order("created_at", { ascending: true })
          .range(offset, offset + 999);
        if (leadError) {
          result.push(next("queue_empty", { error: `Could not load queue: ${leadError.message}` }));
          loadFailed = true;
          break;
        }
        leads.push(...((candidates ?? []) as Lead[]));
        if (!candidates || candidates.length < 1000) break;
      }
      if (loadFailed) continue;

      const reconciledSending = reconcileSendingConfigFromLeads(client.sending_config, leads, activeConfig.timezone, clock.date);
      if (reconciledSending !== client.sending_config) {
        client = { ...client, sending_config: reconciledSending };
        await admin.from("clients").update({ sending_config: reconciledSending }).eq("id", client.id);
      }

      // Auto Bounce-Rate Safety Shield: protect sender reputation if hard bounces spike >= 8% (min 10 sent & 3 bounces).
      if (!options.forceSendOne) {
        const sentLeadsCount = leads.filter((l) => Boolean(l.sent_at)).length;
        const bouncedCount = leads.filter((l) => asSummary(l.research_summary).reply_info?.sentiment === "bounce").length;
        if (sentLeadsCount >= 10 && bouncedCount >= 3 && bouncedCount / sentLeadsCount >= 0.08) {
          const bouncePct = Math.round((bouncedCount / sentLeadsCount) * 100);
          const pauseReason = `Auto-paused by Bounce Shield (${bouncedCount}/${sentLeadsCount} bounced · ${bouncePct}%). Verify lead emails before resuming.`;
          const { data: latestCfgRow } = await admin.from("clients").select("campaign_config").eq("id", client.id).maybeSingle();
          const baseCfg = (latestCfgRow?.campaign_config as Record<string, unknown> | undefined) ?? {};
          await admin
            .from("clients")
            .update({
              campaign_config: {
                ...activeConfig,
                ...baseCfg,
                is_active: false,
                paused_reason: pauseReason,
                drip_lock_until: null,
              } as CampaignConfig,
            })
            .eq("id", client.id);

          const alertEmail = getBouncePauseEmailTarget(client);
          const firstVerified = (client.sending_config.accounts ?? []).find((a) => a.verified_at && a.app_password);
          if (alertEmail && firstVerified) {
            await sendViaMailbox(firstVerified, {
              to: alertEmail,
              subject: `[URGENT] ${client.name} auto-paused by Bounce Shield (${bouncePct}% bounces)`,
              text: `${pauseReason}\n\nYour sending inboxes were automatically protected. Clean unverified addresses or inspect bounced leads inside Signaldesk before restarting.`,
            }).catch(() => undefined);
          }
          result.push(next("paused", { error: pauseReason }));
          continue;
        }
      }

      const sentToday = leads.reduce((count, lead) => {
        const meta = asSummary(lead.research_summary).campaign_tracking;
        const t1 = lead.sent_at && localDateOf(lead.sent_at, activeConfig.timezone) === clock.date ? 1 : 0;
        const t2 = lead.follow_up_sent_at && localDateOf(lead.follow_up_sent_at, activeConfig.timezone) === clock.date ? 1 : 0;
        const t3 = meta?.touch3_sent_at && localDateOf(meta.touch3_sent_at, activeConfig.timezone) === clock.date ? 1 : 0;
        const t4 = meta?.touch4_sent_at && localDateOf(meta.touch4_sent_at, activeConfig.timezone) === clock.date ? 1 : 0;
        return count + t1 + t2 + t3 + t4;
      }, 0);

      if (!options.forceSendOne && sentToday >= activeConfig.daily_limit) {
        result.push(next("daily_limit_reached"));
        continue;
      }

    const { data: suppressedRows, error: suppressionError } = await admin.from("suppression_list").select("type,value");
    if (suppressionError) {
      result.push(next("queue_empty", { error: `DNC list check failed; sending paused safely: ${suppressionError.message}` }));
      continue;
    }
    const blockedEmails = new Set((suppressedRows ?? []).filter((e) => e.type === "email").map((e) => e.value.toLowerCase()));
    const blockedDomains = new Set((suppressedRows ?? []).filter((e) => e.type === "domain").map((e) => e.value.toLowerCase()));
    const isSuppressed = (lead: Lead) => {
      const emailLower = lead.email.toLowerCase();
      const emailDomain = emailLower.slice(emailLower.lastIndexOf("@") + 1);
      return blockedEmails.has(emailLower) || blockedDomains.has(emailDomain) || Boolean(lead.company_domain && blockedDomains.has(lead.company_domain.toLowerCase()));
    };

    const verifiedAccounts = (client.sending_config.accounts ?? []).filter((account) => account.verified_at && account.app_password);
    const eligibleAccounts = options.forceSendOne
      ? verifiedAccounts
      : verifiedAccounts.filter((account) => hasAccountDailyCapacity(account, clock.date));
    const hasInboxCapacity = (candidate: Lead) => {
      if (options.forceSendOne || verifiedAccounts.length === 0) return true;
      const lockedId = asSummary(candidate.research_summary).campaign_tracking?.sent_from_account_id;
      const locked = lockedId ? verifiedAccounts.find((account) => account.id === lockedId) : undefined;
      if (locked) return hasAccountDailyCapacity(locked, clock.date);
      return eligibleAccounts.length > 0;
    };

    const touch3Days = activeConfig.touch3_days ?? 7;
    const touch4Days = activeConfig.touch4_days ?? 14;

    const isTouch4Due = (lead: Lead) => {
      if (lead.status !== "sent" || !lead.sent_at || !isFollowUpEligible(lead, now) || isSuppressed(lead)) return false;
      const summary = asSummary(lead.research_summary);
      const body = summary.sequence_extras?.touch4_body?.trim();
      const tracking = summary.campaign_tracking;
      return Boolean(
        body &&
        tracking?.touch3_sent_at &&
        !tracking?.touch4_sent_at &&
        new Date(lead.sent_at).getTime() <= now.getTime() - touch4Days * 86_400_000,
      );
    };

    const isTouch3Due = (lead: Lead) => {
      if (lead.status !== "sent" || !lead.sent_at || !lead.follow_up_sent_at || !isFollowUpEligible(lead, now) || isSuppressed(lead)) return false;
      const summary = asSummary(lead.research_summary);
      const body = summary.sequence_extras?.touch3_body?.trim();
      const tracking = summary.campaign_tracking;
      return Boolean(
        body &&
        !tracking?.touch3_sent_at &&
        new Date(lead.sent_at).getTime() <= now.getTime() - touch3Days * 86_400_000,
      );
    };

    const isTouch2Due = (lead: Lead) =>
      lead.status === "sent" &&
      !lead.follow_up_sent_at &&
      Boolean(lead.follow_up_body?.trim()) &&
      isFollowUpEligible(lead, now) &&
      !isSuppressed(lead) &&
      Boolean(lead.sent_at && new Date(lead.sent_at).getTime() <= now.getTime() - activeConfig.follow_up_days * 86_400_000);

    const isTouch1Due = (lead: Lead) =>
      lead.status === "approved" && Boolean(lead.generated_email?.trim()) && Boolean(lead.generated_subject?.trim()) && !isSuppressed(lead);

    const touch4Lead = activeConfig.auto_follow_up
      ? leads.find((lead) => isTouch4Due(lead) && hasInboxCapacity(lead))
      : undefined;

    const touch3Lead = !touch4Lead && activeConfig.auto_follow_up
      ? leads.find((lead) => isTouch3Due(lead) && hasInboxCapacity(lead))
      : undefined;

    const touch2Lead = !touch4Lead && !touch3Lead && activeConfig.auto_follow_up
      ? leads.find((lead) => isTouch2Due(lead) && hasInboxCapacity(lead))
      : undefined;

    const approvedLead = !touch4Lead && !touch3Lead && !touch2Lead && (verifiedAccounts.length === 0 || eligibleAccounts.length > 0)
      ? leads.find(isTouch1Due)
      : undefined;

    const lead = touch4Lead ?? touch3Lead ?? touch2Lead ?? approvedLead;
    const touchKind: "touch1" | "touch2" | "touch3" | "touch4" = touch4Lead
      ? "touch4"
      : touch3Lead
        ? "touch3"
        : touch2Lead
          ? "touch2"
          : "touch1";

    if (!lead) {
      const blockedByInboxCap =
        !options.forceSendOne &&
        verifiedAccounts.length > 0 &&
        ((activeConfig.auto_follow_up && (leads.some(isTouch4Due) || leads.some(isTouch3Due) || leads.some(isTouch2Due))) || leads.some(isTouch1Due));
      result.push(next(blockedByInboxCap ? "daily_limit_reached" : "queue_empty"));
      continue;
    }

    const lockCutoff = new Date(now.getTime() - 10 * 60_000).toISOString();
    let claimQuery = admin
      .from("leads")
      .update({ send_lock_at: now.toISOString() })
      .eq("id", lead.id)
      .eq("client_id", client.id)
      .eq("status", touchKind === "touch1" ? "approved" : "sent")
      .or(`send_lock_at.is.null,send_lock_at.lt.${lockCutoff}`);
    if (touchKind === "touch2") claimQuery = claimQuery.is("follow_up_sent_at", null);

    const { data: claim, error: claimError } = await claimQuery.select("id").maybeSingle();
    if (claimError) {
      result.push(next("queue_empty", { error: `Could not reserve the next email: ${claimError.message}` }));
      continue;
    }
    if (!claim) {
      result.push(next("waiting_gap"));
      continue;
    }

    if (!verifiedAccounts.length) {
      await admin.from("leads").update({ send_lock_at: null }).eq("id", lead.id).eq("client_id", client.id);
      result.push(next("queue_empty", { error: "No verified email sender is available." }));
      continue;
    }

    const summary = asSummary(lead.research_summary);
    const lockedSenderId = summary.campaign_tracking?.sent_from_account_id;
    const lockedSender = touchKind !== "touch1" && lockedSenderId
      ? verifiedAccounts.find((account) => account.id === lockedSenderId)
      : undefined;
    const eligibleIds = new Set(eligibleAccounts.map((account) => account.id));
    const lastIndex = verifiedAccounts.findIndex((account) => account.id === client.sending_config.active_account_id);
    const rotatedSender = Array.from(
      { length: verifiedAccounts.length },
      (_, offset) => verifiedAccounts[(lastIndex + 1 + offset) % verifiedAccounts.length],
    ).find((account) => eligibleIds.has(account.id));
    const sending = lockedSender ?? rotatedSender;
    if (!sending) {
      await admin.from("leads").update({ send_lock_at: null }).eq("id", lead.id).eq("client_id", client.id);
      result.push(next("daily_limit_reached"));
      continue;
    }

    const emailBody = touchKind === "touch4"
      ? (summary.sequence_extras?.touch4_body ?? "")
      : touchKind === "touch3"
        ? (summary.sequence_extras?.touch3_body ?? "")
        : touchKind === "touch2"
          ? (lead.follow_up_body ?? "")
          : (lead.generated_email ?? "");

    const subject = touchKind === "touch1"
      ? (lead.generated_subject ?? "")
      : (lead.generated_subject?.startsWith("Re:") ? lead.generated_subject : `Re: ${lead.generated_subject ?? "Following up"}`);

    try {
      const sent = await sendViaMailbox(
        sending,
        {
          to: lead.email,
          subject,
          text: emailBody,
          ...(touchKind !== "touch1" && lead.gmail_message_id ? { inReplyTo: lead.gmail_message_id } : {}),
        },
      );

      const sentAt = now.toISOString();
      const updatedTracking = {
        ...(summary.campaign_tracking ?? {}),
        ...(touchKind === "touch1" ? { sent_from_account_id: sending.id } : {}),
        ...(touchKind === "touch3" ? { touch3_sent_at: sentAt } : {}),
        ...(touchKind === "touch4" ? { touch4_sent_at: sentAt } : {}),
      };
      const updatedSummary = { ...summary, campaign_tracking: updatedTracking } as Json;

      const leadUpdate = touchKind === "touch1"
        ? { status: "sent" as const, sent_at: sentAt, gmail_message_id: sent.messageId, research_summary: updatedSummary, send_lock_at: null, updated_at: sentAt }
        : touchKind === "touch2"
          ? { follow_up_sent_at: sentAt, research_summary: updatedSummary, send_lock_at: null, updated_at: sentAt }
          : { research_summary: updatedSummary, send_lock_at: null, updated_at: sentAt };

      const { error: saveLeadError } = await admin.from("leads").update(leadUpdate).eq("id", lead.id).eq("client_id", client.id);
      if (saveLeadError) throw new Error(`Gmail accepted the message, but lead status failed to save: ${saveLeadError.message}`);

      const gap = activeConfig.min_gap_minutes + Math.floor(Math.random() * (activeConfig.max_gap_minutes - activeConfig.min_gap_minutes + 1));
      const { data: freshClient } = await admin.from("clients").select("sending_config, campaign_config").eq("id", client.id).maybeSingle();
      const baseCampaignConfig = (freshClient?.campaign_config as Record<string, unknown> | undefined) ?? (activeConfig as unknown as Record<string, unknown>);
      const updatedConfig: CampaignConfig = {
        ...activeConfig,
        ...(baseCampaignConfig as Partial<CampaignConfig>),
        last_sent_at: sentAt,
        next_send_after: new Date(now.getTime() + gap * 60_000).toISOString(),
        drip_lock_until: null,
        ...(options.source === "cloud_cron" ? { last_cloud_cron_at: heartbeatNow, last_cloud_cron_source: "external" } : {}),
      };
      const baseSendingConfig = reconcileSendingConfigFromLeads(
        (freshClient?.sending_config as Client["sending_config"] | undefined) ?? client.sending_config,
        leads,
        activeConfig.timezone,
        clock.date,
      );
      const updatedSendingConfig = recordAccountSend(baseSendingConfig, sending.id, clock.date, touchKind === "touch1");

      const { error: saveConfigError } = await admin
        .from("clients")
        .update({ campaign_config: updatedConfig, sending_config: updatedSendingConfig, updated_at: new Date().toISOString() })
        .eq("id", client.id);
      if (saveConfigError) throw new Error(`Email sent, but campaign timing could not be saved: ${saveConfigError.message}`);

      const actionMap: Record<typeof touchKind, CampaignAction> = {
        touch1: "sent_initial",
        touch2: "sent_followup",
        touch3: "sent_touch3",
        touch4: "sent_touch4",
      };
      result.push(next(actionMap[touchKind], { next_send_after: updatedConfig.next_send_after }));
    } catch (cause) {
      await admin
        .from("leads")
        .update({ send_lock_at: null })
        .eq("id", lead.id)
        .eq("client_id", client.id)
        .then(({ error: unlockError }) => {
          if (unlockError) console.error(`Could not release campaign send lock for lead ${lead.id}: ${unlockError.message}`);
        });
      result.push(next("queue_empty", { error: cause instanceof Error ? cause.message : "Gmail delivery failed." }));
    }
    } finally {
      const { data: latestLockRow } = await admin.from("clients").select("campaign_config").eq("id", client.id).maybeSingle();
      const latestCampaign = (latestLockRow?.campaign_config as Record<string, unknown> | undefined) ?? {};
      const needsUnlock = latestCampaign.drip_lock_until === lockUntil;
      const needsCronStamp = options.source === "cloud_cron" && latestCampaign.last_cloud_cron_at !== heartbeatNow;
      if (needsUnlock || needsCronStamp) {
        await admin
          .from("clients")
          .update({
            campaign_config: {
              ...latestCampaign,
              ...(needsUnlock ? { drip_lock_until: null } : {}),
              ...(needsCronStamp ? { last_cloud_cron_at: heartbeatNow, last_cloud_cron_source: "external" } : {}),
            } as CampaignConfig,
          })
          .eq("id", client.id);
      }
    }
  }

  return result;
}
