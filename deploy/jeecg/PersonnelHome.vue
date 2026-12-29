<template>
  <section class="organization-home">
    <h1>{{ tr('人员与组织', 'People and organization') }}</h1>
    <a-tabs v-if="available.length" :key="String(user.getTenant)" destroy-inactive-tab-pane>
      <a-tab-pane v-for="item in available" :key="item.path" :tab="item.title">
        <component :is="item.component" />
      </a-tab-pane>
    </a-tabs>
    <a-descriptions v-else :column="1" bordered>
      <a-descriptions-item :label="tr('姓名', 'Name')">{{ user.getUserInfo.realname }}</a-descriptions-item>
      <a-descriptions-item :label="tr('账号', 'Account')">{{ user.getUserInfo.username }}</a-descriptions-item>
      <a-descriptions-item :label="tr('组织', 'Organization')">{{ organization }}</a-descriptions-item>
      <a-descriptions-item :label="tr('所在部门', 'My departments')">{{ departments }}</a-descriptions-item>
    </a-descriptions>
  </section>
</template>
<script lang="ts" setup>
  import { computed, defineAsyncComponent, ref, watch } from 'vue'
  import { useRouter } from 'vue-router'
  import { useLocaleStore } from '/@/store/modules/locale'
  import { useUserStore } from '/@/store/modules/user'
  import { defHttp } from '/@/utils/http/axios'

  const router = useRouter()
  const user = useUserStore()
  const locale = useLocaleStore()
  const tr = (zh: string, en: string) => locale.getLocale === 'en' ? en : zh
  const members = defineAsyncComponent(() => import('/@/views/system/tenant/TenantUserList.vue'))
  const teams = defineAsyncComponent(() => import('/@/views/system/depart/TenantDepartList.vue'))
  const roles = defineAsyncComponent(() => import('/@/views/system/role/TenantRoleList.vue'))
  const available = computed(() => {
    if (!user.getToken || !Number(user.getTenant)) return []
    const grants = new Set(router.getRoutes().map(route => route.path))
    return [
      { path: '/system/tenant/TenantUserList', title: tr('成员管理', 'Members'), component: members },
      { path: '/depart/TenantDepartList', title: tr('部门管理', 'Departments'), component: teams },
      { path: '/system/role/TenantRoleList', title: tr('角色管理', 'Roles'), component: roles },
    ].filter(item => grants.has(item.path))
  })
  const organization = ref('—')
  const departments = ref('—')
  watch(() => [user.getTenant, user.getToken], async (_, __, onCleanup) => {
    let current = true
    onCleanup(() => { current = false })
    organization.value = '—'
    departments.value = '—'
    if (available.value.length || !user.getToken) return
    try {
      const d = await defHttp.get({url: '/zhimai/directory'}, {errorMessageMode: 'none'})
      if (!current || d?.tenant !== Number(user.getTenant) || !d.me?.id) return
      organization.value = d.organization
      departments.value = d.departments.filter(item => d.me.departments.includes(item.id)).map(item => item.name).join(' / ') || '—'
    } catch {
      if (current) organization.value = tr('组织信息暂时不可用', 'Organization unavailable')
    }
  }, { immediate: true })
</script>
<style scoped>
  .organization-home { margin: 16px; padding: clamp(12px, 2vw, 28px); background: var(--component-background, #fff); }
  h1 { font-size: 21px; line-height: 1.5; font-weight: 600; margin: 0 0 16px; }
</style>
