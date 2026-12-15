import { callStructuredLLM } from "@/lib/agents/llm";
import { LeadResearchLLMSchema, type LeadResearch, type ResearchStep } from "@/lib/schemas/sdr";
import { createAdminClient } from "@/lib/supabase/server";
import type { Client, Lead } from "@/lib/supabase/types";
import { fetchWithRetry } from "@/lib/fetch-with-retry";

type Evidence = { provider: "Firecrawl" | "Tavily" | "Exa" | "Company cache" | "Tech detector"; title?: string; url: string; text: string };

const FREE_EMAIL_DOMAINS = new Set([
  "gmail.com", "yahoo.com", "hotmail.com", "outlook.com", "icloud.com", "protonmail.com", "aol.com", "live.com",
]);

const STOPWORDS = new Set([
  "with", "that", "this", "from", "your", "their", "they", "them", "have", "will", "into", "more", "than",
  "help", "helps", "helping", "teams", "team", "company", "companies", "business", "businesses", "clients",
  "client", "service", "services", "solution", "solutions", "product", "products", "without", "while",
  "where", "when", "what", "which", "about", "through", "using", "across", "reduce", "increase", "improve",
  "faster", "better", "growth", "scale", "build", "make", "work", "need", "want", "pain", "points", "ideal",
]);

const TECH_SIGNATURES: Array<[string, RegExp]> = [
  ["Shopify", /cdn\.shopify\.com|shopify\.com\/s\//i],
  ["HubSpot", /js\.hs-scripts\.com|hsforms\.net|hubspot/i],
  ["Salesforce", /salesforce\.com|pardot\.com|force\.com/i],
  ["Intercom", /widget\.intercom\.io|intercomcdn\.com/i],
  ["Segment", /cdn\.segment\.com|analytics\.js/i],
  ["Stripe", /js\.stripe\.com|checkout\.stripe\.com/i],
  ["Webflow", /website-files\.com|webflow/i],
  ["Klaviyo", /static\.klaviyo\.com/i],
  ["Zendesk", /zdassets\.com|zendesk/i],
  ["Mixpanel", /cdn\.mxpnl\.com|mixpanel/i],
  ["Drift", /js\.driftt\.com|drift\.com/i],
  ["PostHog", /app\.posthog\.com|us\.i\.posthog\.com/i],
  ["Calendly", /assets\.calendly\.com|calendly\.com/i],
  ["Chili Piper", /chilipiper\.com/i],
  ["WordPress", /wp-content|wp-includes/i],
];

function cleanCompanyForSearch(name: string): string {
  return name
    .replace(/,?\s+\b(inc|incorporated|llc|ltd|limited|corp|corporation|co|company|plc|gmbh|pvt|sa|bv)\b\.?/gi, "")
    .replace(/\s+/g, " ")
    .trim() || name.trim();
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&nbsp;/gi, " ");
}

