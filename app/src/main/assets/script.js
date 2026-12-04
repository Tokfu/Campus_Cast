const GEOCODING_API = 'https://geocoding-api.open-meteo.com/v1/search';
const FORECAST_API = 'https://api.open-meteo.com/v1/forecast';
const OFFLINE_MESSAGE = "You're offline. Live weather data can't be loaded right now.";
const UNREACHABLE_MESSAGE = "Can't reach the weather service. Check your internet connection and try again.";
// Open-Meteo's geocoder only knows cities and towns, so OpenStreetMap's Nominatim is also
// searched to find universities, colleges and schools.
const NOMINATIM_SEARCH = 'https://nominatim.openstreetmap.org/search';
const NOMINATIM_REVERSE = 'https://nominatim.openstreetmap.org/reverse';
const SAVED_PREFIX = 'campuscast:saved:';
const MAX_SAVED = 30;
const MAX_SAVED_BYTES = 150000;
// Responses that came from the saved (offline) copy rather than the live service -> time they were saved.
const savedCopies = new WeakMap();
// null = unknown, true = the last live request worked, false = the last live request failed.
let connectionOk = null;
const forecastCache = new Map();
let currentPlace = null;
let currentForecast = null;
let forecastError = null;
let commuteState = {
  origin: { place: null, forecast: null, loading: false, error: null },
  destination: { place: null, forecast: null, loading: false, error: null }
};
const pageTitles = {
  today: 'Today',
  commute: 'Commute',
  preparedness: 'Weather tips',
  about: 'About'
};
function escapeHtml(value) {
  const safeValue = value != null ? value : '';
  return String(safeValue).replace(/[&<>"']/g, function(character) {
    return {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[character];
  });
}
function formatValue(value, suffix) {
  suffix = suffix || '';
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 'Unavailable';
  }
  return Math.round(value) + suffix;
}
function placeName(place) {
  if (!place) return 'Location';
  return [place.name, place.admin1, place.country].filter(Boolean).join(', ');
}
function conditionDescription(code) {
  const descriptions = {
    0: 'Clear sky', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Overcast',
    45: 'Fog', 48: 'Freezing fog', 51: 'Light drizzle', 53: 'Drizzle',
    55: 'Heavy drizzle', 56: 'Freezing drizzle', 57: 'Freezing drizzle',
    61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 66: 'Freezing rain',
    67: 'Freezing rain', 71: 'Light snow', 73: 'Snow', 75: 'Heavy snow',
    77: 'Snow grains', 80: 'Light showers', 81: 'Showers', 82: 'Heavy showers',
    85: 'Snow showers', 86: 'Heavy snow showers', 95: 'Thunderstorm',
    96: 'Thunderstorm with hail', 99: 'Severe thunderstorm'
  };
  return descriptions[code] || 'Conditions unavailable';
}
function weatherIcon(code) {
  if (typeof code !== 'number') return '◌';
  if (code >= 95) return '⛈';
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return '🌧';
  if (code >= 71 && code <= 86) return '❄';
  if (code === 45 || code === 48) return '🌫';
  if (code === 0) return '☀';
  if (code === 1 || code === 2) return '🌤';
  return '☁';
}
function getDailyIndex(forecast, date) {
  const dates = (forecast && forecast.daily && forecast.daily.time) ? forecast.daily.time : [];
  const index = dates.indexOf(date);
  return index >= 0 ? index : 0;
}
function getHourlyRows(forecast) {
  const hourly = forecast && forecast.hourly ? forecast.hourly : null;
  const times = hourly && hourly.time ? hourly.time : [];
  if (!Array.isArray(times)) return [];
  const currentTime = (forecast && forecast.current && forecast.current.time) ? forecast.current.time : (times[0] || '');
  const currentDate = currentTime.slice(0, 10);
  const currentHour = Number(currentTime.slice(11, 13));
  let targetDate = currentDate;
  if (currentHour >= 18) {
    const nextDate = new Date(currentDate + 'T12:00:00Z');
    nextDate.setUTCDate(nextDate.getUTCDate() + 1);
    targetDate = nextDate.toISOString().slice(0, 10);
  }
  const rows = [];
  for (let index = 0; index < times.length; index += 1) {
    const time = times[index];
    const date = time.slice(0, 10);
    const hour = Number(time.slice(11, 13));
    if (date !== targetDate || hour < 6 || hour > 18) continue;
    rows.push({
      time: time,
      date: date,
      hour: hour,
      temperature: hourly.temperature_2m ? hourly.temperature_2m[index] : undefined,
      feelsLike: hourly.apparent_temperature ? hourly.apparent_temperature[index] : undefined,
      rain: hourly.precipitation_probability ? hourly.precipitation_probability[index] : undefined,
      code: hourly.weather_code ? hourly.weather_code[index] : undefined,
      wind: hourly.wind_speed_10m ? hourly.wind_speed_10m[index] : undefined,
      past: date === currentDate && hour < currentHour
    });
  }
  return rows;
}
function getRainNow(forecast) {
  const times = (forecast && forecast.hourly && forecast.hourly.time) ? forecast.hourly.time : [];
  const currentTime = (forecast && forecast.current && forecast.current.time) ? forecast.current.time : null;
  if (!currentTime) return undefined;
  let index = times.indexOf(currentTime);
  if (index < 0) {
    const date = currentTime.slice(0, 10);
    const hour = currentTime.slice(11, 13);
    index = times.findIndex(function(time) {
      return time.slice(0, 10) === date && time.slice(11, 13) === hour;
    });
  }
  return (index >= 0 && forecast.hourly && forecast.hourly.precipitation_probability) ? forecast.hourly.precipitation_probability[index] : undefined;
}
function getAdvice(forecast) {
  const schoolRows = getHourlyRows(forecast);
  const rows = schoolRows.filter(function(row) { return !row.past; });
  const rainValues = rows.map(function(row) { return row.rain; }).filter(Number.isFinite);
  const feelsValues = rows.map(function(row) { return row.feelsLike; }).filter(Number.isFinite);
  const temperatureValues = rows.map(function(row) { return row.temperature; }).filter(Number.isFinite);
  const weatherCodes = rows.map(function(row) { return row.code; }).filter(Number.isFinite);
  const currentDate = (forecast && forecast.current && forecast.current.time) ? forecast.current.time.slice(0, 10) : null;
  const dailyIndex = getDailyIndex(forecast, currentDate);
  const uv = (forecast && forecast.daily && forecast.daily.uv_index_max) ? forecast.daily.uv_index_max[dailyIndex] : undefined;
  const maxRain = rainValues.length ? Math.max.apply(null, rainValues) : undefined;
  const maxFeels = feelsValues.length ? Math.max.apply(null, feelsValues) : undefined;
  const minTemp = temperatureValues.length ? Math.min.apply(null, temperatureValues) : undefined;
  const maxTemp = temperatureValues.length ? Math.max.apply(null, temperatureValues) : undefined;
  const thunderstorm = weatherCodes.some(function(code) { return code >= 95; });
  const dataCount = [maxRain, maxFeels, minTemp, uv].filter(Number.isFinite).length;
  let rain;
  if (!Number.isFinite(maxRain)) {
    rain = 'Rain probability is unavailable for the school-day hours.';
  } else if (thunderstorm) {
    rain = 'Thunderstorms appear in the available forecast. Bring rain protection and avoid exposed outdoor areas.';
  } else if (maxRain >= 60) {
    rain = 'Rain protection is a good idea. The highest available hourly rain chance is ' + Math.round(maxRain) + '%.';
  } else if (maxRain >= 30) {
    rain = 'Consider a compact umbrella. An available hour reaches ' + Math.round(maxRain) + '% rain probability.';
  } else {
    rain = 'Available hourly rain probabilities are low. Keep in mind forecasts can change.';
  }
  let clothing;
  if (!Number.isFinite(minTemp) || !Number.isFinite(maxFeels)) {
    clothing = 'Temperature details are incomplete. Check again closer to departure.';
  } else if (minTemp <= 22) {
    clothing = 'A light layer may help during cooler hours.';
  } else if (maxFeels >= 30) {
    clothing = 'Choose light, breathable clothing for warmer-feeling hours.';
  } else {
    clothing = 'Comfortable everyday layers should suit the available temperatures.';
  }
  let heat;
  if (!Number.isFinite(maxFeels)) {
    heat = 'Feels-like temperature is unavailable in the school-day forecast.';
  } else if (maxFeels >= 33) {
    heat = 'Feels-like temperatures may reach ' + Math.round(maxFeels) + '°C. Carry water, seek shade and take breaks.';
  } else if (maxFeels >= 28) {
    heat = 'Warm conditions are possible, with feels-like temperatures up to ' + Math.round(maxFeels) + '°C. Bring water.';
  } else {
    heat = 'No strong heat signal in available feels-like temperatures. Bring water as usual.';
  }
  let outdoor;
  if (thunderstorm) {
    outdoor = 'Consider moving strenuous outdoor plans indoors if thunderstorms develop.';
  } else if (!Number.isFinite(maxRain)) {
    outdoor = 'Rain outlook is incomplete. Check again before outdoor classes or activities.';
  } else if (maxRain >= 50) {
    outdoor = 'Keep a flexible indoor option for outdoor classes and activities.';
  } else {
    outdoor = 'Outdoor plans look more workable from the available rain data. Conditions may change.';
  }
  return { rows: schoolRows, rain: rain, clothing: clothing, heat: heat, outdoor: outdoor, maxRain: maxRain, maxFeels: maxFeels, minTemp: minTemp, maxTemp: maxTemp, uv: uv, dataCount: dataCount };
}
function formatForecastDate(time) {
  if (!time) return 'Local forecast';
  const date = time.slice(0, 10);
  const parsedDate = new Date(date + 'T12:00:00Z');
  return parsedDate.toLocaleDateString('en', {
    weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC'
  });
}
function formatHour(hour) {
  if (hour === 0) return '12 AM';
  if (hour < 12) return hour + ' AM';
  if (hour === 12) return '12 PM';
  return (hour - 12) + ' PM';
}
function readSaved(url) {
  try {
    const raw = localStorage.getItem(SAVED_PREFIX + url);
    return raw ? JSON.parse(raw) : null;
  } catch (err) {
    return null;
  }
}
function writeSaved(url, data) {
  try {
    const text = JSON.stringify({ savedAt: Date.now(), data: data });
    if (text.length > MAX_SAVED_BYTES) return;
    localStorage.setItem(SAVED_PREFIX + url, text);
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.indexOf(SAVED_PREFIX) === 0) keys.push(key);
    }
    if (keys.length > MAX_SAVED) {
      // Keep only the most recently saved responses.
      keys.map(function(key) {
        const item = readSaved(key.slice(SAVED_PREFIX.length));
        return { key: key, savedAt: item ? item.savedAt : 0 };
      }).sort(function(a, b) { return a.savedAt - b.savedAt; })
        .slice(0, keys.length - MAX_SAVED)
        .forEach(function(entry) { localStorage.removeItem(entry.key); });
    }
  } catch (err) {
    // Saving is optional: storage can be full or blocked.
  }
}
function formatSavedTime(savedAt) {
  return new Date(savedAt).toLocaleString('en', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}
function savedNotice(data) {
  const savedAt = data ? savedCopies.get(data) : null;
  if (!savedAt) return '';
  return 'Offline: showing the forecast saved on ' + formatSavedTime(savedAt) + '.';
}
// Fetches JSON from a live service. Every good response is saved on the device; if the
// network request fails, the last saved copy of the same request is returned instead
// (and recorded in savedCopies so the screen can say it is not live data).
async function requestJson(url, serviceLabel, saveKey) {
  // saveKey lets near-identical requests (e.g. the same area) share one saved copy; by default the URL is the key.
  let response;
  try {
    response = await fetch(url, { headers: { Accept: 'application/json' } });
  } catch (err) {
    // fetch() only rejects when the network request itself fails (offline, no connection).
    setConnection(false);
    const saved = readSaved(saveKey || url);
    if (saved && saved.data) {
      savedCopies.set(saved.data, saved.savedAt);
      return saved.data;
    }
    throw new Error(navigator.onLine === false ? OFFLINE_MESSAGE : UNREACHABLE_MESSAGE);
  }
  setConnection(true);
  let data;
  try {
    data = await response.json();
  } catch (err) {
    throw new Error(serviceLabel ? serviceLabel + ' returned an unreadable response.' : 'The weather service returned an unreadable response.');
  }
  if (!response.ok || (data && data.error)) {
    throw new Error((data && data.reason) ? data.reason : (serviceLabel ? serviceLabel + ' is temporarily unavailable. Please try again.' : 'Open-Meteo is temporarily unavailable. Please try again.'));
  }
  writeSaved(saveKey || url, data);
  return data;
}
const PLACE_KINDS = {
  university: 'University', college: 'College', school: 'School', kindergarten: 'School',
  administrative: 'Area', city: 'City', town: 'Town', village: 'Village', suburb: 'Area', neighbourhood: 'Area'
};
function isCampus(place) {
  return place.kind === 'University' || place.kind === 'College' || place.kind === 'School';
}
// Converts an OpenStreetMap (Nominatim) result into the same shape Open-Meteo uses.
function osmToPlace(item) {
  const latitude = Number(item.lat);
  const longitude = Number(item.lon);
  const name = item.name || String(item.display_name || '').split(',')[0].trim();
  if (!name || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  const address = item.address || {};
  const area = address.city || address.town || address.municipality || address.village || address.suburb || address.county || '';
  const region = address.state || address.region || '';
  const kind = PLACE_KINDS[item.type] || (item.type && item.type !== 'yes' ? item.type.charAt(0).toUpperCase() + item.type.slice(1).replace(/_/g, ' ') : '');
  const place = {
    name: name,
    admin1: [area, region].filter(function(part, index, parts) { return part && parts.indexOf(part) === index; }).join(', '),
    country: address.country || '',
    latitude: latitude,
    longitude: longitude,
    kind: kind
  };
  // Campuses cover an area, so keep their outline to highlight it on the map.
  const box = (item.boundingbox || []).map(Number);
  if (isCampus(place) && box.length === 4 && box.every(Number.isFinite)) {
    place.bounds = [[box[0], box[2]], [box[1], box[3]]];
  }
  return place;
}
function isSamePlace(a, b) {
  return String(a.name).toLowerCase() === String(b.name).toLowerCase() &&
    Math.abs(a.latitude - b.latitude) < 0.1 && Math.abs(a.longitude - b.longitude) < 0.1;
}
// Campuses first, then Open-Meteo cities, then other OpenStreetMap places (without repeats).
function mergeLocations(cities, places) {
  const campuses = places.filter(isCampus);
  const others = places.filter(function(place) {
    return !isCampus(place) && !cities.some(function(city) { return isSamePlace(city, place); });
  });
  return campuses.concat(cities, others).slice(0, 8);
}
async function searchLocations(query, includePlaces) {
  const cityRequest = requestJson(GEOCODING_API + '?' + new URLSearchParams({
    name: query, count: '6', language: 'en', format: 'json'
  }).toString());
  if (includePlaces === false) {
    const data = await cityRequest;
    return Array.isArray(data.results) ? data.results : [];
  }
  const placeRequest = requestJson(NOMINATIM_SEARCH + '?' + new URLSearchParams({
    q: query, format: 'jsonv2', limit: '6', addressdetails: '1', 'accept-language': 'en'
  }).toString(), 'The place search service');
  // Either service may fail on its own; only fail when both do.
  const outcomes = await Promise.allSettled([cityRequest, placeRequest]);
  if (outcomes[0].status === 'rejected' && outcomes[1].status === 'rejected') {
    throw outcomes[0].reason;
  }
  const cityData = outcomes[0].status === 'fulfilled' ? outcomes[0].value : null;
  const placeData = outcomes[1].status === 'fulfilled' ? outcomes[1].value : null;
  const cities = cityData && Array.isArray(cityData.results) ? cityData.results : [];
  const places = Array.isArray(placeData) ? placeData.map(osmToPlace).filter(Boolean) : [];
  const locations = mergeLocations(cities, places);
  const savedTimes = [cityData, placeData].map(function(data) { return data ? savedCopies.get(data) : null; }).filter(Boolean);
  if (savedTimes.length) locations.savedAt = Math.min.apply(null, savedTimes);
  return locations;
}
async function getForecast(place) {
  const key = Number(place.latitude).toFixed(2) + ',' + Number(place.longitude).toFixed(2);
  const cached = forecastCache.get(key);
  if (cached && Date.now() - cached.savedAt < 5 * 60 * 1000) {
    return cached.forecast;
  }
  const url = FORECAST_API + '?' + new URLSearchParams({
    latitude: String(place.latitude), longitude: String(place.longitude),
    current: 'temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,weather_code,wind_speed_10m',
    hourly: 'temperature_2m,apparent_temperature,precipitation_probability,weather_code,wind_speed_10m',
    daily: 'temperature_2m_max,temperature_2m_min,precipitation_probability_max,uv_index_max',
    timezone: 'auto', forecast_days: '2'
  }).toString();
  // Saved under the same ~1 km area key as the in-memory cache, so a nearby request can reuse it offline.
  const forecast = await requestJson(url, undefined, 'forecast:' + key);
  // A saved (offline) copy must not be remembered as if it were fresh live data.
  if (!savedCopies.has(forecast)) forecastCache.set(key, { forecast: forecast, savedAt: Date.now() });
  return forecast;
}
function showSearchMessage(resultsElement, message) {
  resultsElement.innerHTML = '<div class="search-message">' + escapeHtml(message) + '</div>';
}
function renderLocationOptions(resultsElement, locations, onSelect) {
  if (!locations.length) {
    showSearchMessage(resultsElement, 'No locations found. Try a nearby city or a different spelling.');
    return;
  }
  resultsElement.innerHTML = locations.map(function(place, index) {
    const adminDetails = [place.kind, place.admin1, place.country].filter(Boolean).join(' · ') || 'Location';
    return '<button class="location-option" type="button" data-location-index="' + index + '">' +
      '<span><strong>' + escapeHtml(place.name) + '</strong><small>' + escapeHtml(adminDetails) + '</small></span>' +
      '<span class="location-arrow">→</span>' +
    '</button>';
  }).join('');
  if (locations.savedAt) {
    resultsElement.insertAdjacentHTML('beforeend', '<div class="search-message">Offline: these results were saved on ' + escapeHtml(formatSavedTime(locations.savedAt)) + '.</div>');
  }
  const buttons = resultsElement.querySelectorAll('[data-location-index]');
  for (let i = 0; i < buttons.length; i++) {
    buttons[i].addEventListener('click', function() {
      const place = locations[Number(this.dataset.locationIndex)];
      resultsElement.innerHTML = '';
      onSelect(place);
    });
  }
}
function setupLocationSearch(formId, inputId, resultsId, onSelect) {
  const form = document.getElementById(formId);
  const input = document.getElementById(inputId);
  const results = document.getElementById(resultsId);
  form.addEventListener('submit', async function(event) {
    event.preventDefault();
    const query = input.value.trim();
    if (query.length < 2) {
      showSearchMessage(results, 'Enter at least two characters to search.');
      return;
    }
    showSearchMessage(results, 'Searching cities, universities and schools…');
    const submitButton = form.querySelector('button[type="submit"]');
    const oldButtonText = submitButton.textContent;
    submitButton.disabled = true;
    submitButton.textContent = 'Searching';
    try {
      const locations = await searchLocations(query);
      renderLocationOptions(results, locations, function(place) {
        input.value = place.name;
        onSelect(place);
      });
    } catch (error) {
      showSearchMessage(results, error.message || 'Search failed. Please try again.');
    } finally {
      submitButton.disabled = false;
      submitButton.textContent = oldButtonText;
    }
  });
  input.addEventListener('input', function() {
    results.innerHTML = '';
  });
}
function showHomeStatus(message, isError, showRetry) {
  const status = document.getElementById('home-status');
  status.hidden = false;
  if (isError) {
    status.classList.add('error');
  } else {
    status.classList.remove('error');
  }
  status.textContent = message;
  if (showRetry) {
    const retryButton = document.createElement('button');
    retryButton.type = 'button';
    retryButton.textContent = 'Try again';
    retryButton.addEventListener('click', function() {
      if (currentPlace) selectHomeLocation(currentPlace);
      else loadDefaultLocation();
    });
    status.appendChild(document.createTextNode(' '));
    status.appendChild(retryButton);
  }
}
async function selectHomeLocation(place) {
  currentPlace = place;
  currentForecast = null;
  forecastError = null;
  document.getElementById('weather-dashboard').hidden = true;
  showHomeStatus('Loading forecast for ' + place.name + '…', false, false);
  renderPreparedness();
  try {
    currentForecast = await getForecast(place);
    const notice = savedNotice(currentForecast);
    if (notice) {
      showHomeStatus(notice + ' It will update when you are back online.', false, true);
    } else {
      document.getElementById('home-status').hidden = true;
    }
    updateHomeDashboard();
    renderPreparedness();
  } catch (error) {
    forecastError = error.message || 'Could not load the forecast.';
    showHomeStatus(forecastError, true, true);
    renderPreparedness();
  }
}
function updateHomeDashboard() {
  if (!currentPlace || !currentForecast) return;
  const forecast = currentForecast;
  const current = forecast.current || {};
  const advice = getAdvice(forecast);
  const date = current.time ? current.time.slice(0, 10) : null;
  const dailyIndex = getDailyIndex(forecast, date);
  const high = (forecast.daily && forecast.daily.temperature_2m_max) ? forecast.daily.temperature_2m_max[dailyIndex] : undefined;
  const low = (forecast.daily && forecast.daily.temperature_2m_min) ? forecast.daily.temperature_2m_min[dailyIndex] : undefined;
  const rainNow = getRainNow(forecast);
  document.getElementById('weather-dashboard').hidden = false;
  document.getElementById('current-place').textContent = placeName(currentPlace);
  document.getElementById('current-date').textContent = formatForecastDate(current.time);
  document.getElementById('current-symbol').textContent = weatherIcon(current.weather_code);
  document.getElementById('current-temperature').textContent = formatValue(current.temperature_2m);
  document.getElementById('current-condition').textContent = conditionDescription(current.weather_code);
  document.getElementById('feels-like').textContent = formatValue(current.apparent_temperature);
  document.getElementById('today-high').textContent = formatValue(high, '°');
  document.getElementById('today-low').textContent = formatValue(low, '°');
  document.getElementById('metric-rain').textContent = formatValue(rainNow, '%');
  document.getElementById('metric-wind').textContent = formatValue(current.wind_speed_10m, ' km/h');
  document.getElementById('metric-humidity').textContent = formatValue(current.relative_humidity_2m, '%');
  document.getElementById('metric-uv').textContent = Number.isFinite(advice.uv) ? advice.uv.toFixed(1) : 'Unavailable';
  document.getElementById('rain-summary').textContent = advice.rain;
  document.getElementById('range-low').textContent = formatValue(low, '°');
  document.getElementById('range-high').textContent = formatValue(high, '°');
  const hourlyStrip = document.getElementById('hourly-strip');
  if (!advice.rows.length) {
    hourlyStrip.innerHTML = '<div class="empty-inline">No school-hour data was returned. Current conditions remain available above.</div>';
  } else {
    hourlyStrip.innerHTML = advice.rows.map(function(row) {
      return '<article class="hour-card ' + (row.past ? 'past' : '') + '">' +
        '<span class="hour-time">' + formatHour(row.hour) + '</span>' +
        '<span class="hour-icon">' + weatherIcon(row.code) + '</span>' +
        '<strong>' + formatValue(row.temperature, '°') + '</strong>' +
        '<span class="hour-rain">☂ ' + formatValue(row.rain, '%') + '</span>' +
      '</article>';
    }).join('');
  }
}
function renderPreparednessUnavailable() {
  document.getElementById('prep-date').textContent = 'Live forecast unavailable';
  const noteElement = document.getElementById('prep-note');
  noteElement.textContent = forecastError;
  noteElement.hidden = false;
  ['prep-rain', 'prep-clothing', 'prep-heat', 'prep-outdoor'].forEach(function(id) {
    document.getElementById(id).textContent = 'Waiting for live weather data.';
  });
  document.getElementById('prep-rain-value').textContent = '--';
  document.getElementById('prep-heat-value').textContent = '--';
}
function renderPreparedness() {
  const locationElement = document.getElementById('prep-location');
  const dateElement = document.getElementById('prep-date');
  const noteElement = document.getElementById('prep-note');
  if (!currentPlace) {
    locationElement.textContent = 'Choose a location for today’s advice';
    if (forecastError) {
      renderPreparednessUnavailable();
      return;
    }
    dateElement.textContent = 'Waiting for a live forecast';
    noteElement.textContent = '';
    noteElement.hidden = true;
    return;
  }
  locationElement.textContent = placeName(currentPlace);
  if (!currentForecast && forecastError) {
    renderPreparednessUnavailable();
    return;
  }
  if (!currentForecast) {
    dateElement.textContent = 'Loading a live forecast…';
    noteElement.textContent = '';
    noteElement.hidden = true;
    return;
  }
  let dateText = formatForecastDate(currentForecast.current ? currentForecast.current.time : null);
  if (currentForecast.timezone) {
    dateText += ' · ' + currentForecast.timezone.replace(/_/g, ' ');
  }
  dateElement.textContent = dateText;
  const advice = getAdvice(currentForecast);
  document.getElementById('prep-rain').textContent = advice.rain;
  document.getElementById('prep-clothing').textContent = advice.clothing;
  document.getElementById('prep-heat').textContent = advice.heat;
  document.getElementById('prep-outdoor').textContent = advice.outdoor;
  document.getElementById('prep-rain-value').textContent = Number.isFinite(advice.maxRain) ? Math.round(advice.maxRain) + '%' : 'Unavailable';
  document.getElementById('prep-heat-value').textContent = Number.isFinite(advice.maxFeels) ? Math.round(advice.maxFeels) + '°C' : 'Unavailable';
  noteElement.textContent = [savedNotice(currentForecast), advice.dataCount < 3 ? 'Some forecast details are unavailable.' : ''].filter(Boolean).join(' ');
  noteElement.hidden = !noteElement.textContent;
}
function renderCommuteSide(side) {
  const state = commuteState[side];
  const weatherElement = document.getElementById(side + '-weather');
  const adviceElement = document.getElementById(side + '-advice');
  if (!state.place) {
    document.getElementById('comparison-callout').hidden = !(commuteState.origin.forecast && commuteState.destination.forecast);
    weatherElement.innerHTML = '<p class="mini-state">Search for a ' + (side === 'origin' ? 'starting point' : 'destination') + '.</p>';
    adviceElement.innerHTML = '<p class="mini-state">Weather tips will appear here.</p>';
    return;
  }
  if (state.loading) {
    document.getElementById('comparison-callout').hidden = true;
    weatherElement.innerHTML = '<p class="mini-state">Loading local weather…</p>';
    adviceElement.innerHTML = '<p class="mini-state">Loading weather tips…</p>';
    return;
  }
  if (state.error || !state.forecast) {
    document.getElementById('comparison-callout').hidden = true;
    const message = state.error || 'Could not load the forecast.';
    weatherElement.innerHTML = '<p class="mini-state mini-error">' + escapeHtml(message) + '</p><button class="text-link" type="button" data-retry-side="' + side + '">Try again →</button>';
    weatherElement.querySelector('[data-retry-side]').addEventListener('click', function() { selectCommuteLocation(side, state.place); });
    adviceElement.innerHTML = '<p class="mini-state">Weather tips are unavailable.</p>';
    return;
  }
  const forecast = state.forecast;
  const current = forecast.current || {};
  const rain = getRainNow(forecast);
  const advice = getAdvice(forecast);
  weatherElement.innerHTML = 
    '<div class="mini-weather-card">' +
      '<div class="mini-weather-top"><div><p>' + escapeHtml(placeName(state.place)) + '</p><div class="mini-temperature">' + formatValue(current.temperature_2m, '°') + '</div><p class="mini-condition">' + escapeHtml(conditionDescription(current.weather_code)) + '</p></div><span class="mini-icon">' + weatherIcon(current.weather_code) + '</span></div>' +
      '<div class="mini-details"><span>Feels ' + formatValue(current.apparent_temperature, '°C') + '</span><span>Rain ' + formatValue(rain, '%') + '</span><span>Wind ' + formatValue(current.wind_speed_10m, ' km/h') + '</span></div>' +
      (savedNotice(forecast) ? '<p class="mini-saved">' + escapeHtml(savedNotice(forecast)) + '</p>' : '') +
    '</div>';
  adviceElement.innerHTML = 
    '<h3>' + escapeHtml(state.place.name) + '</h3>' +
    '<p class="advice-lead">' + escapeHtml(advice.rain) + '</p>' +
    '<ul><li>' + escapeHtml(advice.clothing) + '</li><li>' + escapeHtml(advice.heat) + '</li><li>' + escapeHtml(advice.outdoor) + '</li></ul>';
  const originReady = Boolean(commuteState.origin.forecast);
  const destinationReady = Boolean(commuteState.destination.forecast);
  document.getElementById('comparison-callout').hidden = !(originReady && destinationReady);
}
async function selectCommuteLocation(side, place) {
  commuteState[side] = { place: place, forecast: null, loading: true, error: null };
  updateCommuteMap();
  renderCommuteSide(side);
  try {
    commuteState[side].forecast = await getForecast(place);
    commuteState[side].loading = false;
    commuteState[side].error = null;
  } catch (error) {
    commuteState[side].loading = false;
    commuteState[side].error = error.message || 'Could not load the forecast.';
  }
  renderCommuteSide(side);
}
function setPage(page) {
  const sections = document.querySelectorAll('.page-section');
  for (let i = 0; i < sections.length; i++) {
    const section = sections[i];
    const active = section.id === 'page-' + page;
    section.hidden = !active;
    if (active) {
      section.classList.add('active');
    } else {
      section.classList.remove('active');
    }
  }
  const navItems = document.querySelectorAll('.nav-item[data-page]');
  for (let i = 0; i < navItems.length; i++) {
    const button = navItems[i];
    if (button.dataset.page === page) {
      button.classList.add('active');
    } else {
      button.classList.remove('active');
    }
  }
  document.getElementById('breadcrumb').innerHTML = 'CampusCast <span>/</span> ' + (pageTitles[page] || 'Today');
  document.getElementById('sidebar').classList.remove('open');
  document.getElementById('menu-button').setAttribute('aria-expanded', 'false');
  document.getElementById('menu-button').setAttribute('aria-label', 'Open navigation');
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (page === 'commute' && window.campusMap) window.campusMap.show();
}
function updateCommuteMap() {
  if (window.campusMap) window.campusMap.update(commuteState.origin.place, commuteState.destination.place);
}
async function loadDefaultLocation() {
  document.getElementById('home-search-input').value = 'General Trias';
  forecastError = null;
  showHomeStatus('Looking up the default location…', false, false);
  try {
    const locations = await searchLocations('General Trias', false);
    if (!locations.length) throw new Error('General Trias was not found. Search for a location to get a live forecast.');
    await selectHomeLocation(locations[0]);
  } catch (error) {
    forecastError = error.message || 'Could not look up the default location. Search for a location to retry.';
    showHomeStatus(forecastError, true, true);
    renderPreparedness();
  }
}
const pageButtons = document.querySelectorAll('[data-page]');
for (let i = 0; i < pageButtons.length; i++) {
  pageButtons[i].addEventListener('click', function() {
    setPage(this.dataset.page);
  });
}
const pageLinks = document.querySelectorAll('[data-page-link]');
for (let i = 0; i < pageLinks.length; i++) {
  pageLinks[i].addEventListener('click', function(event) {
    event.preventDefault();
    setPage(this.dataset.pageLink);
  });
}
document.getElementById('menu-button').addEventListener('click', function() {
  const sidebar = document.getElementById('sidebar');
  const isOpen = sidebar.classList.toggle('open');
  document.getElementById('menu-button').setAttribute('aria-expanded', String(isOpen));
  document.getElementById('menu-button').setAttribute('aria-label', isOpen ? 'Close navigation' : 'Open navigation');
});
setupLocationSearch('home-search-form', 'home-search-input', 'home-search-results', selectHomeLocation);
setupLocationSearch('prep-search-form', 'prep-search-input', 'prep-search-results', selectHomeLocation);
setupLocationSearch('origin-search-form', 'origin-search-input', 'origin-search-results', function(place) { selectCommuteLocation('origin', place); });
setupLocationSearch('destination-search-form', 'destination-search-input', 'destination-search-results', function(place) { selectCommuteLocation('destination', place); });
// Real request results decide whether the app is "offline". navigator.onLine is only a hint:
// it can be wrong on some phones and WebViews, so it is used only until a request has finished.
function updateOnlineStatus() {
  const offline = connectionOk === false || (connectionOk === null && navigator.onLine === false);
  document.getElementById('offline-banner').hidden = !offline;
  document.getElementById('topbar-meta').classList.toggle('offline', offline);
  document.getElementById('live-label').textContent = offline ? 'Offline' : 'Live weather';
}
function setConnection(ok) {
  connectionOk = ok;
  updateOnlineStatus();
}
// When the connection comes back, replace error messages and saved (offline) copies with live data.
function retryFailedRequests() {
  const homeStatus = document.getElementById('home-status');
  const homeFailed = !currentForecast && !homeStatus.hidden && homeStatus.classList.contains('error');
  if (homeFailed || (currentForecast && savedCopies.has(currentForecast))) {
    if (currentPlace) selectHomeLocation(currentPlace);
    else loadDefaultLocation();
  }
  ['origin', 'destination'].forEach(function(side) {
    const state = commuteState[side];
    const needsLive = state.error || (state.forecast && savedCopies.has(state.forecast));
    if (state.place && needsLive && !state.loading) selectCommuteLocation(side, state.place);
  });
}
window.addEventListener('offline', function() { setConnection(false); });
window.addEventListener('online', function() {
  connectionOk = null;
  updateOnlineStatus();
  retryFailedRequests();
});
updateOnlineStatus();
// Fills in a readable area name for "My current location" (best effort; the coordinates are enough for weather).
function nameCurrentLocation(place) {
  const url = NOMINATIM_REVERSE + '?' + new URLSearchParams({
    lat: String(place.latitude), lon: String(place.longitude), format: 'jsonv2', zoom: '14', 'accept-language': 'en'
  }).toString();
  requestJson(url, 'The place search service').then(function(data) {
    const address = (data && data.address) || {};
    const area = address.city || address.town || address.municipality || address.village || address.suburb || address.county || '';
    place.admin1 = [area, address.state || address.region || ''].filter(Boolean).join(', ');
    place.country = address.country || '';
    if (commuteState.origin.place === place) {
      renderCommuteSide('origin');
      updateCommuteMap();
    }
  }).catch(function() {});
}
function useMyLocation() {
  const results = document.getElementById('origin-search-results');
  if (!navigator.geolocation) {
    showSearchMessage(results, 'Location is not available on this device. Search for a starting point instead.');
    return;
  }
  showSearchMessage(results, 'Finding your location…');
  navigator.geolocation.getCurrentPosition(function(position) {
    results.innerHTML = '';
    // Rounded to about 100 m so the same spot always gives the same weather request.
    const place = {
      name: 'My current location', admin1: '', country: '', kind: 'Current location',
      latitude: Number(position.coords.latitude.toFixed(3)), longitude: Number(position.coords.longitude.toFixed(3))
    };
    document.getElementById('origin-search-input').value = place.name;
    selectCommuteLocation('origin', place);
    nameCurrentLocation(place);
  }, function(error) {
    const messages = {
      1: 'Location permission was denied. Allow location access for CampusCast, or search for a starting point instead.',
      2: 'Your location could not be determined. Check that location services are on, or search for a starting point instead.',
      3: 'Finding your location took too long. Try again, or search for a starting point instead.'
    };
    showSearchMessage(results, messages[error.code] || 'Your location is not available. Search for a starting point instead.');
  }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
}
document.getElementById('use-location-button').addEventListener('click', useMyLocation);
loadDefaultLocation();
if ('serviceWorker' in navigator) {
  window.addEventListener('load', function() {
    navigator.serviceWorker.register('sw.js').catch(function(error) {
      console.warn('CampusCast offline support is unavailable:', error);
    });
  });
}
