import type { ReactElement } from "react";
import type { GanglionEditor } from "./GanglionEditor";
export function Workspace(props: {
  rehearsal?: boolean;
  Editor?: typeof GanglionEditor;
  inlineEmployee?: boolean;
  embedded?: boolean;
  employeeNav?: ReadonlyArray<readonly [string, string, unknown]>;
  onChanged: () => void;
  companyId: string;
  taskId?: string | null;
  groupView: boolean;
  edit: string | null;
  start: string | null;
}): ReactElement;
