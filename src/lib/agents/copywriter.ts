import { callStructuredLLM } from "@/lib/agents/llm";
import { ColdEmailDraftSchema, type ColdEmailDraft, type LeadResearch } from "@/lib/schemas/sdr";
import type { Client, Lead } from "@/lib/supabase/types";

const bannedPhrases = [
  "hope this finds you well", "hope you're doing well", "hope you are doing well",
  "delve", "testament", "game-changer", "game changer", "synergy", "tapestry",
  "cutting-edge", "cutting edge", "elevate", "unlock", "streamline", "leverage",
  "optimize", "reaching out because", "wanted to reach out", "just wanted to",
  "i noticed that", "i noticed", "i saw that", "i came across", "thrilled to",
  "impressed by", "big fan of", "love what you're doing", "touch base",
  "circle back", "pick your brain", "move the needle", "pain point",
  "companies like yours", "teams like yours", "at the end of the day",
  "worth a quick", "quick 2-min", "2-min look", "congrats on",
];

const spamPhrases = [
  "guarantee", "100%", "risk-free", "limited time", "act now",
  "book a call", "schedule a demo", "click here", "free trial",
];

const shoutyCapsWords = new Set([
  "FREE", "URGENT", "CLICK", "CASH", "SALE", "OFFER", "LIMITED", "GUARANTEED",
  "WINNER", "BONUS", "BUY", "HURRY", "INSTANT", "ACT", "MILLION",
]);

const ANGLE_MODES = [
  {
    name: "Signal-First Observation",
    style: `Open directly with 1 concrete detail about their company/role/trigger (without "I noticed" or "I saw"), connect it to the real bottleneck they face, explain in plain words how <ClientCompany> solves it, and end with a relaxed 1-line question.`,
  },
  {
    name: "Question-First Peer Hook",
    style: `Right after the greeting, open with 1 sharp, specific question about how their team handles a bottleneck tied to their company/role, add 1 grounded sentence on how <ClientCompany> helps, and close with a zero-pressure ask.`,
  },
  {
    name: "Founder Brief (38-50w)",
    style: `Write like a busy founder sending a crisp 2-paragraph note from their phone: 1 sharp observation + 1 plain sentence tying <ClientCompany> to the outcome + short binary question.`,
  },
  {
    name: "Peer Proof / Outcome",
    style: `Anchor sentence 1 in a concrete company detail, share 1 specific peer outcome (only if case studies are supplied, otherwise explain the practical mechanism cleanly), and ask an easy yes/no question.`,
  },
  {
    name: "2-Line Teardown Offer",
    style: `Mention 1 specific signal or focus area at their company, offer to send a custom 2-line sample/teardown rather than asking for a meeting, and close politely.`,
  },
  {
    name: "Priority Check",
    style: `Connect a factual detail from their business to a common operational tradeoff, share 1 line on how <ClientCompany> removes that friction, and ask casually if it's even on their radar right now.`,
  },
];

function pickAngle(lead: Lead, client: Client) {
  const title = (lead.job_title ?? "").toLowerCase();
  const isCLevel = /\b(ceo|founder|co-founder|cto|coo|cfo|president|owner)\b/.test(title);
  const seed = Math.abs(lead.email.split("").reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) | 0, 0));
  const pool = client.case_studies?.trim()
    ? ANGLE_MODES
    : ANGLE_MODES.filter((angle) => angle.name !== "Peer Proof / Outcome");
  if (isCLevel && seed % 3 === 0) return ANGLE_MODES[2];
  return pool[seed % pool.length];
}

function normalizeEmailFormatting(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/[\u2010\u2011\u2012\u2013]/g, "-")
    .replace(/\u2014/g, " - ")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/^[ \t]*[-*]\s+/gm, "")
    .replace(/!+/g, ".")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function ensureParagraphBreaks(text: string): string {
  const clean = normalizeEmailFormatting(text);
  if (clean.includes("\n\n")) return clean;
  const lines = clean.split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length >= 2) return lines.join("\n\n");
  return clean;
}

