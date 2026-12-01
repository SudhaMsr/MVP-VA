// Input validation. Every route builds the Google request itself from a few checked fields, so a caller can never
// choose the Google endpoint, the field mask, the voice, the audio settings or the features that get billed.
export class HttpError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const bad = (m) => new HttpError(400, 'bad_request', m);

export const MAX_BODY = { tts: 2_000, stt: 200_000, vision: 1_400_000, places: 1_000, route: 1_000, session: 2_000 };
export const TTS_VOICES = new Set(['en-GB-Neural2-A', 'en-GB-Neural2-B', 'en-GB-Neural2-C', 'en-GB-Neural2-D', 'en-GB-Neural2-F']);
export const STT_RATES = new Set([8000, 16000, 24000, 44100, 48000]);
export const STT_ENCODINGS = new Set(['WEBM_OPUS', 'OGG_OPUS', 'LINEAR16']);
export const STT_MAX_SECONDS = 15;
// Speech-to-Text v1 is assumed to bill each request in blocks of 15 seconds, so every request is charged 15 s (verify
// against the current pricing page before deploy). Clips longer than that are refused.
export const STT_CHARGE_SECONDS = 15;
export const STT_MAX_COMPRESSED_BYTES = 120_000; // 15 s at up to 64 kbit/s

const FIELDS_NEARBY = 'places.displayName,places.location,places.primaryTypeDisplayName,places.primaryType,places.businessStatus';
const FIELDS_GEOCODE = 'places.displayName,places.formattedAddress,places.location,places.navigationPoints';
const FIELDS_REVERSE = 'places.displayName,places.addressComponents,places.primaryType';
const FIELDS_ROUTE = 'routes.duration,routes.distanceMeters,routes.legs.steps.distanceMeters,routes.legs.steps.navigationInstruction,routes.legs.steps.startLocation,routes.legs.steps.polyline';

