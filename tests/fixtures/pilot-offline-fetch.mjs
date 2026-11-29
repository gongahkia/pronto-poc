// synthetic receipts only; no request from the worker may reach the network.
globalThis.fetch = async (input, init) => {
  const url = new URL(String(input));
  if (["graph.instagram.com", "graph.facebook.com"].includes(url.hostname) && url.pathname.endsWith("/messages") && init?.method === "POST")
    return new Response(JSON.stringify({ message_id: "offline-restart-receipt" }), { status: 200, headers: { "Content-Type": "application/json" } });
  throw new Error("Offline restart test blocked an unexpected provider request.");
};
