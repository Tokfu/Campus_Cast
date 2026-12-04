// CampusCast service worker
//
// Caches the app shell so the interface opens without a connection.
// Live data (Open-Meteo, OpenStreetMap search, route service) is deliberately NOT intercepted
// here: script.js saves each good response itself (it also has to work in the Android app,
// where service workers are unavailable) and falls back to that saved copy, or to an
// offline message, when a request fails.
//
// To ship an update: change the shell files, then bump CACHE_VERSION.
// The new worker installs a fresh cache and the activate step deletes the old one,
// so every user gets the complete new set at once. (Without a bump, changed files
// still refresh in the background and show up one visit later.)

const CACHE_VERSION = 'v3';
const SHELL_CACHE = 'campuscast-shell-' + CACHE_VERSION;
const FONT_CACHE = 'campuscast-fonts-' + CACHE_VERSION;
// Map tiles keep their own, unversioned name so an app update does not throw away the
// map areas the user has already looked at. Only change it if the tile strategy changes.
const TILE_CACHE = 'campuscast-tiles-v1';
const TILE_HOST = 'basemaps.cartocdn.com';
const MAX_TILES = 120;

// Paths are relative to this file, so they also work when the app is hosted in a sub-folder.
const SHELL_FILES = [
  './',
  './index.html',
  './script.js',
  './map.js',
  './voice.js',
  './vendor/leaflet/leaflet.js',
  './vendor/leaflet/leaflet.css',
  './manifest.webmanifest',
  './css/main.css',
  './css/commute.css',
  './css/preparedness.css',
  './css/about.css',
  './css/responsive.css',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png'
];

// main.css imports the DM Sans / Manrope fonts from Google Fonts. They are cached
// the first time they load so the design looks the same offline.
const FONT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', function(event) {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then(function(cache) {
        // cache: 'reload' skips the browser's HTTP cache so a new version never stores old files.
        return cache.addAll(SHELL_FILES.map(function(file) {
          return new Request(file, { cache: 'reload' });
        }));
      })
      .then(function() { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function(event) {
  const currentCaches = [SHELL_CACHE, FONT_CACHE, TILE_CACHE];
  event.waitUntil(
    caches.keys()
      .then(function(names) {
        return Promise.all(names.map(function(name) {
          const isOurs = name.indexOf('campuscast-') === 0;
          if (isOurs && currentCaches.indexOf(name) === -1) {
            return caches.delete(name);
          }
        }));
      })
      .then(function() { return self.clients.claim(); })
  );
});

// Answer from the cache straight away, and refresh the cached copy from the network
// in the background (when online) so the next load picks up changes.
function staleWhileRevalidate(event, cacheName, matchOptions) {
  const request = event.request;
  return caches.open(cacheName).then(function(cache) {
    return cache.match(request, matchOptions).then(function(cached) {
      const refresh = fetch(request).then(function(response) {
        // Cache good responses; opaque (cross-origin, no-cors) responses have status 0.
        if (response && (response.ok || response.type === 'opaque')) {
          cache.put(request, response.clone());
        }
        return response;
      });
      if (cached) {
        // Keep the worker alive until the refresh finishes; offline it just fails quietly.
        event.waitUntil(refresh.catch(function() {}));
        return cached;
      }
      return refresh;
    });
  });
}

// Map tiles: use a cached tile if there is one, otherwise fetch and keep it (newest MAX_TILES only).
// Tiles are loaded by <img> tags, so the responses are "opaque" and can be stored but not inspected.
function tileResponse(event) {
  const request = event.request;
  return caches.open(TILE_CACHE).then(function(cache) {
    return cache.match(request).then(function(cached) {
      if (cached) return cached;
      return fetch(request).then(function(response) {
        if (response && (response.ok || response.type === 'opaque')) {
          event.waitUntil(
            cache.put(request, response.clone())
              .then(function() { return cache.keys(); })
              .then(function(keys) {
                return Promise.all(keys.slice(0, Math.max(0, keys.length - MAX_TILES)).map(function(key) {
                  return cache.delete(key);
                }));
              })
              .catch(function() {}) // storage full: the tile is still shown, just not kept
          );
        }
        return response;
      });
    });
  });
}

self.addEventListener('fetch', function(event) {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Map tiles: cache at runtime.
  if (url.hostname === TILE_HOST || url.hostname.endsWith('.' + TILE_HOST)) {
    event.respondWith(tileResponse(event));
    return;
  }

  // Fonts: cache at runtime.
  if (FONT_HOSTS.indexOf(url.hostname) !== -1) {
    event.respondWith(staleWhileRevalidate(event, FONT_CACHE));
    return;
  }

  // Anything else from another origin (the Open-Meteo API) goes straight to the network.
  // No respondWith() here, so a failed request reaches script.js as a normal fetch error.
  if (url.origin !== self.location.origin) return;

  // Opening or refreshing the app: use the cached shell, ignoring any ?query string.
  if (request.mode === 'navigate') {
    event.respondWith(
      staleWhileRevalidate(event, SHELL_CACHE, { ignoreSearch: true })
        .catch(function() { return caches.match('./index.html'); })
    );
    return;
  }

  // Same-origin static files (CSS, JS, icons, manifest).
  event.respondWith(staleWhileRevalidate(event, SHELL_CACHE));
});
