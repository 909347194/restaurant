/** kds route：独立前缀 /api/v1/kds；只做路径映射，不写逻辑。 */
import { Router } from "express";
import { authenticate, requirePasswordChanged } from "../auth/auth.middleware.js";
import { listTicketsHandler } from "./kds.controller.js";

export const kdsRouter: Router = Router();
kdsRouter.use(authenticate, requirePasswordChanged);

kdsRouter.get("/tickets", listTicketsHandler);
