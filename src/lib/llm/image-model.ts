/**
 * The model that reads customers' pictures. gpt-oss-20b, which writes replies,
 * only takes text. On Groq's free tier this model has its own daily request
 * limit, so reading pictures doesn't use up reply requests.
 */
export const IMAGE_MODEL = { provider: "groq", model: "qwen/qwen3.8-27b" } as const;
