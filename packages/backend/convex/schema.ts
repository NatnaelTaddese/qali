import { defineSchema } from "convex/server";

import { accessTables } from "./domains/access/tables";
import { assistantTables } from "./domains/assistant/tables";
import { bookingTables } from "./domains/booking/tables";
import {
  calendarConnectionTables,
  calendarOperationTables,
} from "./domains/calendar/connectionTables";
import { calendarTables } from "./domains/calendar/tables";
import { marketingTables } from "./domains/marketing/tables";
import { notificationTables } from "./domains/notifications/tables";
import { peopleTables } from "./domains/people/tables";
import { preferencesTables } from "./domains/preferences/tables";
import { pushTables } from "./domains/push/tables";
import { reminderTables } from "./domains/reminders/tables";
import { connectionSyncTables } from "./domains/sync/tables";
import { taskTables } from "./domains/tasks/tables";
import { infrastructureTables } from "./infrastructure/tables";

export default defineSchema({
  ...calendarTables,
  ...bookingTables,
  ...notificationTables,
  ...infrastructureTables,
  ...peopleTables,
  ...assistantTables,
  ...marketingTables,
  ...preferencesTables,
  ...calendarConnectionTables,
  ...connectionSyncTables,
  ...calendarOperationTables,
  ...pushTables,
  ...reminderTables,
  ...accessTables,
  ...taskTables,
});
