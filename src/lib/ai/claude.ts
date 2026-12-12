import Anthropic, {
  APIConnectionError,
  APIUserAbortError,
  AuthenticationError,
  PermissionDeniedError,
  RateLimitError,
} from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";

export const CLAUDE_MODEL = "claude-opus-5-5";

export interface AiInput {
  apiKey: string;
  images: { jpegBase64: string }[];
  existingTags: string[];
  title?: string;
  tags?: string[];
  captions: (string | null)[];
}

export interface AiFill {
  title: string;
  tags: string[];
  images: { caption: string; alt: string }[];
}

export type AiErrorKind = "auth" | "refusal" | "network" | "invalid";

export class AiError extends Error {
  kind: AiErrorKind;
  constructor(kind: AiErrorKind, message: string) {
    super(message);
    this.name = "AiError";
    this.kind = kind;
  }
}

const FillSchema = z.object({
  title: z.string(),
  tags: z.array(z.string()),
  images: z.array(z.object({ caption: z.string(), alt: z.string() })),
});

const SYSTEM_PROMPT = `You help fill in a photo blog post from its images.

- Write a short, natural blog post title.
- Write a caption for each photo: one sentence, no hashtags.
- Write alt text for each photo that describes what is visible, for a screen-reader user, in under 125 characters.
- Choose up to 5 tags. Prefer the existing site tags you are given, and invent a new tag only when none fit.
- Keep any title, tags or captions the user already wrote, and stay consistent with them.

Images are numbered 1..N in the order they appear. Return exactly one caption and alt text per image, in that order.`;

export function createClaudeClient(apiKey: string): Anthropic {
  return new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
}

function list(items: string[] | undefined): string {
  return items && items.length > 0 ? items.join(", ") : "(none)";
}

function buildText(input: AiInput): string {
  const lines = [
    `Existing site tags: ${list(input.existingTags)}`,
    `Title: ${input.title?.trim() ? input.title : "(none)"}`,
    `Tags: ${list(input.tags)}`,
    `There are ${input.images.length} images, in order:`,
  ];
  input.images.forEach((_, i) => {
    const caption = input.captions[i];
    lines.push(`Image ${i + 1} caption: ${caption?.trim() ? caption : "(none)"}`);
  });
  return lines.join("\n");
}

function mapError(err: unknown): never {
  if (err instanceof APIUserAbortError) throw err;
  // Messages are fixed strings so an API key can never leak through them.
  if (err instanceof AuthenticationError || err instanceof PermissionDeniedError) {
    throw new AiError("auth", "The Anthropic API key was rejected.");
  }
  if (err instanceof APIConnectionError || err instanceof RateLimitError) {
    throw new AiError("network", "Could not reach Claude. Try again shortly.");
  }
  throw new AiError("invalid", "Claude could not complete the request.");
}

export async function generateFill(
  input: AiInput,
  opts: { signal?: AbortSignal; client?: Anthropic } = {},
): Promise<AiFill> {
  const client = opts.client ?? createClaudeClient(input.apiKey);

  let message;
  try {
    message = await client.beta.messages.create(
      {
        model: CLAUDE_MODEL,
        max_tokens: 4000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: SYSTEM_PROMPT,
        output_config: { format: zodOutputFormat(FillSchema), effort: "low" },
        messages: [
          {
            role: "user",
            content: [
              ...input.images.map((img) => ({
                type: "image" as const,
                source: {
                  type: "base64" as const,
                  media_type: "image/jpeg" as const,
                  data: img.jpegBase64,
                },
              })),
              { type: "text" as const, text: buildText(input) },
            ],
          },
        ],
      },
      { signal: opts.signal },
    );
  } catch (err) {
    mapError(err);
  }

  // create() rather than parse(): parse() throws on unparseable text before
  // stop_reason can be read, which would hide refusals and truncations.
  if (message.stop_reason === "refusal") {
    throw new AiError("refusal", "Claude declined to describe these photos.");
  }
  if (message.stop_reason === "max_tokens") {
    throw new AiError("invalid", "Claude's response was cut off.");
  }
  const block = message.content.find((b) => b.type === "text");
  const text = block && block.type === "text" ? block.text : null;
  let json: unknown;
  try {
    json = text === null ? undefined : JSON.parse(text);
  } catch {
    json = undefined;
  }
  const result = FillSchema.safeParse(json);
  if (!result.success || result.data.images.length !== input.images.length) {
    throw new AiError("invalid", "Claude returned an unusable response.");
  }
  return result.data;
}
