import { AsyncLocalStorage } from "node:async_hooks";

export type TenantContextUser = {
  role: "operator" | "client";
  clientId: string | null;
};

const storage = new AsyncLocalStorage<TenantContextUser>();

export function enterTenantContext(user: TenantContextUser): void {
  storage.enterWith(user);
}

/**
 * Runs one read across every business, whoever is signed in. Only for shared
 * limits: the result must never expose another business's data to the caller.
 */
export function withSystemContext<T>(read: () => Promise<T>): Promise<T> {
  return storage.run({ role: "operator", clientId: null }, read);
}

export function getTenantContext(): TenantContextUser | undefined {
  return storage.getStore();
}

