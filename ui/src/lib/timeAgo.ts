import { ago, uiText } from "../i18n/workbench";
const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const MONTH = 30 * DAY;

export function timeAgo(date: Date | string): string {
  const now = Date.now();
  const then = new Date(date).getTime();
  const seconds = Math.round((now - then) / 1000);

  if (seconds < MINUTE) return uiText("just now");
  if (seconds < HOUR) {
    const m = Math.floor(seconds / MINUTE);
    return ago(m, "minute", `${m}m ago`);
  }
  if (seconds < DAY) {
    const h = Math.floor(seconds / HOUR);
    return ago(h, "hour", `${h}h ago`);
  }
  if (seconds < WEEK) {
    const d = Math.floor(seconds / DAY);
    return ago(d, "day", `${d}d ago`);
  }
  if (seconds < MONTH) {
    const w = Math.floor(seconds / WEEK);
    return ago(w, "week", `${w}w ago`);
  }
  const mo = Math.floor(seconds / MONTH);
  return ago(mo, "month", `${mo}mo ago`);
}
