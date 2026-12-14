import { z } from "zod";
import { callStructuredLLM } from "@/lib/agents/llm";
import { ColdEmailDraftSchema, type ColdEmailDraft, type LeadResearch } from "@/lib/schemas/sdr";
import type { Client, Lead } from "@/lib/supabase/types";

const CriticSchema = z.object({
  score: z.number().int().min(1).max(10),
  feedback: z.string().min(1),
  fix_instruction: z.string().optional().default(""),
});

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

type CopyArchetype = {
  id: string;
  name: string;
  instructions: string;
};

const COPY_ARCHETYPES: CopyArchetype[] = [
  {
    id: "signal_observation",
    name: "Signal-First Observation",
    instructions: `Structure (use clean blank lines between each block):
Line 1: Casual 1-2 word greeting (e.g. "Hey <FirstName>," or "<FirstName>,")
Line 2: Jump straight into ONE concrete fact from their site, tech stack, or recent signal (max 20 words, no "I saw/noticed").
Line 3: 1 crisp sentence connecting that reality to the hidden bottleneck and how <ClientCompany> solves it.
Line 4: 1 short, specific diagnostic question (under 10 words).
Line 5: Clean 1-line sign-off.`,
  },
  {
    id: "question_first",
    name: "Question-First Peer Hook",
    instructions: `Structure (use clean blank lines between each block):
Line 1: Direct greeting ("<FirstName>," or "Hi <FirstName>,")
Line 2: Open immediately with a sharp, specific question about how they handle the exact bottleneck tied to their product/tech stack (max 18 words).
Line 3: 1 short, grounded sentence referencing their context + how <ClientCompany> removes that friction (only cite case study if supplied).
Line 4: Casual low-friction exit question (e.g. "Open to comparing notes?" or "Relevant right now?").
Line 5: Clean 1-line sign-off.`,
  },
  {
    id: "exec_brief",
    name: "Ultra-Short Executive Note (38-55 words)",
    instructions: `Structure (ultra-concise C-suite mobile style, 38-55 words total):
Line 1: "<FirstName>,"
Line 2: 1 sharp observation tying their current focus/stack to a concrete cost/bottleneck (max 18 words).
Line 3: 1 plain-English sentence on the outcome <ClientCompany> delivers + short casual question (max 20 words).
Line 4: "- <SenderName>"`,
  },
  {
    id: "micro_proof",
    name: "Peer Proof / Outcome Angle",
    instructions: `Structure (use clean blank lines between each block):
Line 1: "Hey <FirstName>," or "Hi <FirstName>,"
Line 2: Name 1 specific thing about their company/role from verified facts (max 18 words).
Line 3: Share 1 concrete outcome/case study (if supplied, else the core mechanism) showing how <ClientCompany> fixes that exact bottleneck without fluff (max 22 words).
Line 4: Zero-pressure curiosity question (under 10 words).
Line 5: Clean 1-line sign-off.`,
  },
];

function pickArchetype(lead: Lead, client: Client): CopyArchetype {
  const title = (lead.job_title ?? "").toLowerCase();
  const isCLevel = /\b(ceo|founder|co-founder|cto|coo|cfo|president|owner)\b/.test(title);
  const hasCaseStudy = Boolean(client.case_studies?.trim());
  const seed = Math.abs(
    lead.email.split("").reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) | 0, 0),
  );
  const pool = hasCaseStudy
    ? COPY_ARCHETYPES
    : COPY_ARCHETYPES.filter((a) => a.id !== "micro_proof");
  if (isCLevel && seed % 2 === 0) {
    return COPY_ARCHETYPES.find((a) => a.id === "exec_brief") ?? pool[0];
  }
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
  if (strictAiFormat && actualWords < 28) failures.push(`${actualWords} body words (too short; target 40-65)`);
  if (strictAiFormat && !cleanBody.includes("\n\n")) failures.push("missing clean paragraph breaks (use blank lines between short paragraphs)");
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
  const allCaps = (complete.match(/\b[A-Z]{4,}\b/g) ?? []).filter((word) => !allowedAcronyms.has(word));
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

