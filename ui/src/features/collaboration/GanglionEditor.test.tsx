// @vitest-environment jsdom
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { initializeLanguage } from "@/i18n/workbench";
import { GanglionEditor } from "./GanglionEditor";

const source = {
  organization: "协同团队",
  neurons: [],
  departments: [
    { id: "test", name: "测试组", parent: "eng" },
    { id: "eng", name: "研发中心", parent: null },
    { id: "ops", name: "产品运营", parent: "" },
  ],
  people: [
    { id: "lin", name: "林舟", departments: ["test", "ops"] },
    { id: "he", name: "何清", departments: ["ops"] },
    { id: "lu", name: "陆安", departments: ["missing"] },
  ],
};
const mount = document.createElement("div");
let root: ReturnType<typeof createRoot>;
const save = vi.fn();
function render(directory = source, personId?: string) {
  flushSync(() =>
    root.render(
      <GanglionEditor
        s={directory}
        r={{ scene: "unit_qa", rev: 2 }}
        save={save}
        busy={false}
        personId={personId}
      />,
    ),
  );
}
const button = (name: string) =>
  [...mount.querySelectorAll("button")].find(
    (b) => (b.getAttribute("aria-label") || b.textContent) === name,
  );
function click(name: string) {
  const el = button(name);
  expect(el, name).toBeDefined();
  flushSync(() => el!.click());
}
function search(text: string) {
  const input = mount.querySelector<HTMLInputElement>('input[type="search"]');
  expect(input).not.toBeNull();
  flushSync(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, text);
    input!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return input!;
}
beforeEach(() => {
  initializeLanguage();
  document.body.append(mount);
  root = createRoot(mount);
  save.mockClear();
});
afterEach(() => {
  root.unmount();
  mount.remove();
  localStorage.clear();
});

it("uses the organization hierarchy, de-duplicates memberships and keeps assignments across filters", () => {
  render(source, "lin");
  expect(mount.textContent).toContain("协同团队");
  expect(
    mount.querySelectorAll('button[aria-label="负责人 林舟"]'),
  ).toHaveLength(1);
  expect(button("负责人 林舟")?.getAttribute("aria-pressed")).toBe("true");
  click("研发中心");
  expect(button("负责人 何清")).toBeUndefined();
  expect(button("负责人 林舟")).toBeDefined();
  click("测试组");
  click("复核人 林舟");
  click("产品运营");
  expect(button("复核人 林舟")?.getAttribute("aria-pressed")).toBe("true");
  click("决策人 何清");
  click("未分配部门");
  click("协作人 陆安");
  click("全部成员");
  search(" 研发中心 ");
  expect(button("复核人 林舟")).toBeDefined();
  expect(button("复核人 何清")).toBeUndefined();
  search("何清");
  expect(button("决策人 何清")).toBeDefined();
  expect(button("协作人 陆安")).toBeUndefined();
  click("保存协同配置");
  expect(save.mock.calls[0][0]).toMatchObject({
    rev: 2,
    scene: "unit_qa",
    policy: {
      owners: ["lin"],
      reviewers: ["lin"],
      deciders: ["he"],
      partners: ["lu"],
      mode: "decision",
    },
  });
});

it("keeps Enter in search from submitting, clears empty results, and omits hidden duties", () => {
  render();
  click("负责人 林舟");
  click("复核人 何清");
  click("决策人 陆安");
  const input = search("不匹配");
  const enter = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
  });
  input.dispatchEvent(enter);
  expect(enter.defaultPrevented).toBe(true);
  expect(save).not.toHaveBeenCalled();
  expect(mount.textContent).toContain("未找到成员");
  click("清空搜索");
  click("人工调度");
  expect(button("复核人 何清")).toBeUndefined();
  click("只看已选");
  expect(button("负责人 林舟")).toBeDefined();
  expect(button("负责人 陆安")).toBeUndefined();
  click("保存协同配置");
  expect(save.mock.calls[0][0].policy).toEqual({
    mode: "manual",
    owners: ["lin"],
    reviewers: [],
    deciders: [],
    partners: [],
  });
});

it("keeps a searchable flat list for older directories and handles missing or cyclic parents", () => {
  const old = { neurons: [], people: [{ id: "a", name: "Alex" }] };
  flushSync(() =>
    root.render(
      <GanglionEditor
        s={old}
        r={{ scene: "unit_qa", rev: 1 }}
        busy={false}
        save={save}
      />,
    ),
  );
  search("aLEX");
  expect(button("负责人 Alex")).toBeDefined();
  search("");
  render({
    ...source,
    departments: [
      { id: "eng", name: "研发中心", parent: "test" },
      { id: "test", name: "测试组", parent: "eng" },
      { id: "ops", name: "产品运营", parent: "unknown" },
    ],
  });
  expect(button("负责人 林舟")).toBeDefined();
  click("产品运营");
  expect(button("负责人 何清")).toBeDefined();
});

