import zhCN from "./zh-CN.json";

export const languages = { "zh-CN": "简体中文", en: "English" } as const;
export type Language = keyof typeof languages;

// Maintained separately from the schema-checked locale files in ../locales.
// The English source is the message ID and the fallback.
export const catalogs: Record<Language, Record<string, string>> = { "zh-CN": zhCN, en: {} };