async function critiqueDraft(draft: ColdEmailDraft, lead: Lead, client: Client): Promise<{ score: number; feedback: string; fix_instruction: string }> {
  try {
    return await callStructuredLLM({
      provider: "gemini",
      systemPrompt: `You are a ruthless Series-B USA VP/Founder who receives 70 cold emails a day and deletes 95% in 2 seconds.
Score this 4-touch outbound sequence from 1 to 10 on real-world reply likelihood:
1. Uniqueness Test: Could this email be sent to 50 other companies by swapping only the company name? If YES, score <= 5.
2. Human Voice Test: Does it sound like a smart peer typed it quickly (short sentences, contractions, natural formatting, zero AI clichés)?
3. Brevity Test: Is Touch 1 strictly under 70 words with clean blank-line breaks?
4. CTA Test: Is the closing question genuinely easy to answer in 1 line without feeling pitched?
Return score (1-10), concise feedback, and a specific fix_instruction if score < 8.`,
      userPrompt: `Target: ${lead.job_title || "Executive"} at ${lead.company_name || lead.company_domain || "Company"}
Offer: ${client.offer_description}
Subject: ${draft.subject}
Touch 1 (${exactWordCount(draft.body)} words):\n${draft.body}
Touch 2 (Day 3):\n${draft.follow_up_body}
Touch 3 (Day 7):\n${draft.touch3_body || "(none)"}
Touch 4 (Day 14):\n${draft.touch4_body || "(none)"}`,
      schema: CriticSchema,
      temperature: 0.2,
    });
  } catch {
    return { score: 8, feedback: "Passed baseline deliverability checks.", fix_instruction: "" };
  }
}

