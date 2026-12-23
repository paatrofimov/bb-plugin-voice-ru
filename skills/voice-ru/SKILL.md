---
name: voice-ru
description: "Inspect, configure, or troubleshoot the Russian Voice (`voice-ru`) transcription service for BB voice input, including backend selection (Codex, Groq, OpenAI, Custom), language lock, and composer hint sanitization."
---

# Russian Voice (`voice-ru`)

`bb-plugin-voice-ru` registers the **Russian Voice** (`ru`) AI service for BB's microphone button and `bb voice transcribe`.

It prevents wrong-language voice transcription (such as accidental English translation, Icelandic, or Ukrainian hallucinations) by:
1. Passing an explicit `language="ru"` parameter to the transcription endpoint.
2. Sanitizing BB's `textBeforeCursor` composer hint so English text in the draft (`Continue from @thread:...`, logs, URLs, or code blocks) is stripped instead of priming the speech model to output English.
3. Supplying a customizable Russian developer vocabulary (`GitLab, merge request, worktree, Claude Code, Codex, CI, ...`).
4. Stripping Whisper silence hallucinations (such as leading `Thank you.` before Cyrillic speech or standalone `Субтитры сделал...` stamps) and auto-retrying once with a strict Russian prompt if foreign-language output is detected.

## Commands

```sh
bb voice-ru status [--json]
bb voice-ru preview-prompt [--hint "<text>"] [--strict] [--json]
bb voice-ru activate [--json]
bb plugin config voice-ru
bb settings ai-services set voice ru --plugin voice-ru
bb voice transcribe <audio-file> [--type audio/wav]
```

## Settings (`bb plugin config voice-ru set <key> <value>`)

- `backend`: `codex` (default, uses local Codex login with no extra API key), `groq` (`whisper-large-v3`), `openai` (`gpt-4o-transcribe`), or `custom` (any OpenAI-compatible `/v1/audio/transcriptions` URL).
- `language`: ISO-639-1 language code (default `ru`).
- `vocabulary`: Russian and technical terms included in the transcription prompt.
- `sanitizeComposerContext`: `true` (default) discards non-Russian composer prefixes before cursor.
- `stripSilenceHallucinations`: `true` (default) strips Whisper silence artifacts.
- `retryOnWrongLanguage`: `true` (default) retries once if Icelandic, Ukrainian, or pure English prose is returned when `language` is `ru`.
- `apiKey`: Secret API key for `groq`, `openai`, or authenticated `custom` endpoints.
- `customEndpointUrl`: Full URL for `custom` backend (e.g. `http://127.0.0.1:8000/v1/audio/transcriptions`).
- `customModel`: Optional model name override.
