<script setup lang="ts">
/**
 * 公告管理（仅 Web 管理后台发布）：发布 → 员工 App 门店群聊顶部时效悬浮条。
 * 关键口径：每条公告必带生效时间窗 startAt ~ endAt，过期自动消失（服务端过滤）；
 * 可指定门店或全部门店；发布后未到时间不显示，撤回立即消失。
 * 页面对应权限 announcement:publish（默认仅超管；店长/厨师长无此页）。
 */
import { computed, reactive, ref } from "vue";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { toast } from "vue-sonner";
import {
  ANNOUNCEMENT_BODY_MAX,
  ANNOUNCEMENT_MAX_DURATION_DAYS,
  ANNOUNCEMENT_STATUS_LABELS,
  ANNOUNCEMENT_TITLE_MAX,
  type Announcement,
  type AnnouncementStatus,
} from "@restaurant/shared";
import { useStoreContext } from "@/modules/store/store-context";
import { announcementApi } from "../api/announcement.api";

const queryClient = useQueryClient();
const { storeList } = useStoreContext();

function toLocalInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const form = reactive({
  title: "",
  body: "",
  storeId: "" as string | "",
  startAt: toLocalInput(new Date()),
  endAt: toLocalInput(new Date(Date.now() + 4 * 3_600_000)),
});
const submitting = ref(false);

const { data, isPending, isFetching } = useQuery({
  queryKey: ["announcements-manage"],
  queryFn: () => announcementApi.manageList(),
});
const rows = computed<Announcement[]>(() => data.value?.items ?? []);

function storeLabel(storeId: string | null): string {
  if (!storeId) return "全部门店";
  return storeList.value.find((s) => s.id === storeId)?.name ?? "指定门店";
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString("zh-CN", { hour12: false });
}

function statusVariant(status: AnnouncementStatus): string {
  switch (status) {
    case "ACTIVE":
      return "border-green-500/40 bg-green-500/10 text-green-700";
    case "SCHEDULED":
      return "border-blue-500/40 bg-blue-500/10 text-blue-700";
    case "EXPIRED":
      return "border bg-muted text-muted-foreground";
    case "REVOKED":
      return "border-destructive/40 bg-destructive/10 text-destructive";
    default:
      return "border bg-muted text-muted-foreground";
  }
}

async function submit(): Promise<void> {
  const title = form.title.trim();
  const body = form.body.trim();
  if (!title || !body) {
    toast.error("请填写公告标题和内容");
    return;
  }
  const start = new Date(form.startAt);
  const end = new Date(form.endAt);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    toast.error("请填写生效开始和结束时间");
    return;
  }
  if (end.getTime() <= start.getTime()) {
    toast.error("结束时间必须晚于开始时间");
    return;
  }
  if (end.getTime() - start.getTime() > ANNOUNCEMENT_MAX_DURATION_DAYS * 86_400_000) {
    toast.error(`单条公告最长持续 ${ANNOUNCEMENT_MAX_DURATION_DAYS} 天`);
    return;
  }
  submitting.value = true;
  try {
    await announcementApi.publish({
      title,
      body,
      storeId: form.storeId || null,
      startAt: start.toISOString(),
      endAt: end.toISOString(),
    });
    toast.success("公告已发布，员工 App 群聊顶部将按时效展示");
    form.title = "";
    form.body = "";
    await queryClient.invalidateQueries({ queryKey: ["announcements-manage"] });
  } catch (error) {
    toast.error(error instanceof Error ? error.message : "发布失败");
  } finally {
    submitting.value = false;
  }
}

async function revoke(row: Announcement): Promise<void> {
  if (!window.confirm(`确定撤回公告「${row.title}」？撤回后员工端立即消失。`)) return;
  try {
    await announcementApi.revoke(row.id);
    toast.success("已撤回");
    await queryClient.invalidateQueries({ queryKey: ["announcements-manage"] });
  } catch (error) {
    toast.error(error instanceof Error ? error.message : "撤回失败");
  }
}
</script>

