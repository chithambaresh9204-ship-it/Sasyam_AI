export async function register() {
  // Strictly server-only Node.js runtime, strictly development + explicit opt-in flag.
  if (
    process.env.NEXT_RUNTIME !== 'nodejs' ||
    process.env.NODE_ENV !== 'development' ||
    process.env.ENABLE_LOCAL_NOTIFICATION_SCHEDULER?.trim() !== 'true'
  ) {
    return;
  }

  const { startLocalNotificationSchedulerIfEnabled } = await import(
    './lib/notifications/local-dev-scheduler'
  );
  startLocalNotificationSchedulerIfEnabled();
}
