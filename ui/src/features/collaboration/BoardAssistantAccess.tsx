import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";

type Identity = {
  companyId: string;
  prefix: string;
  person: string;
  admin: boolean;
};
type Gate = {
  identity: Identity;
  accountKey?: string;
  checking: boolean;
  revoke: () => void;
  verify: () => void;
};
const Access = createContext<Gate | null>(null);

export function useBoardAssistant(companyId?: string, prefix?: string) {
  const gate = useContext(Access);
  if (
    !gate ||
    !companyId ||
    !prefix ||
    gate.identity.companyId !== companyId ||
    gate.identity.prefix.toUpperCase() !== prefix.toUpperCase()
  )
    return null;
  return gate;
}

async function post(url: string, body: object) {
  const response = await fetch(url, {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(30000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const reason = await response.json().catch(() => null);
    throw Object.assign(new Error(reason?.error), { status: response.status });
  }
  return response.json();
}

export function boardAssistantRequest(companyId: string, data: object) {
  return post("/api/assistant", { ...data, view: "admin", companyId });
}

// Keep only the session marker in the navigation tree. A probe must never
// hydrate private memories, even on older servers without availability.
export function BoardAssistantAccess({
  children,
  identity,
}: {
  children: ReactNode;
  identity: Identity;
}) {
  const [state, setState] = useState<{
    accountKey?: string;
    checking: boolean;
  }>({ checking: true });
  const generation = useRef(0);
  const revoke = useCallback(() => {
    generation.current++;
    setState({ checking: false });
  }, []);
  const verify = useCallback(async () => {
    if (document.visibilityState === "hidden" || !identity.admin)
      return revoke();
    const attempt = ++generation.current;
    setState((previous) => ({ ...previous, checking: true }));
    try {
      const { enabled, accountKey } = await boardAssistantRequest(
        identity.companyId,
        { action: "availability" },
      );
      if (attempt !== generation.current) return;
      if (enabled !== true || typeof accountKey !== "string" || !accountKey)
        return revoke();
      const actor = await post("/api/organization-profile", {});
      if (attempt !== generation.current) return;
      if (
        actor.admin !== true ||
        actor.companyId !== identity.companyId ||
        actor.person !== identity.person ||
        actor.prefix !== identity.prefix
      )
        return revoke();
      setState({ checking: false, accountKey });
    } catch {
      if (attempt === generation.current) revoke();
    }
  }, [identity, revoke]);

  useEffect(() => {
    void verify();
    window.addEventListener("focus", verify);
    window.addEventListener("pagehide", revoke);
    window.addEventListener("pageshow", verify);
    document.addEventListener("visibilitychange", verify);
    return () => {
      generation.current++;
      window.removeEventListener("focus", verify);
      window.removeEventListener("pagehide", revoke);
      window.removeEventListener("pageshow", verify);
      document.removeEventListener("visibilitychange", verify);
    };
  }, [verify, revoke]);

  return (
    <Access.Provider value={{ identity, ...state, verify, revoke }}>
      {children}
    </Access.Provider>
  );
}
