/// <reference lib="webworker" />
import { clientsClaim } from 'workbox-core';
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';

// This declaration supplies the worker-specific globals without casting an
// unvalidated object. Vite injects the static asset manifest during the build.
declare let self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: { url: string; revision: string | null }[];
};

void self.skipWaiting();
clientsClaim();
cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);
registerRoute(new NavigationRoute(createHandlerBoundToURL('/textbook/index.html'), {
  allowlist: [/^\/textbook(?:\/|$)/],
}));
// Only build assets and the app shell are precached. No API responses, notebooks,
// cookies or tokens enter this cache. Notebook persistence stays in IndexedDB.

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

self.addEventListener('push', (event: PushEvent) => {
  let payload: unknown = null;
  try { payload = event.data?.json(); } catch { /* Show a safe generic notification. */ }
  const title = isRecord(payload) && typeof payload.title === 'string' ? payload.title.slice(0, 120) : 'Textbook';
  const body = isRecord(payload) && typeof payload.body === 'string' ? payload.body.slice(0, 300) : '';
  const tag = isRecord(payload) && typeof payload.tag === 'string' ? payload.tag.slice(0, 100) : 'textbook-reminder';
  event.waitUntil(self.registration.showNotification(title, {
    body, tag, icon: '/textbook/app-icon-192.png', badge: '/textbook/app-icon-192.png',
  }));
});

self.addEventListener('notificationclick', (event: NotificationEvent) => {
  event.notification.close();
  event.waitUntil((async () => {
    const target = new URL('/textbook/', self.location.origin);
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const existing = windows.find((client) => {
      const url = new URL(client.url);
      return url.origin === target.origin && url.pathname.startsWith(target.pathname);
    });
    if (existing) { await existing.focus(); return; }
    // Ignore any URL embedded in a push message; only our own app can be opened.
    await self.clients.openWindow(target.href);
  })());
});
