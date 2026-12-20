/**
 * Sasyam AI — Service Worker for PWA & Low-Connectivity Field Operations
 * Version: 1.1.0
 */

const STATIC_CACHE_NAME = 'sasyam-static-v1';
const API_CACHE_NAME = 'sasyam-api-v1';

const STATIC_ASSETS = [
  '/',
  '/manifest.json',
  '/icons/icon.svg',
];

// 1. Install & Pre-cache App Shell
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE_NAME).then((cache) => {
      return cache.addAll(STATIC_ASSETS).catch((err) => {
        console.warn('[SW] Cache addAll skipped non-critical files:', err);
      });
    })
  );
  self.skipWaiting();
});

// 2. Activate & Purge Old Caches
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== STATIC_CACHE_NAME && key !== API_CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    })
  );
  self.clients.claim();
});

// 3. Network-First for API with Stale Fallback, Cache-First for Static Assets
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Skip non-GET requests (handled by client offline action queue)
  if (request.method !== 'GET') {
    return;
  }

  // API Requests: Network-First with Offline Cache Fallback
  if (url.pathname.startsWith('/api/')) {
    // Only cache read queries for dashboard, fields, telemetry, and weather
    const shouldCache =
      url.pathname.startsWith('/api/fields') ||
      url.pathname.startsWith('/api/telemetry') ||
      url.pathname.startsWith('/api/weather') ||
      url.pathname.startsWith('/api/ingest/events');

    if (!shouldCache) {
      return;
    }

    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.status === 200) {
            const cloned = response.clone();
            caches.open(API_CACHE_NAME).then((cache) => {
              // Store with a timestamp header
              const headers = new Headers(cloned.headers);
              headers.set('X-Sasyam-Cached-At', new Date().toISOString());
              cloned.blob().then((body) => {
                const datedResponse = new Response(body, {
                  status: cloned.status,
                  statusText: cloned.statusText,
                  headers,
                });
                cache.put(request, datedResponse);
              });
            });
          }
          return response;
        })
        .catch(async () => {
          // Network failed or offline: Fallback to cached state
          const cached = await caches.match(request);
          if (cached) {
            const headers = new Headers(cached.headers);
            headers.set('X-Sasyam-Offline', 'true');
            const body = await cached.blob();
            return new Response(body, {
              status: 200,
              statusText: 'OK (Offline Cache)',
              headers,
            });
          }
          // No cache available
          return new Response(
            JSON.stringify({
              success: false,
              offline: true,
              error: 'Offline: No cached data available for this resource',
            }),
            {
              status: 503,
              headers: { 'Content-Type': 'application/json', 'X-Sasyam-Offline': 'true' },
            }
          );
        })
    );
    return;
  }

  // Static Assets / Pages: Stale-While-Revalidate
  event.respondWith(
    caches.match(request).then((cachedResponse) => {
      const fetchPromise = fetch(request)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
            const toCache = networkResponse.clone();
            caches.open(STATIC_CACHE_NAME).then((cache) => cache.put(request, toCache));
          }
          return networkResponse;
        })
        .catch(() => cachedResponse);

      return cachedResponse || fetchPromise;
    })
  );
});

function sanitizeInternalUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return '/?view=notifications';
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return '/?view=notifications';
  }
  return trimmed;
}

self.addEventListener('push', (event) => {
  let payload = {};
  if (event.data) {
    try {
      payload = event.data.json() || {};
    } catch {
      try {
        const text = event.data.text();
        payload = text ? { message: String(text) } : {};
      } catch {
        payload = {};
      }
    }
  }

  const title =
    typeof payload.title === 'string' && payload.title.trim()
      ? payload.title.trim().slice(0, 100)
      : 'Sasyam AI Field Alert';
  const body =
    typeof payload.message === 'string' && payload.message.trim()
      ? payload.message.trim().slice(0, 180)
      : 'Open Sasyam AI to review field irrigation alerts.';
  const alertId = typeof payload.alertId === 'string' ? payload.alertId : '';
  const fieldId = typeof payload.fieldId === 'string' ? payload.fieldId : '';
  const alertType = typeof payload.alertType === 'string' ? payload.alertType : 'ALERT';
  const severity = typeof payload.severity === 'string' ? payload.severity : 'WARNING';
  const url = sanitizeInternalUrl(payload.url);

  const options = {
    body,
    icon: '/icons/icon.svg',
    badge: '/icons/icon.svg',
    tag: alertId ? `sasyam-alert-${alertId}` : 'sasyam-alert',
    renotify: severity === 'CRITICAL',
    requireInteraction: severity === 'CRITICAL',
    data: {
      url,
      alertId,
      fieldId,
      alertType,
      severity,
    },
  };

  const notifyOpenPages = self.clients
    .matchAll({ type: 'window', includeUncontrolled: true })
    .then((windowClients) => {
      for (const client of windowClients) {
        if (client.url && client.url.startsWith(self.location.origin) && typeof client.postMessage === 'function') {
          try {
            client.postMessage({
              type: 'SASYAM_PUSH_NOTIFICATION',
              notification: {
                title,
                message: body,
                alertId,
                fieldId,
                alertType,
                severity,
                url,
              },
            });
          } catch (error) {
            console.warn('[SW] Unable to relay push to an open page:', error);
          }
        }
      }
    })
    .catch((error) => {
      console.warn('[SW] Unable to find open pages for push relay:', error);
    });

  event.waitUntil(Promise.all([self.registration.showNotification(title, options), notifyOpenPages]));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = (event.notification && event.notification.data) || {};
  const targetUrl = sanitizeInternalUrl(data.url);

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((windowClients) => {
        for (const client of windowClients) {
          if (client.url && client.url.startsWith(self.location.origin)) {
            if (typeof client.navigate === 'function') {
              return client.navigate(targetUrl).then(() => client.focus()).catch(() => client.focus());
            }
            return client.focus();
          }
        }
        return self.clients.openWindow(targetUrl);
      })
  );
});

