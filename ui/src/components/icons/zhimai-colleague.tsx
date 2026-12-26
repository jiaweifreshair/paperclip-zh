import { createLucideIcon } from "lucide-react";
import seed from "../zhimai-crew/agent.svg?no-inline";
import team from "../zhimai-crew/team.svg?no-inline";

// Navigation uses the neutral species mark, independent of the active role.
export const ZhimaiColleague = createLucideIcon("ZhimaiColleague", [
  ["image", { href: seed, width: "24", height: "24", key: "seed" }],
]);

export const ZhimaiGanglion = createLucideIcon("ZhimaiGanglion", [
  ["image", { href: team, width: "24", height: "24", key: "team" }],
]);
