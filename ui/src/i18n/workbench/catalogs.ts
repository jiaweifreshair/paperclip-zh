import organizationZh from "./organization-zh.json";
import organizationEn from "./organization-en.json";
import zhCN from "./zh-CN.json";

export const languages = { "zh-CN": "简体中文", en: "English" } as const;
export type Language = keyof typeof languages;

// Maintained separately from the schema-checked locale files in ../locales.
// The organization UI also has Chinese source labels. Either direction uses exact UI literals.
export const catalogs: Record<Language, Record<string, string>> = {
  "zh-CN": { ...zhCN, ...organizationZh },
  en: organizationEn,
};
