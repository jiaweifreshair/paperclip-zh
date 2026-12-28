import { randomUUID } from "node:crypto";

// Called inside the routing transaction, after the directory row is locked.
// A merchant is operational metadata. Linking it never grants access to a case.
export function merchantDirectory({ q, ns, company, check, uuid, required, auth, audit }) {
  const table = ns + ".collaboration_merchants";
  const routes = ns + ".collaboration_routes";
  const member = (id) => auth.people.some((p) => p.id === id);
  const conflict = "商家或任务归属已更新，请刷新后重试";
  const valid = (v) => Number.isSafeInteger(v) && v >= 0;

  async function validate(id, owner, rev) {
    check(uuid.test(id) && valid(rev), "请重新选择商家", 422);
    const [store] = await q(`SELECT owner_id,active,rev FROM ${table} WHERE company_id=$1 AND id=$2`, [
      company,
      id,
    ]);
    check(store && store.active && store.rev === rev, conflict, 409);
    check(store.owner_id === owner && member(owner), "请选择发起人负责的有效商家");
  }

  async function save(input) {
    check(auth.admin, "仅协同管理员可维护商家");
    const name = required(input.name, 2, 64);
    const key = name.normalize("NFKC").replace(/\s+/g, " ").toLowerCase();
    check(name.length >= 2 && name.length <= 64, "商家名称需为 2 至 64 个字", 422);
    check(member(input.owner), "请选择当前组织的有效负责人", 422);
    check(typeof input.active === "boolean" && valid(input.rev), conflict, 409);
    const insert = input.id == null;
    check(insert ? input.rev === 0 : uuid.test(input.id) && input.rev > 0, conflict, 409);
    const id = insert ? randomUUID() : input.id;
    const [same] = await q(`SELECT id FROM ${table} WHERE company_id=$1 AND name_key=$2 AND id<>$3`, [
      company,
      key,
      id,
    ]);
    check(!same, "已有同名商家，请核对后再保存", 409);
    const args = [company, id, name, key, input.owner, input.active];
    const [saved] = insert
      ? await q(
          `INSERT INTO ${table}(company_id,id,name,name_key,owner_id,active)
          VALUES ($1,$2,$3,$4,$5,$6) RETURNING rev`,
          args,
        )
      : await q(
          `UPDATE ${table} SET name=$3,name_key=$4,owner_id=$5,active=$6,
          rev=rev+1,updated_at=now() WHERE company_id=$1 AND id=$2 AND rev=$7 RETURNING rev`,
          [...args, input.rev],
        );
    check(saved, conflict, 409);
    await audit("merchant.saved", id, { revision: saved.rev, active: input.active, owner: input.owner });
    return { id, rev: saved.rev };
  }

  async function link(input) {
    check(auth.admin, "仅协同管理员可调整商家归属");
    check(uuid.test(input.caseId) && valid(input.classificationRev), conflict, 409);
    const [record] = await q(
      `SELECT created_by,merchant_id,classification_rev FROM ${routes}
        WHERE company_id=$1 AND case_id=$2 FOR UPDATE`,
      [company, input.caseId],
    );
    check(record && input.classificationRev === record.classification_rev, conflict, 409);
    if (input.merchantId !== null) await validate(input.merchantId, record.created_by, input.merchantRev);
    if (input.merchantId === record.merchant_id) return { unchanged: true };
    await q(
      `UPDATE ${routes} SET merchant_id=$3,classification_rev=classification_rev+1
       WHERE company_id=$1 AND case_id=$2`,
      [company, input.caseId, input.merchantId],
    );
    await audit("merchant.linked", input.caseId, {
      previous: record.merchant_id,
      merchant: input.merchantId,
      revision: input.classificationRev + 1,
    });
    return { changed: true };
  }

  const list = (admin) =>
    q(
      `SELECT id,name,owner_id AS owner,active,rev FROM ${table}
      WHERE company_id=$1 AND ($2::boolean OR (active AND owner_id=$3)) ORDER BY active DESC,name,id`,
      [company, admin && auth.admin, auth.me.id],
    );
  return { list, save, link, validate };
}
