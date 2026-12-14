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
  "worth a quick", "quick 2-min", "2-min look",
];

const spamPhrases = [
  "guarantee", "100%", "risk-free", "limited time", "act now",
  "book a call", "schedule a demo", "click here", "free trial",
];

const allowedAcronyms = new Set([
  "SAAS", "GDPR", "HIPAA", "CCPA", "EMEA", "APAC", "LATAM", "ROAS", "EBITDA",
  "SOC2", "CRM", "ERP", "SDR", "BDR", "HRIS", "PLG", "ARR", "MRR", "CAC",
  "LTV", "ROI", "KPI", "OKR", "USA", "AWS", "GCP", "HTML", "JSON", "REST",
]);

const shoutyCapsWords = new Set([
  "FREE", "URGENT", "CLICK", "CASH", "SALE", "OFFER", "LIMITED", "GUARANTEED", "WINNER", "BONUS", "BUY", "HURRY",
]);

const ANGLE_MODES = [
  {
    name: "Signal-First Observation",
    style: `Open directly with 1 specific detail about their business/product/role (without "I noticed" or "I saw"), connect it to the real bottleneck they likely run into, state how <ClientCompany> helps in plain words, and ask a calm 1-line question.`,
  },
  {
    name: "Question-First Peer Hook",
    style: `Right after the greeting, open with 1 sharp, specific question about how their team handles a real bottleneck tied to their company/role, add 1 grounded sentence on how <ClientCompany> solves it, and end with a low-pressure exit.`,
  },
  {
    name: "Executive Brief (38-52 words)",
    style: `Write like a busy founder sending a crisp 2-paragraph note from their phone: 1 sharp observation + 1 plain sentence connecting <ClientCompany> to the outcome + casual short question.`,
  },
  {
    name: "Peer Proof / Outcome Angle",
    style: `Ground sentence 1 in a specific detail about their company, share 1 concrete peer outcome (only if case studies are supplied, otherwise the core mechanism), and close with a relaxed question.`,
  },
];

function pickAngle(lead: Lead, client: Client) {
  const title = (lead.job_title ?? "").toLowerCase();
  const isCLevel = /\b(ceo|founder|co-founder|cto|coo|cfo|president|owner)\b/.test(title);
  const seed = Math.abs(lead.email.split("").reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) | 0, 0));
  const pool = client.case_studies?.trim() ? ANGLE_MODES : ANGLE_MODES.slice(0, 3);
  if (isCLevel && seed % 2 === 0) return ANGLE_MODES[2];
  return pool[seed % pool.length];
}

function normalizeEmailFormatting(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\u2014/g, " - ")
    .replace(/\u2013/g, "-")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function exactWordCount(value: string) {
  return value.trim().split(/\s+/).filter(Boolean).length;
}

function hasExplicitUrl(text: string): boolean {
  if (/\b(?:https?:\/\/|www\.)\S+/i.test(text)) return true;
  if (/\b[a-z0-9-]+\.(?:com|io|ai|co|org|net|dev|app)\/\S+/i.test(text)) return true;
  return false;
}

