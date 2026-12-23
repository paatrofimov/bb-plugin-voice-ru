import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const codexStatusOutputSchema = z.discriminatedUnion("ready", [
  z
    .object({
      ready: z.literal(true),
      authMode: z.enum(["chatgpt", "apiKey"]),
    })
    .strict(),
  z
    .object({
      ready: z.literal(false),
      message: z.string().min(1),
    })
    .strict(),
]);

export const codexTranscribeInputSchema = z
  .object({
    audioBase64: z.string().min(1),
    mimeType: z.string().min(1),
    filename: z.string().min(1),
    model: z.string().min(1),
    language: z.string().min(2).max(16),
    prompt: z.string().nullable(),
    temperature: z.string().nullable(),
    timeoutMs: z.number().int().positive(),
  })
  .strict();

export const codexTranscribeErrorCodeSchema = z.enum([
  "timeout",
  "rate_limited",
  "service_unavailable",
  "auth_required",
  "request_failed",
  "invalid_response",
]);

export const codexTranscribeOutputSchema = z.discriminatedUnion("ok", [
  z
    .object({
      ok: z.literal(true),
      text: z.string(),
      usedLanguageField: z.boolean(),
    })
    .strict(),
  z
    .object({
      ok: z.literal(false),
      code: codexTranscribeErrorCodeSchema,
      message: z.string().min(1),
    })
    .strict(),
]);

export const hostContract = defineRpcContract({
  codexStatus: {
    input: z.object({}).strict(),
    output: codexStatusOutputSchema,
    experimental_retryable: true,
  },
  codexTranscribe: {
    input: codexTranscribeInputSchema,
    output: codexTranscribeOutputSchema,
  },
});

export type CodexStatusOutput = z.infer<typeof codexStatusOutputSchema>;
export type CodexTranscribeInput = z.infer<typeof codexTranscribeInputSchema>;
export type CodexTranscribeOutput = z.infer<typeof codexTranscribeOutputSchema>;
