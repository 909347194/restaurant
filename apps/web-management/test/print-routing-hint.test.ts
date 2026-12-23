import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const src = readFileSync(resolve(__dirname, '../src/modules/print/views/PrintersView.vue'), 'utf8')

describe('打印设备页：单店出单路由覆盖提示', () => {
  it('按门店加载全部设备并统计启用中的前台/后厨数量', () => {
    expect(src).toContain('print-printer-route-health')
    expect(src).toContain("p.status === 'ENABLED'")
    expect(src).toContain("p.kind === 'FRONT'")
    expect(src).toContain("p.kind === 'KITCHEN'")
    expect(src).toContain('enabled: computed(() => Boolean(storeId.value))')
  })

  it('缺后厨机/缺前台机分别告警，同类型多台说明确定性路由与备机语义', () => {
    expect(src).toContain('缺少启用的「后厨厨单」设备：后厨单不会出票')
    expect(src).toContain('缺少启用的「前台小票机」设备')
    expect(src).toContain('自动建单固定路由到最早创建的一台')
    expect(src).toContain('未配置分厨路由时自动建单固定路由到最早创建的一台')
    expect(src).toContain(":to=\"{ name: 'print-routing' }\"")
    expect(src).toContain('出单路由正常')
  })
})