/** consumer 模块门面：跨模块只允许从这里 import。 */
export { consumerRouter } from "./consumer.route.js";
export { authenticateGuest, authenticateMember } from "./consumer.auth.js";
export {
  getStoreConsumerSettings,
  listConsumerSettingsRevisions,
  listStoreConsumerSettings,
  loadStoreConsumerSettings,
  rollbackStoreConsumerSettings,
  updateStoreConsumerSettings,
} from "./consumer.config.service.js";
export {
  callConsumerStaff,
  trackConsumerEvents,
  updateConsumerPartySize,
} from "./consumer-experience.service.js";
