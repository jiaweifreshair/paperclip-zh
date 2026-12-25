#!/usr/bin/env node
// Load a company-owned flow pack without copying business data into this repository.
import { readFileSync } from "node:fs";
import path from "node:path";
import { apiRequest } from "./bootstrap-org.mjs";

export function validatePack({ version, plans, roles }) {
  if (typeof version !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(version)) throw new Error("Invalid pack version");
  if (!Array.isArray(plans) || !plans.length) throw new Error("Expected at least one plan");
  if (!roles || typeof roles !== "object" || Array.isArray(roles)) throw new Error("Expected a role map");
  for (const [key, name] of Object.entries(roles)) {
    if (!/^[a-z0-9_-]{1,48}$/i.test(key) || typeof name !== "string" || !name.trim()) throw new Error("Invalid role");
  }
  const scenes = new Set();
  for (const plan of plans) {
    if (!plan.scene || !/^[a-z][a-z0-9_-]{0,47}$/.test(plan.scene) || scenes.has(plan.scene)) {
      throw new Error("Invalid or duplicate scene");
    }
    scenes.add(plan.scene);
    if (!plan.name?.trim() || !Array.isArray(plan.steps) || !plan.steps.length) throw new Error("Invalid plan");
    for (const step of plan.steps) {
      if (!Object.hasOwn(roles, step.role) || roles[step.role] !== step.roleName) {
        throw new Error("Unknown or inconsistent role in " + plan.scene);
      }
    }
  }
}

export async function syncPack(pack, { url, companyId, token }, apply = false, transport = fetch) {
  validatePack(pack);
  const { plans, roles, version } = pack;
  if (!url || !companyId?.trim() || !token?.trim()) {
    throw new Error("Set PAPERCLIP_URL, PAPERCLIP_COMPANY_ID and PAPERCLIP_TOKEN");
  }
  const { origin, protocol, hostname } = new URL(url);
  const loopback = protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
  if (origin !== url.replace(/\/$/, "") || (protocol !== "https:" && !loopback)) {
    throw new Error("Use a bare HTTPS origin or loopback HTTP");
  }
  const call = async (route, params = {}) => {
    const result = await apiRequest(
      origin,
      token,
      "/api/plugins/zhimai.plugin-org/" + route,
      { method: "POST", body: { companyId, params } },
      (target, init) => transport(target, { ...init, redirect: "error" }),
    );
    return result.data;
  };
  const missingRoles = async () => {
    const { identities } = await call("data/governance");
    return Object.entries(roles).filter(([key, name]) => {
      const existing = identities.find((i) => i.roleKey === key);
      if (existing && (existing.status !== "active" || existing.displayName !== name)) {
        throw new Error("Resolve conflicting role before import: " + key);
      }
      return !existing;
    });
  };
  if (apply) {
    // Registering an existing role would reset its agent binding.
    for (const [roleKey, displayName] of await missingRoles()) {
      await call("actions/identity-register", { roleKey, displayName });
    }
    // The plugin compares immutable same-version specs, including step order.
    for (let i = 0; i < plans.length; i += 16) {
      const batch = plans.slice(i, i + 16);
      const { installed } = await call("actions/flow-install", { version, plans: batch });
      if (
        installed.length !== batch.length ||
        batch.some((p, j) => installed[j].scene !== p.scene || installed[j].version !== version)
      ) {
        throw new Error("Unexpected install receipt for batch starting at " + batch[0].scene);
      }
    }
  }
  const missing = await missingRoles();
  if (missing.length) throw new Error("Missing role: " + missing[0][0]);
  const { definitions } = await call("data/flows", { limit: 1 });
  for (const p of plans) {
    const rows = definitions.filter((d) => d.scene === p.scene && d.version === version);
    const def = rows[0];
    if (
      rows.length !== 1 ||
      !def.enabled ||
      def.name !== p.name ||
      def.stepCount !== p.steps.length ||
      (def.detail ?? "") !== (p.detail ?? "")
    ) {
      throw new Error("Missing, disabled or inconsistent flow: " + p.scene);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const [dir, mode = "--check", ...rest] = process.argv.slice(2);
  if (!dir || rest.length || !["--check", "--verify", "--apply"].includes(mode)) {
    throw new Error("Usage: node deploy/install-org-flows.mjs <directory> [--check|--verify|--apply]");
  }
  const read = (name) => JSON.parse(readFileSync(path.join(dir, name), "utf8"));
  const pack = { ...read("pack.json"), roles: read("roles.json") };
  if (mode === "--check") validatePack(pack);
  else {
    const { PAPERCLIP_URL: url, PAPERCLIP_COMPANY_ID: companyId, PAPERCLIP_TOKEN: token } = process.env;
    await syncPack(pack, { url, companyId, token }, mode === "--apply");
  }
  console.log(mode, pack.version, pack.plans.length, "flows,", Object.keys(pack.roles).length, "roles");
}
