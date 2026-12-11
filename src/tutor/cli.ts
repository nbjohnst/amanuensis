#!/usr/bin/env node
import { resolve } from "node:path";
import { z } from "zod";
import { CliTutorCommandBridge } from "./command-bridge.js";
import { TutorAdapterError } from "./errors.js";
import { MockTutorProvider } from "./providers/mock.js";
import { OpenAiTutorProvider } from "./providers/openai.js";
import { GeminiTutorProvider } from "./providers/gemini.js";
import type { TutorProvider } from "./provider.js";
import { ProposalPreviewStore } from "./proposal-store.js";
import { TutorSession } from "./session.js";

function option(args: string[], name: string, required = true): string | undefined {
  const index = args.indexOf(name);
  const candidate = index >= 0 ? args[index + 1] : undefined;
  const value = candidate?.startsWith("--") === true ? undefined : candidate;
  if (required && value === undefined) throw new TutorAdapterError("MISSING_OPTION", `Missing ${name}.`);
  return value;
}

function providerFor(name: string, live: boolean): TutorProvider {
  if (name === "mock-a" || name === "mock-b") return new MockTutorProvider(name);
  if (name === "openai") {
    return new OpenAiTutorProvider({
      apiKey: process.env.OPENAI_API_KEY ?? "",
      model: process.env.AMANUENSIS_OPENAI_MODEL ?? "",
      live,
    });
  }
  if (name === "gemini") {
    return new GeminiTutorProvider({
      apiKey: process.env.GEMINI_API_KEY ?? "",
      model: process.env.AMANUENSIS_GEMINI_MODEL ?? "",
      live,
    });
  }
  throw new TutorAdapterError("UNKNOWN_PROVIDER", `Unknown tutor provider ${name}.`);
}

function contextSummary(context: Awaited<ReturnType<CliTutorCommandBridge["loadContext"]>>) {
  return {
    revision: context.revision,
    navigationKind: context.navigationKind,
    activePrompt: context.activeFrame?.prompt ?? null,
    ancestors: context.ancestors.map((frame) => ({ id: frame.id, prompt: frame.prompt })),
    returnPath: context.returnPath,
    pause: context.pause,
    nextAction: context.nextAction,
    occurrenceId: context.occurrenceHistory?.occurrence.occurrenceId ?? null,
    entryCount: context.occurrenceHistory?.entries.length ?? 0,
    evidenceCount: context.evidence.length,
    resolutionCount: context.resolutions.length,
  };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dbPath = resolve(option(args, "--db")!);
  const bridge = new CliTutorCommandBridge(dbPath);
  const previews = new ProposalPreviewStore(dbPath);
  if (args.includes("--authorize")) {
    throw new TutorAdapterError(
      "UNSUPPORTED_OPTION",
      "--authorize cannot approve an unseen model action. Preview the proposal, then use --approve <preview-id>.",
    );
  }
  if (args.includes("--retry-pending")) {
    const session = new TutorSession(bridge, new MockTutorProvider("recovery-host"));
    const recovered = await session.retryPending();
    process.stdout.write(`${JSON.stringify({
      committedReceipt: recovered.receipt,
      authoritativeAfter: contextSummary(recovered.contextAfter),
    }, null, 2)}\n`);
    return;
  }
  const approvalId = option(args, "--approve", false);
  if (approvalId !== undefined) {
    const preview = await previews.load(approvalId);
    const session = new TutorSession(bridge, new MockTutorProvider("approval-host"));
    try {
      const executed = await session.executeExact(preview.command);
      await previews.remove(approvalId);
      process.stdout.write(`${JSON.stringify({
        previewId: preview.previewId,
        provider: preview.providerId,
        instructionalText: preview.instructionalText,
        approvedCommand: preview.command,
        committedReceipt: executed.receipt,
        authoritativeAfter: contextSummary(executed.contextAfter),
      }, null, 2)}\n`);
      return;
    } catch (error) {
      await previews.remove(approvalId);
      throw error;
    }
  }
  const providerName = option(args, "--provider")!;
  const learnerMessage = option(args, "--message", false) ?? "";
  const live = args.includes("--live");
  const assistanceRaw = option(args, "--assistance", false);
  const assistance = assistanceRaw === undefined
    ? undefined
    : z.enum(["none", "hint", "worked-example", "prompted"]).parse(assistanceRaw);

  const session = new TutorSession(bridge, providerFor(providerName, live));
  const result = await session.preview(learnerMessage, {
    ...(assistance === undefined ? {} : { assistance }),
  });
  const preview = result.command === null || result.proposal === null
    ? null
    : await previews.save({
      providerId: result.providerId,
      instructionalText: result.instructionalText,
      proposal: result.proposal,
      command: result.command,
    });
  process.stdout.write(`${JSON.stringify({
    provider: result.providerId,
    authoritativeBefore: contextSummary(result.contextBefore),
    instructionalText: result.instructionalText,
    proposedAction: result.proposal,
    proposalPreviewId: preview?.previewId ?? null,
    concreteCommand: preview?.command ?? null,
    committedReceipt: null,
    authoritativeAfter: contextSummary(result.contextBefore),
  }, null, 2)}\n`);
}

main().catch((error: unknown) => {
  const payload = error instanceof TutorAdapterError
    ? { code: error.code, message: error.message, retryable: error.retryable }
    : error instanceof z.ZodError
      ? { code: "INVALID_EXTERNAL_JSON", message: z.prettifyError(error), retryable: false }
      : { code: "UNEXPECTED", message: error instanceof Error ? error.message : String(error), retryable: false };
  process.stderr.write(`${JSON.stringify(payload)}\n`);
  process.exitCode = 1;
});
