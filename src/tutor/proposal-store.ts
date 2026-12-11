import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { commandV2Schema } from "../history-schema.js";
import { commandSchema } from "../schema.js";
import { TutorAdapterError } from "./errors.js";
import { tutorProposalSchema } from "./provider.js";

const previewIdSchema = z.uuid();

const proposalPreviewSchema = z.object({
  previewVersion: z.literal(1),
  previewId: previewIdSchema,
  providerId: z.string().min(1),
  instructionalText: z.string().min(1),
  proposal: tutorProposalSchema,
  command: z.union([commandSchema, commandV2Schema]),
}).strict();

export type ProposalPreview = z.infer<typeof proposalPreviewSchema>;

export class ProposalPreviewStore {
  private readonly directory: string;

  public constructor(databasePath: string) {
    this.directory = `${resolve(databasePath)}.tutor-proposals`;
  }

  private pathFor(previewId: string): string {
    const validated = previewIdSchema.safeParse(previewId);
    if (!validated.success) {
      throw new TutorAdapterError("INVALID_PREVIEW_ID", "The proposal preview ID is malformed.");
    }
    return resolve(this.directory, `${validated.data}.json`);
  }

  public async save(input: Omit<ProposalPreview, "previewVersion" | "previewId">): Promise<ProposalPreview> {
    const preview = proposalPreviewSchema.parse({
      previewVersion: 1,
      previewId: randomUUID(),
      ...input,
    });
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await writeFile(this.pathFor(preview.previewId), `${JSON.stringify(preview, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    });
    return preview;
  }

  public async load(previewId: string): Promise<ProposalPreview> {
    let text: string;
    try {
      text = await readFile(this.pathFor(previewId), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new TutorAdapterError("PREVIEW_NOT_FOUND", "The proposal preview does not exist or was already consumed.");
      }
      throw error;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new TutorAdapterError("CORRUPT_PREVIEW", "The stored proposal preview is not valid JSON.");
    }
    const parsed = proposalPreviewSchema.safeParse(raw);
    if (!parsed.success) {
      throw new TutorAdapterError("CORRUPT_PREVIEW", "The stored proposal preview is malformed or unsupported.");
    }
    return parsed.data;
  }

  public async remove(previewId: string): Promise<void> {
    await rm(this.pathFor(previewId), { force: true });
  }
}
