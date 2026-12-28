import type { ReactElement } from "react";
export const roleNames: Record<
  "owners" | "reviewers" | "deciders" | "partners",
  string
>;
export const modes: Record<"decision" | "review" | "manual" | "auto", string>;
export function IP(props: { id: string }): ReactElement;
