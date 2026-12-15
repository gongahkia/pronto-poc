const C = { blue: "#a5d8ff", green: "#b2f2bb", yellow: "#ffec99", red: "#ffc9c9", violet: "#d0bfff", grey: "#e9ecef", orange: "#ffd8a8", teal: "#96f2d7" };
function make() {
  const nodes = {}; const els = [];
  const api = {
    box(id, x, y, text, bg, w = 230, h = 100, extra = {}) {
      nodes[id] = { x, y, w, h };
      els.push({ type: "rectangle", id, x, y, width: w, height: h, backgroundColor: bg, fillStyle: "solid",
        roundness: { type: 3 }, strokeWidth: 2, label: { text, fontSize: 18 }, ...extra });
    },
    zone(id, x, y, w, h) {
      nodes[id] = { x, y, w, h };
      els.push({ type: "rectangle", id, x, y, width: w, height: h, backgroundColor: "transparent",
        strokeStyle: "dashed", strokeColor: "#868e96", roundness: { type: 3 }, strokeWidth: 2 });
    },
    text(x, y, text, size = 20, color = "#1e1e1e") { els.push({ type: "text", x, y, text, fontSize: size, strokeColor: color }); },
    // Straight arrow between box edges, or through absolute waypoints.
    arrow(from, to, label, opts = {}) {
      const f = nodes[from], t = nodes[to];
      const fc = [f.x + f.w / 2, f.y + f.h / 2], tc = [t.x + t.w / 2, t.y + t.h / 2];
      let s, e;
      if (opts.start && opts.end) { s = opts.start; e = opts.end; }
      else if (Math.abs(tc[0] - fc[0]) > Math.abs(tc[1] - fc[1])) {
        const r = tc[0] > fc[0];
        s = opts.start ?? [r ? f.x + f.w : f.x, fc[1]]; e = opts.end ?? [r ? t.x : t.x + t.w, opts.start ? opts.start[1] : tc[1]];
      } else {
        const d = tc[1] > fc[1];
        s = opts.start ?? [fc[0], d ? f.y + f.h : f.y]; e = opts.end ?? [opts.start ? opts.start[0] : tc[0], d ? t.y : t.y + t.h];
      }
      const pts = [s, ...(opts.via ?? []), e].map(p => [p[0] - s[0], p[1] - s[1]]);
      const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
      els.push({ type: "arrow", x: s[0], y: s[1], width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys),
        points: pts, start: { id: from }, end: { id: to }, strokeWidth: 2, strokeStyle: opts.dashed ? "dashed" : "solid",
        startArrowhead: opts.both ? "arrow" : null, endArrowhead: "arrow",
        ...(label ? { label: { text: label, fontSize: 16 } } : {}) });
    },
    els,
  };
  return api;
}

function architecture() {
  const d = make();
  d.text(40, 0, "Pronto: how the app fits together", 32);
  d.zone("zone", 720, 60, 1330, 760);
  d.text(730, 835, "Render Free: one container runs the web app and the worker", 18, "#495057");
  d.box("cust", 40, 120, "Customer\non Instagram", C.blue);
  d.box("meta", 380, 120, "Instagram / Meta\nDMs + Send API", C.grey);
  d.box("hook", 760, 120, "Instagram webhook\n/api/webhooks/instagram", C.orange);
  d.box("worker", 1100, 120, "Worker\nclaims jobs,\nsends replies", C.orange);
  d.box("cagent", 1440, 120, "Customer agent\ntriage, then reply", C.green);
  d.box("owner", 40, 400, "Restaurant owner\n& staff", C.blue);
  d.box("site", 760, 390, "Business site /client\nhome · rules · voice\nconversations · setup", C.orange, 290, 120);
  d.box("pai", 1440, 400, "Pronto AI\nowner agent", C.violet);
  d.box("team", 40, 660, "Pronto team\nGabe & Keith", C.blue);
  d.box("tg", 380, 660, "Claude (MCP)\nops agent key", C.grey);
  d.box("admin", 760, 660, "Admin console /admin\nbusinesses · work · keys", C.orange, 290);
  d.box("board", 40, 910, "Team board: its own app\nboard/ · own Neon DB\nTelegram bot · MCP", C.grey, 330, 120);
  d.box("harness", 1770, 160, "Agent harness\nsrc/lib/harness\n\nturn budget\ndaily allowance\nusage metering\nmodel check\nconfirm-before-change", C.yellow, 250, 360);
  d.box("groq", 2150, 290, "Groq\nopenai/gpt-oss-20b", C.grey, 240);
  d.box("pg", 1300, 910, "Neon Postgres\nconversations · jobs · outbox\nrules · knowledge · usage · audit", C.teal, 340, 120);
  d.arrow("cust", "meta", "DM");
  d.arrow("meta", "hook", "webhook");
  d.arrow("hook", "worker", "job");
  d.arrow("worker", "cagent", "run");
  d.arrow("worker", "meta", "reply", { start: [1215, 120], via: [[1215, 85], [495, 85]], end: [495, 120], dashed: true });
  d.arrow("owner", "site", "signs in");
  d.arrow("site", "pai", "chat bubble");
  d.arrow("cagent", "harness", "model calls", { start: [1670, 170], end: [1770, 170] });
  d.arrow("pai", "harness", "model calls", { start: [1670, 450], end: [1770, 450] });
  d.arrow("harness", "groq");
  d.arrow("team", "tg", "asks");
  d.arrow("tg", "admin", "ops MCP");
  d.arrow("team", "board", "Telegram / browser", { start: [100, 760], end: [100, 910] });
  d.arrow("team", "admin", "/admin", { start: [155, 760], via: [[155, 790], [905, 790]], end: [905, 760] });
  d.arrow("zone", "pg", "all data", { start: [1470, 820], end: [1470, 910] });
  return d.els;
}

