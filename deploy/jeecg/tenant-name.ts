// Read only the active membership. Do not request a platform-wide tenant record.
export async function getLoginTenantName() {
  const tenant = Number(getTenantId())
  if (!Number.isSafeInteger(tenant) || tenant <= 0) return ''
  const available = await getUserTenants()
  if (tenant !== Number(getTenantId()) || !Array.isArray(available?.list)) return ''
  const current = available.list.find((item: { id: number }) => Number(item.id) === tenant)
  return current?.name || ''
}
