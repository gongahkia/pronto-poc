import { randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { safeReturnTo } from "@/lib/auth-navigation";
import { publicAppUrl } from "@/lib/http/redirect";
import { guestAccessEnabled } from "@/lib/guest-policy";
import { pilotPrivacyPublication } from "@/lib/pilot-privacy";

const SESSION_COOKIE = "pronto_session";
const PROTECTED_PREFIXES = [
  "/account", "/access",
  "/operator", "/admin",
  "/client",
  "/api/operator",
  "/api/client",
  "/api/escalations",
  "/demo",
  "/api/demo",
];

const AGENT_ADMIN_HEADER = "x-pronto-agent-admin";
const AGENT_ADMIN_PREFIXES = ["/api/operator/", "/api/escalations"];

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const nonce = randomBytes(16).toString("base64");
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", buildContentSecurityPolicy(nonce, pathname));

  if ((pathname === "/privacy" || pathname === "/data-deletion") && !pilotPrivacyPublication()) {
    // return the status before Next can stream a not-found page as HTTP 200.
    const response = new NextResponse("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
    applySecurityHeaders(response, nonce, pathname);
    return response;
  }

  const isProtected = PROTECTED_PREFIXES.some((prefix) =>
    pathname.startsWith(prefix),
  );
  const publicDemoChooser=pathname==='/demo' && guestAccessEnabled();
  // Agent keys (Authorization: Bearer pbt_...) are checked by the API route itself.
  // Only admin API routes may treat one as a signed-in operator: the proxy marks
  // those requests, and strips any mark a caller sent.
  const agentKey = AGENT_ADMIN_PREFIXES.some((prefix) => pathname.startsWith(prefix)) &&
    /^bearer\s+pbt_/i.test(request.headers.get("authorization") ?? "");
  requestHeaders.delete(AGENT_ADMIN_HEADER);
  if (agentKey) requestHeaders.set(AGENT_ADMIN_HEADER, "1");
  if (isProtected && !publicDemoChooser && !agentKey && !request.cookies.has(SESSION_COOKIE)) {
    const response = pathname.startsWith("/api/")
      ? NextResponse.json({ error: "Unauthenticated." }, { status: 401 })
      : redirectToLogin(request);
    applySecurityHeaders(response, nonce, pathname);
    return response;
  }

  const response = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });
  applySecurityHeaders(response, nonce, pathname);
  return response;
}

export const config = {
  matcher: [
    /*
     * Apply security headers to route handlers and rendered routes while
     * skipping static assets that do not execute script.
     */
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};

function redirectToLogin(request: NextRequest): NextResponse {
  const url = publicAppUrl(guestAccessEnabled() ? "/demo" : "/login", request.url);
  const next = safeReturnTo(request.nextUrl.pathname + request.nextUrl.search);
  if (next) url.searchParams.set("next", next);
  return NextResponse.redirect(url);
}

function applySecurityHeaders(response: NextResponse, nonce: string, pathname = ""): void {
  response.headers.set("x-nonce", nonce);
  response.headers.set("Content-Security-Policy", buildContentSecurityPolicy(nonce, pathname));
  response.headers.set(
    "Strict-Transport-Security",
    "max-age=63072000; includeSubDomains; preload",
  );
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  response.headers.set(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), payment=()",
  );
  response.headers.set("Cross-Origin-Opener-Policy", "same-origin");
}

// The operator-only admin (team board card descriptions) may show videos and
// YouTube/Loom players from links. The whole /admin area gets it, because
// client-side navigation keeps the first page's policy.
const ADMIN_MEDIA_DIRECTIVES = [
  "media-src 'self' https:",
  "frame-src https://www.youtube-nocookie.com https://www.loom.com",
];

function buildContentSecurityPolicy(nonce: string, pathname = ""): string {
  const isDevelopment = process.env.NODE_ENV !== "production";
  const directives = [
    "default-src 'self'",
    isDevelopment
      ? `script-src 'self' 'nonce-${nonce}' 'unsafe-eval'`
      : `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:",
    "font-src 'self' data:",
    "connect-src 'self' https:",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    isDevelopment
      ? "form-action 'self' http://localhost:* http://127.0.0.1:*"
      : "form-action 'self'",
    "object-src 'none'",
    ...(pathname === "/admin" || pathname.startsWith("/admin/") ? ADMIN_MEDIA_DIRECTIVES : []),
  ];
  if (!isDevelopment) {
    directives.push("upgrade-insecure-requests");
  }

  return directives.join("; ");
}