function qualityFailures(draft: ColdEmailDraft, strictAiFormat = true) {
  const failures: string[] = [];
  const cleanBody = normalizeEmailFormatting(draft.body);
  const actualWords = exactWordCount(cleanBody);
  const followUpWords = exactWordCount(draft.follow_up_body);

  if (actualWords >= 70) failures.push(`${actualWords} body words (must be strictly under 70)`);
  if (strictAiFormat && actualWords < 28) failures.push(`${actualWords} body words (too short; target 42-62)`);
  if (strictAiFormat && !cleanBody.includes("\n\n")) failures.push("missing blank-line paragraph breaks (use \\n\\n between short paragraphs)");
  if (followUpWords > 40) failures.push(`${followUpWords} follow-up words (must be 40 or fewer)`);
  if (draft.touch3_body && exactWordCount(draft.touch3_body) > 68) failures.push("touch3_body must be 68 words or fewer");
  if (draft.touch4_body && exactWordCount(draft.touch4_body) > 40) failures.push("touch4_body must be 40 words or fewer");

  const subjectWords = exactWordCount(draft.subject);
  if (subjectWords > 6) failures.push(`${subjectWords} subject words (must be 6 or fewer)`);

  const complete = `${draft.subject}\n${cleanBody}\n${draft.follow_up_body}\n${draft.touch3_body ?? ""}\n${draft.touch4_body ?? ""}`;
  for (const phrase of bannedPhrases) {
    if (complete.toLowerCase().includes(phrase)) failures.push(`banned AI/SDR phrase "${phrase}"`);
  }
  if (complete.includes("!")) failures.push("exclamation mark (keep tone calm and peer-level)");
  if (hasExplicitUrl(complete)) failures.push("URL link");
  const allCaps = (complete.match(/\b[A-Z]{4,}\b/g) ?? []).filter(
    (word) => shoutyCapsWords.has(word) || (word.length >= 6 && !allowedAcronyms.has(word)),
  );
  if (allCaps.length) failures.push(`all-caps word "${allCaps[0]}"`);
  for (const phrase of spamPhrases) {
    if (complete.toLowerCase().includes(phrase)) failures.push(`spam trigger "${phrase}"`);
  }
  return { failures, actualWords, cleanBody };
}

export function draftGuardrailFailures(draft: ColdEmailDraft) {
  return qualityFailures(draft, false).failures;
}

function normalizeDraft(draft: ColdEmailDraft): ColdEmailDraft {
  const body = normalizeEmailFormatting(draft.body);
  return {
    ...draft,
    subject: draft.subject.replace(/\u2014/g, "-").trim(),
    body,
    follow_up_body: normalizeEmailFormatting(draft.follow_up_body),
    touch3_body: draft.touch3_body ? normalizeEmailFormatting(draft.touch3_body) : "",
    touch4_body: draft.touch4_body ? normalizeEmailFormatting(draft.touch4_body) : "",
    word_count: exactWordCount(body),
  };
}

function computeQualityScore(draft: ColdEmailDraft, research: LeadResearch): { score: number; feedback: string } {
  const words = exactWordCount(draft.body);
  const paragraphs = draft.body.split("\n\n").filter(Boolean).length;
  let score = 7;
  if (words >= 38 && words <= 64) score += 1;
  if (paragraphs >= 3 && paragraphs <= 5) score += 1;
  if (research.confidence_score >= 7 && (research.recent_signals?.length || research.verified_facts.length >= 2)) score += 1;
  return {
    score: Math.min(10, score),
    feedback: `${words}w · ${paragraphs} paragraphs · grounded in ${research.verified_facts.length} verified fact(s).`,
  };
}

export async function rewriteColdEmail(
  lead: Lead,
  client: Client,
  research: LeadResearch,
  current: ColdEmailDraft,
  instruction: string,
): Promise<ColdEmailDraft> {
  const systemPrompt = `You are a thoughtful B2B founder revising a cold email so it sounds 100% human, relaxed, and easy to reply to.
Follow the user's explicit rewrite instruction while keeping every fact accurate to the verified facts.
Rules:
- Touch 1 body MUST be strictly under 70 words (ideal 42-62), split into 3-4 short paragraphs with blank lines (\\n\\n).
- Subject: 2-4 natural lowercase/sentence-case words.
- follow_up_body (Day 3): <= 35 words.
- touch3_body (Day 7): <= 60 words.
- touch4_body (Day 14): <= 35 words.
- Never use em-dashes (—), exclamation marks (!), URLs, bullet lists, or sales jargon.`;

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

  let lastFailure = "The rewrite did not pass deliverability checks.";
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt) userPrompt += `\n\nPrevious rewrite failed: ${lastFailure}. Fix every issue while keeping Touch 1 body strictly under 70 words with \\n\\n breaks.`;
    const rawDraft = await callStructuredLLM({
      provider: "groq",
      systemPrompt,
      userPrompt,
      schema: ColdEmailDraftSchema,
      temperature: 0.65,
    });
    const draft = normalizeDraft(rawDraft);
    const { failures, actualWords } = qualityFailures(draft);
    if (!failures.length) return { ...draft, word_count: actualWords };
    lastFailure = failures.join("; ");
  }
  throw new Error(`Copywriter rewrite failed quality checks after 2 retries: ${lastFailure}`);
}