export function exactWordCount(value: string) {
  return value.trim().split(/\s+/).filter(Boolean).length;
}

function hasExplicitUrl(text: string): boolean {
  if (/\b(?:https?:\/\/|www\.)\S+/i.test(text)) return true;
  if (/\b[a-z0-9-]+\.(?:com|io|ai|co|org|net|dev|app)\/\S+/i.test(text)) return true;
  return false;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function maskEntityNames(text: string, entities: string[]): string {
  let masked = text;
  for (const entity of entities) {
    const clean = entity.trim();
    if (clean.length < 3) continue;
    masked = masked.replace(new RegExp(escapeRegex(clean), "gi"), " ");
  }
  return masked;
}

function hasPhraseMatch(text: string, phrase: string): boolean {
  return new RegExp(`(?<![a-z0-9])${escapeRegex(phrase)}(?![a-z0-9])`, "i").test(text);
}

type GuardrailContext = {
  leadCompany?: string | null;
  leadDomain?: string | null;
  clientCompany?: string | null;
  hasCaseStudies?: boolean;
};

const FAKE_OUTCOME_RE = /\b(we helped|we've helped|helped a\b|helped several|our clients|clients see|other [a-z-]+ teams|booked \d+|lift(?:ed)? (?:reply|meeting|booked)|double[d]?|triple[d]?|case study|\d+%\s*(?:more|higher|lift|increase|boost))/i;

function qualityFailures(draft: ColdEmailDraft, strictAiFormat = true, context?: GuardrailContext) {
  const failures: string[] = [];
  const cleanBody = ensureParagraphBreaks(draft.body);
  const actualWords = exactWordCount(cleanBody);
  const followUpWords = exactWordCount(draft.follow_up_body);

  if (actualWords >= 70) failures.push(`${actualWords} body words (must be strictly under 70)`);
  if (strictAiFormat && actualWords < 26) failures.push(`${actualWords} body words (too short; target 40-62)`);
  if (strictAiFormat && !cleanBody.includes("\n\n")) failures.push("missing blank-line paragraph breaks (use \\n\\n between short paragraphs)");
  if (followUpWords > 40) failures.push(`${followUpWords} follow-up words (must be 40 or fewer)`);
  if (draft.touch3_body && exactWordCount(draft.touch3_body) > 68) failures.push("touch3_body must be 68 words or fewer");
  if (draft.touch4_body && exactWordCount(draft.touch4_body) > 40) failures.push("touch4_body must be 40 words or fewer");

  const subjectWords = exactWordCount(draft.subject);
  if (subjectWords > 6) failures.push(`${subjectWords} subject words (must be 6 or fewer)`);
  if (strictAiFormat && /\bquick question\b/i.test(draft.subject)) failures.push(`overused subject template "quick question" (use a specific 2-4 word topic instead)`);

  const complete = `${draft.subject}\n${cleanBody}\n${draft.follow_up_body}\n${draft.touch3_body ?? ""}\n${draft.touch4_body ?? ""}`;
  const entitiesToMask = [context?.leadCompany ?? "", context?.leadDomain ?? "", context?.clientCompany ?? ""].filter(Boolean);
  const textWithoutEntityNames = maskEntityNames(complete, entitiesToMask);

  for (const phrase of bannedPhrases) {
    if (hasPhraseMatch(textWithoutEntityNames, phrase)) failures.push(`banned AI/SDR phrase "${phrase}"`);
  }
  if (hasExplicitUrl(complete)) failures.push("URL link");

  const capsRun = textWithoutEntityNames.match(/\b[A-Z]{2,}(?:\s+[A-Z]{2,}){2,}\b/);
  if (capsRun) failures.push(`shouty all-caps phrase "${capsRun[0]}"`);

  const shoutyWord = (textWithoutEntityNames.match(/\b[A-Z]{3,}\b/g) ?? []).find((word) => shoutyCapsWords.has(word));
  if (shoutyWord) failures.push(`spammy all-caps word "${shoutyWord}"`);

  for (const phrase of spamPhrases) {
    if (hasPhraseMatch(textWithoutEntityNames, phrase)) failures.push(`spam trigger "${phrase}"`);
  }
  if (context?.hasCaseStudies === false) {
    const fakeMatch = textWithoutEntityNames.match(FAKE_OUTCOME_RE);
    if (fakeMatch) {
      failures.push(`unverified outcome claim "${fakeMatch[0]}" (no case studies were supplied — use a 2-line sample or workflow angle instead)`);
    }
  }
  return { failures, actualWords, cleanBody };
}

export function draftGuardrailFailures(draft: ColdEmailDraft, context?: GuardrailContext) {
  return qualityFailures(draft, false, context).failures;
}

function normalizeDraft(draft: ColdEmailDraft): ColdEmailDraft {
  const body = ensureParagraphBreaks(draft.body);
  return {
    ...draft,
    subject: draft.subject
      .replace(/[\u2010\u2011\u2012\u2013\u2014]/g, "-")
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/!+/g, "")
      .trim(),
    body,
    follow_up_body: normalizeEmailFormatting(draft.follow_up_body),
    touch3_body: draft.touch3_body ? ensureParagraphBreaks(draft.touch3_body) : "",
    touch4_body: draft.touch4_body ? normalizeEmailFormatting(draft.touch4_body) : "",
    word_count: exactWordCount(body),
  };
}

function computeQualityAndDeliverability(draft: ColdEmailDraft, research: LeadResearch) {
  const words = exactWordCount(draft.body);
  const paragraphs = draft.body.split("\n\n").filter(Boolean).length;
  const hasQuestion = draft.body.includes("?");
  let criticScore = 7;
  if (words >= 38 && words <= 62) criticScore += 1;
  if (paragraphs >= 3 && paragraphs <= 5) criticScore += 1;
  if (research.confidence_score >= 7 && (research.recent_signals?.length || research.verified_facts.length >= 2)) criticScore += 1;

  let deliverabilityScore = 88;
  if (words <= 65) deliverabilityScore += 4;
  if (exactWordCount(draft.subject) <= 4) deliverabilityScore += 4;
  if (hasQuestion) deliverabilityScore += 4;

  return {
    score: Math.min(10, criticScore),
    deliverability_score: Math.min(100, deliverabilityScore),
    feedback: `${words}w · ${paragraphs} paragraphs · ${Math.min(100, deliverabilityScore)}/100 spam-safe · grounded in ${research.verified_facts.length} verified fact(s).`,
  };
}

export async function rewriteColdEmail(
  lead: Lead,
  client: Client,
  research: LeadResearch,
  current: ColdEmailDraft,
  instruction: string,
): Promise<ColdEmailDraft> {
  const hasCaseStudies = Boolean(client.case_studies?.trim());
  const touch3Instruction = hasCaseStudies
    ? "- touch3_body (Day 7): <= 60 words, a fresh angle or proof strictly from the supplied Case studies."
    : "- touch3_body (Day 7): <= 60 words, offer a fresh 2-line sample/workflow angle — NEVER invent past client metrics, percentages, or meeting numbers (none were supplied).";

  const systemPrompt = `You are a thoughtful B2B founder revising a cold email so it sounds 100% human, relaxed, and easy to reply to.
Follow the user's explicit rewrite instruction while keeping every fact accurate to the verified facts.
Rules:
- Touch 1 body MUST be strictly under 70 words (ideal 40-62), split into 3-4 short paragraphs with blank lines (\\n\\n).
- Subject: 2-4 natural lowercase/sentence-case words.
- follow_up_body (Day 3): <= 35 words.
${touch3Instruction}
- touch4_body (Day 14): <= 35 words.
- Hard bans: NO em-dashes (—), NO exclamation marks (!), NO URLs, NO bullet lists, NO shouty ALL-CAPS promo words ("FREE", "URGENT", "BUY", "OFFER", "LIMITED"), NO AI fluff ("delve", "streamline", "leverage", "optimize", "elevate", "unlock", "synergy", "I noticed", "I saw"), and NO spam triggers ("free trial", "guarantee", "100%", "risk-free", "limited time", "act now", "book a call", "schedule a demo", "click here").`;

  let userPrompt = `User instruction: ${instruction}

Current subject: ${current.subject}
Current body:
${current.body}
Current Day-3 follow-up:
${current.follow_up_body}
Current Day-7 touch 3:
${current.touch3_body || "(none)"}
Current Day-14 touch 4:
${current.touch4_body || "(none)"}

Lead: ${[lead.first_name, lead.last_name].filter(Boolean).join(" ")} · ${lead.job_title || ""} at ${lead.company_name || lead.company_domain || ""}
Client: ${client.name} (${client.company_name})
Sender: ${client.sender_name}
Client offer: ${client.offer_description}
ICP pain points: ${client.icp_pain_points}
Case studies: ${client.case_studies || "None supplied"}
Tone: ${client.tone_guidelines || "Natural, concise, human peer-to-peer"}
Verified facts:
${research.verified_facts.join("\n")}`;

  const context: GuardrailContext = {
    leadCompany: lead.company_name,
    leadDomain: lead.company_domain,
    clientCompany: client.company_name,
    hasCaseStudies,
  };

  let lastFailure = "The rewrite did not pass deliverability checks.";
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt) userPrompt += `\n\nPrevious rewrite failed: ${lastFailure}. Fix every issue while keeping Touch 1 body strictly under 70 words with \\n\\n breaks.`;
    const rawDraft = await callStructuredLLM({
      provider: "groq",
      systemPrompt,
      userPrompt,
      schema: ColdEmailDraftSchema,
      temperature: 0.6,
    });
    const draft = normalizeDraft(rawDraft);
    const { failures, actualWords } = qualityFailures(draft, true, context);
    if (!failures.length) {
      const scores = computeQualityAndDeliverability(draft, research);
      return {
        ...draft,
        word_count: actualWords,
        deliverability_score: scores.deliverability_score,
        critic_score: scores.score,
        critic_feedback: scores.feedback,
      };
    }
    lastFailure = failures.join("; ");
  }
  throw new Error(`Copywriter rewrite failed quality checks after 2 retries: ${lastFailure}`);
}

