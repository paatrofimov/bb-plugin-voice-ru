import assert from "node:assert/strict";
import { dirname } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  createFakePluginHost,
  experimental_scanPublicSdkOnly,
} from "@get-bb/plugin-sdk/testing";
import plugin, { VOICE_RU_SERVICE_ID } from "./server.ts";

const PACKAGE_ROOT = dirname(fileURLToPath(import.meta.url));

describe("bb-plugin-voice-ru package & server", () => {
  it("uses only public @get-bb/plugin-sdk imports", () => {
    const scan = experimental_scanPublicSdkOnly(PACKAGE_ROOT);
    assert.deepEqual(scan.violations, []);
    assert.deepEqual(scan.privateDependencies, []);
  });

  it("registers Russian Voice AI service, strips English composer hints, and retries on wrong-language hallucination", async () => {
    const hostCalls: Array<{ method: string; input: unknown }> = [];
    let transcribeAttempt = 0;

    const { bb, harness } = createFakePluginHost({
      pluginId: "voice-ru",
      sdk: {
        system: {
          config: async () =>
            ({
              primaryHostId: "host_primary",
            }) as Awaited<ReturnType<typeof bb.sdk.system.config>>,
        },
      },
      experimental_callHostRpc: async (call) => {
        hostCalls.push({ method: call.method, input: call.input });
        if (call.method === "codexStatus") {
          return { ready: true, authMode: "chatgpt" };
        }
        if (call.method === "codexTranscribe") {
          transcribeAttempt += 1;
          if (transcribeAttempt === 1) {
            return {
              ok: true,
              text: "Fyrir hvaða í nazvaníu Aðað er það er það",
              usedLanguageField: true,
            };
          }
          return {
            ok: true,
            text: "Thank you. Проверь существующие чаты и историю промптов.",
            usedLanguageField: true,
          };
        }
        throw new Error(`Unexpected host RPC: ${call.method}`);
      },
    });

    try {
      await plugin(bb);

      const services = harness.registrations.aiServiceRegistrations;
      assert.equal(services.length, 1);
      const service = services[0]!;
      assert.equal(service.id, VOICE_RU_SERVICE_ID);
      assert.equal(service.displayName, "Russian Voice");
      assert.ok(service.status);
      assert.ok(service.transcribe);

      const status = await service.status();
      assert.deepEqual(status, { ready: true });

      const audioFile = new File(
        [new Uint8Array([1, 2, 3, 4])],
        "recording.webm",
        { type: "audio/webm" },
      );
      const transcript = await service.transcribe(audioFile, {
        signal: new AbortController().signal,
        hint: "Continue from @thread:thr_vffvpwdrmg",
      });

      assert.equal(
        transcript,
        "Проверь существующие чаты и историю промптов.",
      );
      assert.equal(transcribeAttempt, 2);

      const firstCallInput = hostCalls[1]!.input as {
        language: string;
        prompt: string;
      };
      assert.equal(firstCallInput.language, "ru");
      assert.doesNotMatch(firstCallInput.prompt, /Continue from/u);

      const secondCallInput = hostCalls[2]!.input as {
        language: string;
        prompt: string;
      };
      assert.equal(secondCallInput.language, "ru");
      assert.match(secondCallInput.prompt, /Строго русская речь/u);

      const cliStatus = await harness.behavior.runCli(["status", "--json"]);
      assert.equal(cliStatus.exitCode, 0);
      const parsedStatus = JSON.parse(cliStatus.stdout ?? "{}");
      assert.equal(parsedStatus.language, "ru");
      assert.equal(parsedStatus.backend, "codex");
      assert.deepEqual(parsedStatus.status, { ready: true });
    } finally {
      await harness.lifecycle.dispose();
    }
  });
});