async function directWebsiteEvidence(domain: string): Promise<{ evidence: Evidence[]; techStack: string[] }> {
  if (!domain) return { evidence: [], techStack: [] };
  const targetUrl = `https://${domain}`;
  try {
    const response = await fetchWithRetry(targetUrl, {
      method: "GET",
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml",
      },
    }, { timeoutMs: 6_500, maxRetries: 0 });
    if (!response.ok) return { evidence: [], techStack: [] };
    const html = (await response.text()).slice(0, 180_000);
    const techStack = detectTechStack(html);
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const metaDesc =
      html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([\s\S]*?)["'][^>]*>/i)?.[1] ||
      html.match(/<meta[^>]+content=["']([\s\S]*?)["'][^>]+name=["']description["'][^>]*>/i)?.[1] ||
      html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([\s\S]*?)["'][^>]*>/i)?.[1] ||
      "";
    const visibleText = decodeHtmlEntities(
      html
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim(),
    ).slice(0, 3_500);

    const summaryChunks = [
      titleMatch?.[1] ? `Title: ${decodeHtmlEntities(titleMatch[1].trim())}` : "",
      metaDesc ? `Meta description: ${decodeHtmlEntities(metaDesc.trim())}` : "",
      visibleText ? `Page text: ${visibleText}` : "",
    ].filter(Boolean);

    if (!summaryChunks.length) return { evidence: [], techStack };
    const cleanUrl = normalizeUrl(targetUrl);
    const evidence: Evidence[] = [
      { provider: "Firecrawl", title: `${domain} direct homepage`, url: cleanUrl, text: summaryChunks.join("\n") },
    ];
    if (techStack.length) {
      evidence.push({ provider: "Tech detector", title: `${domain} detected stack`, url: cleanUrl, text: `Detected website technologies: ${techStack.join(", ")}` });
    }
    return { evidence, techStack };
  } catch {
    return { evidence: [], techStack: [] };
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function stringValue(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeUrl(value: string) {
  try {
    const parsed = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
    parsed.hostname = parsed.hostname.toLowerCase().replace(/^www\./, "");
    const clean = parsed.toString();
    return parsed.pathname === "/" && !parsed.search && !parsed.hash ? clean.replace(/\/$/, "") : clean;
  } catch {
    return "";
  }
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

function resolveCompanyDomain(lead: Lead): string {
  const explicit = lead.company_domain?.trim().replace(/^https?:\/\//i, "").replace(/^www\./i, "").split(/[/?#]/, 1)[0].toLowerCase();
  if (explicit) return explicit;
  const emailDomain = lead.email.split("@")[1]?.trim().toLowerCase() ?? "";
  return emailDomain && !FREE_EMAIL_DOMAINS.has(emailDomain) ? emailDomain : "";
}

function buildClientFocusTerms(client: Client): string[] {
  const combined = `${client.offer_description} ${client.icp_pain_points}`.toLowerCase();
  const words = combined.match(/[a-z0-9]{4,}/g) ?? [];
  const counts = new Map<string, number>();
  for (const word of words) {
    if (STOPWORDS.has(word)) continue;
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([word]) => word);
}

function detectTechStack(rawHtml: string): string[] {
  if (!rawHtml) return [];
  const found: string[] = [];
  for (const [label, regex] of TECH_SIGNATURES) {
    if (regex.test(rawHtml)) found.push(label);
    if (found.length >= 10) break;
  }
  return found;
}

async function scrapeUrlWithFirecrawl(url: string, apiKey: string, includeHtml = false): Promise<{ status: number; markdown: string; rawHtml: string }> {
  const response = await fetchWithRetry("https://api.firecrawl.dev/v1/scrape", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ url, formats: includeHtml ? ["markdown", "rawHtml"] : ["markdown"], onlyMainContent: !includeHtml }),
  }, { timeoutMs: 8_000, maxRetries: 0 });
  const payload: unknown = await response.json().catch(() => ({}));
  const result = asRecord(payload);
  const data = asRecord(result.data);
  const markdown = stringValue(data.markdown) || stringValue(result.markdown);
  const rawHtml = stringValue(data.rawHtml) || stringValue(result.rawHtml);
  return { status: response.status, markdown, rawHtml };
}

async function firecrawlEvidence(domain: string): Promise<{ evidence: Evidence[]; techStack: string[]; step: ResearchStep }> {
  const apiKey = process.env.FIRECRAWL_API_KEY;
  if (!domain || !apiKey) {
    return {
      evidence: [],
      techStack: [],
      step: {
        step: "1. Company Site & Tech Stack",
        provider: "Firecrawl",
        status: "skipped",
        summary: apiKey ? "Skipped — no corporate domain available." : "Skipped — FIRECRAWL_API_KEY not configured.",
      },
    };
  }
  const baseUrl = `https://${domain}`;
  try {
    const home = await scrapeUrlWithFirecrawl(baseUrl, apiKey, true);
    let items: Evidence[] = [];
    let techStack = detectTechStack(home.rawHtml);
    if (home.status >= 200 && home.status < 300 && home.markdown) {
      items.push({ provider: "Firecrawl", title: `${domain} homepage`, url: normalizeUrl(baseUrl), text: home.markdown.slice(0, 4_500) });
    }
    if (techStack.length) {
      items.push({ provider: "Tech detector", title: `${domain} detected stack`, url: normalizeUrl(baseUrl), text: `Detected website technologies: ${techStack.join(", ")}` });
    }
    if (!home.markdown) {
      const aboutUrl = `${baseUrl}/about`;
      const about = await scrapeUrlWithFirecrawl(aboutUrl, apiKey, false).catch(() => ({ status: 0, markdown: "", rawHtml: "" }));
      if (about.status >= 200 && about.status < 300 && about.markdown) {
        items.push({ provider: "Firecrawl", title: `${domain} about page`, url: normalizeUrl(aboutUrl), text: about.markdown.slice(0, 3_000) });
      }
    }
    if (!items.length) {
      const direct = await directWebsiteEvidence(domain);
      if (direct.evidence.length) {
        items = direct.evidence;
        if (!techStack.length) techStack = direct.techStack;
      }
    }
    return {
      evidence: items,
      techStack,
      step: {
        step: "1. Company Site & Tech Stack",
        provider: items.length && !home.markdown ? "Direct HTTP" : "Firecrawl",
        status: items.length ? "completed" : "empty",
        summary: items.length
          ? `Scraped ${domain}${techStack.length ? ` · Stack: ${techStack.slice(0, 5).join(", ")}` : ""}.`
          : `No readable content returned from ${domain} (status ${home.status}).`,
      },
    };
  } catch (error) {
    const direct = await directWebsiteEvidence(domain);
    if (direct.evidence.length) {
      return {
        evidence: direct.evidence,
        techStack: direct.techStack,
        step: {
          step: "1. Company Site & Tech Stack",
          provider: "Direct HTTP",
          status: "completed",
          summary: `Scraped ${domain} via direct fallback${direct.techStack.length ? ` · Stack: ${direct.techStack.slice(0, 5).join(", ")}` : ""}.`,
        },
      };
    }
    return {
      evidence: [],
      techStack: [],
      step: {
        step: "1. Company Site & Tech Stack",
        provider: "Firecrawl",
        status: "empty",
        summary: `Scrape failed: ${error instanceof Error ? error.message : "request error"}.`,
      },
    };
  }
}

async function tavilyEvidence(lead: Lead, domain: string, client: Client): Promise<{ evidence: Evidence[]; step: ResearchStep }> {
  const apiKey = process.env.TAVILY_API_KEY;
  if (!apiKey) {
    return {
      evidence: [],
      step: { step: "2. Client-Context Market Signals", provider: "Tavily", status: "skipped", summary: "Skipped — TAVILY_API_KEY not configured." },
    };
  }
  const rawCompany = lead.company_name || domain || "";
  const company = rawCompany ? cleanCompanyForSearch(rawCompany) : "";
  if (!company) {
    return {
      evidence: [],
      step: { step: "2. Client-Context Market Signals", provider: "Tavily", status: "skipped", summary: "Skipped — no company name or domain." },
    };
  }
  const focusTerms = buildClientFocusTerms(client);
  const query = domain
    ? `"${company}" (${focusTerms.join(" OR ") || "products services customers"}) site:${domain}`
    : `"${company}" ${focusTerms.slice(0, 4).join(" ")} products services customers`;
  try {
    const response = await fetchWithRetry("https://api.tavily.com/search", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query, search_depth: "basic", max_results: 5, include_raw_content: false }),
    }, { timeoutMs: 8_000, maxRetries: 0 });
    if (!response.ok) {
      return {
        evidence: [],
        step: { step: "2. Client-Context Market Signals", provider: "Tavily", status: "empty", summary: `Tavily returned HTTP ${response.status}.` },
      };
    }
    const result = asRecord(await response.json());
    const items = (Array.isArray(result.results) ? result.results : []).flatMap((item): Evidence[] => {
      const record = asRecord(item);
      const url = normalizeUrl(stringValue(record.url));
      const text = stringValue(record.content);
      return url && text ? [{ provider: "Tavily", title: stringValue(record.title), url, text }] : [];
    });
    return {
      evidence: items,
      step: {
        step: "2. Client-Context Market Signals",
        provider: "Tavily",
        status: items.length ? "completed" : "empty",
        summary: items.length ? `Found ${items.length} signal(s) aligned with ${client.name}'s offer.` : "No relevant web signals found.",
      },
    };
  } catch (error) {
    return {
      evidence: [],
      step: {
        step: "2. Client-Context Market Signals",
        provider: "Tavily",
        status: "empty",
        summary: `Tavily failed: ${error instanceof Error ? error.message : "request error"}.`,
      },
    };
  }
}

async function exaEvidence(lead: Lead, domain: string, client: Client): Promise<{ evidence: Evidence[]; recentSignals: Evidence[]; step: ResearchStep }> {
  const apiKey = process.env.EXA_API_KEY;
  if (!apiKey) {
    return {
      evidence: [],
      recentSignals: [],
      step: { step: "3. Role & 90-Day Buying Signals", provider: "Exa", status: "skipped", summary: "Skipped — EXA_API_KEY not configured." },
    };
  }
  const name = [lead.first_name, lead.last_name].filter(Boolean).join(" ");
  const company = cleanCompanyForSearch(lead.company_name || domain || "");
  const focusTerms = buildClientFocusTerms(client).slice(0, 2).join(" ");
  const personQuery = `"${name}" "${company}" ${lead.job_title || ""} ${focusTerms}`.trim();
  const ninetyDaysAgo = new Date(Date.now() - 90 * 86_400_000).toISOString();
  const signalQuery = `"${company}" hiring OR funding OR launched OR expansion OR partnership ${focusTerms}`.trim();

  const runExa = async (body: Record<string, unknown>): Promise<Evidence[]> => {
    const response = await fetchWithRetry("https://api.exa.ai/search", {
      method: "POST",
      headers: { "x-api-key": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }, { timeoutMs: 8_000, maxRetries: 0 });
    if (!response.ok) return [];
    const result = asRecord(await response.json());
    return (Array.isArray(result.results) ? result.results : []).flatMap((item): Evidence[] => {
      const record = asRecord(item);
      const url = normalizeUrl(stringValue(record.url));
      const text = stringValue(record.text);
      return url && text ? [{ provider: "Exa", title: stringValue(record.title), url, text: text.slice(0, 1_100) }] : [];
    });
  };

  try {
    const [personItems, signalItems] = await Promise.all([
      runExa({ query: personQuery, numResults: 3, contents: { text: { maxCharacters: 1100 } } }),
      company
        ? runExa({ query: signalQuery, numResults: 3, startPublishedDate: ninetyDaysAgo, contents: { text: { maxCharacters: 900 } } })
        : Promise.resolve([]),
    ]);
    const total = personItems.length + signalItems.length;
    return {
      evidence: personItems,
      recentSignals: signalItems,
      step: {
        step: "3. Role & 90-Day Buying Signals",
        provider: "Exa",
        status: total ? "completed" : "empty",
        summary: total
          ? `Found ${personItems.length} profile result(s) + ${signalItems.length} recent 90-day signal(s).`
          : "No recent signals or person results returned.",
      },
    };
  } catch (error) {
    return {
      evidence: [],
      recentSignals: [],
      step: {
        step: "3. Role & 90-Day Buying Signals",
        provider: "Exa",
        status: "empty",
        summary: `Exa failed: ${error instanceof Error ? error.message : "request error"}.`,
      },
    };
  }
}

async function cachedCompanyEvidence(lead: Lead, domain: string): Promise<{ evidence: Evidence[]; techStack: string[] }> {
  if (!domain) return { evidence: [], techStack: [] };
  try {
    const supabase = createAdminClient();
    const { data, error } = await supabase
      .from("leads")
      .select("id,research_summary")
      .eq("company_domain", domain)
      .neq("id", lead.id)
      .in("status", ["ready_for_review", "researched", "approved", "sent"])
      .limit(5);
    if (error) return { evidence: [], techStack: [] };
    for (const candidate of data ?? []) {
      const summary = asRecord(candidate.research_summary);
      if (summary.has_sufficient_data !== true || !Array.isArray(summary.verified_facts)) continue;
      const urls = Array.isArray(summary.company_source_urls) ? summary.company_source_urls : [];
      const source = urls.find((url): url is string => typeof url === "string" && Boolean(normalizeUrl(url)));
      if (!source) continue;
      const facts = Array.isArray(summary.company_facts) ? summary.company_facts.filter((fact): fact is string => typeof fact === "string") : [];
      const techStack = Array.isArray(summary.detected_tech_stack) ? summary.detected_tech_stack.filter((t): t is string => typeof t === "string") : [];
      if (facts.length) {
        return {
          evidence: [{ provider: "Company cache", url: normalizeUrl(source), text: `Previously verified company facts: ${facts.join("; ")}` }],
          techStack,
        };
      }
    }
  } catch (error) {
    console.warn("[Research] Company cache lookup failed:", error);
  }
  return { evidence: [], techStack: [] };
}

function formatEvidence(evidence: Evidence[]) {
  const blocks: string[] = [];
  let remaining = 14_000;
  for (const item of evidence) {
    const block = `[SOURCE URL: ${item.url}]\n[PROVIDER: ${item.provider}]${item.title ? `\n[TITLE: ${item.title}]` : ""}\n${item.text}`;
    if (remaining <= 0) break;
    const excerpt = block.slice(0, remaining);
    blocks.push(excerpt);
    remaining -= excerpt.length;
  }
  return blocks.join("\n\n---\n\n");
}

export async function researchLead(lead: Lead, client: Client): Promise<LeadResearch> {
  const domain = resolveCompanyDomain(lead);
  const cached = await cachedCompanyEvidence(lead, domain);
  const steps: ResearchStep[] = [];

  let firecrawlItems: Evidence[] = [];
  let tavilyItems: Evidence[] = [];
  let exaItems: Evidence[] = [];
  let exaSignals: Evidence[] = [];
  let detectedTechStack = cached.techStack;

  if (cached.evidence.length) {
    steps.push({
      step: "1. Company Site & Tech Stack",
      provider: "Company cache",
      status: "completed",
      summary: `Reused verified intel for ${domain}${detectedTechStack.length ? ` · Stack: ${detectedTechStack.slice(0, 4).join(", ")}` : ""}.`,
    });
    const [tavilyRes, exaRes] = await Promise.all([
      tavilyEvidence(lead, domain, client),
      exaEvidence(lead, domain, client),
    ]);
    tavilyItems = tavilyRes.evidence;
    exaItems = exaRes.evidence;
    exaSignals = exaRes.recentSignals;
    steps.push(tavilyRes.step, exaRes.step);
  } else {
    const [firecrawlRes, tavilyRes, exaRes] = await Promise.all([
      firecrawlEvidence(domain),
      tavilyEvidence(lead, domain, client),
      exaEvidence(lead, domain, client),
    ]);
    firecrawlItems = firecrawlRes.evidence;
    detectedTechStack = firecrawlRes.techStack;
    tavilyItems = tavilyRes.evidence;
    exaItems = exaRes.evidence;
    exaSignals = exaRes.recentSignals;
    steps.push(firecrawlRes.step, tavilyRes.step, exaRes.step);
  }

  const evidence = [...cached.evidence, ...firecrawlItems, ...tavilyItems, ...exaItems, ...exaSignals];
  const evidenceText = formatEvidence(evidence);
  if (!evidenceText) {
    steps.push({ step: "4. AI Synthesis & Qualification", provider: "Gemini", status: "skipped", summary: "Skipped — no source evidence retrieved." });
    const failed = [
      !process.env.FIRECRAWL_API_KEY ? "Firecrawl missing key" : "Firecrawl empty",
      !process.env.TAVILY_API_KEY ? "Tavily missing key" : "Tavily empty",
      !process.env.EXA_API_KEY ? "Exa missing key" : "Exa empty",
    ];
    return {
      verified_facts: [],
      company_facts: [],
      company_source_urls: [],
      detected_tech_stack: detectedTechStack,
      recent_signals: [],
      pain_angle: "",
      personalization_hook: "",
      source_urls: [],
      confidence_score: 1,
      has_sufficient_data: false,
      insufficient_reason: `No public data returned (${failed.join(" / ")}). Check API keys or company domain.`,
      research_steps: steps,
    };
  }

  const systemPrompt = `You are an elite Silicon Valley B2B SDR researcher preparing briefing notes for a human cold email.
You are researching this prospect specifically on behalf of the client below:
- Client: ${client.name} (${client.company_name})
- Client Offer: ${client.offer_description}
- Target ICP Pain Points: ${client.icp_pain_points}
${client.case_studies ? `- Client Case Studies / Proof: ${client.case_studies}` : ""}
${detectedTechStack.length ? `- Detected Website Tech Stack: ${detectedTechStack.join(", ")}` : ""}

Your job:
1. Extract factual details about what the lead's company does, their positioning, customers, and any recent 90-day hiring/funding/launch signals.
2. Populate recent_signals with crisp 1-line summaries of any recent 90-day triggers found in the evidence (empty array if none).
3. Identify a specific, plain-English pain_angle connecting their business reality to the client's offer.
4. Identify a concrete personalization_hook a real human could naturally mention in sentence 1.
5. Set has_sufficient_data: true (confidence_score 6–10) whenever you have factual details about what the company does or the lead's role from ANY source.
6. Never invent facts. Only cite URLs from the supplied evidence in source_urls and company_source_urls.`;

  const userPrompt = `Research this lead using only the evidence below.
Lead: ${[lead.first_name, lead.last_name].filter(Boolean).join(" ") || "Unknown"}
Role: ${lead.job_title || "Unknown"}
Company: ${lead.company_name || domain || "Unknown"}
Domain: ${domain || "Unknown"}
LinkedIn: ${lead.linkedin_url || "Not provided"}

Evidence:
${evidenceText}`;

  const rawResearch = await callStructuredLLM({
    provider: "gemini",
    systemPrompt,
    userPrompt,
    schema: LeadResearchLLMSchema,
    temperature: 0.15,
  });

  // Sanitize source URLs in code against retrieved evidence instead of failing Zod on minor URL variations.
  const allowedUrls = new Set(evidence.map(({ url }) => normalizeUrl(url)).filter(Boolean));
  const allowedHosts = new Set(evidence.map(({ url }) => hostnameOf(url)).filter(Boolean));
  const companyEvidenceUrls = evidence.filter((item) => item.provider !== "Exa").map(({ url }) => normalizeUrl(url)).filter(Boolean);
  const companyAllowedUrls = new Set(companyEvidenceUrls);
  const companyAllowedHosts = new Set(companyEvidenceUrls.map(hostnameOf).filter(Boolean));

  const validSourceUrls = [...new Set(
    rawResearch.source_urls
      .map(normalizeUrl)
      .filter((u) => u && (allowedUrls.has(u) || allowedHosts.has(hostnameOf(u)))),
  )];
  const finalSourceUrls = validSourceUrls.length
    ? validSourceUrls
    : [...new Set(evidence.slice(0, 4).map(({ url }) => normalizeUrl(url)).filter(Boolean))];

  const validCompanyUrls = [...new Set(
    rawResearch.company_source_urls
      .map(normalizeUrl)
      .filter((u) => u && (companyAllowedUrls.has(u) || companyAllowedHosts.has(hostnameOf(u)))),
  )];
  const finalCompanyUrls = validCompanyUrls.length
    ? validCompanyUrls
    : [...new Set(companyEvidenceUrls.slice(0, 3))];

  steps.push({
    step: "4. AI Synthesis & Qualification",
    provider: "Gemini",
    status: rawResearch.has_sufficient_data ? "completed" : "empty",
    summary: rawResearch.has_sufficient_data
      ? `Confidence ${rawResearch.confidence_score}/10 · ${rawResearch.verified_facts.length} fact(s)${detectedTechStack.length ? ` · ${detectedTechStack.length} tech signal(s)` : ""}.`
      : rawResearch.insufficient_reason || "Insufficient verified context.",
  });

  return {
    ...rawResearch,
    detected_tech_stack: detectedTechStack,
    source_urls: finalSourceUrls,
    company_source_urls: finalCompanyUrls,
    research_steps: steps,
  };
}
