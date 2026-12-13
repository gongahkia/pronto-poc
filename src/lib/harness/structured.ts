import { z } from "zod";
import { withAgentTurn } from "@/lib/agent/turn-budget";
import type { PilotModelPurpose } from "@/lib/private-pilot";
import { callModel } from "./model";

// A single-step, tool-less agent run that returns a schema-validated value.
// Owner configuration jobs (rule extraction, conflicts, voice) and customer
// triage run here; it is the harness's structured-output path, used by every
// provider, with the same metering and usage recording as tool runs.

export type StructuredOptions = {
  /** Usage purpose label; defaults to the stage. */
  usagePurpose?: string;
  promptVersion?: string;
  /** Joined when called inside an existing turn (for example a customer reply). */
  allowance?: PilotModelPurpose;
  maxOutputTokens?: number;
};

export async function runStructured<T>(
  clientId: string,
  stage: string,
  instructions: string,
  data: unknown,
  schema: z.ZodType<T>,
  options: StructuredOptions = {},
): Promise<{ value: T; model: string }> {
  const input = JSON.stringify(data);
  if (input.length > 60000) throw new Error("This processing batch exceeds the text limit.");
  // Inside a customer turn this joins that turn's budget and allowance purpose.
  return withAgentTurn(async () => {
    const response = await callModel({
      clientId, purpose: options.usagePurpose ?? stage, stage, promptVersion: options.promptVersion ?? "harness-v1",
      messages: [{ role: "system", content: instructions }, { role: "user", content: input }],
      schema: { name: "conversation_insights", schema: z.toJSONSchema(schema) as Record<string, unknown> },
      maxOutputTokens: options.maxOutputTokens ?? 4000,
    });
    return { value: schema.parse(response.value), model: response.model };
  }, { clientId, timeoutMs: 60000, maxCalls: 1, maxTokens: 24000, purpose: options.allowance ?? "owner_work" });
}
