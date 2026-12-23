import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk";
import {
  hostContract,
  codexTranscribeErrorCodeSchema,
  type CodexStatusOutput,
  type CodexTranscribeInput,
  type CodexTranscribeOutput,
} from "./contract.ts";
import { extractTranscriptTextFromJson } from "./voice-logic.ts";
import type { z } from "zod";

type CodexErrorCode = z.infer<typeof codexTranscribeErrorCodeSchema>;

const CHATGPT_TRANSCRIBE_URL = "https://chatgpt.com/backend-api/transcribe";
const OPENAI_TRANSCRIBE_URL = "https://api.openai.com/v1/audio/transcriptions";
const AUTH_CLAIMS_KEY = "https://api.openai.com/auth";

type CodexCredentials =
  | {
      readonly type: "apiKey";
      readonly apiKey: string;
    }
  | {
      readonly type: "chatgpt";
      readonly accessToken: string;
      readonly accountId: string;
      readonly expired: boolean;
      readonly isFedrampAccount: boolean;
    };

function toRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const json = Buffer.from(parts[1], "base64url").toString("utf8");
    return toRecord(JSON.parse(json));
  } catch {
    return null;
  }
}

function isTokenExpired(token: string): boolean {
  const exp = decodeJwtPayload(token)?.exp;
  return typeof exp === "number" && Date.now() >= exp * 1000;
}

function resolveCodexAuthPath(env: NodeJS.ProcessEnv): string {
  const codexHome = env.CODEX_HOME?.trim();
  const dir = codexHome
    ? codexHome === "~"
      ? homedir()
      : codexHome.startsWith("~/") || codexHome.startsWith("~\\")
        ? join(homedir(), codexHome.slice(2))
        : resolve(codexHome)
    : join(homedir(), ".codex");
  return join(dir, "auth.json");
}

async function readCodexCredentials(
  env: NodeJS.ProcessEnv,
): Promise<
  | { readonly ok: true; readonly credentials: CodexCredentials }
  | { readonly ok: false; readonly message: string }
> {
  const authPath = resolveCodexAuthPath(env);
  let raw: string;
  try {
    raw = await readFile(authPath, "utf8");
  } catch {
    return {
      ok: false,
      message: `Codex auth file not found at ${authPath}. Run \`codex login\` on the primary machine`,
    };
  }

  let parsed: Record<string, unknown> | null;
  try {
    parsed = toRecord(JSON.parse(raw));
  } catch {
    return {
      ok: false,
      message: `Codex auth file at ${authPath} is not valid JSON. Run \`codex login\``,
    };
  }

  if (!parsed) {
    return {
      ok: false,
      message: `Codex auth file at ${authPath} is invalid. Run \`codex login\``,
    };
  }

  const authMode = nonEmptyString(parsed.auth_mode);
  const apiKey = nonEmptyString(parsed.OPENAI_API_KEY);
  if (authMode === "apikey" || authMode === "apiKey" || (authMode === null && apiKey !== null)) {
    if (!apiKey) {
      return {
        ok: false,
        message: "Codex auth file has no usable OPENAI_API_KEY. Run `codex login`",
      };
    }
    return { ok: true, credentials: { type: "apiKey", apiKey } };
  }

  const tokens = toRecord(parsed.tokens);
  const accessToken = nonEmptyString(tokens?.access_token);
  if (!tokens || !accessToken) {
    return {
      ok: false,
      message: "Codex auth file has no usable access token. Run `codex login`",
    };
  }

  const accessClaims = toRecord(decodeJwtPayload(accessToken)?.[AUTH_CLAIMS_KEY]);
  const idToken = nonEmptyString(tokens.id_token);
  const idClaims = idToken
    ? toRecord(decodeJwtPayload(idToken)?.[AUTH_CLAIMS_KEY])
    : null;
  const accountId =
    nonEmptyString(tokens.account_id) ??
    nonEmptyString(accessClaims?.chatgpt_account_id) ??
    nonEmptyString(idClaims?.chatgpt_account_id);

  if (!accountId) {
    return {
      ok: false,
      message: "Codex auth tokens do not contain a ChatGPT account ID. Run `codex login`",
    };
  }

  const isFedrampAccount =
    accessClaims?.chatgpt_account_is_fedramp === true ||
    idClaims?.chatgpt_account_is_fedramp === true;

  return {
    ok: true,
    credentials: {
      type: "chatgpt",
      accessToken,
      accountId,
      expired: isTokenExpired(accessToken),
      isFedrampAccount,
    },
  };
}

function classifyHttpStatus(status: number): CodexErrorCode {
  if (status === 401 || status === 403) return "auth_required";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "service_unavailable";
  return "request_failed";
}

function extractErrorDetail(bodyText: string): string {
  const trimmed = bodyText.replace(/\s+/gu, " ").trim();
  if (!trimmed || /^<!doctype html|<html[\s>]/iu.test(trimmed)) return "";
  try {
    const obj = toRecord(JSON.parse(trimmed));
    if (obj) {
      for (const key of ["detail", "message", "error"]) {
        const val = obj[key];
        if (typeof val === "string" && val.trim()) return val.trim().slice(0, 300);
        const nested = toRecord(val);
        if (nested && typeof nested.message === "string" && nested.message.trim()) {
          return nested.message.trim().slice(0, 300);
        }
      }
    }
  } catch {
    // plain text
  }
  return trimmed.slice(0, 300);
}