function customer() {
  const d = make();
  d.text(80, 0, "Customer agent: what happens to one Instagram message", 32);
  const W = 340;
  d.box("n1", 80, 80, "Customer DM arrives\nsaved with an inbound job", C.blue, W);
  d.box("n2", 80, 230, "Worker claims the job\none at a time per chat,\nfair across businesses", C.orange, W);
  d.box("n3", 80, 380, "Is the owner already\nhandling this chat?", C.grey, W);
  d.box("n4", 80, 530, "Triage agent\nDoes it match a line in\nthe owner's Do's and Don'ts?", C.green, W);
  d.box("n5", 80, 680, "Find knowledge\nthis business's own rules\nand sources", C.grey, W);
  d.box("n6", 80, 830, "Reply agent\nanswer that cites\nthe business's sources", C.green, W);
  d.box("n7", 80, 980, "Checks\ncitations · facts match sources\nguardrails · self-check", C.grey, W);
  d.box("n8", 80, 1130, "Reply sent on Instagram\nvia the outbox", C.blue, W);
  d.box("quiet", 580, 380, "Stay quiet\nmessage kept for the owner", C.red, 300);
  d.box("handover", 580, 700, "Silent handover\nchat waits in Conversations\nwith the reason why\n(no reply sent)", C.red, 300, 150);
  d.box("harness", 1000, 500, "Agent harness\nevery model call goes through it\n\nturn budget: time, calls, tokens\ndaily allowance (customer replies)\nusage metering\nmodel identity check\nwaits out Groq rate limits\nno setup tools on this side", C.yellow, 360, 420);
  d.box("groq", 1050, 1030, "Groq\nopenai/gpt-oss-20b", C.grey, 260);
  d.arrow("n1", "n2"); d.arrow("n2", "n3"); d.arrow("n3", "n4", "no"); d.arrow("n4", "n5", "no");
  d.arrow("n5", "n6"); d.arrow("n6", "n7"); d.arrow("n7", "n8", "pass");
  d.arrow("n3", "quiet", "yes");
  d.arrow("n4", "handover", "yes", { start: [420, 600], end: [580, 740] });
  d.arrow("n6", "handover", "not covered", { start: [420, 880], end: [580, 800] });
  d.arrow("n7", "handover", "fail", { start: [420, 1030], end: [640, 850] });
  d.arrow("n4", "harness", "model call", { start: [420, 560], end: [1000, 560], dashed: true });
  d.arrow("n6", "harness", "model call", { start: [420, 900], end: [1000, 900], dashed: true });
  d.arrow("harness", "groq");
  return d.els;
}

function owner() {
  const d = make();
  d.text(40, 0, "Owner agent (Pronto AI): one request", 32);
  d.box("o1", 420, 80, "Owner asks Pronto AI\nin the chat bubble", C.blue, 360);
  d.box("o2", 420, 230, "POST /api/pronto-ai\nsigned-in owner,\ntheir business only", C.orange, 360);
  d.box("o3", 420, 390, "Harness loop (runAgent)\nup to 4 model steps\nbudget · allowance (owner work)\nusage metering", C.yellow, 360, 140);
  d.box("groq", 940, 410, "Groq\nopenai/gpt-oss-20b", C.grey, 260);
  d.box("read", 20, 640, "Read tools: run straight away\nlist_waiting · get_conversation\nsearch_rules · find_gaps\nlist_sources · connection_status\nrecent_changes", C.green, 340, 190);
  d.box("write", 420, 640, "Change tools: become a proposal\nadd_rule · remove_rule\nadd / remove Do's and Don'ts line\nset_brand_voice\nadd / remove / retry source\nset_replies_paused", C.violet, 360, 220);
  d.box("answer", 860, 640, "Answer shown\nin the chat", C.blue, 280);
  d.box("confirm", 420, 940, "Owner presses Confirm\nnothing changes before this", C.blue, 360);
  d.box("apply", 420, 1090, "confirmProposal\nre-checks permission, applies,\nsaves an undo in the audit log", C.yellow, 360, 130);
  d.box("undo", 420, 1280, "Change list + Undo\nGET /api/pronto-ai/changes\nPOST /api/pronto-ai/changes/:id/undo", C.orange, 360, 120);
  d.arrow("o1", "o2"); d.arrow("o2", "o3");
  d.arrow("o3", "groq", "model step", { both: true });
  d.arrow("o3", "read", "lookup + result", { start: [470, 530], end: [190, 640], both: true });
  d.arrow("o3", "write", "proposes", { start: [600, 530], end: [600, 640] });
  d.arrow("o3", "answer", "reply", { start: [730, 530], end: [1000, 640] });
  d.arrow("write", "confirm", "proposal card");
  d.arrow("confirm", "apply"); d.arrow("apply", "undo");
  return d.els;
}

export const D = { architecture: architecture(), "customer-agent": customer(), "owner-agent": owner() };
