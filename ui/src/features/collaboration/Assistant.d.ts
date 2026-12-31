import type { ReactElement } from "react";

type AssistantRequest = (data: Record<string, unknown>) => Promise<unknown>;
export function assistantAccess(
  request: AssistantRequest,
): Promise<{ enabled: boolean; accountKey?: string }>;
export function Assistant(props: {
  request: AssistantRequest;
  accountKey?: string;
  onExpired: () => void;
  onUnavailable: () => void;
  onChanged?: () => void;
}): ReactElement;
