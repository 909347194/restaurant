/**
 * 集成测试：报表「上一等长周期」的数据前提。
 *
 * 前端环比（阶段 5）不新增后端口径，而是用同一个接口把时间窗挪到上一等长周期再取一次。
 * 这个测试就是要证明这个做法成立、且边界干净：
 * - 相邻两个自然日区间各自只包含自己那天的单，**不重叠、不漏**；
 * - 日界线按北京自然日切：北京 6-15 00:00 的单属于 6-15，不属于 6-14；
 * - 销售报表与资金日报对同一区间的净额一致（徽标取哪个接口都不会给出矛盾结论）。
 */
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import type { FundsDailyReport, SalesReport } from '@restaurant/shared';
import { createApp } from '../src/app.js';
import { pool } from '../src/infra/db/client.js';
import { seedHq, seedSuperAdmin } from '../src/infra/db/seed.js';

const app = createApp();
const SUPER_PASSWORD = 'Admin@123456';
let superToken = '';
let storeId = '';
let storeGoodsId = '';

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post('/api/v1/auth/login').send({ employeeNo, password });
  if (res.status !== 200) throw new Error(`login failed ${res.status}`);
  return res.body.data.accessToken as string;
}

async function paidOrder(quantity = 1): Promise<string> {
  const created = await request(app)
    .post('/api/v1/orders')
    .set(auth(superToken))
    .send({ storeId, tableNo: 'R01', items: [{ storeGoodsId, quantity }] });
  expect(created.status).toBe(201);
  const id = created.body.data.id as string;
  const paid = await request(app)
    .post(`/api/v1/orders/${id}/pay`)
    .set(auth(superToken))
    .send({ paymentMethod: 'CASH', receivedAmount: 1000 });
  expect(paid.status).toBe(200);
  return id;
}

/** 把订单挪到指定时刻（UTC 写入，报表按北京自然日归日）；顺带换单号避免撞当日序号。 */
async function moveOrderTime(id: string, utcIso: string): Promise<void> {
  await pool.query('UPDATE orders SET created_at = $1, order_no = $2 WHERE id = $3', [
    utcIso,
    `SO-P${id.replace(/-/g, '').slice(0, 20)}`,
    id,
  ]);
}

async function sales(startDate: string, endDate: string): Promise<SalesReport> {
  const res = await request(app)
    .get('/api/v1/reports/sales')
    .query({ storeId, startDate, endDate })
    .set(auth(superToken));
  expect(res.status).toBe(200);
  return res.body.data as SalesReport;
}

async function funds(startDate: string, endDate: string): Promise<FundsDailyReport> {
  const res = await request(app)
    .get('/api/v1/reports/funds-daily')
    .query({ storeId, startDate, endDate })
    .set(auth(superToken));
  expect(res.status).toBe(200);
  return res.body.data as FundsDailyReport;
}

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE order_items, orders, store_goods, goods_scope, goods, categories, stores, org_closure,
       org_units, refresh_tokens, employees RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  const seeded = await seedSuperAdmin();
  await pool.query('UPDATE employees SET must_change_password = false WHERE employee_no = $1', [
    seeded.employeeNo,
  ]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  const unit = await request(app)
    .post('/api/v1/store/org-units')
    .set(auth(superToken))
    .send({ code: 'PERIOD_STORE', name: '环比测试组织', type: 'STORE', parentId: hq.id });
  expect(unit.status).toBe(201);
  const store = await request(app)
    .post('/api/v1/store/stores')
    .set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  expect(store.status).toBe(201);
  storeId = store.body.data.id as string;

  const goods = await request(app)
    .post('/api/v1/store/goods')
    .set(auth(superToken))
    .send({
      code: 'PERIOD_GOODS',
      name: '环比测试菜',
      pricingType: 'FIXED',
      unit: '份',
      guidePrice: 30,
      minPrice: 25,
      maxPrice: 35,
    });
  expect(goods.status).toBe(201);
  const sg = await request(app)
    .post(`/api/v1/store/stores/${storeId}/goods`)
    .set(auth(superToken))
    .send({ goodsId: goods.body.data.id, price: 30 });
  expect(sg.status).toBe(201);
  storeGoodsId = sg.body.data.id as string;

  // 本期 2026-06-15 北京 10:00 一单（1 份 × 30）
  await moveOrderTime(await paidOrder(1), '2026-06-15T02:00:00.000Z');
  // 上期 2026-06-14 北京 10:00 一单（2 份 × 30 = 60）
  await moveOrderTime(await paidOrder(2), '2026-06-14T02:00:00.000Z');
  // 边界：北京 2026-06-15 00:00 整（UTC 06-14 16:00）——必须算 6-15，不能算 6-14
  await moveOrderTime(await paidOrder(1), '2026-06-14T16:00:00.000Z');
});

describe('相邻等长区间各自独立（环比的前提）', () => {
  it('本期区间只含本期单，上期区间只含上期单', async () => {
    const current = await sales('2026-06-15', '2026-06-15');
    const previous = await sales('2026-06-14', '2026-06-14');

    expect(current.summary.orderCount).toBe(2); // 10:00 一单 + 00:00 边界一单
    expect(current.summary.totalAmount).toBe(60);
    expect(previous.summary.orderCount).toBe(1); // 只有 6-14 10:00 那单
    expect(previous.summary.totalAmount).toBe(60);

    // 环比能算出数（不是「—」）：60 vs 60 → 持平
    expect(current.summary.netAmount).toBe(60);
    expect(previous.summary.netAmount).toBe(60);
  });

  it('北京日界线：北京 00:00 归当天，不落到前一天', async () => {
    const previous = await sales('2026-06-14', '2026-06-14');
    expect(previous.trend.every((p) => p.label === '2026-06-14')).toBe(true);
    expect(previous.summary.orderCount).toBe(1);
  });

  it('资金日报与销售报表对同一区间给出同一净额（徽标不会自相矛盾）', async () => {
    for (const [start, end] of [
      ['2026-06-15', '2026-06-15'],
      ['2026-06-14', '2026-06-14'],
    ] as const) {
      const s = await sales(start, end);
      const f = await funds(start, end);
      expect(f.summary.netAmount).toBe(s.summary.netAmount);
      expect(f.summary.orderCount).toBe(s.summary.orderCount);
    }
  });

  it('等长多日区间与上期区间互不重叠（区间拼接后总额等于逐日之和）', async () => {
    const span = await sales('2026-06-14', '2026-06-15'); // 2 天
    const prevSpan = await sales('2026-06-12', '2026-06-13'); // 上一等长周期：同样 2 天，应无单
    expect(span.summary.orderCount).toBe(3);
    expect(span.summary.totalAmount).toBe(120);
    expect(prevSpan.summary.orderCount).toBe(0);
    // 上期无单 → 前端徽标显示「—」（deltaPct 在上期 ≤ 0 时返回 null）
    expect(prevSpan.summary.netAmount).toBe(0);
  });
});
