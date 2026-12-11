import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPool } from "@/lib/db";
import { createDemoSession, getDemoState, sendDemoMessage } from "@/lib/customer-demo";
import { setupCustomerSimulator, prepareRealDemoEmbeddings } from "@/lib/customer-demo-setup";
import { DEMO_CLIENT_ID } from "@/lib/customer-demo-boundary";
import { FreeTierProvider } from "@/lib/llm/free-providers";
import { ProviderRequestError } from "@/lib/llm/errors";
import { deterministicEmbedding } from "@/lib/llm/mock";
import { processInboundJob } from "@/lib/channels/inbox-worker";
import { flushRetryableOutboundMessages } from "@/lib/channels/outbox";
import { retrieveKnowledge, retrieveKnowledgeText } from "@/lib/knowledge/retrieve";
import { getFilteredConversations } from "@/lib/reporting";
import { checkLoginAttempt, recordLoginFailure } from "@/lib/login-throttle";
import { removeSampleBistroDemo, setupSampleBistroDemo, SAMPLE_BISTRO_DEMO_RESPONDER_ID } from "../../scripts/demo/sample-bistro";
import type { SessionUser } from "@/lib/auth";

const dbDescribe=process.env.PRONTO_RUN_DB_TESTS==="1"?describe:describe.skip;
const actor:SessionUser={userId:SAMPLE_BISTRO_DEMO_RESPONDER_ID,clientId:DEMO_CLIENT_ID,role:"client",name:"Synthetic responder",email:"responder@sample-bistro-demo.test"};