export async function generateColdEmail(lead: Lead, client: Client, research: LeadResearch): Promise<ColdEmailDraft> {
  const firstName = lead.first_name?.trim() || "there";
  const angle = pickAngle(lead, client);
  const styleGuide = angle.style.replaceAll("<ClientCompany>", client.company_name);
  const hasCaseStudies = Boolean(client.case_studies?.trim());
  const touch3Rule = hasCaseStudies
    ? "   - touch3_body (Day 7): <= 58 words, a fresh angle or real outcome strictly from the supplied Case studies."
    : "   - touch3_body (Day 7): <= 58 words, offer a fresh 2-line sample/teardown or alternative workflow angle tailored to their company — STRICTLY FORBIDDEN to claim past clients, percentages (30%, 2x), or booked meeting numbers since no case studies were supplied.";

  const systemPrompt = `You write 1-to-1 B2B cold emails that read like a smart human peer typed them in 45 seconds — plain English, conversational, zero AI stiffness, strictly under 70 words.

Study the rhythm and natural feel of these high-reply emails (NEVER copy words or subject patterns, match human simplicity):

Example 1 (Signal-First):
Subject: mid-market onboarding at acme
Body:
Hey ${firstName},

Saw your team is expanding mid-market onboarding at Acme while still running support manually out of shared inboxes.

We help B2B software teams turn that into automated account workflows without adding headcount.

Is fixing that even a priority this quarter?

Best,
${client.sender_name}

Example 2 (Teardown Offer):
Subject: ${firstName.toLowerCase()} / aes territory plan
Body:
${firstName},

Looks like Acme is hiring AEs across two new regions right now. Usually that creates reply-rate drift before messaging catches up.

At ${client.company_name}, we build live trigger-based outbound without manual SDR prep.

Want me to send a 2-line sample tailored to your pipeline?

- ${client.sender_name}

Your selected angle for THIS lead (${angle.name}):
${styleGuide}

CRITICAL QUALITY RULES:
1. Touch 1 body MUST be strictly UNDER 70 words (sweet spot: 40-60 words), split into 3-4 short paragraphs with blank lines (\\n\\n).
2. Subject MUST be 2-4 words specific to their role/company trigger in plain lowercase or sentence case — NEVER use generic "quick question" subjects.
3. Only mention detected tech stack if it directly connects to the client's offer — NEVER force random tech names.
4. Sound like a real human: use contractions ("you're", "we've", "it's"), plain ASCII punctuation, and never stack adjectives.
5. Also write:
   - follow_up_body (Day 3): <= 32 words, casual thread bump.
${touch3Rule}
   - touch4_body (Day 14): <= 32 words, calm polite breakup.
6. HARD BANS (NEVER use any of these words/phrases):
   - No em-dashes (—), no exclamation marks (!), no URLs, no markdown bold, no bullet lists.
   - No AI cliches: "delve", "streamline", "leverage", "optimize", "elevate", "unlock", "synergy", "game-changer", "congrats on", "I noticed", "I saw", "I came across", "reaching out because", "worth a quick", "touch base", "circle back", "companies like yours".
   - If client offer mentions a trial or guarantee, write "5-day pilot" or "100-lead test" instead — NEVER write "free trial", "guarantee", "100%", "risk-free", "limited time", "act now", "book a call", "schedule a demo", or "click here".
   - No shouty all-caps promo words like "FREE", "URGENT", "BUY", "OFFER".`;

  const basePrompt = `Lead: ${[lead.first_name, lead.last_name].filter(Boolean).join(" ")}
Role: ${lead.job_title || "Unknown"}
Company: ${lead.company_name || lead.company_domain || "Unknown"}
Sender sign-off: ${client.sender_name}
Client company: ${client.company_name}
Client offer: ${client.offer_description}
ICP pain points: ${client.icp_pain_points}
Case studies: ${client.case_studies || "None supplied"}
Tone guidelines: ${client.tone_guidelines || "Natural, calm, peer-to-peer"}
Tech stack (use ONLY if relevant to offer): ${research.detected_tech_stack?.join(", ") || "None"}
Recent 90-day signals: ${research.recent_signals?.join(" | ") || "None"}
Personalization hook: ${research.personalization_hook}
Pain angle: ${research.pain_angle}
Verified facts:
${research.verified_facts.map((fact) => `- ${fact}`).join("\n")}`;

  const context: GuardrailContext = {
    leadCompany: lead.company_name,
    leadDomain: lead.company_domain,
    clientCompany: client.company_name,
    hasCaseStudies,
  };

  let userPrompt = basePrompt;
  let lastFailure = "The draft did not pass deliverability checks.";

  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) {
      userPrompt = `${basePrompt}\n\nPrevious draft failed: ${lastFailure}. Fix every issue naturally, avoid spam triggers ("free trial", "book a call", etc.), keep Touch 1 under 70 words, and separate paragraphs with \\n\\n.`;
    }
    const rawDraft = await callStructuredLLM({
      provider: "groq",
      systemPrompt,
      userPrompt,
      schema: ColdEmailDraftSchema,
      temperature: attempt === 0 ? 0.65 : 0.45,
    });
    const draft = normalizeDraft(rawDraft);
    const { failures, actualWords } = qualityFailures(draft, true, context);
    if (!failures.length) {
      const quality = computeQualityAndDeliverability(draft, research);
      return {
        ...draft,
        word_count: actualWords,
        email_angle: angle.name,
        deliverability_score: quality.deliverability_score,
        critic_score: quality.score,
        critic_feedback: quality.feedback,
      };
    }
    lastFailure = failures.join("; ");
  }

  throw new Error(`Copywriter draft failed quality checks after 2 retries: ${lastFailure}`);
}
