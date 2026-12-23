import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_VOCABULARY,
  buildTranscriptionPrompt,
  cleanTranscript,
  detectWrongLanguageHallucination,
  sanitizeComposerHint,
} from "./voice-logic.ts";

describe("sanitizeComposerHint", () => {
  it("discards English handoff prefixes and stack traces", () => {
    assert.equal(
      sanitizeComposerHint("Continue from @thread:thr_vffvpwdrmg "),
      null,
    );
    assert.equal(
      sanitizeComposerHint(
        "Command thread.start failed error ACP agent did not answer initialize within 60000 ms",
      ),
      null,
    );
    assert.equal(
      sanitizeComposerHint(
        "YouTrack 403: <html><head><title>403 Forbidden</title></head></html>",
      ),
      null,
    );
  });

  it("keeps genuine Russian composer context while stripping @thread mentions", () => {
    const result = sanitizeComposerHint(
      "Continue from @thread:thr_vffvpwdrmg Давай проверим перевод форм на САР и посмотрим тесты",
    );
    assert.equal(
      result,
      "Давай проверим перевод форм на САР и посмотрим тесты",
    );
  });

  it("discards Ukrainian or Icelandic contaminated hints so errors do not cascade", () => {
    assert.equal(
      sanitizeComposerHint("Мене смущає, що ти запушився, окно підтвердження"),
      null,
    );
    assert.equal(
      sanitizeComposerHint("Fyrir hvaða í nazvaníu Aðað er það"),
      null,
    );
  });
});

describe("buildTranscriptionPrompt", () => {
  it("builds a Russian-locked prompt even when composer hint is English", () => {
    const prompt = buildTranscriptionPrompt({
      hint: "Continue from @thread:thr_vffvpwdrmg",
      vocabulary: DEFAULT_VOCABULARY,
      language: "ru",
      sanitizeHint: true,
    });
    assert.match(prompt, /Русская речь/u);
    assert.match(prompt, /GitLab/u);
    assert.doesNotMatch(prompt, /Continue from/u);
  });

  it("includes Russian composer context when non-strict", () => {
    const prompt = buildTranscriptionPrompt({
      hint: "Посмотри файл настроек плагина",
      vocabulary: "Контур, САР",
      language: "ru",
      sanitizeHint: true,
    });
    assert.match(prompt, /Предыдущий русский текст: Посмотри файл настроек плагина/u);
  });
});

describe("cleanTranscript", () => {
  it("strips standalone Whisper silence hallucinations", () => {
    assert.equal(
      cleanTranscript("Thank you.", {
        stripSilenceHallucinations: true,
        targetLanguage: "ru",
      }),
      "",
    );
    assert.equal(
      cleanTranscript("Субтитры сделал DimaTorzok", {
        stripSilenceHallucinations: true,
        targetLanguage: "ru",
      }),
      "",
    );
    assert.equal(
      cleanTranscript("Продолжение следует...", {
        stripSilenceHallucinations: true,
        targetLanguage: "ru",
      }),
      "",
    );
  });

  it("strips leading Thank you. before Russian speech", () => {
    assert.equal(
      cleanTranscript("Thank you. Проверь тесты, которые падали в CI.", {
        stripSilenceHallucinations: true,
        targetLanguage: "ru",
      }),
      "Проверь тесты, которые падали в CI.",
    );
  });

  it("preserves normal Russian + English technical terms", () => {
    assert.equal(
      cleanTranscript("Посмотри FLASH-2310 в GitLab и запусти тесты на САР", {
        stripSilenceHallucinations: true,
        targetLanguage: "ru",
      }),
      "Посмотри FLASH-2310 в GitLab и запусти тесты на САР",
    );
  });
});

describe("detectWrongLanguageHallucination", () => {
  it("flags real Icelandic, Ukrainian, and English-translation hallucinations from prompt history", () => {
    assert.deepEqual(
      detectWrongLanguageHallucination(
        "Fyrir hvaða í nazvaníu Aðað er það er það er það. Hvala.",
        "ru",
      ),
      { suspicious: true, reason: "icelandic" },
    );

    assert.deepEqual(
      detectWrongLanguageHallucination(
        "Ну давай добавим настройку. Мене смущає, що ти запушився, окно підтвердження.",
        "ru",
      ),
      { suspicious: true, reason: "ukrainian" },
    );

    assert.deepEqual(
      detectWrongLanguageHallucination(
        'First of all, Where is the number of 190 days? I see in the code, that number is from the settings.',
        "ru",
      ),
      { suspicious: true, reason: "english_translation" },
    );
  });

  it("does not flag Russian speech with technical English identifiers or short commands", () => {
    assert.deepEqual(
      detectWrongLanguageHallucination(
        "Проверь FLASH-1915, Awaiting Merge и git status в worktree",
        "ru",
      ),
      { suspicious: false, reason: null },
    );
    assert.deepEqual(
      detectWrongLanguageHallucination("FLASH-1915 CI green", "ru"),
      { suspicious: false, reason: null },
    );
  });
});
