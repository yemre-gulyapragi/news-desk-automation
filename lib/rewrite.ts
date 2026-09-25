import OpenAI from "openai";
import type { Workspace } from "@prisma/client";
import { formatSourceDate } from "@/lib/extract";
import { buildRewriteUserPrompt, editorSystemPrompt, withIdentityDefaults } from "@/lib/prompt";
import { cleanSiteTitle, formatSiteBody } from "@/lib/site-format";
import { recordUsage, tokenCost } from "@/lib/usage";
import type { AiRuntime } from "@/lib/workspace";

export type RewriteResult =
  | { skip: true; reason: string }
  | {
      skip: false;
      title: string;
      summary: string;
      body: string;
      captionX: string;
      captionInstagram: string;
      captionFacebook: string;
      personName: string;
      topicHint: string;
    };

function firstSentences(text: string, count: number): string {
  const parts = text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .filter(Boolean);
  return parts.slice(0, count).join(" ");
}

function fallbackRewrite(input: {
  title: string;
  content: string;
  sourceName: string;
  sourceUrl: string;
  sourceDate: string;
}): RewriteResult {
  const summary = firstSentences(input.content, 2) || input.title;
  const body = input.content.slice(0, 1800).trim();
  const person =
    input.content.match(
      /(?:Belediye Başkanı|Başkan|Bakan|Vali|Cumhurbaşkanı)\s+([A-ZÇĞİÖŞÜ][a-zçğıöşü]+(?:\s+[A-ZÇĞİÖŞÜ][a-zçğıöşü]+){0,2})/,
    )?.[1] ?? "";

  return {
    skip: false,
    title: cleanSiteTitle(input.title, input.sourceName),
    summary,
    body: formatSiteBody(body, input.sourceName, input.sourceUrl),
    captionX: `${input.title}\n\n${firstSentences(input.content, 2)}`.slice(0, 240),
    captionInstagram: `${input.title}\n\n${body.slice(0, 1600)}`.trim(),
    captionFacebook: `${input.title}\n\n${body.slice(0, 1600)}`.trim(),
    personName: person,
    topicHint: input.title.split(/\s+/).slice(0, 6).join(" "),
  };
}

export async function rewriteItem(input: {
  workspace: Workspace;
  settings: AiRuntime;
  title: string;
  content: string;
  sourceName: string;
  sourceUrl: string;
  publishedAt: Date | null;
}): Promise<RewriteResult> {
  const sourceDate = formatSourceDate(input.publishedAt);

  if (!input.settings.openaiApiKey.trim()) {
    return fallbackRewrite({
      title: input.title,
      content: input.content,
      sourceName: input.sourceName,
      sourceUrl: input.sourceUrl,
      sourceDate,
    });
  }

  const client = new OpenAI({
    apiKey: input.settings.openaiApiKey,
    ...(input.settings.openaiBaseUrl.trim()
      ? { baseURL: input.settings.openaiBaseUrl.trim() }
      : {}),
  });

  const identity = withIdentityDefaults(input.workspace);
  const messages = [
    { role: "system" as const, content: editorSystemPrompt(identity) },
    {
      role: "user" as const,
      content: buildRewriteUserPrompt(identity, {
        title: input.title,
        content: input.content,
        sourceName: input.sourceName,
        sourceUrl: input.sourceUrl,
        sourceDate,
      }),
    },
  ];
  const fallback = {
    title: input.title,
    content: input.content,
    sourceName: input.sourceName,
    sourceUrl: input.sourceUrl,
    sourceDate,
  };
  const model = input.settings.openaiModel || "gpt-4o-mini";
  let completion;
  try {
    try {
      completion = await client.chat.completions.create({
        model,
        temperature: 0.2,
        response_format: { type: "json_object" },
        messages,
      });
    } catch {
      completion = await client.chat.completions.create({
        model,
        temperature: 0.2,
        messages,
      });
    }
  } catch {
    return fallbackRewrite(fallback);
  }

  const usage = completion.usage;
  if (usage && input.settings.providerId) {
    await recordUsage({
      workspaceId: input.settings.workspaceId,
      providerId: input.settings.providerId,
      kind: "rewrite",
      model: input.settings.openaiModel || "gpt-4o-mini",
      inputTokens: usage.prompt_tokens || 0,
      outputTokens: usage.completion_tokens || 0,
      costUsd: tokenCost(
        usage.prompt_tokens || 0,
        usage.completion_tokens || 0,
        input.settings.inputUsdPer1M,
        input.settings.outputUsdPer1M,
      ),
    });
  }

  let parsed: RewriteResult & { reason?: string };
  try {
    const raw = completion.choices[0]?.message?.content || "{}";
    parsed = JSON.parse(raw) as RewriteResult & { reason?: string };
  } catch {
    return fallbackRewrite(fallback);
  }

  if (parsed.skip) {
    return { skip: true, reason: parsed.reason || "İçerik haber formatında değil." };
  }

  if (!parsed.title || !parsed.body) {
    return fallbackRewrite({
      title: input.title,
      content: input.content,
      sourceName: input.sourceName,
      sourceUrl: input.sourceUrl,
      sourceDate,
    });
  }

  return {
    skip: false,
    title: cleanSiteTitle(parsed.title, input.sourceName),
    summary: parsed.summary,
    body: formatSiteBody(parsed.body, input.sourceName, input.sourceUrl),
    captionX: parsed.captionX,
    captionInstagram: parsed.captionInstagram,
    captionFacebook: parsed.captionFacebook,
    personName: parsed.personName || "",
    topicHint: parsed.topicHint || "",
  };
}
