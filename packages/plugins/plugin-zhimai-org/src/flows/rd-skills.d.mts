export const skillTitles: Readonly<Record<string, string>>;
export type RdSkill = {
  family: string;
  name: string;
  title: string;
  reason: string;
  instruction: string;
};
export function selectRdSkills(input: {
  scene?: string;
  step?: string;
  role?: string;
  skill?: string;
  text?: string;
}): RdSkill[];