it("indexes a large directory once and limits the number of initially rendered controls", () => {
  let reads = 0;
  const people = Array.from({ length: 1200 }, (_, i) => ({
    id: "p" + i,
    name: "成员" + i,
    get departments() {
      if (++reads > 2400) throw Error("repeated full directory scans");
      return ["test"];
    },
  }));
  render({ ...source, people });
  expect(mount.querySelectorAll("tbody tr").length).toBeLessThanOrEqual(50);
  const initial = reads;
  search("成员1199");
  click("负责人 成员1199");
  search("");
  click("只看已选");
  expect(button("负责人 成员1199")?.getAttribute("aria-pressed")).toBe("true");
  expect(reads).toBe(initial);
});

it("keeps mobile department filtering in sync and chooses a specific same-name member by ID", () => {
  render({
    ...source,
    people: [
      { id: "test-user", name: "何清", departments: ["test"] },
      { id: "ops-user", name: "何清", departments: ["ops"] },
    ],
  });
  const mobile = mount.querySelector<HTMLSelectElement>(
    'select[aria-label="按部门筛选"]',
  )!;
  const option = [...mobile.options].find((o) =>
    o.textContent?.includes("产品运营"),
  )!;
  flushSync(() => {
    mobile.value = option.value;
    mobile.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(button("产品运营")?.getAttribute("aria-pressed")).toBe("true");
  click("负责人 何清");
  click("人工调度");
  click("保存协同配置");
  expect(save.mock.calls[0][0].policy.owners).toEqual(["ops-user"]);
});

it("preserves existing duties on edit and removes inactive members with a warning", () => {
  flushSync(() =>
    root.render(
      <GanglionEditor
        s={source}
        busy={false}
        save={save}
        r={{
          scene: "unit_qa",
          rev: 3,
          policy: {
            mode: "decision",
            owners: ["lin", "old"],
            reviewers: [],
            deciders: ["he"],
            partners: [],
          },
        }}
      />,
    ),
  );
  expect(mount.querySelector("[role=alert]")).toBeTruthy();
  expect(button("负责人 林舟")?.getAttribute("aria-pressed")).toBe("true");
  expect(button("决策人 何清")?.getAttribute("aria-pressed")).toBe("true");
  click("保存协同配置");
  expect(save.mock.calls[0][0].policy.owners).toEqual(["lin"]);
});

function forceSubmit() {
  flushSync(() => {
    mount
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

it.each([
  ["人工决策", "决策人", "deciders", "decision"],
  ["人工复核", "复核人", "reviewers", "review"],
])(
  "blocks incomplete %s policies, including direct form submission",
  (mode, duty, field, key) => {
    render(source, "lin");
    click(mode);
    const submit = button("保存协同配置")!;
    expect(submit.disabled).toBe(true);
    expect(mount.querySelector("footer")?.textContent).toContain(
      "请选择" + duty,
    );
    forceSubmit();
    expect(save).not.toHaveBeenCalled();

    click(duty + " 林舟");
    search("未找到");
    expect(submit.disabled).toBe(false);
    click("保存协同配置");
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0].policy).toEqual({
      mode: key,
      owners: ["lin"],
      deciders: [],
      reviewers: [],
      partners: [],
      [field]: ["lin"],
    });
    click("清空搜索");
    click(duty + " 林舟");
    expect(submit.disabled).toBe(true);
    forceSubmit();
    expect(save).toHaveBeenCalledTimes(1);
  },
);

it.each(["人工决策", "人工复核", "自动交付", "人工调度"])(
  "requires an owner even if %s is submitted without a button click",
  (mode) => {
    render();
    click(mode);
    expect(button("保存协同配置")?.disabled).toBe(true);
    forceSubmit();
    expect(save).not.toHaveBeenCalled();
  },
);

it("switches required duties by mode without leaking hidden assignments", () => {
  render();
  click("负责人 林舟");
  click("决策人 何清");
  click("人工复核");
  expect(button("保存协同配置")?.disabled).toBe(true);
  click("复核人 陆安");
  click("自动交付");
  click("保存协同配置");
  expect(save.mock.calls[0][0].policy).toEqual({
    mode: "auto",
    owners: ["lin"],
    reviewers: [],
    deciders: [],
    partners: [],
  });
  click("人工决策");
  expect(button("决策人 何清")?.getAttribute("aria-pressed")).toBe("true");
  expect(button("保存协同配置")?.disabled).toBe(false);
});

it("cannot submit again while a save is pending", () => {
  flushSync(() =>
    root.render(
      <GanglionEditor
        s={source}
        r={{
          scene: "unit_qa",
          rev: 9,
          policy: {
            mode: "decision",
            owners: ["lin"],
            deciders: ["he"],
            reviewers: [],
            partners: [],
          },
        }}
        save={save}
        busy
      />,
    ),
  );
  forceSubmit();
  expect(save).not.toHaveBeenCalled();
});
