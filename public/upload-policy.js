export function uploadConcurrencyLimit(status) {
  const configured = Number(status?.limits?.maxConcurrentUploads);
  if (!Number.isInteger(configured) || configured < 1) {
    return 1;
  }
  return Math.min(configured, 8);
}

export function uploadWorkersToStart(status, activeWorkers, queuedItems) {
  const active = Number.isInteger(activeWorkers) && activeWorkers > 0 ? activeWorkers : 0;
  const queued = Number.isInteger(queuedItems) && queuedItems > 0 ? queuedItems : 0;
  return Math.max(0, Math.min(queued, uploadConcurrencyLimit(status) - active));
}

export function uploadBusyRetryDelay(attempt) {
  const retry = Number.isInteger(attempt) && attempt > 0 ? attempt : 0;
  if (retry >= 24) {
    return null;
  }
  return Math.min(500 * (2 ** retry), 5_000);
}