<template>
  <section class="space-y-4">
    <div>
      <h2 class="text-lg font-semibold">公告管理</h2>
      <p class="mt-1 max-w-3xl text-xs text-muted-foreground">
        公告只在管理后台发布，员工 App
        只读：生效时间窗内显示在门店群聊顶部，过期自动消失；撤回后立即消失。店长/厨师长不能发布公告。
      </p>
    </div>

    <!-- 发布表单：标题 / 内容 / 门店范围 / 生效时间窗 -->
    <form class="space-y-3 rounded-lg border bg-card p-4" @submit.prevent="submit">
      <div class="grid gap-3 md:grid-cols-2">
        <label class="flex flex-col gap-1 text-sm">
          <span class="text-muted-foreground"
            >公告标题（最多 {{ ANNOUNCEMENT_TITLE_MAX }} 字）</span
          >
          <input
            v-model="form.title"
            type="text"
            :maxlength="ANNOUNCEMENT_TITLE_MAX"
            placeholder="例如：今天下午 15:00 前厅例会"
            class="h-9 rounded-md border bg-background px-2 text-sm"
          />
        </label>
        <label class="flex flex-col gap-1 text-sm">
          <span class="text-muted-foreground">可见范围</span>
          <select
            v-model="form.storeId"
            class="h-9 rounded-md border bg-background px-2 text-sm"
            aria-label="可见范围"
          >
            <option value="">全部门店</option>
            <option v-for="s in storeList" :key="s.id" :value="s.id">{{ s.name }}</option>
          </select>
        </label>
      </div>
      <label class="flex flex-col gap-1 text-sm">
        <span class="text-muted-foreground">公告内容（最多 {{ ANNOUNCEMENT_BODY_MAX }} 字）</span>
        <textarea
          v-model="form.body"
          rows="3"
          :maxlength="ANNOUNCEMENT_BODY_MAX"
          placeholder="写明时间、地点、要做什么"
          class="rounded-md border bg-background px-2 py-1.5 text-sm"
        />
      </label>
      <div class="flex flex-wrap items-end gap-3">
        <label class="flex flex-col gap-1 text-sm">
          <span class="text-muted-foreground">开始展示</span>
          <input
            v-model="form.startAt"
            type="datetime-local"
            class="h-9 rounded-md border bg-background px-2 text-sm"
          />
        </label>
        <label class="flex flex-col gap-1 text-sm">
          <span class="text-muted-foreground">过期消失</span>
          <input
            v-model="form.endAt"
            type="datetime-local"
            class="h-9 rounded-md border bg-background px-2 text-sm"
          />
        </label>
        <button
          type="submit"
          :disabled="submitting"
          class="h-9 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-60"
        >
          {{ submitting ? "发布中…" : "发布公告" }}
        </button>
        <span class="text-xs text-muted-foreground"
          >最长持续 {{ ANNOUNCEMENT_MAX_DURATION_DAYS }} 天；未到开始时间不会展示。</span
        >
      </div>
    </form>

    <p
      v-if="isPending"
      class="rounded-lg border bg-card px-4 py-8 text-center text-sm text-muted-foreground"
    >
      加载中…
    </p>
    <p
      v-else-if="rows.length === 0"
      class="rounded-lg border bg-card px-4 py-8 text-center text-sm text-muted-foreground"
    >
      还没发过公告
    </p>

    <div v-else class="overflow-x-auto rounded-lg border bg-card">
      <table class="w-full text-left text-sm">
        <thead class="border-b bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th class="px-3 py-2 font-medium">标题 / 内容</th>
            <th class="px-3 py-2 font-medium">可见范围</th>
            <th class="px-3 py-2 font-medium">生效时间窗</th>
            <th class="px-3 py-2 font-medium">状态</th>
            <th class="px-3 py-2 font-medium">发布人</th>
            <th class="px-3 py-2 text-right font-medium">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in rows" :key="row.id" class="border-b align-top last:border-b-0">
            <td class="max-w-md px-3 py-2">
              <div class="font-medium">{{ row.title }}</div>
              <div class="mt-0.5 whitespace-pre-wrap text-xs text-muted-foreground">
                {{ row.body }}
              </div>
            </td>
            <td class="px-3 py-2 text-xs">{{ storeLabel(row.storeId) }}</td>
            <td class="px-3 py-2 text-xs">
              <div>{{ formatTime(row.startAt) }}</div>
              <div class="text-muted-foreground">至 {{ formatTime(row.endAt) }}</div>
            </td>
            <td class="px-3 py-2">
              <span
                class="inline-flex rounded-full border px-2 py-0.5 text-xs"
                :class="statusVariant(row.status)"
              >
                {{ ANNOUNCEMENT_STATUS_LABELS[row.status] }}
              </span>
            </td>
            <td class="px-3 py-2 text-xs">{{ row.createdByName || "—" }}</td>
            <td class="px-3 py-2 text-right">
              <button
                v-if="row.status === 'ACTIVE' || row.status === 'SCHEDULED'"
                type="button"
                class="rounded-md border px-2 py-1 text-xs text-destructive hover:bg-destructive/10"
                @click="revoke(row)"
              >
                撤回
              </button>
              <span v-else class="text-xs text-muted-foreground">—</span>
            </td>
          </tr>
        </tbody>
      </table>
      <div v-if="isFetching" class="border-t px-3 py-2 text-xs text-muted-foreground">刷新中…</div>
    </div>
  </section>
</template>
