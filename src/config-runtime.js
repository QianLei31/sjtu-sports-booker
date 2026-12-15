export const TASK_CONFIG_VERSION = 2;

export const TASK_OVERRIDE_KEYS = [
  "afterSeatClickDelayMs",
  "campusName",
  "courtText",
  "dateOffsetDays",
  "dateText",
  "dryRun",
  "headless",
  "postDateClickDelayMs",
  "postReleasePickupDelayMs",
  "postReleasePickupWindowMs",
  "preloadBeforeRelease",
  "profileDir",
  "refreshAtRelease",
  "releaseTime",
  "seatScanAttempts",
  "seatScanDelayMs",
  "sportName",
  "taskName",
  "taskStartTime",
  "timeSlotText",
  "timeSlotTexts",
  "venueName"
];

export function mergeConfigLayers(...layers) {
  const merged = {};

  for (const layer of layers) {
    if (!layer || typeof layer !== "object") {
      continue;
    }

    const previousTimeouts = merged.timeouts;
    Object.assign(merged, layer);

    if (layer.timeouts) {
      merged.timeouts = {
        ...(previousTimeouts ?? {}),
        ...layer.timeouts
      };
    }
  }

  return merged;
}

export function taskOverridesFromConfig(config) {
  const overrides = {};

  for (const key of TASK_OVERRIDE_KEYS) {
    if (Object.hasOwn(config ?? {}, key)) {
      overrides[key] = config[key];
    }
  }

  return overrides;
}

export function createTaskConfigDocument(config, taskMetadata) {
  return {
    taskConfigVersion: TASK_CONFIG_VERSION,
    overrides: {
      ...taskOverridesFromConfig(config),
      ...taskMetadata
    }
  };
}

export function isTaskConfigDocument(document) {
  return Number(document?.taskConfigVersion) >= TASK_CONFIG_VERSION &&
    document?.overrides &&
    typeof document.overrides === "object";
}

export function isLegacyTaskConfig(document) {
  return Boolean(
    document?.taskName ||
    String(document?.profileDir ?? "").includes("task-profiles")
  );
}

export function resolveConfiguredDocument(defaults, globalConfig, document) {
  if (isTaskConfigDocument(document)) {
    return mergeConfigLayers(defaults, globalConfig, document.overrides);
  }

  if (isLegacyTaskConfig(document)) {
    return mergeConfigLayers(
      defaults,
      globalConfig,
      taskOverridesFromConfig(document)
    );
  }

  return mergeConfigLayers(defaults, document);
}
