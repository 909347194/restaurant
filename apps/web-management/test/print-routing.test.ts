import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (p: string) => readFileSync(resolve(__dirname, '../src', p), 'utf8')

describe('分厨路由页：分类 / 单品 → 后厨档口打印机', () => {
  const view = read('modules/print/views/PrintRoutingView.vue')
  const api = read('modules/print/api/print.api.ts')
  const routes = read('router/routes.ts')
  const printers = read('modules/print/views/PrintersView.vue')

  it('接口与路由：/print/routing 读写，页面挂在打印管理权限下', () => {
    expect(api).toContain("http.get<PrintRoutingRule[]>('/print/routing'")
    expect(api).toContain("http.put<PrintRoutingRule[]>('/print/routing'")
    expect(routes).toContain('path: "print/routing"')
    expect(routes).toContain('name: "print-routing"')
    expect(routes).toContain('title: "分厨路由"')
    expect(routes).toContain('@/modules/print/views/PrintRoutingView.vue')
  })

  it('表单：单店上下文、只列后厨机、分类树继承说明、单品覆盖与优先级说明、整店覆盖保存', () => {
    expect(view).toContain('useStoreContext({ requireStore: true })')
    expect(view).toContain("kind: 'KITCHEN'")
    expect(view).toContain('沿分类树向上继承')
    expect(view).toContain('默认后厨机')
    expect(view).toContain('单品规则优先于分类规则')
    expect(view).toContain('scope: \'CATEGORY\'')
    expect(view).toContain('scope: \'GOODS\'')
    expect(view).toContain('printApi.saveRouting')
    expect(view).toContain('之后新建的后厨类打印任务生效')
    expect(view).toContain('已保存的规则不会因为筛选而丢失')
    expect(view).toContain('不受本页影响')
  })

  it('无门店空态：!storeId 优先于 pending，避免禁用查询让页面永久「加载中…」', () => {
    expect(view).toContain('v-if="!storeId"')
    expect(view).toContain('暂无门店，请先在「组织与门店」新建门店后再配置分厨路由')
    expect(view.indexOf('v-if="!storeId"')).toBeLessThan(view.indexOf('v-else-if="routingPending'))
  })

  it('入口：设备页、工作台可直达分厨路由', () => {
    expect(printers).toContain(":to=\"{ name: 'print-routing' }\"")
    expect(read('modules/dashboard/views/StoreWorkbench.vue')).toContain("name: 'print-routing'")
    expect(read('modules/dashboard/views/SuperAdminWorkbench.vue')).toContain("name: 'print-routing'")
  })
})
