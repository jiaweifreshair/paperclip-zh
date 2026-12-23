import type { PluginContext } from "@paperclipai/plugin-sdk";
import { readCompanyIdFromParams } from "./core.js";

function key(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{32}$/.test(value))
    throw new Error("Invalid reference");
  return value;
}
function keys(value: unknown, limit: number) {
  if (!Array.isArray(value) || value.length > limit)
    throw new Error("Invalid index size");
  return value.map(key);
}
function number(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new Error("Invalid index revision");
  return value;
}

// Only opaque, company-specific search keys cross this boundary. Search results are
// candidates, never capabilities. The library checks the current ACL and revision.
export function registerZhimai(ctx: PluginContext) {
  const table = `${ctx.db.namespace}.zhimai_pages`;
  ctx.actions.register("zhimai-page", async (p) => {
    const company = readCompanyIdFromParams(p);
    const page = key(p.page);
    if (p.remove === true) {
      await ctx.db.execute(
        `DELETE FROM ${table} WHERE company_id=$1 AND page_key=$2`,
        [company, page],
      );
    } else {
      const terms = keys(p.keywords, 4096);
      const entities = keys(p.entities, 260);
      await ctx.db.execute(
        `INSERT INTO ${table} AS current_page (company_id,page_key,revision,keywords,entities,expiry)
        VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6)
        ON CONFLICT (company_id,page_key) DO UPDATE SET revision=EXCLUDED.revision,
        keywords=EXCLUDED.keywords,entities=EXCLUDED.entities,expiry=EXCLUDED.expiry
        WHERE current_page.revision <= EXCLUDED.revision`,
        [
          company,
          page,
          number(p.revision),
          JSON.stringify(terms),
          JSON.stringify(entities),
          number(p.expiry),
        ],
      );
    }
    return { ok: true };
  });
  ctx.data.register("zhimai-pages", async (p) => {
    const company = readCompanyIdFromParams(p);
    const after = p.after ? key(p.after) : "";
    return ctx.db.query<{ page: string; revision: number; expiry: string }>(
      `SELECT page_key AS page,revision,expiry::text AS expiry FROM ${table}
       WHERE company_id=$1 AND page_key>$2 ORDER BY page_key LIMIT 500`,
      [company, after],
    );
  });
  ctx.data.register("zhimai-search", async (p) => {
    const words = keys(p.terms, 40);
    if (!words.length) return [];
    const column = p.related === true ? "entities" : "keywords";
    const filters = words
      .map((_, i) => `${column} @> $${i + 3}::jsonb`)
      .join(" OR ");
    return ctx.db.query<{ page: string; revision: number }>(
      `SELECT page_key AS page,revision FROM ${table}
       WHERE company_id=$1 AND (expiry=0 OR expiry>$2) AND (${filters}) LIMIT 2000`,
      [
        readCompanyIdFromParams(p),
        Date.now(),
        ...words.map((w) => JSON.stringify([w])),
      ],
    );
  });
  ctx.data.register("zhimai-status", async (p) => {
    const rows = await ctx.db.query<{
      pages: string;
      links: string;
      feeds: string;
    }>(
      `SELECT count(*)::text AS pages, count(*) FILTER (WHERE expiry > 0)::text AS feeds, coalesce(sum(jsonb_array_length(entities)),0)::text AS links
        FROM ${table} WHERE company_id=$1 AND (expiry=0 OR expiry>$2)`,
      [readCompanyIdFromParams(p), Date.now()],
    );
    return rows[0];
  });
}
