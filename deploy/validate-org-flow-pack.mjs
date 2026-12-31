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
