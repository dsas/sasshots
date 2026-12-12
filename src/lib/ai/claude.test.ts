import { describe, expect, it, vi } from "vitest";
import Anthropic, {
  APIConnectionError,
  APIError,
  APIUserAbortError,
  AuthenticationError,
  BadRequestError,
  PermissionDeniedError,
  RateLimitError,
} from "@anthropic-ai/sdk";
import {
  AiError,
  CLAUDE_MODEL,
  createClaudeClient,
  generateFill,
  type AiInput,
} from "./claude";
import { fitWithin } from "./preview";

vi.mock("@anthropic-ai/sdk", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@anthropic-ai/sdk")>();
  return { ...mod, default: vi.fn() };
});

const SECRET = "sk-ant-secret-key-123";

function makeClient(impl: (params: any, options: any) => unknown) {
  const parse = vi.fn(async (params: any, options: any) => impl(params, options));
  const client = { beta: { messages: { create: parse } } } as unknown as Anthropic;
  return { client, parse };
}

const textMessage = (text: string, stop_reason = "end_turn") => ({
  stop_reason,
  content: [{ type: "text", text }],
});
const okMessage = (value: unknown, stop_reason = "end_turn") =>
  textMessage(JSON.stringify(value), stop_reason);

const input: AiInput = {
  apiKey: SECRET,
  images: [{ jpegBase64: "AAAA" }, { jpegBase64: "BBBB" }],
  existingTags: ["street", "night"],
  title: "Rainy walk",
  tags: ["rain"],
  captions: ["Wet pavement", null],
};

const fill = {
  title: "A Rainy Walk",
  tags: ["street", "rain"],
  images: [
    { caption: "Wet pavement.", alt: "Shiny pavement" },
    { caption: "Umbrellas.", alt: "Two umbrellas" },
  ],
};

describe("generateFill request", () => {
  it("sends model, effort, format and no forbidden params", async () => {
    const { client, parse } = makeClient(() => okMessage(fill));
    await generateFill(input, { client });
    const params = parse.mock.calls[0][0];
    expect(params.model).toBe(CLAUDE_MODEL);
    expect(CLAUDE_MODEL).toBe("claude-opus-5-5");
    expect(params.output_config.effort).toBe("low");
    expect(params.output_config.format).toBeTruthy();
    expect(params.max_tokens).toBe(4000);
    expect(params).not.toHaveProperty("thinking");
    expect(params).not.toHaveProperty("temperature");
    expect(params).not.toHaveProperty("top_p");
    expect(params).not.toHaveProperty("top_k");
    expect(params.betas).toEqual(["server-side-fallback-2026-07-01"]);
    expect(params.fallbacks).toBe("default");
    expect(typeof params.system).toBe("string");
  });

  it("puts one image block per image first, then a text block", async () => {
    const { client, parse } = makeClient(() => okMessage(fill));
    await generateFill(input, { client });
    const content = parse.mock.calls[0][0].messages[0].content;
    expect(content).toHaveLength(3);
    expect(content[0]).toEqual({
      type: "image",
      source: { type: "base64", media_type: "image/jpeg", data: "AAAA" },
    });
    expect(content[1].source.data).toBe("BBBB");
    expect(content[2].type).toBe("text");
  });

  it("lists existing tags and user-typed fields in the text", async () => {
    const { client, parse } = makeClient(() => okMessage(fill));
    await generateFill(input, { client });
    const text: string = parse.mock.calls[0][0].messages[0].content[2].text;
    expect(text).toContain("street, night");
    expect(text).toContain("Rainy walk");
    expect(text).toContain("rain");
    expect(text).toMatch(/Image 1.*Wet pavement/);
    expect(text).toMatch(/Image 2.*\(none\)/);
    expect(text).not.toContain(SECRET);
  });

  it("handles missing title/tags", async () => {
    const { client, parse } = makeClient(() => okMessage(fill));
    await generateFill(
      { ...input, title: undefined, tags: undefined, existingTags: [] },
      { client },
    );
    const text: string = parse.mock.calls[0][0].messages[0].content[2].text;
    expect(text).toContain("Title: (none)");
    expect(text).toContain("Existing site tags: (none)");
  });

  it("passes the abort signal as request options", async () => {
    const { client, parse } = makeClient(() => okMessage(fill));
    const ac = new AbortController();
    await generateFill(input, { client, signal: ac.signal });
    expect(parse.mock.calls[0][1]).toEqual({ signal: ac.signal });
  });
});

