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

const FAKE_OUTCOME_RE = /\b(we helped|we've helped|helped a\b|helped several|our clients|clients see|other [a-z-]+ teams|booked \d+|lift(?:ed)? (?:reply|meeting|booked)|double[d]?|triple[d]?|case study|\d+%\s*(?:more|higher|lift|increase|boost))/i;
const PILOT_PHRASE_RE = /\b(100[- ]lead|5[- ]day|five[- ]day|pay 0|pay nothing|owe us nothing|0 replies|zero replies)\b/i;

type OfferLens = {
  name: string;
  forbidPilot: boolean;
  style: string;
};

const OFFER_LENSES: OfferLens[] = [
  {
    name: "Signal Sample & Vertical Pull",
    forbidPilot: true,
    style: `1. Greeting + Research Line: Open with 1 sharp, specific fact about their product, launch, or market push (no "I noticed" or "Congrats on").
2. Hook: Name the exact outbound tension that creates for their sales leaders (e.g., generic SDR cadences missing active buyer timing in a technical market).
3. Value Body: Explain concisely how <ClientCompany> turns live buyer signals into bespoke 1-to-1 campaigns that book executive meetings.
4. CTA + Sign-off: Ask if they'd like to see 2 researched buyer triggers + sample messaging built for their ICP, then sign off cleanly ("Best,\\n<Sender>").`,
  },
  {
    name: "AE Leverage & Pipeline Focus",
    forbidPilot: true,
    style: `1. Greeting + Research Line: Reference 1 concrete business or hiring signal from their company research.
2. Hook: Point out the real tradeoff - senior reps and sales leadership losing selling hours to manual list building and follow-up churn.
3. Value Body: State clearly how <ClientCompany> runs the entire account-research and tailored outbound engine end-to-end so their AEs only step into qualified conversations.
4. CTA + Sign-off: Ask a calm executive priority question about how they're thinking about pipeline coverage this quarter, followed by a clean signature.`,
  },
  {
    name: "Trigger Playbook Breakdown",
    forbidPilot: true,
    style: `1. Greeting + Research Line: Spotlight 1 strategic initiative (integration, expansion, enterprise push, or tech adoption) found in research.
2. Hook: Connect it directly to why buyer relevance - not volume - decides reply rates when targeting senior US decision-makers.
3. Value Body: Share how <ClientCompany> builds trigger-led outbound sequences tailored to each account's real context rather than static templates.
4. CTA + Sign-off: Offer to send a brief 2-email breakdown tailored to their vertical, ending with a clean signature.`,
  },
  {
    name: "Executive Peer Outcome",
    forbidPilot: true,
    style: `1. Greeting + Research Line: Open directly with a thoughtful observation on their GTM motion or product positioning.
2. Hook: Connect it to the bottleneck of building consistent top-of-funnel enterprise demos without adding SDR headcount.
3. Value Body: Position <ClientCompany> cleanly as a done-for-you signal-led outbound partner (cite supplied case studies ONLY if provided, otherwise focus on the mechanism).
4. CTA + Sign-off: Ask a low-friction yes/no question to gauge interest, followed by a clean signature.`,
  },
  {
    name: "Selective Risk-Reversed Pilot",
    forbidPilot: false,
    style: `1. Greeting + Research Line: Ground line 1 in a concrete verified detail about their company/role.
2. Hook: Connect that detail to the challenge of scaling high-intent outbound without diluting brand trust.
3. Value Body: Explain how <ClientCompany> handles deep prospect research and tailored multi-touch sequences, and offer a focused 100-lead pilot so they can judge reply quality firsthand (without using spam words like "free trial" or "guarantee").
4. CTA + Sign-off: Ask calmly if testing that on one segment makes sense, then close with a clean signature.`,
  },
];

function pickOfferLens(lead: Lead, client: Client): OfferLens {
  const title = (lead.job_title ?? "").toLowerCase();
  const isCLevel = /\b(ceo|founder|co-founder|cto|coo|cfo|president|owner|cro)\b/.test(title);
  const seed = Math.abs(lead.email.split("").reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) | 0, 0));
  // Keep risk-reversed pilot selective (~15% of leads, avoid on C-suite where consultative angles convert better).
  if (!isCLevel && seed % 7 === 0) return OFFER_LENSES[4];
  const consultativePool = client.case_studies?.trim()
    ? OFFER_LENSES.slice(0, 4)
    : OFFER_LENSES.slice(0, 3);
  return consultativePool[seed % consultativePool.length];
}

