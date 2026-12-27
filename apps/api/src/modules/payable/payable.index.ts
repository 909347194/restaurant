/** payable 模块门面：跨模块只允许从这里 import。 */
export { payableRouter, supplierRouter } from "./payable.route.js";
/** 库存侧（采购审核入库）在同一事务里生成应付用 */
export { createPayableForPurchaseTx } from "./payable.service.js";
