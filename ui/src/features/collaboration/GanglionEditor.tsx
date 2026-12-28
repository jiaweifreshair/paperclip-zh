import { uiText } from "@/i18n/workbench";
import { useState } from "react";
import { Check } from "lucide-react";
import { roleNames, modes, IP } from "./Resources.jsx";

type Duty = keyof typeof roleNames;
type Policy = Record<Duty, string[]> & { mode: keyof typeof modes };
type Group = {
  name: string;
  mission: string;
  sop: string;
  memberRoles: string[];
  leadRole: string;
};
type Resource = Partial<Group> & {
  scene: string;
  version?: string;
  rev: number;
  groupRev?: number;
  policy?: Policy;
};
type Change = {
  scene?: string;
  rev: number;
  groupRev?: number;
  group?: Group;
  policy: Policy;
};
interface EditorProps {
  s: {
    rehearsal?: boolean;
    agency?: unknown;
    people: Array<{ id: string; name: string }>;
    neurons: Array<{ role: string; name: string }>;
  };
  r?: Resource;
  personId?: string;
  save: (edit: Change) => void;
  busy: boolean;
}
const summary = {
  decision: "有复核人时先复核，再由决策人验收。",
  review: "指定的复核人确认后归档。",
  manual: "负责人手动启动执行，并确认成果。",
  auto: "执行完成即交付，不记为人工签字。",
};
const empty: Policy = {
  owners: [],
  reviewers: [],
  deciders: [],
  partners: [],
  mode: "decision",
};
const toggle = (a: string[], id: string) =>
  a.includes(id) ? a.filter((k) => k !== id) : [...a, id];

// This editor is owned by the Paperclip board. Employee clients receive no configuration component.
export function GanglionEditor({ s, r, save, busy, personId }: EditorProps) {
  const isGroup = !r || !!r.version;
  const unavailable = Object.keys(roleNames).some((k) =>
    r?.policy?.[k as Duty].some(
      (id) => !s.people.some((person) => person.id === id),
    ),
  );
  const [p, set] = useState<Policy>(() => {
    const policy = { ...(r?.policy || empty) };
    for (const key of Object.keys(roleNames) as Duty[])
      policy[key] = policy[key].filter((id) =>
        s.people.some((u) => u.id === id),
      );
    if (personId) policy.owners = [...new Set([...policy.owners, personId])];
    return policy;
  });
  const [g, group] = useState({
    name: r?.name || "",
    mission: r?.mission || "",
    memberRoles: r?.memberRoles || [],
    leadRole: r?.leadRole || "",
    sop: r?.sop || "",
  });
  const fields = (Object.keys(roleNames) as Duty[]).filter(
    (k) =>
      (k !== "deciders" || p.mode === "decision") &&
      (k !== "reviewers" || ["review", "decision"].includes(p.mode)),
  );
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save({
          scene: r?.scene,
          rev: r?.rev || 0,
          group:
            isGroup &&
            (!r ||
              g.name !== r.name ||
              g.mission !== r.mission ||
              g.sop !== r.sop ||
              g.leadRole !== r.leadRole ||
              g.memberRoles.join() !== r.memberRoles?.join())
              ? g
              : undefined,
          groupRev: r?.groupRev,
          policy: {
            ...p,
            reviewers: fields.includes("reviewers") ? p.reviewers : [],
            deciders: fields.includes("deciders") ? p.deciders : [],
          },
        });
      }}
    >
      {personId && (
        <p className="hint">
          已预选{s.people.find((u) => u.id === personId)?.name}
          为负责人，可在下方更换职责。
        </p>
      )}
      {isGroup && !s.rehearsal && (
        <>
          <div className="pair">
            <label>
              神经节名称
              <input
                required
                value={g.name}
                onChange={(e) => group({ ...g, name: e.target.value })}
                placeholder="例如，经营分析"
              />
            </label>
            <label>
              主协调神经元
              <select
                required
                value={g.leadRole}
                onChange={(e) => group({ ...g, leadRole: e.target.value })}
              >
                <option value="">从已选岗位中指定</option>
                {s.neurons
                  .filter((n) => g.memberRoles.includes(n.role))
                  .map((n) => (
                    <option value={n.role} key={n.role}>
                      {n.name}
                    </option>
                  ))}
              </select>
            </label>
          </div>
          <div className="label">
            参与的神经元 <small>至少选择两个</small>
          </div>
          <div className="row wrap">
            {s.neurons.map((n) => (
              <button
                type="button"
                className={g.memberRoles.includes(n.role) ? "active" : ""}
                key={n.role}
                onClick={() => {
                  const memberRoles = toggle(g.memberRoles, n.role);
                  group({
                    ...g,
                    memberRoles,
                    leadRole: memberRoles.includes(g.leadRole)
                      ? g.leadRole
                      : memberRoles[0] || "",
                  });
                }}
              >
                <IP id={n.role} />
                {n.name}
              </button>
            ))}
          </div>
          <label>
            长期职责
            <input
              required
              value={g.mission}
              onChange={(e) => group({ ...g, mission: e.target.value })}
              placeholder="例如，分析销量变化并核对口径"
            />
          </label>
          <label>
            协作步骤与验收标准
            <input
              required
              value={g.sop}
              onChange={(e) => group({ ...g, sop: e.target.value })}
              placeholder="描述成员如何分工，成果如何验收"
            />
          </label>
        </>
      )}
      <div className="label">协同方式</div>
      <div className="row wrap">
        {Object.entries(modes)
          .filter(([key]) => !s.rehearsal || Boolean(s.agency) || key === "decision")
          .map(([key, name]) => (
            <button
              key={key}
              type="button"
              onClick={() => set({ ...p, mode: key as Policy["mode"] })}
              className={p.mode === key ? "active" : ""}
            >
              {uiText(name)}
            </button>
          ))}
      </div>
      <small className="hint">{uiText(summary[p.mode])}</small>
      {fields.map((k) => (
        <div key={k} className="row assign">
          <span>{uiText(roleNames[k])}</span>
          {s.people.map((person) => (
            <button
              key={person.id}
              type="button"
              aria-label={uiText(roleNames[k]) + " " + person.name}
              aria-pressed={p[k].includes(person.id)}
              className={p[k].includes(person.id) ? "active" : ""}
              onClick={() => set({ ...p, [k]: toggle(p[k], person.id) })}
            >
              {p[k].includes(person.id) && <Check />}
              {person.name}
            </button>
          ))}
        </div>
      ))}
      {unavailable && (
        <small role="alert">
          已停用成员将从配置移除，请确认接替人并移交未完成的待办。
        </small>
      )}
      <footer>
        <small>
          {!p.owners.length
            ? "请选择负责人"
            : personId && !fields.some((k) => p[k].includes(personId))
              ? "请为所选成员分配职责"
              : "可为同一职责选择多人"}
        </small>
        <button
          disabled={
            busy ||
            !p.owners.length ||
            (!!personId && !fields.some((k) => p[k].includes(personId)))
          }
          className="dark"
          type="submit"
        >
          保存协同配置
        </button>
      </footer>
    </form>
  );
}
