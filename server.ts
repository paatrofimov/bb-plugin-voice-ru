import {
  PluginCliError,
  cliCommand,
  defineCli,
  type BbPluginApi,
  type PluginAiServiceStatus,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import { hostContract } from "./contract.ts";
import {
  DEFAULT_VOCABULARY,
  buildTranscriptionPrompt,
  cleanTranscript,
  detectWrongLanguageHallucination,
  extractTranscriptTextFromJson,
  sanitizeComposerHint,
} from "./voice-logic.ts";

export const VOICE_RU_SERVICE_ID = "ru";

const BACKEND_VALUES = ["codex", "groq", "openai", "custom"] as const;
type VoiceBackend = (typeof BACKEND_VALUES)[number];

const DEFAULT_ENDPOINTS: Record<Exclude<VoiceBackend, "codex" | "custom">, string> = {
  groq: "https://api.groq.com/openai/v1/audio/transcriptions",
  openai: "https://api.openai.com/v1/audio/transcriptions",
};

const DEFAULT_MODELS: Record<VoiceBackend, string> = {
  codex: "gpt-transcribe",
  groq: "whisper-large-v3",
  openai: "gpt-4o-transcribe",
  custom: "whisper-large-v3",
};

const TRANSCRIBE_TIMEOUT_MS = 60_000;
const HOST_RPC_GRACE_MS = 2_000;
const MAX_AUDIO_BYTES = 20 * 1024 * 1024;

interface DirectHttpTranscribeArgs {
  readonly endpointUrl: string;
  readonly apiKey: string | undefined;
  readonly file: File;
  readonly model: string;
  readonly language: string;
  readonly prompt: string;
  readonly temperature: string | null;
  readonly signal: AbortSignal;
}

async function transcribeDirectHttp(
  args: DirectHttpTranscribeArgs,
): Promise<string> {
  const form = new FormData();
  form.set("file", args.file, args.file.name || "voice-input.webm");
  form.set("model", args.model);
  if (args.language.trim().length > 0) {
    form.set("language", args.language.trim());
  }
  if (args.prompt.length > 0) {
    form.set("prompt", args.prompt);
  }
  if (args.temperature !== null) {
    form.set("temperature", args.temperature);
  }

  const headers = new Headers();
  const trimmedKey = args.apiKey?.trim();
  if (trimmedKey) {
    headers.set("Authorization", `Bearer ${trimmedKey}`);
  }

  const response = await fetch(args.endpointUrl, {
    method: "POST",
    headers,
    body: form,
    signal: args.signal,
  });

  const bodyText = await response.text();
  if (!response.ok) {
    const preview = bodyText.replace(/\s+/gu, " ").trim().slice(0, 300);
    throw new Error(
      `Transcription endpoint ${args.endpointUrl} answered HTTP ${response.status}${preview ? `: ${preview}` : ""}`,
    );
  }

  return extractTranscriptTextFromJson(bodyText);
}

export default async function plugin(bb: BbPluginApi) {
  const host = bb.hosts.experimental_client({
    contract: hostContract,
  });

  const settings = bb.settings.define({
    backend: {
      type: "select",
      label: "Transcription backend",
      description:
        "Codex uses your existing local Codex login (no extra API key). Groq and OpenAI use their Whisper / GPT-Transcribe cloud endpoints with your API key. Custom sends multipart OpenAI-compatible requests to your own URL (e.g. local faster-whisper-server or GigaAM).",
      options: [...BACKEND_VALUES],
      experimental_optionLabels: {
        codex: "Codex login (built-in, no API key)",
        groq: "Groq Cloud (whisper-large-v3)",
        openai: "OpenAI API (gpt-4o-transcribe / whisper-1)",
        custom: "Custom OpenAI-compatible URL (local Whisper / GigaAM)",
      },
      default: "codex",
    },
    language: {
      type: "string",
      label: "ISO-639-1 language code",
      description:
        "Hard-locks the speech recognition language (use 'ru' for Russian so the model never drifts into English, Icelandic, or Ukrainian).",
      experimental_schema: z
        .string()
        .trim()
        .regex(/^[a-zA-Z]{2,8}$/u, "Use a 2-8 letter language code such as ru"),
      default: "ru",
    },
    vocabulary: {
      type: "string",
      label: "Developer vocabulary & terms",
      description:
        "Russian and technical terms passed in the transcription prompt so project jargon and English acronyms inside Russian speech are spelled accurately.",
      experimental_multiline: true,
      experimental_schema: z
        .string()
        .max(2000, "Vocabulary must be at most 2000 characters"),
      default: DEFAULT_VOCABULARY,
    },
    sanitizeComposerContext: {
      type: "boolean",
      label: "Ignore non-Russian composer text before cursor",
      description:
        "Strips English boilerplate (like 'Continue from @thread:...', logs, URLs, and code) from BB's composer hint so English text in the draft never triggers speech translation into English.",
      default: true,
    },
    stripSilenceHallucinations: {
      type: "boolean",
      label: "Strip Whisper silence hallucinations",
      description:
        "Removes classic silence artifacts such as leading 'Thank you.' before Russian speech or standalone 'Субтитры сделал...' stamps.",
      default: true,
    },
    retryOnWrongLanguage: {
      type: "boolean",
      label: "Auto-retry if wrong language is detected",
      description:
        "If the first pass still returns Icelandic, Ukrainian, or pure English prose when language is 'ru', retries once with a strict Russian-only prompt.",
      default: true,
    },
    apiKey: {
      type: "string",
      label: "API key (for Groq / OpenAI / Custom)",
      description:
        "Stored encrypted on the BB server. Not needed when backend is Codex login or an unauthenticated local Custom server.",
      secret: true,
    },
    customEndpointUrl: {
      type: "string",
      label: "Custom endpoint URL",
      description:
        "Full OpenAI-compatible transcription URL when backend is Custom, e.g. http://127.0.0.1:8000/v1/audio/transcriptions.",
      experimental_schema: z
        .string()
        .max(512, "URL must be at most 512 characters"),
      default: "",
    },
    customModel: {
      type: "string",
      label: "Model override (optional)",
      description:
        "Leave empty to use the backend default (gpt-transcribe for Codex, whisper-large-v3 for Groq/Custom, gpt-4o-transcribe for OpenAI).",
      experimental_schema: z
        .string()
        .max(128, "Model name must be at most 128 characters"),
      default: "",
    },
  });

  async function primaryHostId(): Promise<string | null> {
    const config = await bb.sdk.system.config();
    return config.primaryHostId;
  }

  async function resolveServiceStatus(): Promise<PluginAiServiceStatus> {
    const cfg = await settings.get();
    const backend = cfg.backend as VoiceBackend;

    if (backend === "codex") {
      const hostId = await primaryHostId();
      if (hostId === null) {
        return { ready: false, message: "No primary machine is connected" };
      }
      const res = await host.call(
        "codexStatus",
        {},
        { hostId, timeoutMs: 5_000 },
      );
      return res.ready
        ? { ready: true }
        : { ready: false, message: res.message };
    }

    if (backend === "groq" || backend === "openai") {
      const hasKey = Boolean(cfg.apiKey && cfg.apiKey.trim().length > 0);
      return hasKey
        ? { ready: true }
        : {
            ready: false,
            message: `Add an API key in Settings → Installed plugins → Russian Voice for ${backend}`,
          };
    }

    const url = cfg.customEndpointUrl.trim();
    if (!url) {
      return {
        ready: false,
        message:
          "Set Custom endpoint URL in Settings → Installed plugins → Russian Voice",
      };
    }
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return {
          ready: false,
          message: "Custom endpoint URL must start with http:// or https://",
        };
      }
    } catch {
      return {
        ready: false,
        message: "Custom endpoint URL is not a valid URL",
      };
    }
    return { ready: true };
  }

  async function runSinglePass(args: {
    readonly file: File;
    readonly audioBase64Promise: () => Promise<string>;
    readonly backend: VoiceBackend;
    readonly model: string;
    readonly language: string;
    readonly prompt: string;
    readonly temperature: string | null;
    readonly apiKey: string | undefined;
    readonly customEndpointUrl: string;
    readonly signal: AbortSignal;
  }): Promise<string> {
    if (args.backend === "codex") {
      const hostId = await primaryHostId();
      if (hostId === null) {
        throw new Error("No primary machine is connected");
      }
      const audioBase64 = await args.audioBase64Promise();
      const result = await host.call(
        "codexTranscribe",
        {
          audioBase64,
          mimeType: args.file.type || "audio/webm",
          filename: args.file.name || "voice-input.webm",
          model: args.model,
          language: args.language,
          prompt: args.prompt.length > 0 ? args.prompt : null,
          temperature: args.temperature,
          timeoutMs: TRANSCRIBE_TIMEOUT_MS,
        },
        {
          hostId,
          signal: args.signal,
          timeoutMs: TRANSCRIBE_TIMEOUT_MS + HOST_RPC_GRACE_MS,
        },
      );
      if (!result.ok) {
        throw new Error(result.message);
      }
      if (!result.usedLanguageField) {
        bb.log.info(
          "Codex endpoint rejected the explicit `language` form field; used Russian prompt fallback",
        );
      }
      return result.text;
    }

    const endpointUrl =
      args.backend === "custom"
        ? args.customEndpointUrl.trim()
        : DEFAULT_ENDPOINTS[args.backend];

    return transcribeDirectHttp({
      endpointUrl,
      apiKey: args.apiKey,
      file: args.file,
      model: args.model,
      language: args.language,
      prompt: args.prompt,
      temperature: args.temperature,
      signal: args.signal,
    });
  }

  async function transcribeVoice(
    audio: File,
    options: { signal: AbortSignal; hint: string | null },
  ): Promise<string> {
    if (audio.size === 0) {
      throw new Error("Audio recording is empty");
    }
    if (audio.size > MAX_AUDIO_BYTES) {
      throw new Error(
        `Recordings over ${MAX_AUDIO_BYTES / (1024 * 1024)} MB are too large to transcribe`,
      );
    }

    const cfg = await settings.get();
    const backend = cfg.backend as VoiceBackend;
    const language = cfg.language.trim().toLowerCase() || "ru";
    const model = cfg.customModel.trim() || DEFAULT_MODELS[backend];

    let cachedBase64: string | null = null;
    const getAudioBase64 = async (): Promise<string> => {
      if (cachedBase64 === null) {
        cachedBase64 = Buffer.from(await audio.arrayBuffer()).toString(
          "base64",
        );
      }
      return cachedBase64;
    };

    const firstPrompt = buildTranscriptionPrompt({
      hint: options.hint,
      vocabulary: cfg.vocabulary,
      language,
      sanitizeHint: cfg.sanitizeComposerContext,
      strictRetry: false,
    });

    const firstRaw = await runSinglePass({
      file: audio,
      audioBase64Promise: getAudioBase64,
      backend,
      model,
      language,
      prompt: firstPrompt,
      temperature: "0",
      apiKey: cfg.apiKey,
      customEndpointUrl: cfg.customEndpointUrl,
      signal: options.signal,
    });

    const firstCleaned = cleanTranscript(firstRaw, {
      stripSilenceHallucinations: cfg.stripSilenceHallucinations,
      targetLanguage: language,
    });

    if (!cfg.retryOnWrongLanguage || options.signal.aborted) {
      return firstCleaned;
    }

    const check = detectWrongLanguageHallucination(firstCleaned, language);
    if (!check.suspicious) {
      return firstCleaned;
    }

    bb.log.warn(
      `Detected suspicious non-Russian transcript (${check.reason}): "${firstCleaned.slice(0, 120)}". Retrying with strict Russian prompt...`,
    );

    const strictPrompt = buildTranscriptionPrompt({
      hint: null,
      vocabulary: cfg.vocabulary,
      language,
      sanitizeHint: true,
      strictRetry: true,
    });

    try {
      const retryRaw = await runSinglePass({
        file: audio,
        audioBase64Promise: getAudioBase64,
        backend,
        model,
        language,
        prompt: strictPrompt,
        temperature: "0",
        apiKey: cfg.apiKey,
        customEndpointUrl: cfg.customEndpointUrl,
        signal: options.signal,
      });
      const retryCleaned = cleanTranscript(retryRaw, {
        stripSilenceHallucinations: cfg.stripSilenceHallucinations,
        targetLanguage: language,
      });
      const retryCheck = detectWrongLanguageHallucination(
        retryCleaned,
        language,
      );
      if (!retryCheck.suspicious && retryCleaned.length > 0) {
        return retryCleaned;
      }
      return retryCleaned.length > 0 ? retryCleaned : firstCleaned;
    } catch (retryErr) {
      bb.log.warn(
        `Strict Russian retry failed, returning initial transcript: ${retryErr instanceof Error ? retryErr.message : String(retryErr)}`,
      );
      return firstCleaned;
    }
  }

  bb.experimental_aiServices.register({
    id: VOICE_RU_SERVICE_ID,
    displayName: "Russian Voice",
    transcribe: transcribeVoice,
    status: resolveServiceStatus,
  });

  bb.cli.register(
    defineCli({
      name: "voice-ru",
      summary: "Inspect and test the Russian Voice transcription service",
      commands: {
        status: cliCommand({
          summary: "Show active backend, language lock, and readiness",
          options: {
            json: {
              type: "boolean",
              description: "Emit machine-readable JSON",
            },
          },
          async run(input) {
            const cfg = await settings.get();
            const backend = cfg.backend as VoiceBackend;
            const status = await resolveServiceStatus();
            const model = cfg.customModel.trim() || DEFAULT_MODELS[backend];
            const payload = {
              serviceId: VOICE_RU_SERVICE_ID,
              pluginId: bb.pluginId,
              backend,
              model,
              language: cfg.language.trim().toLowerCase() || "ru",
              sanitizeComposerContext: cfg.sanitizeComposerContext,
              stripSilenceHallucinations: cfg.stripSilenceHallucinations,
              retryOnWrongLanguage: cfg.retryOnWrongLanguage,
              hasApiKey: Boolean(cfg.apiKey && cfg.apiKey.trim().length > 0),
              customEndpointUrl: cfg.customEndpointUrl.trim() || null,
              status,
            };

            if (input.options.json) {
              return { exitCode: 0, stdout: JSON.stringify(payload, null, 2) };
            }

            const lines = [
              `Service: ${bb.pluginId}/${VOICE_RU_SERVICE_ID} (Russian Voice)`,
              `Backend: ${payload.backend} (model: ${payload.model})`,
              `Language lock: ${payload.language}`,
              `Sanitize composer context: ${payload.sanitizeComposerContext ? "on" : "off"}`,
              `Strip silence hallucinations: ${payload.stripSilenceHallucinations ? "on" : "off"}`,
              `Retry on wrong language: ${payload.retryOnWrongLanguage ? "on" : "off"}`,
              `Status: ${status.ready ? "Ready" : `Not ready (${status.message})`}`,
              `Activate in BB: bb settings ai-services set voice ${VOICE_RU_SERVICE_ID} --plugin ${bb.pluginId}`,
            ];
            return { exitCode: 0, stdout: lines.join("\n") };
          },
        }),
        "preview-prompt": cliCommand({
          summary:
            "Preview how a composer text-before-cursor hint is sanitized into the STT prompt",
          options: {
            hint: {
              type: "string",
              description: "Simulated composer text before cursor",
            },
            strict: {
              type: "boolean",
              description: "Preview the strict retry prompt",
            },
            json: {
              type: "boolean",
              description: "Emit machine-readable JSON",
            },
          },
          async run(input) {
            const cfg = await settings.get();
            const rawHint = input.options.hint ?? null;
            const sanitizedHint = cfg.sanitizeComposerContext
              ? sanitizeComposerHint(rawHint)
              : rawHint;
            const prompt = buildTranscriptionPrompt({
              hint: rawHint,
              vocabulary: cfg.vocabulary,
              language: cfg.language,
              sanitizeHint: cfg.sanitizeComposerContext,
              strictRetry: input.options.strict,
            });

            if (input.options.json) {
              return {
                exitCode: 0,
                stdout: JSON.stringify(
                  { rawHint, sanitizedHint, prompt },
                  null,
                  2,
                ),
              };
            }

            return {
              exitCode: 0,
              stdout: [
                `Raw hint: ${rawHint ?? "(empty)"}`,
                `Sanitized hint: ${sanitizedHint ?? "(discarded)"}`,
                `Final prompt: ${prompt}`,
              ].join("\n"),
            };
          },
        }),
        activate: cliCommand({
          summary:
            "Print or verify the command to select Russian Voice for BB microphone input",
          options: {
            json: {
              type: "boolean",
              description: "Emit machine-readable JSON",
            },
          },
          async run(input) {
            const status = await resolveServiceStatus();
            if (!status.ready) {
              throw new PluginCliError(
                `Russian Voice is not ready: ${status.message}`,
                {
                  code: "service_not_ready",
                  hint: "Check `bb voice-ru status` or configure Settings → Installed plugins → Russian Voice.",
                },
              );
            }
            const command = `bb settings ai-services set voice ${VOICE_RU_SERVICE_ID} --plugin ${bb.pluginId}`;
            if (input.options.json) {
              return {
                exitCode: 0,
                stdout: JSON.stringify({ ready: true, command }, null, 2),
              };
            }
            return {
              exitCode: 0,
              stdout: `Run:\n  ${command}`,
            };
          },
        }),
      },
    }),
  );
}
