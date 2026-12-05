import * as u from './ui.js';

const cities = [['Amman',31.9539,35.9106],['Irbid',32.5568,35.8469],['Zarqa',32.0728,36.088],
  ['As-Salt',32.0392,35.7272],['Mafraq',32.3429,36.208],['Jerash',32.2819,35.8993],['Ajloun',32.3326,35.7517],
  ['Madaba',31.7167,35.7939],['Karak',31.1853,35.7047],['Tafilah',30.8338,35.6161],['Ma’an',30.194,35.734],['Aqaba',29.5267,35.0078]];

export function locationFields(venue, location = {}, suffix = '') {
  const {city,address,room,latitude,longitude,arrival} = location || {};
  return `<div data-live-session-location>
    ${u.field('venue'+suffix,'Venue name',venue,'text',false,'maxlength="250"')}
    <div class="form-grid">${u.field('city'+suffix,'City or governorate',city,'text',false,'maxlength="120" data-map-city-name')}
      ${u.field('room'+suffix,'Building or room (optional)',room,'text',false,'maxlength="120"')}</div>
    ${u.field('address'+suffix,'Street address or location description',address,'text',false,'maxlength="500" data-map-address')}
    <label class="iw-session-map-city">Center map on <select data-session-map-city>${cities.map(([name,lat,lon])=>
      `<option value="${lat},${lon}" ${name === city ? 'selected' : ''}>${u.esc(name)}</option>`).join('')}</select></label>
    <div class="iw-session-map-canvas" data-session-map role="button" tabindex="0" aria-label="Drag map or press Enter to select its center">
      <div class="iw-session-map-tiles"></div><span class="iw-session-map-pin" aria-hidden="true" hidden>${u.icon('pin')}</span>
      <div class="iw-session-map-controls"><button type="button" data-map-zoom="1" aria-label="Zoom in">+</button>
      <button type="button" data-map-zoom="-1" aria-label="Zoom out">−</button></div></div>
    <p class="iw-session-map-status" data-session-map-status role="status">Click the map to place a pin.</p>
    <small class="iw-session-map-credit">Map data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a></small>
    <input type="hidden" name="latitude${suffix}" data-map-latitude value="${u.esc(latitude ?? '')}">
    <input type="hidden" name="longitude${suffix}" data-map-longitude value="${u.esc(longitude ?? '')}">
    ${u.area('arrival'+suffix,'Arrival instructions (optional)',arrival,false,'maxlength="1000"')}
  </div>`;
}

export function venueMarkup(session) {
  if (!session.venue) return '';
  const {address,room,city,arrival,latitude,longitude} = session.location || {};
  const pinned = Number.isFinite(latitude) && Number.isFinite(longitude);
  const destination = pinned ? `${latitude},${longitude}` : [address || session.venue,city].filter(Boolean).join(', ');
  const directions = 'https://www.google.com/maps/dir/?api=1&destination='+encodeURIComponent(destination);
  const padding = 0.009;
  const bounds = pinned ? [longitude-padding,latitude-padding,longitude+padding,latitude+padding].join(',') : '';
  return `<p><strong>${u.esc(session.venue)}</strong>${[address,room,city].filter(Boolean).map(value=>'<br>'+u.esc(value)).join('')}</p>
    ${arrival ? '<p>'+u.esc(arrival)+'</p>' : ''}
    ${pinned ? `<iframe title="Map of ${u.esc(session.venue)}" loading="lazy" width="100%" height="180"
      src="https://www.openstreetmap.org/export/embed.html?bbox=${encodeURIComponent(bounds)}&amp;layer=mapnik&amp;marker=${encodeURIComponent(destination)}"></iframe>` : ''}
    <p><a href="${u.esc(directions)}" target="_blank" rel="noopener noreferrer">Get directions ↗</a></p>`;
}

