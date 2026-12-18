/** auth route：登录/刷新/登出走 Cookie 或公开入口，/me 与改密需登录。 */
import { Router } from "express";
import { loginRateLimiter } from "../../core/middleware/login-rate-limit.js";
import { authenticate } from "./auth.middleware.js";
import {
  changePasswordHandler,
  loginHandler,
  logoutHandler,
  meHandler,
  refreshHandler,
} from "./auth.controller.js";

export const authRouter: Router = Router();

authRouter.post("/login", loginRateLimiter, loginHandler);
authRouter.post("/refresh", refreshHandler);
authRouter.post("/logout", logoutHandler);
authRouter.get("/me", authenticate, meHandler);
authRouter.post("/change-password", authenticate, changePasswordHandler);
