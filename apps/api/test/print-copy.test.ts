/**
 * 集成测试：打印配置「复制到其他门店」所依赖的后端口径。
 *
 * 这台机器上真正会出错的点不是「能不能 PUT」，而是**跨店设备 ID 不能混用**：
 * - 同一台机器在两个门店是两条打印机记录（不同 ID、同 code）；
 * - 把 A 店的 printerId 写进 B 店的分厨规则必须被拒绝（否则 B 店出票会打到 A 店的设备绑定上）；
 * - 按 code 映射成 B 店自己的 printerId 后，B 店的规则与打印内容配置都应生效。
 */
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { PRINT_CONTENT_DEFAULTS, PRINT_PRINTER_KIND } from '@restaurant/shared';
import { createApp } from '../src/app.js';
import { pool } from '../src/infra/db/client.js';
import { seedHq, seedSuperAdmin } from '../src/infra/db/seed.js';

const app = createApp();
const SUPER_PASSWORD = 'Admin@123456';
let superToken = '';
let hqId = '';

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}
async function login(employeeNo: string, password: string): Promise<string> {
  const res = await request(app).post('/api/v1/auth/login').send({ employeeNo, password });
  if (res.status !== 200)
    throw new Error(`login failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.data.accessToken as string;
}
async function newStore(code: string, name: string): Promise<string> {
  const unit = await request(app)
    .post('/api/v1/store/org-units')
    .set(auth(superToken))
    .send({ code, name: `${name}组织`, type: 'STORE', parentId: hqId });
  expect(unit.status).toBe(201);
  const store = await request(app)
    .post('/api/v1/store/stores')
    .set(auth(superToken))
    .send({ orgUnitId: unit.body.data.id });
  expect(store.status).toBe(201);
  return store.body.data.id as string;
}
async function newPrinter(storeId: string, code: string): Promise<string> {
  const res = await request(app)
    .post('/api/v1/print/printers')
    .set(auth(superToken))
    .send({ storeId, code, name: `${code}-设备`, kind: PRINT_PRINTER_KIND.KITCHEN, host: '192.168.1.61', port: 9100 });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}
async function newCategory(code: string, name: string): Promise<string> {
  const res = await request(app)
    .post('/api/v1/store/categories')
    .set(auth(superToken))
    .send({ name, code });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

let storeA = '';
let storeB = '';
let printerA = '';
let printerB = '';
let categoryId = '';

beforeAll(async () => {
  await pool.query(
    `TRUNCATE TABLE print_routing_rules, print_task_events, print_tasks, print_printers, print_settings,
       order_items, orders, store_goods, goods_scope, goods, categories, stores, org_closure,
       org_units, refresh_tokens, employees RESTART IDENTITY CASCADE`,
  );
  const hq = await seedHq();
  hqId = hq.id;
  const seeded = await seedSuperAdmin();
  await pool.query('UPDATE employees SET must_change_password = false WHERE employee_no = $1', [
    seeded.employeeNo,
  ]);
  superToken = await login(seeded.employeeNo, SUPER_PASSWORD);

  storeA = await newStore('COPY_A', '复制测试A店');
  storeB = await newStore('COPY_B', '复制测试B店');
  // 同一台机器的两台门店记录：同 code、不同 id
  printerA = await newPrinter(storeA, 'K-HOT');
  printerB = await newPrinter(storeB, 'K-HOT');
  categoryId = await newCategory('COPY_HOT', '热菜');
});

describe('打印配置复制到其他门店', () => {
  it('打印内容配置可按门店逐店覆盖（复制模板 = 逐店 PUT 同一份内容）', async () => {
    const payload = {
      ...PRINT_CONTENT_DEFAULTS,
      headerNote: '望京街 1 号（010-12345678）',
      receiptFooter: '谢谢惠顾',
      receiptCopies: 2,
      kitchenCopies: 1,
      precheckEnabled: false,
    };
    for (const storeId of [storeA, storeB]) {
      const res = await request(app)
        .put('/api/v1/print/settings')
        .set(auth(superToken))
        .send({ storeId, ...payload });
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ headerNote: payload.headerNote, receiptCopies: 2 });
    }

    const readB = await request(app)
      .get('/api/v1/print/settings')
      .query({ storeId: storeB })
      .set(auth(superToken));
    expect(readB.status).toBe(200);
    expect(readB.body.data).toMatchObject({
      headerNote: payload.headerNote,
      receiptFooter: '谢谢惠顾',
      precheckEnabled: false,
    });
  });

  it('分厨规则：跨店设备 ID 混用被拒绝；按 code 映射成目标店设备 ID 后写入成功', async () => {
    const wrong = await request(app)
      .put('/api/v1/print/routing')
      .set(auth(superToken))
      .send({ storeId: storeB, rules: [{ scope: 'CATEGORY', categoryId, printerId: printerA }] });
    expect(wrong.status).toBe(400);
    expect(JSON.stringify(wrong.body)).toContain('不属于该门店');

    const mapped = await request(app)
      .put('/api/v1/print/routing')
      .set(auth(superToken))
      .send({ storeId: storeB, rules: [{ scope: 'CATEGORY', categoryId, printerId: printerB }] });
    expect(mapped.status).toBe(200);
    expect(mapped.body.data).toHaveLength(1);
    expect(mapped.body.data[0]).toMatchObject({
      categoryId,
      printerId: printerB,
      printerCode: 'K-HOT',
    });

    // A 店原有规则不受影响（逐店覆盖，不串联）
    const readA = await request(app)
      .get('/api/v1/print/routing')
      .query({ storeId: storeA })
      .set(auth(superToken));
    expect(readA.status).toBe(200);
    expect(readA.body.data).toHaveLength(0);
  });
});