function sanitizeOfferDescription(offer: string, allowPilot: boolean): string {
  if (allowPilot) return offer;
  const cleanedLines = offer
    .split(/\r?\n/)
    .filter((line) => !/\b(5[- ]?days?|100[- ]?leads?|free trial|pay 0|0 replies|zero replies)\b/i.test(line));
  const merged = cleanedLines.join("\n").trim();
  return merged || "We build deep-researched, 1-to-1 outbound campaigns for B2B teams so reps spend time strictly on qualified sales conversations.";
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

function hasCleanSignOff(body: string, senderName?: string | null): boolean {
  const tail = body.trim().split(/\n/).slice(-2).join("\n");
  if (senderName?.trim() && tail.toLowerCase().includes(senderName.trim().toLowerCase())) return true;
  return /\b(best|regards|thanks|cheers)\b/i.test(tail);
}

type GuardrailContext = {
  leadCompany?: string | null;
  leadDomain?: string | null;
  clientCompany?: string | null;
  senderName?: string | null;
  hasCaseStudies?: boolean;
  forbidPilot?: boolean;
};

function qualityFailures(draft: ColdEmailDraft, strictAiFormat = true, context?: GuardrailContext) {
  const failures: string[] = [];
  const cleanBody = ensureParagraphBreaks(draft.body);
  const actualWords = exactWordCount(cleanBody);
  const followUpWords = exactWordCount(draft.follow_up_body);
  const paragraphs = cleanBody.split("\n\n").filter(Boolean).length;

  if (actualWords >= 96) failures.push(`${actualWords} body words (must be under 95)`);
  if (strictAiFormat && actualWords < 50) failures.push(`${actualWords} body words (too short/chat-like; write 58-84 words covering Research -> Hook -> Value -> CTA + Sign-off)`);
  if (strictAiFormat && paragraphs < 4) failures.push(`only ${paragraphs} paragraph blocks (use Greeting + Research + Hook/Value + CTA + Sign-off separated by \\n\\n)`);
  if (strictAiFormat && !hasCleanSignOff(cleanBody, context?.senderName)) failures.push("missing proper email sign-off (e.g. Best,\\n<Sender Name>)");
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
  if (context?.forbidPilot) {
    const pilotMatch = complete.match(PILOT_PHRASE_RE);
    if (pilotMatch) {
      failures.push(`forbidden repetitive pilot/trial phrase "${pilotMatch[0]}" (for this lead angle, pitch strategic value or a researched sample instead)`);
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
  if (words >= 55 && words <= 88) criticScore += 1;
  if (paragraphs >= 4 && paragraphs <= 6) criticScore += 1;
  if (research.confidence_score >= 7 && (research.recent_signals?.length || research.verified_facts.length >= 2)) criticScore += 1;

  let deliverabilityScore = 88;
  if (words <= 90) deliverabilityScore += 4;
  if (exactWordCount(draft.subject) <= 4) deliverabilityScore += 4;
  if (hasQuestion) deliverabilityScore += 4;

  return {
    score: Math.min(10, criticScore),
    deliverability_score: Math.min(100, deliverabilityScore),
    feedback: `${words}w · ${paragraphs} blocks · ${Math.min(100, deliverabilityScore)}/100 spam-safe · grounded in ${research.verified_facts.length} verified fact(s).`,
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

  const systemPrompt = `You are a senior B2B revenue strategist revising an outbound email so it reads with executive polish, sharp research specificity, and zero AI stiffness.
Follow the user's explicit rewrite instruction while keeping every fact accurate to the verified facts.
Structure & Rules:
- Touch 1 body MUST be 58-88 words (strictly < 95 words), formatted cleanly in 4-5 short blocks separated by blank lines (\\n\\n): Greeting -> Research Insight -> Pain Hook + Value Body -> Crisp CTA -> Sign-off ("Best,\\n${client.sender_name}").
- Subject: 2-4 specific lowercase/sentence-case words (NEVER "quick question").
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
Tone: ${client.tone_guidelines || "Executive, insightful, concise, peer-to-peer"}
Verified facts:
${research.verified_facts.join("\n")}`;

  const context: GuardrailContext = {
    leadCompany: lead.company_name,
    leadDomain: lead.company_domain,
    clientCompany: client.company_name,
    senderName: client.sender_name,
    hasCaseStudies,
  };

  let lastFailure = "The rewrite did not pass deliverability checks.";
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt) userPrompt += `\n\nPrevious rewrite failed: ${lastFailure}. Fix every issue while keeping the clean 4-beat executive format (58-88 words) + sign-off.`;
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
  const lens = pickOfferLens(lead, client);
  const styleGuide = lens.style
    .replaceAll("<ClientCompany>", client.company_name)
    .replaceAll("<Sender>", client.sender_name);
  const hasCaseStudies = Boolean(client.case_studies?.trim());
  const sanitizedOffer = sanitizeOfferDescription(client.offer_description, !lens.forbidPilot);

  const touch3Rule = hasCaseStudies
    ? "   - touch3_body (Day 7): <= 58 words, a fresh angle or real outcome strictly from the supplied Case studies."
    : "   - touch3_body (Day 7): <= 58 words, offer a fresh 2-line sample/teardown or alternative workflow angle tailored to their company — STRICTLY FORBIDDEN to claim past clients, percentages (30%, 2x), or booked meeting numbers since no case studies were supplied.";

  const systemPrompt = `You write high-converting, executive-level B2B cold emails for senior decision-makers (VPs, CROs, Founders).
Your emails NEVER look like casual 2-line chat texts AND NEVER look like bloated sales templates. Every Touch 1 follows a crisp, authoritative 4-beat email architecture (58-84 words) that signals real account research and commercial judgment.

Study the executive clarity and 4-beat pacing of these top-1% US outbound emails (NEVER copy words, match their sharp commercial voice):

Example A (Signal Sample Pull):
Subject: mid-market pipeline at acme
Body:
Hey ${firstName},

Read through Acme's Q4 enterprise push into healthcare logistics - expanding territory coverage that fast usually puts heavy strain on top-of-funnel messaging.

When AEs end up pulling their own accounts or relying on static cadences, qualified demo flow stalls right as quota targets climb.

At ${client.company_name}, we pair deep account research with signal-led outbound so your reps step straight into relevant buyer conversations.

Worth sending over 2 researched prospect triggers we spotted in your vertical this week?

Best,
${client.sender_name}

Example B (AE Leverage):
Subject: outbound leverage for ${firstName.toLowerCase()}
Body:
Hey ${firstName},

Following Acme's recent HubSpot integration rollout, keeping outbound sequences aligned to real buyer timing across new regions gets tough fast.

${client.company_name} handles the full account-research and tailored follow-up layer behind the scenes, letting your sales team stay strictly focused on closing active pipeline.

How are you balancing personalized outreach against territory scale heading into next quarter?

Best,
${client.sender_name}

MANDATORY 4-BEAT STRUCTURE FOR THIS LEAD (${lens.name}):
${styleGuide}

CRITICAL QUALITY RULES:
1. Touch 1 body MUST be 58-84 words (hard limits: >= 50 and < 95 words), cleanly spaced into 5 blocks separated by blank lines (\\n\\n): Greeting -> Research Line -> Hook & Value Body -> Sharp CTA -> Sign-off ("Best,\\n${client.sender_name}").
2. Never send an abrupt 2-3 line SMS-style note without clear Research -> Hook -> Value -> CTA flow and a proper email signature.
3. Subject MUST be 2-4 specific lowercase/sentence-case words tied to their company/role — NEVER write "quick question".
4. Sound sharp, credible, and human: plain ASCII punctuation, natural phrasing, zero fluffy adjectives or buzzwords.
5. Also write:
   - follow_up_body (Day 3): <= 32 words, crisp professional nudge referencing your note.
${touch3Rule}
   - touch4_body (Day 14): <= 32 words, polite, high-status closing loop.
6. HARD BANS:
   - No em-dashes (—), no exclamation marks (!), no URLs, no markdown bold, no bullet points.
   - No AI cliches: "delve", "streamline", "leverage", "optimize", "elevate", "unlock", "synergy", "game-changer", "congrats on", "I noticed", "I saw", "I came across", "reaching out because", "worth a quick", "touch base", "circle back", "companies like yours".
   - No spam triggers: "free trial", "guarantee", "100%", "risk-free", "limited time", "act now", "book a call", "schedule a demo", "click here".
   - ${lens.forbidPilot ? `IMPORTANT FOR THIS LEAD: DO NOT mention "100 leads", "5-day", "pilot", or "pay nothing" — position strictly on strategic value and bespoke researched outreach!` : `You may reference a small focused 100-lead pilot cleanly if natural (never say "free trial" or "guarantee").`}`;

  const basePrompt = `Lead: ${[lead.first_name, lead.last_name].filter(Boolean).join(" ")}
Role: ${lead.job_title || "Unknown"}
Company: ${lead.company_name || lead.company_domain || "Unknown"}
Sender sign-off: ${client.sender_name}
Client company: ${client.company_name}
Client offer positioning: ${sanitizedOffer}
ICP pain points: ${client.icp_pain_points}
Case studies: ${client.case_studies || "None supplied"}
Tone guidelines: ${client.tone_guidelines || "Executive, insightful, natural, peer-to-peer"}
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
    senderName: client.sender_name,
    hasCaseStudies,
    forbidPilot: lens.forbidPilot,
  };

  let userPrompt = basePrompt;
  let lastFailure = "The draft did not pass deliverability checks.";

  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) {
      userPrompt = `${basePrompt}\n\nPrevious draft failed: ${lastFailure}. Rewrite cleanly following Greeting -> Research -> Hook & Value -> CTA -> Sign-off ("Best,\\n${client.sender_name}") in 58-84 words with \\n\\n breaks.`;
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
        email_angle: lens.name,
        deliverability_score: quality.deliverability_score,
        critic_score: quality.score,
        critic_feedback: quality.feedback,
      };
    }
    lastFailure = failures.join("; ");
  }

  throw new Error(`Copywriter draft failed quality checks after 2 retries: ${lastFailure}`);
}
