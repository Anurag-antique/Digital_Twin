export interface GeocodeCandidate {
  displayName: string;
  latitude: number;
  longitude: number;
  isApproximate: boolean;
  precisionLabel: 'exact_facility' | 'street_level' | 'locality_or_centroid';
  state?: string;
  postcode?: string;
}

export interface GeocodeSearchInput {
  orgName?: string;
  streetAddress: string;
  city: string;
  state: string;
  pinCode: string;
}

export interface GeocodeSearchResponse {
  providerConfigured: boolean;
  provider: string;
  usedFallbackAddressOnly: boolean;
  candidates: GeocodeCandidate[];
  message?: string;
}

interface CacheEntry {
  expiresAt: number;
  value: GeocodeSearchResponse;
}

const CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_CACHE_ENTRIES = 500;

export class GeocodingService {
  private cache = new Map<string, CacheEntry>();
  private inFlight = new Map<string, Promise<GeocodeSearchResponse>>();
  private lastGlobalRequestAt = 0;
  private globalWindowResetAt = 0;
  private globalWindowCount = 0;

  public getConfig() {
    const provider = (process.env.GEOCODING_PROVIDER || 'disabled').trim().toLowerCase();
    const baseUrl = (process.env.GEOCODING_BASE_URL || '').trim().replace(/\/$/, '');
    const userAgent = (process.env.GEOCODING_USER_AGENT || '').trim();
    const timeoutMs = Math.max(1000, Number(process.env.GEOCODING_TIMEOUT_MS || 5000));
    const minIntervalMs = Math.max(250, Number(process.env.GEOCODING_MIN_INTERVAL_MS || 1100));
    const maxPerMinute = Math.max(1, Number(process.env.GEOCODING_MAX_PER_MINUTE || 30));
    return { provider, baseUrl, userAgent, timeoutMs, minIntervalMs, maxPerMinute };
  }

  public isConfigured(): boolean {
    const cfg = this.getConfig();
    if (cfg.provider === 'disabled' || !cfg.provider) return false;
    if (!cfg.baseUrl) return false;
    if (cfg.provider === 'nominatim' && !cfg.userAgent) return false;
    return true;
  }

  public resetLimitsForTest(): void {
    this.cache.clear();
    this.inFlight.clear();
    this.lastGlobalRequestAt = 0;
    this.globalWindowResetAt = 0;
    this.globalWindowCount = 0;
  }

  public async searchIndiaAddress(input: GeocodeSearchInput): Promise<GeocodeSearchResponse> {
    const cfg = this.getConfig();
    if (!this.isConfigured()) {
      return {
        providerConfigured: false,
        provider: cfg.provider || 'disabled',
        usedFallbackAddressOnly: false,
        candidates: [],
        message:
          'Automated address geocoding is not configured on this server. Please place the pin manually on the map or use your current location.',
      };
    }

    const cacheKey = [
      cfg.provider,
      input.orgName?.trim().toLowerCase() || '',
      input.streetAddress.trim().toLowerCase(),
      input.city.trim().toLowerCase(),
      input.state.trim().toLowerCase(),
      input.pinCode.trim(),
    ].join('|');

    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }

    const existingFlight = this.inFlight.get(cacheKey);
    if (existingFlight) {
      return existingFlight;
    }