describe("generateFill result", () => {
  it("returns the parsed fill", async () => {
    const { client } = makeClient(() => okMessage(fill));
    await expect(generateFill(input, { client })).resolves.toEqual(fill);
  });

  it("rejects when the image count does not match", async () => {
    const { client } = makeClient(() =>
      okMessage({ ...fill, images: fill.images.slice(0, 1) }),
    );
    await expect(generateFill(input, { client })).rejects.toMatchObject({
      name: "AiError",
      kind: "invalid",
    });
  });

  it("skips non-text blocks and reads the first text block", async () => {
    const { client } = makeClient(() => ({
      stop_reason: "end_turn",
      content: [
        { type: "thinking", thinking: "hmm" },
        { type: "text", text: JSON.stringify(fill) },
      ],
    }));
    await expect(generateFill(input, { client })).resolves.toEqual(fill);
  });

  it("maps a refusal with explanatory non-JSON text to refusal", async () => {
    const { client } = makeClient(() =>
      textMessage("I can't help with describing these images.", "refusal"),
    );
    const err = await generateFill(input, { client }).catch((e) => e);
    expect(err).toBeInstanceOf(AiError);
    expect(err.kind).toBe("refusal");
  });

  it("maps a refusal with no content to refusal", async () => {
    const { client } = makeClient(() => ({ stop_reason: "refusal", content: [] }));
    await expect(generateFill(input, { client })).rejects.toMatchObject({
      kind: "refusal",
    });
  });

  it("maps max_tokens with truncated JSON to invalid", async () => {
    const { client } = makeClient(() =>
      textMessage('{"title":"A Rainy","tags":["str', "max_tokens"),
    );
    await expect(generateFill(input, { client })).rejects.toMatchObject({
      kind: "invalid",
    });
  });

  it("maps non-JSON text to invalid", async () => {
    const { client } = makeClient(() => textMessage("Sure! Here you go."));
    await expect(generateFill(input, { client })).rejects.toMatchObject({
      kind: "invalid",
    });
  });

  it("maps schema-violating JSON to invalid", async () => {
    const { client } = makeClient(() =>
      okMessage({ title: "x", tags: "street", images: [] }),
    );
    await expect(generateFill(input, { client })).rejects.toMatchObject({
      kind: "invalid",
    });
  });

  it("maps a response with no text block to invalid", async () => {
    const { client } = makeClient(() => ({ stop_reason: "end_turn", content: [] }));
    await expect(generateFill(input, { client })).rejects.toMatchObject({
      kind: "invalid",
    });
  });
});

describe("generateFill errors", () => {
  const headers = new Headers();
  const reject = (e: unknown) => makeClient(() => Promise.reject(e)).client;

  it("maps AuthenticationError and PermissionDeniedError to auth", async () => {
    for (const e of [
      new AuthenticationError(401, {}, `bad key ${SECRET}`, headers),
      new PermissionDeniedError(403, {}, "nope", headers),
    ]) {
      await expect(
        generateFill(input, { client: reject(e) }),
      ).rejects.toMatchObject({ kind: "auth" });
    }
  });

  it("maps connection and rate-limit errors to network", async () => {
    for (const e of [
      new APIConnectionError({ message: "offline" }),
      new RateLimitError(429, {}, "slow down", headers),
    ]) {
      await expect(
        generateFill(input, { client: reject(e) }),
      ).rejects.toMatchObject({ kind: "network" });
    }
  });

  it("maps other API errors to invalid", async () => {
    await expect(
      generateFill(input, {
        client: reject(new BadRequestError(400, {}, "bad", headers)),
      }),
    ).rejects.toMatchObject({ kind: "invalid" });
    await expect(
      generateFill(input, {
        client: reject(new APIError(500, {}, "boom", headers)),
      }),
    ).rejects.toMatchObject({ kind: "invalid" });
  });

  it("never puts the key in AiError messages", async () => {
    const e = new AuthenticationError(401, {}, `bad key ${SECRET}`, headers);
    const err = await generateFill(input, { client: reject(e) }).catch((x) => x);
    expect(err.message).not.toContain(SECRET);
  });

  it("rethrows aborts untouched", async () => {
    const abort = new APIUserAbortError();
    await expect(
      generateFill(input, { client: reject(abort) }),
    ).rejects.toBe(abort);
  });
});

describe("createClaudeClient", () => {
  it("builds the SDK client with the browser opt-in", () => {
    createClaudeClient("sk-test");
    expect(Anthropic).toHaveBeenCalledWith({
      apiKey: "sk-test",
      dangerouslyAllowBrowser: true,
    });
  });
});

describe("fitWithin", () => {
  it("scales the long edge down to max", () => {
    expect(fitWithin(4000, 3000, 1024)).toEqual({ width: 1024, height: 768 });
    expect(fitWithin(3000, 4000, 1024)).toEqual({ width: 768, height: 1024 });
  });
  it("never upscales", () => {
    expect(fitWithin(800, 600, 1024)).toEqual({ width: 800, height: 600 });
    expect(fitWithin(1024, 1024, 1024)).toEqual({ width: 1024, height: 1024 });
  });
  it("keeps a minimum of 1px", () => {
    expect(fitWithin(10000, 1, 1024)).toEqual({ width: 1024, height: 1 });
  });
});
