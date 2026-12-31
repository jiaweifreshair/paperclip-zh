// Conservative automatic learning for verified USER-authored turns only.
// This is not general model extraction. It emits a fixed, approved vocabulary
// rather than copying private conversation text. Future local semantic
// extraction must use this same owner and deletion contract.
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const preferences = [
  [/^(?:以后|今后|每次)\s*(?:验收|测试)报告\s*(?:都|请|要)?\s*先列问题[，,、 ]*(?:再给建议|再提建议)[。！!]?$/, "验收报告先列问题，再给建议"],
  [/^(?:以后|今后|每次)\s*(?:验收|测试)\s*(?:都|请|要)?\s*(?:附|保留)关键步骤截图[，,、 ]*(?:并|且)?\s*(?:遮盖|隐藏)个人信息[。！!]?$/, "附关键步骤截图并遮盖个人信息"],
];

// Caller must be the authenticated conversation handler, not an MCP tool or
// model. The event id is the server's persisted user-turn UUID (one learned
// preference per message in this pilot). Never accept user-supplied role/owner.
export function createAutoMemory({remember}) {
  return async (ctx,event) => {
    if (!event || event.role !== "user" || !uuid.test(event.id) ||
        typeof event.text !== "string" || event.text.length > 180) return false;
    const text = event.text.normalize("NFKC").trim();
    const matched = preferences.find(([pattern])=>pattern.test(text));
    if (!matched) return false;
    try {
      await remember({ctx,id:event.id,text:matched[1]});
      return true;
    } catch (error) {
      // A durable forget tombstone is an intentional terminal outcome; other
      // errors must remain visible to the event processor for bounded retry.
      if (error?.status === 409 && error.message === "这条记忆已撤回。") return false;
      throw error;
    }
  };
}
