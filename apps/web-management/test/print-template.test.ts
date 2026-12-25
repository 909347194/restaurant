import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (p: string) => readFileSync(resolve(__dirname, '../src', p), 'utf8')

describe('打印模板页：打印内容配置', () => {
  const view = read('modules/print/views/PrintTemplateView.vue')
  const api = read('modules/print/api/print.api.ts')
  const routes = read('router/routes.ts')
  const printers = read('modules/print/views/PrintersView.vue')

  it('接口与路由：/print/settings 读写，打印模板挂在打印管理权限下', () => {
    expect(api).toContain("http.get<PrintContentSettings & { storeId: string }>('/print/settings'")
    expect(api).toContain("http.put<PrintContentSettings & { storeId: string }>('/print/settings'")
    expect(routes).toContain('path: "print/template"')
    expect(routes).toContain('name: "print-template"')
    expect(routes).toContain('title: "打印模板"')
    expect(routes).toContain('@/modules/print/views/PrintTemplateView.vue')
  })

  it('表单：单店上下文、抬头附注最多 2 行、页脚留空不打印、份数 1-3、恢复默认', () => {
    expect(view).toContain('useStoreContext({ requireStore: true })')
    expect(view).toContain('PRINT_CONTENT_DEFAULTS')
    expect(view).toContain('PRINT_COPIES_MIN')
    expect(view).toContain('PRINT_COPIES_MAX')
    expect(view).toContain('headerTooManyLines')
    expect(view).toContain('抬头附注最多 2 行')
    expect(view).toContain('留空 = 不打印页脚')
    expect(view).toContain('恢复默认值')
    expect(view).toContain('之后新建的打印任务生效')
    expect(view).toContain('结账单预览')
    expect(view).toContain('后厨单预览')
  })

  it('无门店空态：!storeId 优先于 isPending，避免禁用查询让页面永久「加载中…」', () => {
    expect(view).toContain('v-if="!storeId"')
    expect(view).toContain('暂无门店，请先在「组织与门店」新建门店后再配置打印模板')
    // 空态分支必须排在 isPending 之前（同一 v-if 链），否则永远命中加载中
    expect(view.indexOf('v-if="!storeId"')).toBeLessThan(view.indexOf('v-else-if="isPending"'))
  })

  it('独立单据开关：加菜单 / 退菜单 / 预结单三个开关随配置保存', () => {
    expect(view).toContain('addTicketEnabled')
    expect(view).toContain('voidTicketEnabled')
    expect(view).toContain('precheckEnabled')
    expect(view).toContain('tableTicketEnabled')
    expect(view).toContain('压桌单')
    expect(view).toContain('独立单据开关')
    expect(view).toContain('不会漏单')
    expect(view).toContain('关闭后划菜不出纸')
    expect(view).toContain('关闭后收银台无法打印')
  })

  it('入口：设备页与工作台可直达打印模板，设备页说明云端逻辑路由与本机物理绑定分工', () => {
    expect(printers).toContain(":to=\"{ name: 'print-template' }\"")
    expect(printers).toContain('云端设备负责逻辑路由')
    expect(read('modules/dashboard/views/StoreWorkbench.vue')).toContain("name: 'print-template'")
    expect(read('modules/dashboard/views/SuperAdminWorkbench.vue')).toContain("name: 'print-template'")
  })
})