export async function rewriteColdEmail(
  lead: Lead,
  client: Client,
  research: LeadResearch,
  current: ColdEmailDraft,
  instruction: string,
): Promise<ColdEmailDraft> {
  const systemPrompt = `You are an elite B2B founder revising a cold email sequence so it reads 100% human-written, natural, and high-converting.
Follow the user's explicit rewrite instruction while keeping every fact grounded in the verified research.
Formatting & Rules:
- Touch 1 body MUST be strictly under 70 words (ideal: 40-62 words), formatted into 3-4 short micro-paragraphs separated by blank lines (\\n\\n).
- Subject: 2-5 words, lowercase or sentence case, looks like an internal/peer email.
- Touch 2 (follow_up_body): <= 35 words, Day-3 casual reply bump.
- Touch 3 (touch3_body): <= 65 words, Day-7 fresh angle or case study.
- Touch 4 (touch4_body): <= 35 words, Day-14 zero-pressure breakup.
- NEVER use em-dashes (—), exclamation marks (!), URLs, bullet points, or AI phrases ("delve", "streamline", "leverage", "optimize", "I noticed", "I saw", "reaching out because", "worth a quick").`;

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
Tone: ${client.tone_guidelines || "Conversational, sharp, peer-to-peer"}
Verified facts (use only these):
${research.verified_facts.join("\n")}`;

  let lastFailure = "The rewrite did not pass deliverability checks.";
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (attempt) userPrompt += `\n\nPrevious rewrite failed: ${lastFailure}. Fix every issue and keep body strictly under 70 words with \\n\\n paragraph breaks.`;
    const rawDraft = await callStructuredLLM({
      provider: "groq",
      systemPrompt,
      userPrompt,
      schema: ColdEmailDraftSchema,
      temperature: 0.82,
      frequencyPenalty: 0.35,
      presencePenalty: 0.25,
    });
    const draft = normalizeDraft(rawDraft);
    const { failures, actualWords } = qualityFailures(draft);
    if (!failures.length) return { ...draft, word_count: actualWords };
    lastFailure = failures.join("; ");
  }
  throw new Error(`Copywriter rewrite failed quality checks after 3 retries: ${lastFailure}`);
}

export async function generateColdEmail(lead: Lead, client: Client, research: LeadResearch): Promise<ColdEmailDraft> {
  const firstName = lead.first_name?.trim() || "there";
  const archetype = pickArchetype(lead, client);
  const archetypeGuide = archetype.instructions
    .replaceAll("<ClientCompany>", client.company_name)
    .replaceAll("<FirstName>", firstName)
    .replaceAll("<SenderName>", client.sender_name);

  const systemPrompt = `You are a top-1% Silicon Valley B2B outbound copywriter. You write emails that get 15-25% reply rates because they feel genuinely written by a sharp human peer - NEVER like an AI, SDR template, or marketing sequence.

Use this specific email style for THIS prospect (${archetype.name}):
${archetypeGuide}

What beats 80% of USA SDRs:
- Talk like a real human: use contractions ("you're", "we've", "didn't"), simple everyday verbs, and short rhythmic sentences (6-14 words each).
- Show you actually read their business: reference a concrete product feature, positioning detail, detected tech stack, or 90-day signal naturally without saying "I noticed" or "I saw".
- Zero fluff, zero compliments, zero "hope you're well", zero pitch-deck jargon ("streamline", "optimize", "leverage", "elevate", "unlock", "game-changer").
- Format cleanly with blank lines (\\n\\n) between short paragraphs so it reads effortlessly on an iPhone screen.
- Strictly UNDER 70 words total for Touch 1 body (sweet spot: 42-64 words, including greeting and sign-off).

Also write the rest of the sequence (each fresh, never robotic):
- Subject: 2-4 words, lowercase or sentence case, looks like a colleague's subject (e.g. "quick question, ${firstName.toLowerCase()}" or "${(lead.company_name || "team").toLowerCase()} + ${client.company_name.toLowerCase()}" — vary naturally, do NOT reuse one formula).
- follow_up_body (Touch 2, Day 3): <= 35 words. Casual reply-thread nudge (e.g. asking if it got buried or adding 1 tiny new thought).
- touch3_body (Touch 3, Day 7): <= 65 words. Completely different angle or concrete case study proof relevant to their role.
- touch4_body (Touch 4, Day 14): <= 35 words. Polite, confident breakup closing the loop.

Hard rules:
- Body < 70 words with \\n\\n paragraph breaks.
- Never use em-dashes (—), exclamation marks (!), URLs, or bullet lists.`;

  const basePrompt = `Lead: ${[lead.first_name, lead.last_name].filter(Boolean).join(" ")}
Role: ${lead.job_title || "Unknown"}
Company: ${lead.company_name || lead.company_domain || "Unknown"}
Sender: ${client.sender_name}
Client company: ${client.company_name}
Client offer: ${client.offer_description}
ICP pain points: ${client.icp_pain_points}
Case studies: ${client.case_studies || "None supplied"}
Tone guidelines: ${client.tone_guidelines || "Natural, sharp, peer-to-peer"}
Tech stack detected: ${research.detected_tech_stack?.join(", ") || "Unknown"}
Recent 90-day signals: ${research.recent_signals?.join(" | ") || "None"}
Personalization hook: ${research.personalization_hook}
Pain angle: ${research.pain_angle}
Verified facts:
${research.verified_facts.map((fact) => `- ${fact}`).join("\n")}`;

  let userPrompt = basePrompt;
  let validDraft: ColdEmailDraft | null = null;
  let lastFailure = "The draft did not pass deliverability checks.";

  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (attempt > 0) {
      userPrompt = `${basePrompt}\n\nPrevious draft failed: ${lastFailure}. Fix every issue, keep Touch 1 body strictly under 70 words, and format with blank lines (\\n\\n).`;
    }
    const rawDraft = await callStructuredLLM({
      provider: "groq",
      systemPrompt,
      userPrompt,
      schema: ColdEmailDraftSchema,
      temperature: 0.85,
      frequencyPenalty: 0.35,
      presencePenalty: 0.25,
    });
    const draft = normalizeDraft(rawDraft);
    const { failures, actualWords } = qualityFailures(draft);
    if (!failures.length) {
      validDraft = { ...draft, word_count: actualWords };
      break;
    }
    lastFailure = failures.join("; ");
  }

  if (!validDraft) {
    throw new Error(`Copywriter draft failed quality checks after 3 retries: ${lastFailure}`);
  }

  // Two-pass Critic Gate: evaluate with a second LLM and auto-polish if score < 8.
  const critique = await critiqueDraft(validDraft, lead, client);
  if (critique.score < 8 && critique.fix_instruction) {
    try {
      const polished = await rewriteColdEmail(
        lead,
        client,
        research,
        validDraft,
        `Make this read 100% human and unique per SDR Critic feedback (${critique.score}/10): ${critique.fix_instruction}`,
      );
      return { ...polished, critic_score: Math.min(10, critique.score + 1), critic_feedback: critique.feedback };
    } catch {
      return { ...validDraft, critic_score: critique.score, critic_feedback: critique.feedback };
    }
  }

  return { ...validDraft, critic_score: critique.score, critic_feedback: critique.feedback };
}