const obj = (b) => { if (!b || typeof b !== 'object' || Array.isArray(b)) throw bad('JSON object expected'); return b; };
const str = (v, name, min, max) => {
  if (typeof v !== 'string') throw bad(`${name} must be text`);
  const t = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (t.length < min || t.length > max) throw bad(`${name} must be ${min} to ${max} characters`);
  return t;
};
const num = (v, name, min, max) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw bad(`${name} out of range`);
  return v;
};
const intIn = (v, name, min, max, dflt) => (v === undefined ? dflt : Math.round(num(v, name, min, max)));
const isB64 = (s) => /^[A-Za-z0-9+/]+={0,2}$/.test(s);
const haversine = (a, b) => {
  const R = 6371000; const r = (d) => (d * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lon - a.lon) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
const point = (p, name) => { obj(p); return { lat: num(p.lat, `${name}.lat`, -90, 90), lon: num(p.lon, `${name}.lon`, -180, 180) }; };

// Each validator returns { op, cost, url, body, mask?, pick? }.
export const ROUTES = {
  '/v1/tts'(b) {
    b = obj(b);
    const text = str(b.text, 'text', 1, 400);
    const voice = b.voice === undefined ? 'en-GB-Neural2-C' : b.voice;
    if (!TTS_VOICES.has(voice)) throw bad('voice not allowed');
    const rate = b.rate === undefined ? 0.95 : num(b.rate, 'rate', 0.6, 1.5);
    return {
      op: 'tts', cost: [...text].length, url: 'https://texttospeech.googleapis.com/v1/text:synthesize',
      body: { input: { text }, voice: { languageCode: 'en-GB', name: voice }, audioConfig: { audioEncoding: 'MP3', speakingRate: rate } },
      pick: (j) => ({ audioContent: j.audioContent }),
    };
  },

  '/v1/stt'(b) {
    b = obj(b);
    const audio = str(b.audio, 'audio', 100, STT_MAX_COMPRESSED_BYTES * 2);
    if (!isB64(audio)) throw bad('audio must be base64');
    const encoding = b.encoding === undefined ? 'WEBM_OPUS' : b.encoding;
    if (!STT_ENCODINGS.has(encoding)) throw bad('encoding not allowed');
    const sampleRate = b.sampleRate === undefined ? 48000 : b.sampleRate;
    if (!STT_RATES.has(sampleRate)) throw bad('sampleRate not allowed');
    const channels = intIn(b.channels, 'channels', 1, 2, 1);
    const bytes = Math.floor((audio.length * 3) / 4);
    if (encoding === 'LINEAR16') {
      if (bytes / (2 * sampleRate * channels) > STT_MAX_SECONDS) throw new HttpError(413, 'payload_too_large', 'clip too long');
    } else if (bytes > STT_MAX_COMPRESSED_BYTES) throw new HttpError(413, 'payload_too_large', 'clip too long');
    let phrases = [];
    if (b.phrases !== undefined) {
      if (!Array.isArray(b.phrases) || b.phrases.length > 100) throw bad('phrases must be a list of up to 100');
      phrases = b.phrases.map((p, i) => str(p, `phrases[${i}]`, 1, 40));
    }
    const config = { encoding, sampleRateHertz: sampleRate, audioChannelCount: channels, languageCode: 'en-GB', maxAlternatives: 1, model: 'latest_short' };
    if (phrases.length) config.speechContexts = [{ phrases }];
    return {
      op: 'stt', cost: STT_CHARGE_SECONDS, url: 'https://speech.googleapis.com/v1/speech:recognize',
      body: { config, audio: { content: audio } },
      pick: (j) => ({ results: (j.results || []).slice(0, 3).map((r) => ({ alternatives: (r.alternatives || []).slice(0, 1).map((a) => ({ transcript: a.transcript, confidence: a.confidence })) })) }),
    };
  },

  '/v1/vision'(b) {
    b = obj(b);
    const kind = b.kind === 'look' ? 'look' : b.kind === 'read' ? 'read' : null;
    if (!kind) throw bad('kind must be read or look');
    const image = str(b.image, 'image', 100, 1_300_000);
    if (!image.startsWith('/9j/') || !isB64(image)) throw bad('image must be a base64 JPEG');
    const features = kind === 'look'
      ? [{ type: 'OBJECT_LOCALIZATION', maxResults: 10 }, { type: 'LABEL_DETECTION', maxResults: 10 }, { type: 'LOGO_DETECTION', maxResults: 3 }, { type: 'TEXT_DETECTION' }]
      : [{ type: 'TEXT_DETECTION' }];
    const keep = ['fullTextAnnotation', 'textAnnotations', 'localizedObjectAnnotations', 'labelAnnotations', 'logoAnnotations'];
    return {
      op: 'vision', cost: features.length, url: 'https://vision.googleapis.com/v1/images:annotate',
      body: { requests: [{ image: { content: image }, features, imageContext: { languageHints: ['en'] } }] },
      pick: (j) => { const r = (j.responses && j.responses[0]) || {}; const out = {}; for (const k of keep) if (r[k] !== undefined) out[k] = r[k]; return { responses: [out] }; },
    };
  },

  '/v1/places/text'(b) {
    b = obj(b);
    const query = str(b.query, 'query', 1, 100);
    const profile = b.profile === 'nearby' ? 'nearby' : b.profile === 'geocode' ? 'geocode' : null;
    if (!profile) throw bad('profile must be geocode or nearby');
    const max = intIn(b.max, 'max', 1, 5, profile === 'geocode' ? 3 : 5);
    const body = { textQuery: query, maxResultCount: max };
    if (b.lat !== undefined || b.lon !== undefined) {
      const p = point(b, 'position');
      body.locationBias = { circle: { center: { latitude: p.lat, longitude: p.lon }, radius: profile === 'geocode' ? 15000 : 800 } };
    }
    if (profile === 'nearby') body.rankPreference = 'DISTANCE';
    return {
      op: 'places', cost: 1, url: 'https://places.googleapis.com/v1/places:searchText', body,
      mask: profile === 'geocode' ? FIELDS_GEOCODE : FIELDS_NEARBY, pick: (j) => ({ places: j.places || [] }),
    };
  },

  '/v1/places/nearby'(b) {
    b = obj(b);
    const p = point(b, 'position');
    const profile = b.profile === 'reverse' ? 'reverse' : b.profile === 'nearby' ? 'nearby' : null;
    if (!profile) throw bad('profile must be nearby or reverse');
    const radius = intIn(b.radius, 'radius', 10, profile === 'reverse' ? 60 : 500, profile === 'reverse' ? 40 : 120);
    const max = profile === 'reverse' ? 5 : intIn(b.max, 'max', 1, 10, 10);
    return {
      op: 'places', cost: 1, url: 'https://places.googleapis.com/v1/places:searchNearby',
      body: { maxResultCount: max, rankPreference: 'DISTANCE', locationRestriction: { circle: { center: { latitude: p.lat, longitude: p.lon }, radius } } },
      mask: profile === 'reverse' ? FIELDS_REVERSE : FIELDS_NEARBY, pick: (j) => ({ places: j.places || [] }),
    };
  },

  '/v1/route'(b) {
    b = obj(b);
    const from = point(b.from, 'from'); const to = point(b.to, 'to');
    if (haversine(from, to) > 30_000) throw bad('walking routes are limited to 30 km');
    return {
      op: 'route', cost: 1, url: 'https://routes.googleapis.com/directions/v2:computeRoutes',
      body: {
        origin: { location: { latLng: { latitude: from.lat, longitude: from.lon } } },
        destination: { location: { latLng: { latitude: to.lat, longitude: to.lon } } },
        travelMode: 'WALK', polylineEncoding: 'GEO_JSON_LINESTRING', languageCode: 'en-GB', units: 'METRIC',
      },
      mask: FIELDS_ROUTE, pick: (j) => ({ routes: (j.routes || []).slice(0, 1) }),
    };
  },
};
