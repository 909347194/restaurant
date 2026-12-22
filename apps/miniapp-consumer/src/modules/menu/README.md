# 菜单模块（`modules/menu`）

菜单是**门店共享数据**：管理端与门店桌面端都可以修改，写的是后端同一组表，小程序只读。这里记录本模块必须遵守的约束，避免三端出现"菜单不一致/价格不对/刚改完看不到"的 bug。

## 唯一事实源

- 菜单读模型只由后端 `buildConsumerMenu(storeId)`（`apps/api/src/modules/consumer/consumer.service.ts`）生成。
- 数据来自 `categories / storeGoods / goods / goodsSkus / optionGroups / options`；POS 的沽清/上下架、管理端的菜品/分类/规格/门店价修改都落到这些表。
- 本模块**禁止**：
  - 在本地按门店拼接/过滤/重排菜单副本；
  - 自算菜品价格、规格加价、应付金额（使用 `@restaurant/consumer-core` 的领域函数或服务端返回值）；
  - 把整份菜单写入 `Taro.setStorage` 做跨会话缓存。

## 读取与缓存

- 唯一读取入口：`consumerApi.getMenu(token)`（`/api/v1/consumer/menu`），查询 key 使用 `consumerQueryKeys.menu(sessionId)`。
- 刷新节奏统一用 `CONSUMER_QUERY_TIMING`（menu 60s、session/cart 15s），不要在本模块另写数字：
  - 页面 `onShow` / 下拉刷新时失效 `consumerQueryKeys.all(sessionId)`；
  - 实时通道接入后，监听 `consumer:menu:changed`（`SOCKET_EVENTS.CONSUMER_MENU_CHANGED`）后**同时失效 `menu` 与 `cart`**（菜单变化会影响购物车可售状态与算价）；
  - React Query 缓存只作为当前会话的渲染快照，不作为写操作依据。
- `ConsumerMenu.version` 当前由现存行 `updatedAt` 最大值推导，删除行时可能不变或回退，不能作为单调版本号比较；等后端提供门店级单调 revision 后再用于条件请求。
- 后台/桌面端菜单变更的广播入口统一是后端 `emitConsumerMenuChanged(storeId)`；如果以后新增菜单写入口，必须复用同一广播与 version 语义。

## 本地加购与下单

- 加购/改数量都调 `consumer-core` 的购物车接口，服务端会校验门店、售罄、规格选项。
- 提交订单由服务端事务内 `createOrderInTx` 重新校验售罄/下架/规格/价格并重算金额；遇到 `CART_ITEM_UNAVAILABLE` 等业务码时提示用户，并失效 `menu` 与 `cart`（提交失败/加购失败都如此），不静默重试提交。
- 显示"已售罄/称重菜不可自助下单"只用后端字段 `soldOut / orderable / orderableReason`，不在前端按状态字符串自行推导。

## 与 H5 的关系

- H5 (`apps/web-consumer/src/modules/menu`) 使用同一组接口、查询 key 与领域函数；本模块只实现小程序页面/交互，不复制 `consumer-core` 的业务逻辑。
- 任何菜单字段或规则调整，顺序固定：`@restaurant/shared` schema → 后端读模型 → `consumer-core` → H5 → 小程序。