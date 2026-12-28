// Build-time only. ESTree offsets point at literals in the original TSX.
// Never inspect rendered nodes, variables, API responses or user-written text.
const attributes = new Set([
  "description", "message", "assignLabel", "label", "aria-label", "placeholder", "title", "subtitle", "tooltip", "badgeLabel",
  "emptyMessage", "emptyTitle", "emptyDescription", "confirmLabel", "cancelLabel",
  "primaryLabel", "secondaryLabel", "ariaLabel", "surfaceLabel", "actionLabel", "submitLabel", "searchPlaceholder", "loadingLabel", "buttonLabel",
]);
const excludedTags = new Set(["pre", "code", "kbd", "script", "style", "textarea"]);
const helper = "__paperclipUiText";

export function isUiFile(file) {
  if (/^features\/collaboration\/\w+\.[jt]sx$/.test(file)) return true;
  if (file === "lib/task-views.ts" || file === "lib/task-list-views.ts") return true;
  return /^(?:App|(?:components|pages)\/.+)\.tsx$/.test(file)
    && !/(?:^|\/)(?:__[^/]+__|fixtures|examples|dev|stories|labs?)\/|\.(?:test|spec|stories)\.|(?:Sandbox|Lab)(?:\.|\/)/.test(file);
}

function normalized(raw) {
  return raw.replace(/&(?:apos|amp|quot|lt|gt|#39|ldquo|rdquo|middot|times|rarr|rsaquo);/g, entity =>
    ({ "&ldquo;": "“", "&rdquo;": "”", "&middot;": "·", "&times;": "×",
      "&rarr;": "→", "&rsaquo;": "›", "&apos;": "'", "&#39;": "'", "&amp;": "&", "&quot;": '"', "&lt;": "<", "&gt;": ">" })[entity]
  ).replace(/\s+/g, " ").trim();
}

// Only trace expressions that produce display text. The condition of a
// ternary, object identifiers, input values and call arguments are off limits.
export function visitCopy(program, source, report, file = "") {
  function literal(node, braces = false) {
    if (node?.type !== "Literal" || typeof node.value !== "string") return;
    const key = node.value;
    const raw = source.slice(node.start, node.end);
    if (!/^["']/.test(raw) || !raw.endsWith(raw[0]) || !key.trim() || key !== key.trim()) return;
    report(key, node.start, node.end, braces);
  }
  function expression(node) {
    if (node?.type === "ConditionalExpression") {
      expression(node.consequent);
      expression(node.alternate);
    } else if (node?.type === "LogicalExpression") {
      expression(node.right);
    } else literal(node);
  }
  function walk(node, parent, owner) {
    if (!node || typeof node.type !== "string") return;
    if (node.type === "JSXElement") {
      const { name, attributes: props } = node.openingElement;
      if (excludedTags.has(name.name) || props.some(p =>
        p.name?.name === "contentEditable" || (p.name?.name === "translate" && p.value?.value === "no")
      )) return;
    }
    if (node.type === "JSXText") {
      const raw = source.slice(node.start, node.end);
      if (node.raw !== undefined && node.raw !== raw) throw new Error("Unexpected JSX source range in " + file);
      const text = raw.trim();
      if (text && !/[<>{}]/.test(text)) {
        report(normalized(text), node.start + raw.length - raw.trimStart().length,
          node.start + raw.trimEnd().length, true);
      }
      return;
    }
    if (node.type === "JSXAttribute" && (attributes.has(node.name.name) ||
        (node.name.name === "action" && parent?.name?.name === "EmptyState"))) {
      if (node.value?.type === "JSXExpressionContainer") expression(node.value.expression);
      else literal(node.value, true);
    }
    if (node.type === "JSXExpressionContainer" &&
        (parent?.type === "JSXElement" || parent?.type === "JSXFragment")) {
      expression(node.expression);
    }
    // These common presentation objects power the menus, tabs and breadcrumbs.
    if (node.type === "Property" && !node.computed && parent?.type === "ObjectExpression") {
      const key = node.key.name;
      if (file === "lib/task-views.ts" && (key === "label" || key === "hint")) literal(node.value);
      else if (file === "components/NewIssueDialog.tsx" && key === "submitLabel") expression(node.value);
      else if (key === "label" && (owner?.type === "ArrayExpression" || file === "components/OnboardingWizard.tsx") && parent.properties.every(p =>
        p.type === "Property" && !p.computed &&
        ["label", "href", "to", "icon", "key", "value", "disabled", "count", "badge", "id"].includes(p.key.name)
      )) expression(node.value);
    }
    if (node.type === "AssignmentPattern" && node.left.name === "placeholder" &&
        file === "components/ChatComposer.tsx") literal(node.right);
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) {
        for (const item of child) walk(item, node, parent);
      } else if (child && typeof child === "object") walk(child, node, parent);
    }
  }
  walk(program);
}

export function localize(source, program, messages, file = "") {
  const edits = [];
  visitCopy(program, source, (key, start, end, braces) => {
    if (!Object.hasOwn(messages, key)) return;
    const call = helper + "(" + JSON.stringify(key) + ")";
    edits.push({ start, end, text: braces ? "{" + call + "}" : call });
  }, file);
  if (!edits.length) return null;
  if (source.includes(helper)) throw new Error("Reserved UI translation identifier already in use");
  const parts = [];
  let offset = 0;
  for (const edit of edits.sort((a, b) => a.start - b.start)) {
    if (edit.start < offset) throw new Error("Overlapping UI translations");
    parts.push(source.slice(offset, edit.start), edit.text);
    offset = edit.end;
  }
  parts.push(source.slice(offset), '\nimport { uiText as ' + helper + ' } from "@/i18n/workbench";\n');
  return parts.join("");
}