const mapPoint = (lat, lon, zoom) => { const scale = 256 * 2 ** zoom; return [(lon + 180) / 360 * scale, (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * scale]; };
const mapCoords = (x, y, zoom) => { const scale = 256 * 2 ** zoom; return [(180 / Math.PI) * Math.atan(Math.sinh(Math.PI * (1 - 2 * y / scale))), x / scale * 360 - 180]; };
export function mountSessionMap(form) {
  const map = form.querySelector('[data-session-map]');
  if (!map || map.dataset.mounted) return;
  map.dataset.mounted = 'true';
  const address = form.querySelector('[data-map-address]') || form.elements.address;
  const latitude = form.querySelector('[data-map-latitude]'), longitude = form.querySelector('[data-map-longitude]');
  const point = latitude ? (latitude.value && longitude.value ? latitude.value+','+longitude.value : '') : address.value;
  const match = point.trim().match(/^(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)$/);
  const center = form.querySelector('[data-session-map-city]');
  const [cityLat,cityLon] = center.value.split(',').map(Number);
  let lat = match ? Number(match[1]) : cityLat, lon = match ? Number(match[2]) : cityLon, zoom = 12;
  let pin = match ? [lat, lon] : null, drag = null, dragged = false;
  const paint = () => {
    const tiles = map.querySelector('.iw-session-map-tiles'), [cx, cy] = mapPoint(lat, lon, zoom);
    tiles.replaceChildren(); tiles.style.transform = '';
    for (let y = Math.floor(cy / 256) - 1; y <= Math.floor(cy / 256) + 1; y++) for (let x = Math.floor(cx / 256) - 2; x <= Math.floor(cx / 256) + 2; x++) {
      const img = document.createElement('img'); img.alt = ''; img.loading = 'lazy'; img.src = `https://tile.openstreetmap.org/${zoom}/${x}/${y}.png`;
      img.style.left = `calc(50% + ${Math.round(x * 256 - cx)}px)`; img.style.top = `calc(50% + ${Math.round(y * 256 - cy)}px)`; tiles.append(img);
    }
    const marker = map.querySelector('.iw-session-map-pin'); marker.hidden = !pin;
    if (pin) { const [px, py] = mapPoint(pin[0], pin[1], zoom); marker.style.left = `calc(50% + ${Math.round(px - cx)}px)`; marker.style.top = `calc(50% + ${Math.round(py - cy)}px)`; }
  };
  const select = (dx = 0, dy = 0) => {
    const [cx, cy] = mapPoint(lat, lon, zoom); pin = mapCoords(cx + dx, cy + dy, zoom);
    pin = [Math.max(-85,Math.min(85,pin[0])),((pin[1]+540)%360)-180];
    const coordinates = pin.map(value=>value.toFixed(5));
    if (latitude) [latitude.value,longitude.value] = coordinates;
    else {
      address.value = coordinates.join(', ');
      address.dispatchEvent(new Event('input',{bubbles:true}));
    }
    form.querySelector('[data-session-map-status]').textContent = `Meeting point selected · ${coordinates.join(', ')}`;
    paint();
  };
  map.addEventListener('click', e => { if (e.target.closest('[data-map-zoom]')) return; if (dragged) { dragged = false; return; } const r = map.getBoundingClientRect(); select(e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2); });
  map.addEventListener('keydown', e => { if (e.target !== map || !['Enter',' '].includes(e.key)) return; e.preventDefault(); select(); });
  map.addEventListener('pointerdown', e => { if (e.target.closest('[data-map-zoom]')) return; drag = {id:e.pointerId, x:e.clientX, y:e.clientY, lat, lon}; map.setPointerCapture(e.pointerId); });
  map.addEventListener('pointermove', e => { if (!drag || e.pointerId !== drag.id) return; map.querySelector('.iw-session-map-tiles').style.transform = `translate(${e.clientX - drag.x}px, ${e.clientY - drag.y}px)`; });
  map.addEventListener('pointerup', e => { if (!drag || e.pointerId !== drag.id) return; const dx = e.clientX - drag.x, dy = e.clientY - drag.y; if (Math.hypot(dx, dy) > 5) { const [cx, cy] = mapPoint(drag.lat, drag.lon, zoom); [lat, lon] = mapCoords(cx - dx, cy - dy, zoom); dragged = true; setTimeout(() => { dragged = false; }, 0); } drag = null; paint(); });
  map.addEventListener('pointercancel', () => { drag = null; paint(); });
  map.querySelectorAll('[data-map-zoom]').forEach(button => button.addEventListener('click', () => { zoom = Math.max(8, Math.min(17, zoom + Number(button.dataset.mapZoom))); paint(); }));
  center.addEventListener('change', () => {
    [lat, lon] = center.value.split(',').map(Number);
    const cityName = form.querySelector('[data-map-city-name]');
    if (cityName) cityName.value = center.selectedOptions[0].textContent;
    paint();
    map.focus();
  });
  if (!latitude) address.addEventListener('input', () => { const m = address.value.trim().match(/^(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)$/); if (m && Math.abs(Number(m[1])) <= 85 && Math.abs(Number(m[2])) <= 180) { pin = [Number(m[1]), Number(m[2])]; [lat, lon] = pin; paint(); } else if (pin) { pin = null; paint(); } });
  if (pin) form.querySelector('[data-session-map-status]').textContent = `Meeting point selected · ${pin.join(', ')}`;
  paint();
}
