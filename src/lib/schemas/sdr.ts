import { z } from "zod";

export const ResearchStepSchema = z.object({
  step: z.string(),
  provider: z.string(),
  status: z.enum(["completed", "skipped", "empty"]),
  summary: z.string(),
});

export const SequenceExtrasSchema = z.object({
  touch3_body: z.string().optional(),
  touch4_body: z.string().optional(),
  critic_score: z.number().int().min(1).max(10).optional(),
  critic_feedback: z.string().optional(),
});

/** Clean schema sent strictly to the Researcher LLM (no enrichment/storage metadata). */
export const LeadResearchLLMSchema = z.object({
  verified_facts: z.array(z.string()),
  company_facts: z.array(z.string()).optional().default([]),
  company_source_urls: z.array(z.string()).optional().default([]),
  recent_signals: z.array(z.string()).optional().default([]),
  pain_angle: z.string(),
  personalization_hook: z.string(),
  source_urls: z.array(z.string()),
  confidence_score: z.number().int().min(1).max(10),
  has_sufficient_data: z.boolean(),
  insufficient_reason: z.string().optional().default(""),
});

/** Full persisted research_summary schema (includes code-enriched metadata). */
export const LeadResearchSchema = LeadResearchLLMSchema.extend({
  detected_tech_stack: z.array(z.string()).optional().default([]),
  research_steps: z.array(ResearchStepSchema).optional().default([]),
  sequence_extras: SequenceExtrasSchema.optional(),
});

export const ColdEmailDraftSchema = z.object({
  subject: z.string().min(1),
  body: z.string().min(1),
  follow_up_body: z.string().min(1),
  touch3_body: z.string().optional().default(""),
  touch4_body: z.string().optional().default(""),
  word_count: z.number().int().positive(),
  critic_score: z.number().int().min(1).max(10).optional(),
  critic_feedback: z.string().optional(),
});

export type ResearchStep = z.infer<typeof ResearchStepSchema>;
export type LeadResearch = z.infer<typeof LeadResearchSchema>;
export type ColdEmailDraft = z.infer<typeof ColdEmailDraftSchema>;
