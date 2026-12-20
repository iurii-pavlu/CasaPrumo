/** Notification rules, queue and dispatch (B-32a, docs/BACKEND.md §16.3). */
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
