/** auth 模块门面：跨模块只允许从这里 import。 */
export { authRouter } from "./auth.route.js";
export { authenticate, requirePermission } from "./auth.middleware.js";
