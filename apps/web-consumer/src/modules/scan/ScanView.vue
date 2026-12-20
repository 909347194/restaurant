<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  ERROR_CODES,
  TABLE_SESSION_PARTY_SIZE_MAX,
  type ConsumerQrResolveResult,
  type ConsumerStorePublic,
  type ConsumerTablePublic,
} from '@restaurant/shared'
import { ConsumerApiError } from '@restaurant/consumer-core'
import { consumerApi } from '@/shared/api'
import { applyTheme } from '@/shared/theme'
import { useGuestStore } from '@/stores/guest'
import AppIcon from '@/shared/ui/AppIcon.vue'

const route = useRoute()
const router = useRouter()
const guest = useGuestStore()

type Params = { storeId: string; tableId: string; signature: string }

const params = computed<Params | null>(() => {
  const storeId = typeof route.query.storeId === 'string' ? route.query.storeId : ''
  const tableId = typeof route.query.tableId === 'string' ? route.query.tableId : ''
  const sig = typeof route.query.sig === 'string' ? route.query.sig : ''
  if (!storeId || !tableId || !sig) return null
  return { storeId, tableId, signature: sig }
})

const expired = computed(() => route.query.expired === '1')
type Stage = 'idle' | 'resolving' | 'party' | 'error'
const stage = ref<Stage>('idle')
const errorMessage = ref('')
const errorCode = ref<number | null>(null)
const previewStore = ref<ConsumerStorePublic | null>(null)
const previewTable = ref<ConsumerTablePublic | null>(null)
const partySize = ref(2)
const customParty = ref('')
const useCustomParty = ref(false)
const submitting = ref(false)
/** 记住用户已选人数，开台失败后重试无需重新点选 */
const lastPartySize = ref<number | undefined>(undefined)

const quickPartySizes = [1, 2, 3, 4, 5, 6, 8, 10, 12]
const effectivePartySize = computed(() => {
  if (!useCustomParty.value) return partySize.value
  const n = Number(customParty.value)
  if (!Number.isInteger(n) || n < 1 || n > TABLE_SESSION_PARTY_SIZE_MAX) return null
  return n
})

function applyResolved(result: Extract<ConsumerQrResolveResult, { needPartySize: false }>): void {
  applyTheme(result.session.store)
  guest.setCredential(result.session.id, {
    token: result.guestToken,
    guestId: result.guestId,
    storeId: result.session.storeId,
    expiresAt: result.expiresAt,
  })
  void router.replace(`/s/${result.session.id}/menu`)
}

async function resolve(party?: number): Promise<void> {
  if (!params.value) return
  if (stage.value !== 'party') stage.value = 'resolving'
  submitting.value = true
  errorMessage.value = ''
  errorCode.value = null
  if (party !== undefined) lastPartySize.value = party
  try {
    const result = await consumerApi.resolveQr({
      ...params.value,
      ...(party ? { partySize: party } : {}),
    })
    if (result.needPartySize) {
      previewStore.value = result.store
      previewTable.value = result.table
      applyTheme(result.store)
      stage.value = 'party'
    } else {
      applyResolved(result)
    }
  } catch (err) {
    const apiErr = err instanceof ConsumerApiError ? err : null
    errorMessage.value = apiErr?.message ?? '进入桌台失败，请重试'
    errorCode.value = apiErr?.code ?? null
    stage.value = 'error'
  } finally {
    submitting.value = false
  }
}

function confirmParty(): void {
  const size = effectivePartySize.value
  if (!size) return
  void resolve(size)
}

function retry(): void {
  void resolve(lastPartySize.value)
}

function goHome(): void {
  applyTheme('CLASSIC')
  void router.replace('/')
}

