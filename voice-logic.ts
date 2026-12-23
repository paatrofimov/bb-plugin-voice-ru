export const DEFAULT_VOCABULARY =
  "Git, GitLab, GitHub, YouTrack, Jira, merge request, мёрдж-реквест, pull request, MR, PR, worktree, ветка, ребейз, коммит, пуш, ревью, саморевью, тред, чат, плагин, контекст, промпт, тесты, CI, CD, прод, деплой, TypeScript, Python, C#, CSharpier, Claude Code, Codex, Antigravity, Gemini, bb";

const MAX_HINT_TAIL_CHARS = 220;
const MAX_PROMPT_CHARS = 900;

const CYRILLIC_RE = /[а-яА-ЯёЁ]/gu;
const ANY_LETTER_RE = /\p{L}/gu;
const ICELANDIC_CHAR_RE = /[ðþæÐÞÆ]/u;
const ICELANDIC_WORD_RE = /\b(?:fyrir|hvaða|það|núðan|erum)\b/iu;
const UKRAINIAN_CHAR_RE = /[іїєґІЇЄҐ]/u;

const ENGLISH_FUNCTION_WORDS = new Set([
  "the",
  "and",
  "that",
  "this",
  "which",
  "what",
  "where",
  "when",
  "because",
  "should",
  "would",
  "could",
  "dont",
  "don't",
  "its",
  "it's",
  "lets",
  "let's",
  "there",
  "have",
  "with",
  "from",
  "into",
  "about",
  "very",
  "not",
  "are",
  "was",
  "were",
  "will",
  "thank",
  "thanks",
  "please",
  "make",
  "need",
  "then",
  "just",
]);

const STANDALONE_SILENCE_HALLUCINATIONS: readonly RegExp[] = [
  /^thank you\.?!*$/iu,
  /^thanks for watching\.?!*$/iu,
  /^thank you for watching\.?!*$/iu,
  /^субтитры\s+(?:сделал|создавал|подготовил|добавил|делал)\s+[\p{L}\p{N}_.-]+\.?!*$/iu,
  /^редактор\s+субтитров\s+[\p{L}\p{N}\s_.-]{1,50}\.?!*$/iu,
  /^корректор\s+[\p{L}\p{N}\s_.-]{1,50}\.?!*$/iu,
  /^продолжение\s+следует\.{0,3}!*$/iu,
];

