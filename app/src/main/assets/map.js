// CampusCast commute map (Leaflet).
// Loaded after script.js, which provides requestJson(), savedCopies, formatSavedTime(),
// placeName(), escapeHtml() and currentPlace.
(function() {
  // Map background tiles (CARTO Voyager, OpenStreetMap data).
  // CARTO now asks for a free API key; without one every tile carries an "API KEY REQUIRED" watermark.
  // Get a key at https://www.carto.com/basemaps/apikey/ and paste it between the quotes.
  // It travels inside the tile URLs, so anyone can see it: use the dashboard's key restrictions
  // and do not reuse it in unrelated projects. Leave it empty to load tiles without a key.
  const CARTO_KEY = 'cb1_5idh_1_12363ee490b10d72c1c1c198';
  // To use another tile provider, change this URL (and the attribution below).
  const TILE_URL = 'https://basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png' +
    (CARTO_KEY ? '?key=' + encodeURIComponent(CARTO_KEY) : '');
  const TILE_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>';
  // Road route between the two points (public OSRM demo server, driving profile).
  const ROUTE_API = 'https://router.project-osrm.org/route/v1/driving/';
  const DEFAULT_VIEW = { center: [12.88, 121.77], zoom: 5 }; // the Philippines
  // Moving the view is instant (no animation). Leaflet ignores a new view change while a zoom
  // animation is still running, so an animated fit could be lost when the route arrives right after.
  const FIT_OPTIONS = { padding: [40, 40], maxZoom: 16, animate: false };
  const ORIGIN_COLOR = '#36A879';
  const DESTINATION_COLOR = '#FFB84D';

  let map = null;
  let overlays = null;
  let origin = null;
  let destination = null;
  let dirty = true;       // places changed since the map was last drawn
  let viewKey = '';       // coordinates the map view was last fitted to
  let route = null;       // { key, coords, distance, duration, savedAt } for the current pair, coords null = failed
  let routeRequest = 0;   // lets old route answers be ignored
  let tileErrors = 0;
  let fitTarget = null;   // what the automatic view shows: { point } or { bounds }
  let autoFit = true;     // false once the user pans or zooms the map themselves
  let fitting = false;    // true while the code (not the user) moves the view

  function el(id) { return document.getElementById(id); }
  function setSummary(text) { el('route-summary').textContent = text; }
  function setNote(text) {
    const note = el('map-note');
    note.textContent = text || '';
    note.hidden = !text;
  }
  function isVisible() { return el('commute-map').offsetWidth > 0; }
  function pairKey() {
    return [origin, destination].map(function(p) { return p ? p.latitude + ',' + p.longitude : '-'; }).join('|');
  }
  function distanceKm(a, b) {
    const rad = function(degrees) { return degrees * Math.PI / 180; };
    const dLat = rad(b.latitude - a.latitude);
    const dLon = rad(b.longitude - a.longitude);
    const h = Math.pow(Math.sin(dLat / 2), 2) + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.pow(Math.sin(dLon / 2), 2);
    return 6371 * 2 * Math.asin(Math.sqrt(h));
  }
  function formatDistance(km) {
    return (km < 10 ? km.toFixed(1) : String(Math.round(km))) + ' km';
  }
  function formatDuration(seconds) {
    const minutes = Math.max(1, Math.round(seconds / 60));
    return minutes < 60 ? minutes + ' min' : Math.floor(minutes / 60) + ' h ' + (minutes % 60) + ' min';
  }
  function describe() {
    if (!origin && !destination) return 'Choose a starting point and a destination to see them on the map.';
    if (!origin) return 'Now choose a starting point.';
    if (!destination) return 'Now choose a destination.';
    const straight = 'About ' + formatDistance(distanceKm(origin, destination)) + ' apart in a straight line.';
    if (!route || route.key !== pairKey()) return straight + ' Looking for a road route…';
    if (!route.coords) return straight + ' A road route is not available right now.';
    const text = 'Driving route: ' + formatDistance(route.distance / 1000) + ', about ' + formatDuration(route.duration) + ' without traffic.';
    return route.savedAt ? text + ' (Saved route from ' + formatSavedTime(route.savedAt) + '.)' : text;
  }
  function pin(letter, className) {
    return L.divIcon({
      className: '',
      html: '<span class="map-pin ' + className + '">' + letter + '</span>',
      iconSize: [30, 30],
      iconAnchor: [15, 15]
    });
  }
  function addPlace(place, letter, className, color) {
    if (!place) return;
    if (place.bounds) {
      // Campuses cover an area, so outline it as well as pinning its centre.
      L.rectangle(place.bounds, { color: color, weight: 2, fillColor: color, fillOpacity: 0.15, interactive: false }).addTo(overlays);
    }
    L.marker([place.latitude, place.longitude], { icon: pin(letter, className), title: placeName(place) })
      .bindTooltip(escapeHtml(placeName(place)), { direction: 'top', offset: [0, -14] })
      .addTo(overlays);
  }
  // Shows fitTarget. Used for the automatic fits and again when the map is resized
  // (phone turned sideways, window resized) as long as the user has not moved the map.
  function showTarget() {
    if (!map || !fitTarget) return;
    fitting = true;
    try {
      if (fitTarget.point) map.setView(fitTarget.point, 13, { animate: false });
      else map.fitBounds(fitTarget.bounds, FIT_OPTIONS);
    } finally {
      fitting = false;
    }
    autoFit = true;
  }
  function fitView() {
    const points = [];
    [origin, destination].forEach(function(place) {
      if (!place) return;
      if (place.bounds) points.push(place.bounds[0], place.bounds[1]);
      else points.push([place.latitude, place.longitude]);
    });
    if (!points.length) return;
    fitTarget = points.length === 1 ? { point: points[0] } : { bounds: L.latLngBounds(points) };
    showTarget();
  }
  function loadRoute() {
    const key = pairKey();
    const token = ++routeRequest;
    const url = ROUTE_API + origin.longitude + ',' + origin.latitude + ';' + destination.longitude + ',' + destination.latitude +
      '?overview=full&geometries=geojson';
    requestJson(url, 'The route service').then(function(data) {
      if (token !== routeRequest) return;
      const found = data && data.code === 'Ok' && data.routes && data.routes[0];
      if (!found) throw new Error('No road route found.');
      route = {
        key: key,
        coords: found.geometry.coordinates.map(function(point) { return [point[1], point[0]]; }),
        distance: found.distance,
        duration: found.duration,
        savedAt: savedCopies.get(data) || null
      };
      draw();
      if (map && route.coords.length > 1) {
        fitTarget = { bounds: L.latLngBounds(route.coords) };
        showTarget();
      }
    }).catch(function() {
      if (token !== routeRequest) return;
      route = { key: key, coords: null };
      draw();
    });
  }
  function draw() {
    dirty = false;
    overlays.clearLayers();
    addPlace(origin, 'A', 'map-pin-origin', ORIGIN_COLOR);
    addPlace(destination, 'B', 'map-pin-destination', DESTINATION_COLOR);
    if (origin && destination) {
      if (route && route.key === pairKey() && route.coords) {
        L.polyline(route.coords, { color: '#1488A6', weight: 5, opacity: 0.85 }).addTo(overlays);
      } else {
        // No road route (yet): a dashed straight line between the two points.
        L.polyline([[origin.latitude, origin.longitude], [destination.latitude, destination.longitude]],
          { color: '#1488A6', weight: 3, opacity: 0.8, dashArray: '8 8' }).addTo(overlays);
        if (!route || route.key !== pairKey()) loadRoute();
      }
    }
    setSummary(describe());
    const key = pairKey();
    if (key !== viewKey) {
      viewKey = key;
      fitView();
    }
  }
  function init() {
    if (map) return true;
    if (typeof L === 'undefined') {
      setNote('The map could not be loaded.');
      return false;
    }
    const view = (typeof currentPlace !== 'undefined' && currentPlace)
      ? { center: [currentPlace.latitude, currentPlace.longitude], zoom: 11 }
      : DEFAULT_VIEW;
    map = L.map('commute-map').setView(view.center, view.zoom);
    const tiles = L.tileLayer(TILE_URL, { maxZoom: 19, attribution: TILE_ATTRIBUTION });
    tiles.on('loading', function() { tileErrors = 0; });
    tiles.on('tileerror', function() { tileErrors += 1; });
    tiles.on('load', function() {
      setNote(tileErrors ? "The map background can't be loaded right now (are you offline?). Your places and the route line are still shown." : '');
    });
    map.on('dragstart zoomstart', function() { if (!fitting) autoFit = false; });
    map.on('resize', function() { if (autoFit) showTarget(); });
    tiles.addTo(map);
    L.control.scale({ imperial: false }).addTo(map);
    overlays = L.layerGroup().addTo(map);
    return true;
  }

  window.campusMap = {
    // Called whenever the starting point or destination changes.
    update: function(newOrigin, newDestination) {
      origin = newOrigin;
      destination = newDestination;
      dirty = true;
      if (map && isVisible()) draw();
    },
    // Called when the Commute page is opened: the map is created on first use.
    show: function() {
      if (!init()) return;
      map.invalidateSize(); // it was hidden while the page was not showing
      if (dirty) draw();
    }
  };

  // Back online: replace a missing or saved route with a live one.
  window.addEventListener('online', function() {
    if (map && origin && destination && (!route || !route.coords || route.savedAt)) {
      route = null;
      if (isVisible()) draw(); else dirty = true;
    }
  });
})();
