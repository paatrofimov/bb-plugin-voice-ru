Keep Russian speech recognition locked to Russian across Windows, macOS, and Linux, even when your draft starts with English text, code, or logs.

## What you get

- A **Russian Voice** (`ru`) service in **Settings → AI services → Voice** and `bb voice transcribe`.
- An explicit `language="ru"` parameter sent to the speech-to-text endpoint so models transcribe Russian verbatim instead of translating into English or drifting into Ukrainian or Icelandic.
- Composer hint sanitization that strips English prefixes before the cursor (`Continue from @thread:...`, URLs, HTML, stack traces, and fenced code) while preserving genuine Russian draft text.
- A customizable developer vocabulary (`GitLab`, `merge request`, `worktree`, `Claude Code`, `Codex`, `CI`, and your own project terms) plus optional removal of Whisper silence stamps such as leading `Thank you.` or `Субтитры сделал...`.
- Automatic one-pass retry with a strict Russian-only prompt if the backend ever returns Icelandic, Ukrainian, or pure English prose.
- A `bb voice-ru` CLI (`bb voice-ru status`, `bb voice-ru preview-prompt`, `bb voice-ru activate`) to inspect readiness and test how composer hints are sanitized.

## How it works

Select **Russian Voice** under **Settings → AI services → Voice**, or run `bb settings ai-services set voice ru --plugin voice-ru`. When you press BB's microphone button, BB sends the recorded clip and the text before your cursor to this plugin, which sanitizes the hint, attaches your Russian developer vocabulary, requests `language="ru"`, cleans silence artifacts, and returns the transcript to the composer.

## Backends and requirements

- **Codex login (default):** uses your existing `codex login` session on BB's primary machine with `gpt-transcribe` (or `gpt-4o-transcribe` for API-key Codex auth). Needs no separate API key, `ffmpeg`, or local model download.
- **Groq Cloud:** sends audio to `https://api.groq.com/openai/v1/audio/transcriptions` (`whisper-large-v3` by default); requires your own Groq API key and is billed to your Groq account.
- **OpenAI API:** sends audio to `https://api.openai.com/v1/audio/transcriptions` (`gpt-4o-transcribe` by default); requires your own OpenAI API key and is billed per minute by OpenAI.
- **Custom OpenAI-compatible URL:** sends multipart transcription requests to an HTTP(S) endpoint you host (such as `faster-whisper-server`, `whisper.cpp`, or a GigaAM server), with an optional secret API key.
