# Russian Voice for BB (`bb-plugin-voice-ru`)

Russian-locked voice transcription service (**Settings → AI services → Voice**) for BB on Windows, macOS, and Linux.

## Why it exists

BB's built-in voice services do not pass an explicit `language="ru"` parameter and forward raw text before the cursor (`textBeforeCursor()`) as the transcription `hint`. When a draft is empty, begins with a brief pause, or already contains English text (`Continue from @thread:...`, stack traces, URLs, or code), speech-to-text models often:

- translate Russian speech into English instead of transcribing it verbatim;
- prepend Whisper silence hallucinations (`Thank you.`, `Субтитры сделал...`);
- drift into Ukrainian or Icelandic phonetic loops on short or noisy clips.

`bb-plugin-voice-ru` registers a **Russian Voice** (`ru`) AI service that hard-locks `language="ru"`, strips non-Russian draft hints before the cursor, primes Russian + developer terminology, cleans silence artifacts, and retries once with a strict Russian prompt if wrong-language output is ever detected.

## Backends

Configure under **Settings → Installed plugins → Russian Voice** or via `bb plugin config voice-ru`:

1. **`codex` (default)** — reuses your existing `codex login` session on BB's primary machine (`gpt-transcribe`, or `gpt-4o-transcribe` for API-key Codex logins). Works on Windows, macOS, and Linux without extra API keys, `ffmpeg`, or gigabyte model downloads.
2. **`groq`** — Groq Cloud `whisper-large-v3` (`https://api.groq.com/openai/v1/audio/transcriptions`). Requires your Groq API key stored in `apiKey`.
3. **`openai`** — OpenAI `gpt-4o-transcribe` (`https://api.openai.com/v1/audio/transcriptions`). Requires your OpenAI API key stored in `apiKey`.
4. **`custom`** — any OpenAI-compatible `/v1/audio/transcriptions` endpoint (`customEndpointUrl`), such as local `faster-whisper-server`, `whisper.cpp`, or a self-hosted GigaAM server.

## Install & activate

Install from the **bb-community** marketplace in BB, directly from GitHub:

```sh
bb plugin install git:https://github.com/paatrofimov/bb-plugin-voice-ru.git
bb settings ai-services set voice ru --plugin voice-ru
```

Or from a local checkout:

```sh
npm install --include=dev
bb plugin build
bb plugin install .
bb settings ai-services set voice ru --plugin voice-ru
```

## CLI commands

```sh
bb voice-ru status [--json]
bb voice-ru preview-prompt --hint "Continue from @thread:thr_abc123" [--strict] [--json]
bb voice-ru activate [--json]
bb voice transcribe ./sample.wav --type audio/wav
```

## Settings reference

| Key | Default | Description |
| --- | --- | --- |
| `backend` | `codex` | `codex`, `groq`, `openai`, or `custom`. |
| `language` | `ru` | ISO-639-1 language code passed to the transcription endpoint. |
| `vocabulary` | Developer terms | Russian and technical terms passed in the transcription prompt. |
| `sanitizeComposerContext` | `true` | Discards non-Russian text before the cursor so English drafts never trigger English translation. |
| `stripSilenceHallucinations` | `true` | Removes leading `Thank you.` before Russian speech and standalone Whisper subtitle stamps. |
| `retryOnWrongLanguage` | `true` | Retries once with a strict Russian-only prompt if Icelandic, Ukrainian, or English prose is detected. |
| `apiKey` | *(secret)* | Server-stored secret API key for `groq`, `openai`, or authenticated `custom` endpoints. |
| `customEndpointUrl` | `""` | Full HTTP(S) transcription URL when `backend` is `custom`. |
| `customModel` | `""` | Optional model override (`gpt-transcribe`, `whisper-large-v3`, `gpt-4o-transcribe`, etc.). |

## Development

```sh
npm run typecheck
npm test
bb plugin build
bb plugin publish --check
```

## License

MIT