dbDescribe("free-provider demo profiles with explicit fake inference and real isolated PostgreSQL",()=>{
  beforeEach(async()=>{
    vi.stubEnv("PRONTO_CUSTOMER_DEMO_ENABLED","1");
    for(const key of ["GEMINI_API_KEY","GROQ_API_KEY"])vi.stubEnv(key,"synthetic-not-live");
    for(const flag of ["PRONTO_DEMO_REAL_AI_APPROVED","PRONTO_GEMINI_FREE_TIER_CONFIRMED","PRONTO_GROQ_FREE_TIER_CONFIRMED"])vi.stubEnv(flag,"1");
    await removeSampleBistroDemo();await setupSampleBistroDemo();await setupCustomerSimulator();
    vi.spyOn(FreeTierProvider.prototype,"embed").mockImplementation(async texts=>texts.map(text=>deterministicEmbedding(text)));
    vi.spyOn(FreeTierProvider.prototype,"generateGroundedAnswer").mockImplementation(async input=>({
      action:"answer",answer:"Synthetic provider fixture: standard close is 10:00pm daily.",confidence:0.99,
      reasonCode:"grounded_answer",reasonDetail:"Explicitly stubbed provider test, not genuine acceptance.",
      citedChunkIds:[input.retrievedChunks[0].id],actualModel:input.responseModel,providerResponseId:"fixture-response",
      usage:{inputTokens:100,outputTokens:20}}));
  });
  afterEach(async()=>{vi.restoreAllMocks();vi.unstubAllEnvs();await removeSampleBistroDemo();});
  afterAll(async()=>{await getPool().end();});

  it.each([['gemini-flash','gemini','gemini-3.8-flash'],['groq-oss','groq','openai/gpt-oss-20b'],['gemini-lite','gemini','gemini-3.5-flash-lite']])("%s pins selection through worker, attribution, grounding and both persisted views",async(choice,provider,model)=>{
    if(provider === "groq") {
      vi.stubEnv("GEMINI_API_KEY", "");vi.stubEnv("PRONTO_GEMINI_FREE_TIER_CONFIRMED","0");
    } else await prepareRealDemoEmbeddings("gemini");
    const session=await createDemoSession(actor,"real",choice);
    vi.stubEnv("PRONTO_LLM_PROVIDER","anthropic");vi.stubEnv("OPENAI_RESPONSE_MODEL","wrong-global-model");
    const job=await sendDemoMessage(actor,{sessionId:session.id,requestId:randomUUID(),text:"What time do you close today?"});
    expect(await processInboundJob({jobId:job.jobId})).toMatchObject({outcome:"answered"});await flushRetryableOutboundMessages();
    const state=await getDemoState(actor,session.id);
    expect(state.session?.ai_configuration).toMatchObject({provider,model,
      ...(provider === "groq" ? { embeddingProvider:"none",embeddingModel:"none",retrievalMode:"local_text" }
        : { embeddingProvider:"gemini",embeddingModel:"gemini-embedding-2" })});
    expect(state.messages[1]).toMatchObject({generation_mode:"real",response_provider:provider,response_model:model});
    const inbox=(await getFilteredConversations({clientId:DEMO_CLIENT_ID})).find(row=>row.id===session.conversationId);
    expect(inbox).toMatchObject({response_provider:provider,response_model:model,generation_mode:"real"});
    const trace=await getPool().query("select response_provider,embedding_provider,retrieval_chunk_count from agent_traces where conversation_id=$1",[session.conversationId]);
    expect(trace.rows[0]).toMatchObject({response_provider:provider,embedding_provider:provider === "groq" ? "none" : "gemini"});
    expect(trace.rows[0].retrieval_chunk_count).toBeGreaterThan(0);
    if(provider === "groq") {
      expect(FreeTierProvider.prototype.embed).not.toHaveBeenCalled();
      expect((await getPool().query("select operation from agent_usage_events where conversation_id=$1",[session.conversationId])).rows)
        .toEqual([{operation:"generation"}]);
      const metadata=(await getPool().query("select metadata from messages where conversation_id=$1 and sender_role='agent'",[session.conversationId])).rows[0].metadata;
      expect(metadata).toMatchObject({retrievalMode:"local_text",sourceProvenance:expect.arrayContaining([expect.objectContaining({sourceId:expect.any(String),contentHash:expect.any(String)})])});
    }
    expect(FreeTierProvider.prototype.generateGroundedAnswer).toHaveBeenCalledTimes(1);
  });
  it("preserves original vectors; excludes stale/archived Gemini vectors and cross-tenant lookups",async()=>{
    const before=await getPool().query("select id,embedding::text from knowledge_chunks where client_id=$1 order by id",[DEMO_CLIENT_ID]);
    await prepareRealDemoEmbeddings("gemini");
    expect((await getPool().query("select id,embedding::text from knowledge_chunks where client_id=$1 order by id",[DEMO_CLIENT_ID])).rows).toEqual(before.rows);
    const options={embeddingProvider:"gemini",embeddingModel:"gemini-embedding-2",queryText:"closing hours"};
    expect(await retrieveKnowledge(randomUUID(),deterministicEmbedding("closing hours"),5,options)).toEqual([]);
    expect(await retrieveKnowledge(DEMO_CLIENT_ID,deterministicEmbedding("closing hours"),5,options)).toHaveLength(3);
    await getPool().query("update knowledge_chunks set content=content||' Revised' where client_id=$1",[DEMO_CLIENT_ID]);
    expect(await retrieveKnowledge(DEMO_CLIENT_ID,deterministicEmbedding("closing hours"),5,options)).toEqual([]);
    await expect(createDemoSession(actor,"real","gemini-flash")).rejects.toThrow(/not prepared/);
    await prepareRealDemoEmbeddings("gemini");await getPool().query("update knowledge_sources set metadata=metadata||'{\"archived\":true}'::jsonb where client_id=$1",[DEMO_CLIENT_ID]);
    expect(await retrieveKnowledge(DEMO_CLIENT_ID,deterministicEmbedding("closing hours"),5,options)).toEqual([]);
  });
  it("reuses a validated primary handoff acknowledgement and recovers it without another model call",async()=>{
    const session=await createDemoSession(actor,"real","groq-oss");
    vi.mocked(FreeTierProvider.prototype.generateGroundedAnswer).mockImplementation(async input=>({
      action:"escalate",answer:"Our team will review your enquiry. Could you share the order details?",confidence:0.8,
      reasonCode:"complaint_or_refund",reasonDetail:"A staff decision is required.",citedChunkIds:[],actualModel:input.responseModel}));
    const job=await sendDemoMessage(actor,{sessionId:session.id,requestId:randomUUID(),text:"I want a refund for my coffee order."});
    expect(await processInboundJob({jobId:job.jobId})).toMatchObject({outcome:"escalated"});
    expect(FreeTierProvider.prototype.generateGroundedAnswer).toHaveBeenCalledTimes(1);
    const replies=await getPool().query("select body,metadata from messages where client_id=$1 and conversation_id=$2 and sender_role='agent'",[DEMO_CLIENT_ID,session.conversationId]);
    expect(replies.rows).toHaveLength(1);
    expect(replies.rows[0].metadata).toMatchObject({reusedPrimaryDecision:true,policy:"escalation_holding_reply",generationMode:"real"});
    // Simulate a worker crash after persistence: recovery must reuse the same reply/outbox identity.
    await getPool().query("update inbound_jobs set status='failed',available_at=now() where id=$1",[job.jobId]);
    expect(await processInboundJob({jobId:job.jobId})).toMatchObject({outcome:"escalated"});
    expect(FreeTierProvider.prototype.generateGroundedAnswer).toHaveBeenCalledTimes(1);
    expect((await getPool().query("select id from outbound_messages where client_id=$1 and conversation_id=$2",[DEMO_CLIENT_ID,session.conversationId])).rows).toHaveLength(1);
  });
  it("does not switch providers or retry a quota failure",async()=>{
    vi.stubEnv("GEMINI_API_KEY","");const session=await createDemoSession(actor,"real","groq-oss");
    vi.mocked(FreeTierProvider.prototype.generateGroundedAnswer).mockRejectedValue(new ProviderRequestError("groq","quota_exhausted",429));
    const job=await sendDemoMessage(actor,{sessionId:session.id,requestId:randomUUID(),text:"What time do you close?"});
    await expect(processInboundJob({jobId:job.jobId})).rejects.toMatchObject({code:"quota_exhausted"});
    expect(await processInboundJob()).toBeNull();
    expect(await getDemoState(actor,session.id)).toMatchObject({providerError:true,providerFailureCode:"quota_exhausted",job:{status:"dead"},session:{status:"active"}});
    expect((await getPool().query("select id from escalations where client_id=$1 and conversation_id=$2",[DEMO_CLIENT_ID,session.conversationId])).rows).toHaveLength(0);
    expect(FreeTierProvider.prototype.generateGroundedAnswer).toHaveBeenCalledTimes(1);
  });
  it("retries transient failures with a shared cooldown, preserving ownership and attempt counts",async()=>{
    const session=await createDemoSession(actor,"real","groq-oss");
    const model=vi.mocked(FreeTierProvider.prototype.generateGroundedAnswer);
    model.mockRejectedValueOnce(new ProviderRequestError("groq","rate_limited",429,120));
    const job=await sendDemoMessage(actor,{sessionId:session.id,requestId:randomUUID(),text:"What time do you close?"});
    await expect(processInboundJob({jobId:job.jobId})).rejects.toMatchObject({code:"rate_limited"});
    const state=await getDemoState(actor,session.id);
    expect(state).toMatchObject({session:{status:"active"},job:{status:"failed",attempt_count:1,failure_code:"rate_limited"}});
    expect(new Date(String(state.job?.available_at)).getTime()-Date.now()).toBeGreaterThan(115000);
    expect(await processInboundJob({jobId:job.jobId})).toBeNull();
    // Even if a different worker claims another conversation, it must respect the cooldown.
    const other=await createDemoSession(actor,"real","groq-oss");
    const next=await sendDemoMessage(actor,{sessionId:other.id,requestId:randomUUID(),text:"What are your opening hours?"});
    await expect(processInboundJob({jobId:next.jobId})).rejects.toMatchObject({name:"ProviderCooldownError"});
    expect((await getDemoState(actor,other.id)).job).toMatchObject({status:"failed",attempt_count:0,failure_code:"provider_cooldown"});
    expect(model).toHaveBeenCalledTimes(1);
    await getPool().query("delete from provider_cooldowns where client_id=$1",[DEMO_CLIENT_ID]);
    await getPool().query("update inbound_jobs set available_at=now() where id=$1",[job.jobId]);
    expect(await processInboundJob({jobId:job.jobId})).toMatchObject({outcome:"answered"});
    expect((await getDemoState(actor,session.id)).job).toMatchObject({status:"completed",failure_code:null});
    expect((await getPool().query("select id from escalations where client_id=$1",[DEMO_CLIENT_ID])).rows).toHaveLength(0);
  });
  it("stops repeated transient failures after five actual attempts without notifying staff",async()=>{
    const session=await createDemoSession(actor,"real","groq-oss");
    vi.mocked(FreeTierProvider.prototype.generateGroundedAnswer).mockRejectedValue(new ProviderRequestError("groq","timeout"));
    const job=await sendDemoMessage(actor,{sessionId:session.id,requestId:randomUUID(),text:"What time do you close?"});
    for(let attempt=1;attempt<=5;attempt++) {
      await getPool().query("delete from provider_cooldowns where client_id=$1",[DEMO_CLIENT_ID]);
      await getPool().query("update inbound_jobs set available_at=now() where id=$1",[job.jobId]);
      await expect(processInboundJob({jobId:job.jobId})).rejects.toMatchObject({code:"timeout"});
      expect((await getDemoState(actor,session.id)).job).toMatchObject({status:attempt===5?"dead":"failed",attempt_count:attempt});
    }
    expect(await processInboundJob({jobId:job.jobId})).toBeNull();
    expect((await getDemoState(actor,session.id)).session).toMatchObject({status:"active"});
    expect((await getPool().query("select id from escalations where client_id=$1",[DEMO_CLIENT_ID])).rows).toHaveLength(0);
  });
  it("rejects a cross-tenant chunk in the dedicated Gemini index at the database boundary",async()=>{
    const clientId=randomUUID(),sourceId=randomUUID(),chunkId=randomUUID();
    await getPool().query("insert into clients(id,name,slug,vertical,brand_voice) values($1,'Synthetic foreign tenant',$2,'test','Test')",[clientId,clientId]);
    try {
      await getPool().query("insert into knowledge_sources(id,client_id,title,source_type,content) values($1,$2,'Foreign fixture','curated_demo','Synthetic')",[sourceId,clientId]);
      await getPool().query(`insert into knowledge_chunks(id,source_id,client_id,chunk_index,content,token_estimate,embedding,embedding_model,embedding_dimensions)
        select $1,$2,$3,0,'Synthetic',2,embedding,embedding_model,embedding_dimensions from knowledge_chunks where client_id=$4 limit 1`,[chunkId,sourceId,clientId,DEMO_CLIENT_ID]);
      await expect(getPool().query(`insert into customer_demo_embeddings(chunk_id,client_id,profile,content_hash,embedding)
        select id,$2,'gemini-embedding-2:question-answering:1536:v1','synthetic',embedding from knowledge_chunks where id=$1`,[chunkId,DEMO_CLIENT_ID]))
        .rejects.toMatchObject({code:"23503"});
    } finally {await getPool().query("delete from clients where id=$1",[clientId]);}
  });
  it("rejects unallowlisted selections and missing keys; mock works without keys/real vectors",async()=>{
    await expect(createDemoSession(actor,"real","https://malicious.invalid/model")).rejects.toThrow(/supported/);
    await expect(createDemoSession(actor,"mock","gemini-flash")).rejects.toThrow(/matching/);
    vi.stubEnv("GEMINI_API_KEY","");vi.stubEnv("GROQ_API_KEY","");
    await expect(createDemoSession(actor,"real","gemini-flash")).rejects.toThrow(/GEMINI_API_KEY/);
    await expect(createDemoSession(actor,"real","groq-oss")).rejects.toThrow(/GROQ_API_KEY/);
    const session=await createDemoSession(actor,"mock");const job=await sendDemoMessage(actor,{sessionId:session.id,requestId:randomUUID(),text:"What time do you close?"});
    expect(await processInboundJob({jobId:job.jobId})).toMatchObject({outcome:"answered"});
    expect(FreeTierProvider.prototype.generateGroundedAnswer).not.toHaveBeenCalled();
  });
  it("local text retrieval excludes unknown, unreviewed, archived, conflicted and other-tenant knowledge",async()=>{
    expect(await retrieveKnowledgeText(DEMO_CLIENT_ID,"helicopter parking")).toEqual([]);
    expect(await retrieveKnowledgeText(randomUUID(),"hours OR close")).toEqual([]);
    const chunks=await retrieveKnowledgeText(DEMO_CLIENT_ID,"hours OR close");
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks[0].metadata).toMatchObject({retrievalMode:"local_text",approvalEvidence:"curated_public_demo_fact",sourceContentHash:expect.stringMatching(/^[0-9a-f]{64}$/)});
    expect(chunks.some(c=>String(c.metadata.sourceTitle).includes("reservations"))).toBe(false);
    await getPool().query("update knowledge_sources set metadata=metadata||'{\"archived\":true}'::jsonb where client_id=$1",[DEMO_CLIENT_ID]);
    expect(await retrieveKnowledgeText(DEMO_CLIENT_ID,"hours OR close")).toEqual([]);
    await getPool().query("update knowledge_sources set metadata=(metadata-'archived')||'{\"reviewStatus\":\"pending\"}'::jsonb where client_id=$1",[DEMO_CLIENT_ID]);
    expect(await retrieveKnowledgeText(DEMO_CLIENT_ID,"hours OR close")).toEqual([]);
  });
  it("Groq-only mode hands off unknown facts and declared policy conflicts without embeddings",async()=>{
    vi.stubEnv("GEMINI_API_KEY","");
    // Real mode consults the model with public fallback context when lexical
    // retrieval misses. Model the unknown-fact decision instead of returning
    // the unrelated opening-hours answer used by the happy-path fixture.
    vi.mocked(FreeTierProvider.prototype.generateGroundedAnswer).mockImplementation(async input=>({
      action:"escalate",answer:null,confidence:0.2,reasonCode:"knowledge_gap",
      reasonDetail:"The supplied public facts do not answer this synthetic enquiry.",
      citedChunkIds:[],actualModel:input.responseModel,providerResponseId:"fixture-unknown-fact"}));
    for(const [text,reason] of [["Do you offer helicopter parking?","low_retrieval_confidence"],
      ["What is the weekend reservation cutoff?","knowledge_conflict"]]) {
      const session=await createDemoSession(actor,"real");
      const job=await sendDemoMessage(actor,{sessionId:session.id,requestId:randomUUID(),text});
      expect(await processInboundJob({jobId:job.jobId})).toMatchObject({outcome:"escalated"});
      expect((await getPool().query("select reason_code from escalations where client_id=$1 and conversation_id=$2",
        [DEMO_CLIENT_ID,session.conversationId])).rows[0].reason_code).toBe(reason);
    }
    expect(FreeTierProvider.prototype.embed).not.toHaveBeenCalled();
    expect(FreeTierProvider.prototype.generateGroundedAnswer).toHaveBeenCalled();
  });
  it("Groq requires published local knowledge, not a prepared embedding index",async()=>{
    vi.stubEnv("GEMINI_API_KEY","");
    expect((await getDemoState(actor)).modelChoices.find(c=>c.id==="groq-oss")?.available).toBe(true);
    expect((await getDemoState(actor)).modelChoices.find(c=>c.id==="gemini-flash")?.available).toBe(false);
    await getPool().query("delete from knowledge_chunks where client_id=$1",[DEMO_CLIENT_ID]);
    await expect(createDemoSession(actor,"real")).rejects.toThrow(/approved published/);
  });
  it("delays account login attempts atomically across concurrent requests without storing addresses",async()=>{
    vi.stubEnv("PRONTO_LOGIN_THROTTLE","1");const email=`${randomUUID()}@example.test`;
    const now=new Date("2026-01-01T00:00:00Z");
    try {
      const results=await Promise.all(Array.from({length:12},()=>checkLoginAttempt({email,ip:"198.51.100.23",now})));
      // Five free attempts, then the sixth sets a 2-second delay that the remaining parallel attempts must wait out.
      expect(results.filter(r=>r.allowed)).toHaveLength(6);
      expect(results.filter(r=>!r.allowed).every(r=>!r.allowed && r.bucket==="account" && r.retryAfterSeconds===2)).toBe(true);
      expect((await checkLoginAttempt({email,ip:null,now:new Date(now.getTime()+2000)})).allowed).toBe(true);
      await recordLoginFailure({ip:"198.51.100.23",now});
      const stored=await getPool().query("select key from auth_login_delays union all select key from auth_login_attempts where window_start>=$1",[now]);
      expect(JSON.stringify(stored.rows)).not.toContain(email);expect(JSON.stringify(stored.rows)).not.toContain("198.51.100.23");
    } finally {await getPool().query("delete from auth_login_attempts where window_start>=$1",[now]);await getPool().query("delete from auth_login_delays");}
  });
});
