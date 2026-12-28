<template>
  <a-button v-if="administrator" type="primary" :loading="pending" @click="openBoard">{{ tr('智能协同', 'Collaboration') }}</a-button>
  <a-button v-else-if="employee" type="primary" @click="showDevice">{{ tr('连接客户端', 'Connect desktop') }}</a-button>
  <Modal v-model:open="connecting" :title="tr('连接 Nuphos 客户端', 'Connect Nuphos')" :ok-text="tr('确认连接', 'Connect')" :cancel-text="tr('取消', 'Cancel')"
    :confirm-loading="authorizing" :ok-button-props="{ disabled: !validCode }" @ok="approve">
    <div style="padding: 18px 24px 24px;">
      <p>{{ tr('当前身份为「' + employee + '」。请只输入自己电脑上显示的连接码。', 'Signed in as ' + employee + '. Enter only the code shown on your computer.') }}</p>
      <Input v-model:value="code" :aria-label="tr('客户端连接码', 'Connection code')" autocomplete="off" :maxlength="11"
        :placeholder="tr('输入 10 位连接码', 'Enter the 10-character code')" size="large" @pressEnter="approve" />
      <p v-if="failure" role="alert">{{ failure }}</p>
    </div>
  </Modal>
</template>

<script setup lang="ts">
  import { computed, ref, watch } from 'vue'
  import { Input, Modal, message } from 'ant-design-vue'
  import { useLocaleStore } from '/@/store/modules/locale'
  import { useUserStore } from '/@/store/modules/user'
  import { defHttp } from '/@/utils/http/axios'

  const user = useUserStore()
  const locale = useLocaleStore()
  const tr = (zh: string, en: string) => locale.getLocale === 'en' ? en : zh
  const pending = ref(false)
  const administrator = ref(false)
  const employee = ref('')
  const connecting = ref(false)
  const authorizing = ref(false)
  const code = ref('')
  const failure = ref('')
  const validCode = computed(() => /^[a-f0-9]{10}$/i.test(code.value.replace(/[\s-]/g, '')))
  const target = import.meta.env.VITE_ZHIMAI_BOARD_ORIGIN
  const rehearsal = import.meta.env.VITE_ZHIMAI_TRIAL_TENANT
  const isTrial = () => rehearsal === '733' && Number(user.getTenant) === 733 && location.origin === 'http://127.0.0.1:46376'
  watch(() => [user.getTenant, user.getToken], async (_, __, onCleanup) => {
    let current = true
    onCleanup(() => { current = false })
    administrator.value = false
    employee.value = ''
    connecting.value = false
    code.value = ''
    if (!target || !user.getToken) return
    try {
      const directory = await defHttp.get({url: '/zhimai/directory'}, {errorMessageMode:'none'})
      if (!current || !directory?.me?.id || Number(user.getTenant) !== directory.tenant) return
      if (directory.admin === true) administrator.value = true
      else if (directory.admin === false) employee.value = directory.me.name
    } catch { /* No entry without an authenticated organization membership. */ }
  }, { immediate: true })

  function service() {
    const url = new URL(isTrial() ? 'http://127.0.0.1:46377' : target)
    if (url.protocol !== 'https:' && !(url.hostname === '127.0.0.1' && url.protocol === 'http:')) throw Error()
    return url.origin
  }

  function showDevice() {
    code.value = ''
    failure.value = ''
    connecting.value = true
  }

  async function approve() {
    if (!validCode.value || authorizing.value || !employee.value) return
    authorizing.value = true
    failure.value = ''
    try {
      const response = await fetch(service() + '/organization/device/approve', {
        method: 'POST', credentials: 'omit', redirect: 'error',
        headers: { 'X-Access-Token': user.getToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ tenant: Number(user.getTenant), code: code.value }),
        signal: AbortSignal.timeout(15000)
      })
      if (!response.ok) {
        failure.value = response.status === 410 ? tr('连接码无效或已过期，请在客户端重新获取。', 'Invalid or expired code. Request a new one in the desktop app.') : tr('请核对组织和登录身份后重试。', 'Check your organization and account before trying again.')
        return
      }
      code.value = ''
      connecting.value = false
      message.success(tr('已授权，请返回 Nuphos 办理任务。', 'Connected. Return to Nuphos to manage your tasks.'))
    } catch {
      failure.value = tr('暂时无法连接协同服务，请稍后重试。', 'Connection unavailable. Try again later.')
    } finally { authorizing.value = false }
  }

  async function openBoard() {
    pending.value = true
    try {
      const trial = isTrial()
      const origin = service()
      // Exchange the signed-in session over the configured TLS channel, never via URL or storage.
      const response = await fetch(origin + '/organization/session', {
        method: 'POST', credentials: 'include', redirect:'error',
        headers: { 'X-Access-Token': user.getToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ tenant: Number(user.getTenant) })
      })
      if (!response.ok) throw Error()
      window.location.assign(trial ? 'http://127.0.0.1:43129/CMP/business-flows?tab=collaboration' : origin+'/business-flows')
    } catch {
      message.error(tr('当前组织暂时无法进入协同管理，请确认账号权限。', 'Unable to open the board. Check your organization and access.'))
    } finally { pending.value = false }
  }
</script>
