export class UserError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export function check(ok, message = "无权执行此操作", code = 403) {
  if (!ok) throw new UserError(code, message);
}