const errorTone = computed(() => {
  switch (errorCode.value) {
    case ERROR_CODES.SELF_OPEN_DISABLED:
      return { icon: 'users', title: '请先让服务员开台', hint: '开台后重新扫描同一张桌码即可点单' }
    case ERROR_CODES.CONSUMER_ORDERING_DISABLED:
      return { icon: 'store', title: '本店暂未开放扫码点单', hint: '请直接联系服务员为您点单' }
    case ERROR_CODES.CONSUMER_ORDERING_PAUSED:
      return { icon: 'clock', title: '本店暂时停止接单', hint: '请稍后再试，或联系服务员' }
    case ERROR_CODES.TABLE_PENDING_CLEAN:
      return { icon: 'clock', title: '该桌正在结账清台', hint: '请稍候片刻后重新扫码，或联系服务员' }
    case ERROR_CODES.FORBIDDEN:
      return { icon: 'warning', title: '桌码无效或已失效', hint: '请扫描桌台上最新的二维码' }
    default:
      return { icon: 'warning', title: '暂时无法进入点单', hint: '请检查网络或重新扫描桌台二维码' }
  }
})

onMounted(() => {
  applyTheme('CLASSIC')
  if (params.value) void resolve()
})
</script>

<template>
  <div class="flex min-h-[100dvh] flex-col px-5 pb-10 safe-top">
    <header class="flex h-14 items-center justify-between">
      <button
        class="press flex h-9 w-9 items-center justify-center rounded-full bg-[var(--c-surface)] shadow-sm"
        aria-label="返回首页"
        @click="goHome"
      >
        <AppIcon name="arrow-left" :size="19" />
      </button>
      <span class="text-[15px] font-semibold">扫码点单</span>
      <span class="h-9 w-9" />
    </header>

    <!-- 缺少参数 / 过期：引导扫码 -->
    <div v-if="!params" class="flex flex-1 flex-col items-center justify-center text-center">
      <div class="relative flex h-28 w-28 items-center justify-center rounded-[32px] bg-[var(--c-primary-weak)] text-[var(--c-primary)]">
        <AppIcon name="scan" :size="46" :stroke-width="1.5" />
        <span class="absolute -right-2 -top-2 flex h-8 w-8 items-center justify-center rounded-full bg-[var(--c-primary)] text-[var(--c-on-primary)] shadow-md">
          <AppIcon name="sparkle" :size="16" />
        </span>
      </div>
      <h1 class="mt-6 text-[21px] font-bold">
        {{ expired ? '页面已过期' : '请扫描桌台二维码' }}
      </h1>
      <p class="mt-2 max-w-[270px] text-[14px] leading-relaxed text-[var(--c-muted)]">
        {{
          expired
            ? '本次用餐凭证已失效，请重新扫描桌上二维码进入点单。'
            : '使用手机相机或微信扫一扫，扫描桌台上的专属二维码即可开始点单。'
        }}
      </p>
      <button
        class="press mt-8 w-full max-w-[280px] rounded-full bg-[var(--c-primary)] py-3.5 text-[15px] font-semibold text-[var(--c-on-primary)] shadow-lg"
        @click="goHome"
      >
        返回选择门店
      </button>
      <p class="mt-4 text-[12px] text-[var(--c-muted)]">遇到问题请联系门店服务员</p>
    </div>

    <!-- 解析中 -->
    <div v-else-if="stage === 'resolving' || stage === 'idle'" class="flex flex-1 flex-col items-center justify-center text-center">
      <div class="relative flex h-24 w-24 items-center justify-center">
        <span class="absolute inset-0 animate-ping rounded-full bg-[var(--c-primary-weak)]" />
        <span class="relative flex h-20 w-20 items-center justify-center rounded-full bg-[var(--c-primary)] text-[var(--c-on-primary)] shadow-lg">
          <AppIcon name="scan" :size="34" />
        </span>
      </div>
      <p class="mt-6 text-[17px] font-semibold">正在识别桌台…</p>
      <p class="mt-1.5 text-[13px] text-[var(--c-muted)]">马上为您打开本桌菜单</p>
    </div>

    <!-- 选择人数 -->
    <div v-else-if="stage === 'party'" class="flex flex-1 flex-col pt-4">
      <div class="card p-5">
        <div class="flex items-center gap-3">
          <div class="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--c-primary)] text-[20px] font-bold text-[var(--c-on-primary)]">
            {{ previewStore?.name.slice(0, 1) }}
          </div>
          <div class="min-w-0">
            <p class="truncate text-[17px] font-bold">{{ previewStore?.name }}</p>
            <p class="mt-0.5 text-[13px] text-[var(--c-muted)]">
              {{ previewTable?.name }} 桌
              <span v-if="previewTable?.zone"> · {{ previewTable.zone }}</span>
              <span v-if="previewTable?.capacity"> · 建议 {{ previewTable.capacity }} 人桌</span>
            </p>
          </div>
        </div>
      </div>

      <h2 class="mt-7 text-[20px] font-bold">请选择就餐人数</h2>
      <p class="mt-1.5 text-[13px] text-[var(--c-muted)]">方便后厨与服务员为您准备餐具</p>

      <div class="mt-5 grid grid-cols-4 gap-2.5">
        <button
          v-for="size in quickPartySizes"
          :key="size"
          class="press flex h-14 items-center justify-center rounded-2xl text-[16px] font-semibold transition-colors"
          :class="
            !useCustomParty && partySize === size
              ? 'bg-[var(--c-primary)] text-[var(--c-on-primary)] shadow-md'
              : 'bg-[var(--c-surface)] shadow-sm'
          "
          @click="
            useCustomParty = false;
            partySize = size
          "
        >
          {{ size }}人
        </button>
        <button
          class="press col-span-4 flex h-12 items-center justify-center rounded-2xl text-[14px] font-medium"
          :class="
            useCustomParty
              ? 'bg-[var(--c-primary)] text-[var(--c-on-primary)]'
              : 'bg-[var(--c-surface)] shadow-sm'
          "
          @click="useCustomParty = true"
        >
          {{ useCustomParty ? '其他人数' : '12 人以上 / 其他人数' }}
        </button>
      </div>

      <div v-if="useCustomParty" class="mt-3 flex items-center gap-3 rounded-2xl bg-[var(--c-surface)] p-3 shadow-sm">
        <input
          v-model="customParty"
          type="number"
          inputmode="numeric"
          min="1"
          :max="TABLE_SESSION_PARTY_SIZE_MAX"
          placeholder="输入人数"
          class="w-full rounded-xl bg-[var(--c-surface-2)] px-4 py-2.5 text-[16px] outline-none"
        />
        <span class="shrink-0 pr-1 text-[13px] text-[var(--c-muted)]">人（最多 {{ TABLE_SESSION_PARTY_SIZE_MAX }} 人）</span>
      </div>

      <div class="mt-auto pt-8 safe-bottom">
        <button
          class="press flex w-full items-center justify-center gap-2 rounded-full bg-[var(--c-primary)] py-3.5 text-[15px] font-semibold text-[var(--c-on-primary)] shadow-lg disabled:opacity-40"
          :disabled="submitting || effectivePartySize === null"
          @click="confirmParty"
        >
          <span v-if="submitting" class="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
          {{ submitting ? '正在进入…' : '开始点单' }}
        </button>
      </div>
    </div>

    <!-- 错误态 -->
    <div v-else class="flex flex-1 flex-col items-center justify-center text-center">
      <div class="flex h-20 w-20 items-center justify-center rounded-full bg-[var(--c-primary-weak)] text-[var(--c-primary)]">
        <AppIcon :name="errorTone.icon" :size="34" />
      </div>
      <h1 class="mt-5 text-[20px] font-bold">{{ errorTone.title }}</h1>
      <p class="mt-2 max-w-[280px] text-[14px] leading-relaxed text-[var(--c-muted)]">
        {{ errorMessage || errorTone.hint }}
      </p>
      <p v-if="errorMessage && errorMessage !== errorTone.hint" class="mt-1 text-[12px] text-[var(--c-muted)]/80">
        {{ errorTone.hint }}
      </p>
      <div class="mt-8 flex w-full max-w-[280px] flex-col gap-2.5">
        <button
          class="press w-full rounded-full bg-[var(--c-primary)] py-3.5 text-[15px] font-semibold text-[var(--c-on-primary)] shadow-lg disabled:opacity-50"
          :disabled="submitting"
          @click="retry"
        >
          重试
        </button>
        <button class="press w-full rounded-full bg-[var(--c-surface)] py-3 text-[14px] font-medium shadow-sm" @click="goHome">
          返回首页
        </button>
      </div>
    </div>
  </div>
</template>
