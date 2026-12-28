import { expect, it } from "vitest";
import { parseFeishuLink, unavailableSource, visibleFlowSources } from "./zhimai-flow-sources";
import type { PluginFeishuSourceMeta, PluginOrgMemberRole } from "./zhimai-plugin-org";

it.each([
  ["https://docs.feishu.cn/docx/docA?share_token=private", { region: "cn", sourceType: "docx", token: "docA" }],
  ["https://docs.larksuite.com/wiki/nodeA?table=tbl1&view=vew1", { region: "intl", sourceType: "wiki", token: "nodeA", tableId: "tbl1", viewId: "vew1" }],
  ["https://demo.feishu.cn/base/dataA?table=tbl1&view=vew1&record=rec1", { region: "cn", sourceType: "bitable", token: "dataA", tableId: "tbl1", recordId: "rec1" }],
  ["https://demo.feishu.cn/minutes/recordA/", { region: "cn", sourceType: "minutes", token: "recordA" }],
] as const)("retains only the required resource identifiers for %s", (url, params) => {
  expect(parseFeishuLink(url)).toEqual(params);
});

it.each(["", "https://notfeishu.cn/docx/doc", "http://demo.feishu.cn/docx/doc",
  "https://demo.feishu.cn/base/data", "https://demo.feishu.cn/wiki/node?view=vew",
  "https://demo.feishu.cn/docx/key/extra", "https://user@feishu.cn/minutes/id",
])("rejects incomplete or unsupported links (%s)", url => {
  expect(typeof parseFeishuLink(url)).toBe("string");
});

const source: PluginFeishuSourceMeta = {
  id: "example", sourceKey: "key", title: "周报", sourceType: "docx", grants: [], leaseUntilMs: 101,
  reviewRequired: false, syncToWiki: false, rev: 1,
};

it("stops offering references at the lease boundary, even if the next refresh has not run", () => {
  expect(unavailableSource(source, 100)).toBe("");
  expect(unavailableSource(source, 101)).toBeTruthy();
  expect(unavailableSource({ ...source, leaseUntilMs: NaN }, 100)).toBeTruthy();
});

it("checks the current user's appointments once for a large source collection", () => {
  let reads = 0;
  const memberRoles: PluginOrgMemberRole[] = Array.from({ length: 500 }, (_, i) => ({
    roleKey: String(i), status: i % 2 === 0 ? "active" : "revoked", updatedAt: "", grantedBy: "admin",
    get userId() {
      if (++reads > 500) throw new Error("repeated appointment scan");
      return i < 250 ? "me" : "peer";
    },
  }));
  const feishuSources = Array.from({ length: 1000 }, (_, i) => ({ ...source, id: String(i), grants: [String(i % 500)] }));
  const visible = visibleFlowSources({ admins: [], identities: [], memberRoles, feishuSources }, "me", false);
  expect(visible).toHaveLength(250);
  expect(reads).toBe(500);
});
