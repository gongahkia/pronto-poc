import { AsyncLocalStorage } from "node:async_hooks";
import { workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";

export type TenantContextUser = {
  role: "operator" | "client";
  clientId: string | null;
};

const storage = new AsyncLocalStorage<TenantContextUser>();

// Inside a Next.js request, also remember the context against that request's
// work-unit store. `AsyncLocalStorage.enterWith` only affects the current async
// frame: on Node 24 (AsyncContextFrame) a context entered inside an awaited
// helper such as `requireUser()` or `getSessionUser()` is not visible to the
// caller once the await resumes. Keying by the per-request store makes a session
// lookup anywhere in the request apply to every later query in that request.
const requestContexts = new WeakMap<object, TenantContextUser>();

function requestScope(): object | undefined {
  try {
    return workUnitAsyncStorage.getStore() ?? undefined;
  } catch {
    return undefined;
  }
}

export function enterTenantContext(user: TenantContextUser): void {
  const context: TenantContextUser = { role: user.role, clientId: user.clientId };
  storage.enterWith(context);
  const scope = requestScope();
  if (scope) requestContexts.set(scope, context);
}

export function getTenantContext(): TenantContextUser | undefined {
  const scope = requestScope();
  return (scope && requestContexts.get(scope)) || storage.getStore();
}
