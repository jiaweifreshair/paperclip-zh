// Only explicit, unambiguous cues. Free-form tasks and multi-channel comparisons
// should not be classified by a merchant, agent name or an earlier assignment.
export function collaborationBrief(goal: string) {
  const card = goal.includes("商品卡");
  const live = goal.includes("直播");
  const match = /(?:请为|请给|围绕|针对)([\p{L}\p{N}·-]{1,32}?)\s*(?:撰写|写|设计|制作)(?=[^。！？\n]{0,24}短视频)/u.exec(goal);
  return {
    channel: card === live ? undefined : card ? "商品卡" : "直播间",
    subject: match?.[1],
  };
}
