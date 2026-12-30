// Only the verified gateway/model combination needs a developer instruction.
// Never elevate user messages or history, even if their text includes role labels.
export function instructionRole(target) {
  return target.provider === "97api" && target.model === "gpt-6.3-astra" &&
    target.url === "https://www.97api.com/v1/chat/completions" ? "developer" : "system";
}
