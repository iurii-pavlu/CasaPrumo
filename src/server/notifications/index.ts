/** Notification rules, queue, dispatch (B-32a) and the owner's settings (B-32b), docs/BACKEND.md §16.3. */
export { dispatchNotifications, type DispatchResult } from "./dispatch";
export { loadRule, queueNotification, type NotificationEventInput, type NotificationTexts } from "./outbox";
export {
  afterQuietHours,
  DEFAULT_RULES,
  dueAt,
  localClock,
  ruleFromRow,
  type Rule,
  type ServerEvent,
} from "./rules";
export {
  loadNotificationSettings,
  loadQuietHours,
  NotificationSettingsError,
  QUIET_HOUR_OPTIONS,
  QUIET_HOURS_KEY,
  saveNotificationRule,
  saveQuietHours,
  SCREEN_EVENTS,
  type NotificationSettings,
  type NotificationSettingsErrorCode,
  type QuietHours,
  type RulePatch,
} from "./settings";
