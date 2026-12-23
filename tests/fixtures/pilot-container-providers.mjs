import { appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
// local Docker acceptance only: all external provider requests are intercepted.
globalThis.fetch = async (input, init) => {
  try {
    const url = new URL(
      typeof input === "string" || input instanceof URL
        ? String(input)
        : input.url,
    );
    const method = String(init?.method ?? input?.method ?? "GET").toUpperCase();
    const body = JSON.parse(
      String(
        init?.body ??
          (input instanceof Request ? await input.clone().text() : "{}"),
      ),
    );
    if (
      ["graph.instagram.com", "graph.facebook.com"].includes(url.hostname) &&
      url.pathname.endsWith("/messages") &&
      method === "POST"
    ) {
      appendFileSync(
        "/tmp/pilot-provider-receipts.jsonl",
        JSON.stringify({
          type: "delivery",
          recipient: body.recipient.id,
          text: body.message.text,
        }) + "\n",
      );
      return new Response(JSON.stringify({ message_id: randomUUID() }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (
      url.hostname === "api.groq.com" &&
      url.pathname.endsWith("/chat/completions") &&
      method === "POST"
    ) {
      const source =
        /<source_chunk chunk_id="([^"]+)"[^>]*>\n([\s\S]*?)\n<\/source_chunk>/.exec(
          body.messages[0].content,
        );
      const triage = body.response_format?.json_schema?.schema?.properties?.match;
      if (!source && !triage) {
        console.error(
          JSON.stringify({
            event: "offline.provider_missing_source",
            schema: body.response_format?.json_schema?.name,
            systemPrefix: body.messages[0].content.slice(0, 150),
          }),
        );
        throw new Error("Offline provider requires a grounded source.");
      }
      const answer = triage
        ? { match: "none", customerIs: "asking_a_question", answeredByRule: "none", ruleAsksForHandover: false, reason: "Opening hours are informational." }
        : {
            action: "answer",
            answer: source[2],
            confidence: 0.99,
            reasonCode: "grounded_answer",
            reasonDetail: "Offline acceptance fixture source",
            citedChunkIds: [source[1]],
          };
      appendFileSync(
        "/tmp/pilot-provider-receipts.jsonl",
        JSON.stringify({ type: "model", source: source?.[1] ?? null }) + "\n",
      );
      return new Response(
        JSON.stringify({
          id: randomUUID(),
          model: body.model,
          choices: [
            {
              finish_reason: "stop",
              message: { role: "assistant", content: JSON.stringify(answer) },
            },
          ],
          usage: { prompt_tokens: 500, completion_tokens: 100 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    throw new Error(
      "Offline container test blocked unexpected provider traffic.",
    );
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "offline.provider_failure",
        message: error.message,
      }),
    );
    throw error;
  }
};
