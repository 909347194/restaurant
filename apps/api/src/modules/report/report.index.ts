/** report 模块出口：仅暴露 route，业务能力从 service 直接导入，避免循环依赖。 */
export { reportRouter } from "./report.route.js";