export async function generateColdEmail(lead: Lead, client: Client, research: LeadResearch): Promise<ColdEmailDraft> {
  const firstName = lead.first_name?.trim() || "there";
  const angle = pickAngle(lead, client);
  const styleGuide = angle.style.replaceAll("<ClientCompany>", client.company_name);

  const systemPrompt = `You write 1-to-1 B2B cold emails that read like a smart human peer typed them in 45 seconds — plain English, conversational, zero AI stiffness, strictly under 70 words.

Study the rhythm and natural feel of these real high-reply examples (do NOT copy their words, copy their human simplicity):

Example 1 (Signal-First):
Subject: ${firstName.toLowerCase()} - quick question
Body:
Hey ${firstName},

Saw your team is expanding mid-market onboarding at Acme while still running support manually out of shared inboxes.

We help B2B software teams turn that into automated account workflows without adding headcount.

Is fixing that even a priority this quarter?

Best,
${client.sender_name}

Example 2 (Question-First):
Subject: outbound at acme
Body:
${firstName},

Curious how you're keeping reply rates up as you scale outbound across multiple AE territories?

At ${client.company_name}, we build research-backed outreach tailored to each buyer's live triggers instead of generic sequences.

Open to seeing a 2-line sample for your team?

- ${client.sender_name}

Your selected angle for THIS lead (${angle.name}):
${styleGuide}

CRITICAL QUALITY RULES:
1. Touch 1 body MUST be strictly UNDER 70 words (sweet spot: 42-62 words), formatted with blank lines (\\n\\n) between short 1-2 line paragraphs.
2. Only mention detected tech stack if it directly connects to the client's offer — NEVER force random tech names like "Cloudflare" into an unrelated email.
3. Sound like a real human: use contractions ("you're", "we've", "it's"), plain everyday words, and never stack multiple adjectives.
4. Also write:
   - follow_up_body (Day 3): <= 32 words, casual thread bump.
   - touch3_body (Day 7): <= 58 words, a fresh angle or case study (if supplied).
   - touch4_body (Day 14): <= 32 words, calm polite breakup.
5. Hard bans: NO em-dashes (—), NO exclamation marks (!), NO URLs, NO bullet points, NO AI buzzwords ("delve", "streamline", "leverage", "optimize", "elevate", "unlock", "I noticed", "I saw", "reaching out because", "worth a quick").`;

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

  let userPrompt = basePrompt;
  let lastFailure = "The draft did not pass deliverability checks.";

  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) {
      userPrompt = `${basePrompt}\n\nPrevious draft failed: ${lastFailure}. Rewrite naturally, keep Touch 1 strictly under 70 words, and separate short paragraphs with \\n\\n.`;
    }
    const rawDraft = await callStructuredLLM({
      provider: "groq",
      systemPrompt,
      userPrompt,
      schema: ColdEmailDraftSchema,
      temperature: 0.65,
    });
    const draft = normalizeDraft(rawDraft);
    const { failures, actualWords } = qualityFailures(draft);
    if (!failures.length) {
      const quality = computeQualityScore(draft, research);
      return {
        ...draft,
        word_count: actualWords,
        critic_score: quality.score,
        critic_feedback: quality.feedback,
      };
    }
    lastFailure = failures.join("; ");
  }

  throw new Error(`Copywriter draft failed quality checks after 2 retries: ${lastFailure}`);
}