    const task = this.executeSearch(input, cfg)
      .then((result) => {
        if (this.cache.size >= MAX_CACHE_ENTRIES) {
          const oldestKey = this.cache.keys().next().value;
          if (oldestKey) this.cache.delete(oldestKey);
        }
        this.cache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, value: result });
        return result;
      })
      .finally(() => {
        this.inFlight.delete(cacheKey);
      });

    this.inFlight.set(cacheKey, task);
    return task;
  }

  private enforceGlobalRateLimit(cfg: ReturnType<GeocodingService['getConfig']>): void {
    const now = Date.now();
    if (now > this.globalWindowResetAt) {
      this.globalWindowResetAt = now + 60_000;
      this.globalWindowCount = 0;
    }
    if (this.globalWindowCount >= cfg.maxPerMinute) {
      throw new GeocodingRateLimitError('Global geocoding quota reached. Please place the pin manually on the map.');
    }
    if (now - this.lastGlobalRequestAt < cfg.minIntervalMs) {
      throw new GeocodingRateLimitError('Geocoding service is cooling down. Please wait a second or place the pin manually.');
    }
    this.lastGlobalRequestAt = now;
    this.globalWindowCount += 1;
  }

  private async executeSearch(
    input: GeocodeSearchInput,
    cfg: ReturnType<GeocodingService['getConfig']>
  ): Promise<GeocodeSearchResponse> {
    const addressParts = [input.streetAddress, input.city, input.state, input.pinCode, 'India']
      .map((s) => s.trim())
      .filter(Boolean);
    const addressOnlyQuery = addressParts.join(', ');
    const fullQuery = input.orgName?.trim() ? `${input.orgName.trim()}, ${addressOnlyQuery}` : addressOnlyQuery;

    let candidates = await this.queryProvider(fullQuery, cfg);
    let usedFallback = false;

    if (candidates.length === 0 && input.orgName?.trim()) {
      // Wait minInterval before fallback call if needed
      const elapsed = Date.now() - this.lastGlobalRequestAt;
      if (elapsed < cfg.minIntervalMs) {
        await new Promise((r) => setTimeout(r, cfg.minIntervalMs - elapsed));
      }
      candidates = await this.queryProvider(addressOnlyQuery, cfg);
      usedFallback = true;
    }

    return {
      providerConfigured: true,
      provider: cfg.provider,
      usedFallbackAddressOnly: usedFallback,
      candidates,
      message:
        candidates.length === 0
          ? 'No matching location found for this address. Please place the facility pin manually on the map.'
          : undefined,
    };
  }

  private async queryProvider(
    query: string,
    cfg: ReturnType<GeocodingService['getConfig']>
  ): Promise<GeocodeCandidate[]> {
    this.enforceGlobalRateLimit(cfg);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);

    try {
      let url: string;
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (cfg.userAgent) {
        headers['User-Agent'] = cfg.userAgent;
      }

      if (cfg.provider === 'photon') {
        url = `${cfg.baseUrl}/api?q=${encodeURIComponent(query)}&limit=5&lat=22.5&lon=79.0`;
      } else {
        url = `${cfg.baseUrl}/search?format=jsonv2&addressdetails=1&countrycodes=in&limit=5&q=${encodeURIComponent(query)}`;
      }

      const res = await fetch(url, { headers, signal: controller.signal });
      if (res.status === 429) {
        throw new GeocodingRateLimitError('Geocoding provider rate limit exceeded. Please place the pin manually.');
      }
      if (!res.ok) {
        throw new Error(`Geocoding provider returned HTTP ${res.status}`);
      }

      const data = (await res.json()) as unknown;
      if (cfg.provider === 'photon') {
        return this.parsePhoton(data);
      }
      return this.parseNominatim(data);
    } catch (err) {
      if ((err as Error).name === 'AbortError') {
        throw new Error('Geocoding request timed out. Please place the pin manually on the map.');
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  private parseNominatim(raw: unknown): GeocodeCandidate[] {
    if (!Array.isArray(raw)) return [];
    const results: GeocodeCandidate[] = [];
    for (const item of raw) {
      const rec = item as Record<string, unknown>;
      const lat = Number(rec.lat);
      const lng = Number(rec.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

      const addrType = String(rec.addresstype || rec.type || '').toLowerCase();
      const cls = String(rec.class || '').toLowerCase();
      const isApproximate = ['postcode', 'city', 'town', 'village', 'state', 'county', 'administrative'].includes(addrType) ||
        cls === 'boundary';
      const precisionLabel: GeocodeCandidate['precisionLabel'] =
        cls === 'amenity' || cls === 'building' || addrType === 'hospital' || addrType === 'clinic'
          ? 'exact_facility'
          : isApproximate
          ? 'locality_or_centroid'
          : 'street_level';

      const addr = (rec.address || {}) as Record<string, unknown>;
      results.push({
        displayName: String(rec.display_name || `${lat}, ${lng}`),
        latitude: lat,
        longitude: lng,
        isApproximate,
        precisionLabel,
        state: typeof addr.state === 'string' ? addr.state : undefined,
        postcode: typeof addr.postcode === 'string' ? addr.postcode : undefined,
      });
    }
    return results;
  }

  private parsePhoton(raw: unknown): GeocodeCandidate[] {
    const features = (raw as { features?: unknown[] })?.features;
    if (!Array.isArray(features)) return [];
    const results: GeocodeCandidate[] = [];
    for (const f of features) {
      const feat = f as {
        geometry?: { coordinates?: [number, number] };
        properties?: Record<string, unknown>;
      };
      const coords = feat.geometry?.coordinates;
      const props = feat.properties || {};
      if (!Array.isArray(coords) || coords.length < 2) continue;
      if (props.countrycode && String(props.countrycode).toUpperCase() !== 'IN') continue;

      const lng = Number(coords[0]);
      const lat = Number(coords[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

      const type = String(props.type || '').toLowerCase();
      const isApproximate = ['city', 'town', 'village', 'state', 'district', 'county', 'postcode'].includes(type);
      const precisionLabel: GeocodeCandidate['precisionLabel'] =
        type === 'house' || props.osm_key === 'amenity'
          ? 'exact_facility'
          : isApproximate
          ? 'locality_or_centroid'
          : 'street_level';

      const labelParts = [props.name, props.street, props.city, props.state, props.postcode]
        .filter((v) => typeof v === 'string' && v.trim())
        .join(', ');

      results.push({
        displayName: labelParts || `${lat}, ${lng}`,
        latitude: lat,
        longitude: lng,
        isApproximate,
        precisionLabel,
        state: typeof props.state === 'string' ? props.state : undefined,
        postcode: typeof props.postcode === 'string' ? props.postcode : undefined,
      });
    }
    return results;
  }
}

export class GeocodingRateLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GeocodingRateLimitError';
  }
}