const LEADING_THANK_YOU_BEFORE_CYRILLIC_RE =
  /^(?:(?:\*[a-z]+\*\s*)*(?:thank you|thanks for watching)[.!?,;:\s]+)+(?=[«"„“'([\-–—]*[а-яА-ЯёЁ])/iu;

const TRAILING_RU_SUBTITLE_STAMP_RE =
  /\s+(?:субтитры\s+(?:сделал|создавал|подготовил|добавил|делал)\s+[\p{L}\p{N}_.-]+\.?|продолжение\s+следует\.{0,3})$/iu;

/**
 * Cleans `textBeforeCursor` coming from BB's composer so English boilerplate
 * (`Continue from @thread:...`, stack traces, logs, code blocks, URLs) never
 * tricks the STT model into translating Russian speech into English.
 */
export function sanitizeComposerHint(
  hint: string | null | undefined,
): string | null {
  if (!hint) return null;

  let cleaned = hint
    .replace(/```[\s\S]*?```/gu, " ")
    .replace(/<[^>]{1,200}>/gu, " ")
    .replace(/\bhttps?:\/\/\S+/giu, " ")
    .replace(/\bContinue from\s+@thread:[A-Za-z0-9_#=-]+/giu, " ")
    .replace(/@thread:[A-Za-z0-9_#=-]+/giu, " ")
    .replace(/\s+/gu, " ")
    .trim();

  if (cleaned.length === 0) return null;

  if (cleaned.length > MAX_HINT_TAIL_CHARS) {
    cleaned = cleaned.slice(-MAX_HINT_TAIL_CHARS);
    const firstSpace = cleaned.indexOf(" ");
    if (firstSpace > 0 && firstSpace < 32) {
      cleaned = cleaned.slice(firstSpace + 1).trim();
    }
  }

  if (
    ICELANDIC_CHAR_RE.test(cleaned) ||
    UKRAINIAN_CHAR_RE.test(cleaned)
  ) {
    return null;
  }

  const cyrillicCount = (cleaned.match(CYRILLIC_RE) ?? []).length;
  const totalLetters = (cleaned.match(ANY_LETTER_RE) ?? []).length;

  if (cyrillicCount < 3 || totalLetters === 0) {
    return null;
  }

  if (cyrillicCount / totalLetters < 0.5) {
    return null;
  }

  return cleaned;
}

export interface BuildPromptOptions {
  readonly hint: string | null | undefined;
  readonly vocabulary: string;
  readonly language: string;
  readonly sanitizeHint: boolean;
  readonly strictRetry?: boolean;
}

export function buildTranscriptionPrompt(options: BuildPromptOptions): string {
  const lang = options.language.trim().toLowerCase() || "ru";
  const vocab = options.vocabulary.replace(/\s+/gu, " ").trim();
  const effectiveHint = options.strictRetry
    ? null
    : options.sanitizeHint
      ? sanitizeComposerHint(options.hint)
      : (options.hint?.replace(/\s+/gu, " ").trim() || null);

  const parts: string[] = [];

  if (lang === "ru") {
    parts.push(
      options.strictRetry
        ? "Строго русская речь. Транскрибируй дословно на русском языке кириллицей, без перевода на английский, украинский или исландский."
        : "Русская речь. Транскрибируй на русском языке кириллицей, без перевода на английский.",
    );
    if (vocab.length > 0) {
      parts.push(`Словарь терминов: ${vocab}.`);
    }
    if (effectiveHint) {
      parts.push(`Предыдущий русский текст: ${effectiveHint}`);
    }
  } else {
    if (vocab.length > 0) {
      parts.push(vocab);
    }
    if (effectiveHint) {
      parts.push(effectiveHint);
    }
  }

  const joined = parts.join(" ").trim();
  return joined.length <= MAX_PROMPT_CHARS
    ? joined
    : joined.slice(0, MAX_PROMPT_CHARS).trim();
}

export function cleanTranscript(
  raw: string,
  options: {
    readonly stripSilenceHallucinations: boolean;
    readonly targetLanguage: string;
  },
): string {
  let text = raw.replace(/\s+/gu, " ").trim();
  if (text.length === 0) return "";
  if (!options.stripSilenceHallucinations) return text;

  for (const pattern of STANDALONE_SILENCE_HALLUCINATIONS) {
    if (pattern.test(text)) {
      return "";
    }
  }

  if (options.targetLanguage.trim().toLowerCase() === "ru") {
    text = text.replace(LEADING_THANK_YOU_BEFORE_CYRILLIC_RE, "").trim();
    text = text.replace(TRAILING_RU_SUBTITLE_STAMP_RE, "").trim();
  }

  return text;
}

export type WrongLanguageReason =
  | "icelandic"
  | "ukrainian"
  | "english_translation";

export function detectWrongLanguageHallucination(
  text: string,
  targetLanguage: string,
): { suspicious: boolean; reason: WrongLanguageReason | null } {
  const trimmed = text.trim();
  if (
    trimmed.length === 0 ||
    targetLanguage.trim().toLowerCase() !== "ru"
  ) {
    return { suspicious: false, reason: null };
  }

  if (ICELANDIC_CHAR_RE.test(trimmed) || ICELANDIC_WORD_RE.test(trimmed)) {
    return { suspicious: true, reason: "icelandic" };
  }

  if (UKRAINIAN_CHAR_RE.test(trimmed)) {
    return { suspicious: true, reason: "ukrainian" };
  }

  const hasCyrillic = /[а-яА-ЯёЁ]/u.test(trimmed);
  if (!hasCyrillic) {
    const words = trimmed.match(/[A-Za-z']+/gu) ?? [];
    if (words.length >= 5) {
      let englishStopHits = 0;
      for (const word of words) {
        if (ENGLISH_FUNCTION_WORDS.has(word.toLowerCase())) {
          englishStopHits += 1;
        }
      }
      if (englishStopHits >= 2) {
        return { suspicious: true, reason: "english_translation" };
      }
    }
  }

  return { suspicious: false, reason: null };
}

export function extractTranscriptTextFromJson(bodyText: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    throw new Error("Transcription endpoint returned invalid JSON");
  }
  if (
    parsed !== null &&
    typeof parsed === "object" &&
    "text" in parsed &&
    typeof (parsed as { text: unknown }).text === "string"
  ) {
    return (parsed as { text: string }).text;
  }
  throw new Error("Transcription response JSON did not contain a string `text` field");
}