function buildFormData(
  audioBlob: Blob,
  input: CodexTranscribeInput,
  opts: { includeLanguage: boolean; includeTemperature: boolean },
): FormData {
  const form = new FormData();
  form.set("file", audioBlob, input.filename);
  form.set("model", input.model);
  if (opts.includeLanguage && input.language) {
    form.set("language", input.language);
  }
  if (input.prompt !== null && input.prompt.length > 0) {
    form.set("prompt", input.prompt);
  }
  if (opts.includeTemperature && input.temperature !== null) {
    form.set("temperature", input.temperature);
  }
  return form;
}

async function runWithDeadline<T>(
  timeoutMs: number,
  parentSignal: AbortSignal,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  timer.unref();
  const onAbort = () => controller.abort();
  if (parentSignal.aborted) controller.abort();
  else parentSignal.addEventListener("abort", onAbort, { once: true });

  try {
    return await work(controller.signal);
  } catch (err) {
    if (timedOut && !parentSignal.aborted) {
      const timeoutError = new Error(`Codex transcription timed out after ${timeoutMs}ms`);
      (timeoutError as Error & { codexCode?: CodexErrorCode }).codexCode = "timeout";
      throw timeoutError;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    parentSignal.removeEventListener("abort", onAbort);
  }
}

async function checkCodexStatus(): Promise<CodexStatusOutput> {
  const auth = await readCodexCredentials(process.env);
  if (!auth.ok) {
    return { ready: false, message: auth.message };
  }
  if (auth.credentials.type === "chatgpt" && auth.credentials.expired) {
    return {
      ready: false,
      message: "Your Codex session expired. Run `codex login` on the primary machine",
    };
  }
  return { ready: true, authMode: auth.credentials.type };
}

async function transcribeViaCodex(
  input: CodexTranscribeInput,
  signal: AbortSignal,
): Promise<CodexTranscribeOutput> {
  const auth = await readCodexCredentials(process.env);
  if (!auth.ok) {
    return { ok: false, code: "auth_required", message: auth.message };
  }
  if (auth.credentials.type === "chatgpt" && auth.credentials.expired) {
    return {
      ok: false,
      code: "auth_required",
      message: "Your Codex session expired. Run `codex login` on the primary machine",
    };
  }

  const audioBuffer = Buffer.from(input.audioBase64, "base64");
  const audioBlob = new Blob([audioBuffer], { type: input.mimeType });
  const creds = auth.credentials;

  const url =
    creds.type === "chatgpt" ? CHATGPT_TRANSCRIBE_URL : OPENAI_TRANSCRIBE_URL;
  const effectiveModel =
    creds.type === "apiKey" && input.model === "gpt-transcribe"
      ? "gpt-4o-transcribe"
      : input.model;
  const normalizedInput: CodexTranscribeInput = {
    ...input,
    model: effectiveModel,
  };

  const buildHeaders = (): Headers => {
    const headers = new Headers();
    if (creds.type === "chatgpt") {
      headers.set("Authorization", `Bearer ${creds.accessToken}`);
      headers.set("chatgpt-account-id", creds.accountId);
      headers.set("originator", "bb");
      headers.set("User-Agent", "bb-host-daemon");
      if (creds.isFedrampAccount) {
        headers.set("X-OpenAI-Fedramp", "true");
      }
    } else {
      headers.set("Authorization", `Bearer ${creds.apiKey}`);
      headers.set("User-Agent", "bb-host-daemon");
    }
    return headers;
  };

  const attempts: ReadonlyArray<{
    includeLanguage: boolean;
    includeTemperature: boolean;
  }> =
    creds.type === "chatgpt"
      ? [
          { includeLanguage: true, includeTemperature: false },
          { includeLanguage: false, includeTemperature: false },
        ]
      : [
          {
            includeLanguage: true,
            includeTemperature: input.temperature !== null,
          },
          { includeLanguage: true, includeTemperature: false },
        ];

  try {
    return await runWithDeadline(input.timeoutMs, signal, async (reqSignal) => {
      let lastStatus = 0;
      let lastDetail = "";

      for (let i = 0; i < attempts.length; i += 1) {
        const attempt = attempts[i]!;
        const response = await fetch(url, {
          method: "POST",
          headers: buildHeaders(),
          body: buildFormData(audioBlob, normalizedInput, attempt),
          signal: reqSignal,
        });

        const bodyText = await response.text();
        if (response.ok) {
          const text = extractTranscriptTextFromJson(bodyText);
          return {
            ok: true,
            text,
            usedLanguageField: attempt.includeLanguage,
          };
        }

        lastStatus = response.status;
        lastDetail = extractErrorDetail(bodyText);

        // Retry without optional fields only if endpoint rejected form parameters (400 / 422).
        const isSchemaRejection =
          response.status === 400 || response.status === 422;
        if (!isSchemaRejection || i === attempts.length - 1) {
          break;
        }
      }

      const suffix = lastDetail ? `: ${lastDetail}` : "";
      return {
        ok: false,
        code: classifyHttpStatus(lastStatus),
        message: `Codex transcription failed with HTTP ${lastStatus}${suffix}`,
      };
    });
  } catch (err) {
    const code =
      err instanceof Error && "codexCode" in err && typeof err.codexCode === "string"
        ? (err.codexCode as CodexErrorCode)
        : ("request_failed" as CodexErrorCode);
    return {
      ok: false,
      code,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    codexStatus: async () => checkCodexStatus(),
    codexTranscribe: async (input, context) =>
      transcribeViaCodex(input, context.signal),
  },
});
