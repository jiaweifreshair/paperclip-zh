<template>
  <a-button v-if="visible" type="primary" :loading="pending" @click="openBoard">智能协同</a-button>
</template>

<script setup lang="ts">
  import { onMounted, ref } from 'vue'
  import { message } from 'ant-design-vue'
  import { useUserStore } from '/@/store/modules/user'
  import { defHttp } from '/@/utils/http/axios'

  const user = useUserStore()
  const pending = ref(false)
  const visible = ref(false)
  const target = import.meta.env.VITE_ZHIMAI_BOARD_ORIGIN
  const rehearsal = import.meta.env.VITE_ZHIMAI_TRIAL_TENANT
  const isTrial = () => rehearsal === '733' && Number(user.getTenant) === 733 && location.origin === 'http://127.0.0.1:46376'
  onMounted(async () => {
    if (!target) return
    try {
      const directory = await defHttp.get({url: '/zhimai/directory'}, {errorMessageMode:'none'})
      visible.value = !!directory?.me?.id && Number(user.getTenant) === directory.tenant
    } catch { visible.value = false }
  })

  async function openBoard() {
    pending.value = true
    try {
      const trial = isTrial()
      const url = new URL(trial ? 'http://127.0.0.1:46377' : target)
      if (url.protocol !== 'https:' && !(url.hostname === '127.0.0.1' && url.protocol === 'http:')) throw Error()
      // Exchange the signed-in session over the configured TLS channel, never via URL or storage.
      const response = await fetch(url.origin + '/organization/session', {
        method: 'POST', credentials: 'include', redirect:'error',
        headers: { 'X-Access-Token': user.getToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ tenant: Number(user.getTenant) })
      })
      if (!response.ok) throw Error()
      window.location.assign(trial ? 'http://127.0.0.1:43129/CMP/business-flows?tab=collaboration' : url.origin+'/business-flows')
    } catch {
      message.error('当前组织暂时无法进入协同管理，请确认账号权限。')
    } finally { pending.value = false }
  }
</script>
