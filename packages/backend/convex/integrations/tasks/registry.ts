/**
 * The task provider registry: the one place plugins are listed.
 *
 * To add a provider, implement `TaskProviderPlugin` in its own module (for
 * example `integrations/todoist/plugin.ts`) and add it to `BUILT_IN` below.
 * Everything else (connections, lists, push, pull, capability checks, the
 * account purge) is provider-neutral and picks it up from here.
 */

import { LOCAL_TASK_CAPABILITIES, type TaskCapabilities } from "@qali/domain/tasks";

import { todoistPlugin } from "../todoist/plugin";
import type { TaskProviderPlugin } from "./types";

const BUILT_IN: readonly TaskProviderPlugin[] = [todoistPlugin];

const plugins = new Map<string, TaskProviderPlugin>(
  BUILT_IN.map((plugin) => [plugin.id, plugin]),
);

export function getTaskProvider(id: string): TaskProviderPlugin | null {
  return plugins.get(id) ?? null;
}

export function requireTaskProvider(id: string): TaskProviderPlugin {
  const plugin = plugins.get(id);
  if (!plugin) throw new Error(`Unknown task provider: ${id}`);
  return plugin;
}

export function listTaskProviders(): TaskProviderPlugin[] {
  return [...plugins.values()];
}

/** What a list can hold: Qali's own lists hold everything; a synced list
 * holds what its plugin says. An unknown provider (a plugin removed while
 * its connections remain) holds nothing new until it is disconnected. */
export function capabilitiesForProvider(provider: string | undefined): TaskCapabilities {
  if (provider === undefined) return LOCAL_TASK_CAPABILITIES;
  return (
    plugins.get(provider)?.capabilities ?? {
      dueTime: false,
      priority: false,
      tags: false,
      subtasks: "none",
      recurrence: false,
      maxReminders: 0,
      richNotes: false,
      manageLists: false,
    }
  );
}

/** Test seam: install a plugin for the life of the process. Production code
 * lists plugins in BUILT_IN instead. */
export function registerTaskProviderForTesting(plugin: TaskProviderPlugin): void {
  plugins.set(plugin.id, plugin);
}
