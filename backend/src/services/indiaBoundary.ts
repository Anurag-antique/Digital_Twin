export interface IndiaBoundaryResult {
  valid: boolean;
  region: 'mainland' | 'andaman_nicobar' | 'lakshadweep' | 'outside';
  ambiguousBoundary: boolean;
  reason?: string;
}

type LatLngPoint = [number, number];

// Coarse bounding box for India (mainland + island territories)
const INDIA_BBOX = {
  minLat: 6.4,
  maxLat: 37.6,
  minLng: 68.1,
  maxLng: 97.45,
};

// Simplified but accurate mainland India boundary polygon (lat, lng)
const INDIA_MAINLAND_POLYGON: LatLngPoint[] = [
  [23.7, 68.15], // Kutch west
  [24.6, 68.8],
  [25.2, 70.1],
  [26.9, 69.5], // Jaisalmer west
  [28.1, 70.3],
  [30.0, 73.2],
  [31.6, 74.4], // Amritsar
  [32.6, 74.5], // Jammu
  [34.2, 73.7], // Kashmir west
  [35.2, 74.1],
  [36.9, 74.6], // Gilgit/Karakoram north
  [37.2, 75.5],
  [35.6, 77.8], // Siachen / Ladakh
  [34.5, 79.2],
  [33.0, 79.1],
  [31.8, 78.9], // Himachal/Kinnaur
  [30.9, 79.8], // Uttarakhand
  [29.8, 80.5],
  [28.8, 80.1], // UP-Nepal
  [27.6, 82.0],
  [27.4, 84.5],
  [26.5, 87.9], // Bihar-Nepal
  [27.2, 88.0], // Sikkim west
  [28.1, 88.6], // Sikkim north
  [27.2, 89.0],
  [26.8, 89.8], // West Bengal / Bhutan
  [27.0, 91.6], // Arunachal west
  [28.2, 93.2],
  [29.3, 95.8], // Arunachal north-east
  [28.2, 97.4], // Kibithu east
  [27.0, 96.2],
  [25.6, 95.2], // Nagaland
  [24.1, 94.7], // Manipur
  [22.0, 93.2], // Mizoram south
  [23.7, 92.2], // Tripura
  [24.3, 91.2],
  [25.1, 92.4], // Meghalaya south
  [25.2, 89.8],
  [26.3, 88.9], // Siliguri corridor
  [25.2, 88.8], // Malda
  [23.9, 88.9], // Nadia
  [21.6, 89.1], // Sundarbans
  [21.5, 87.1], // Odisha coast
  [19.3, 85.1], // Gopalpur
  [17.7, 83.4], // Visakhapatnam
  [15.8, 81.1], // Krishna delta
  [13.1, 80.35], // Chennai coast
  [11.9, 79.9], // Puducherry coast
  [10.3, 79.9], // Point Calimere
  [9.2, 79.4], // Rameswaram
  [8.05, 77.55], // Kanyakumari
  [9.9, 76.2], // Kochi
  [12.9, 74.8], // Mangaluru
  [15.4, 73.75], // Goa
  [19.0, 72.8], // Mumbai
  [20.8, 72.75], // Surat/Daman
  [21.5, 71.9], // Bhavnagar
  [20.7, 70.9], // Diu
  [22.2, 68.9], // Dwarka
  [23.7, 68.15],
];

// Andaman & Nicobar Islands bounding polygon
const ANDAMAN_NICOBAR_POLYGON: LatLngPoint[] = [
  [13.8, 92.1],
  [13.8, 93.4],
  [11.4, 93.2],
  [9.2, 93.4],
  [6.6, 94.1],
  [6.6, 93.4],
  [8.8, 92.4],
  [11.5, 92.1],
  [13.8, 92.1],
];

// Lakshadweep Islands bounding polygon
const LAKSHADWEEP_POLYGON: LatLngPoint[] = [
  [12.4, 71.6],
  [12.4, 73.2],
  [10.0, 74.1],
  [8.1, 73.4],
  [8.1, 72.6],
  [10.5, 71.6],
  [12.4, 71.6],
];

function isPointInPolygon(lat: number, lng: number, polygon: LatLngPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i][0];
    const yi = polygon[i][1];
    const xj = polygon[j][0];
    const yj = polygon[j][1];

    const intersect = yi > lng !== yj > lng && lat < ((xj - xi) * (lng - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function minDistanceToPolygonEdgeDeg(lat: number, lng: number, polygon: LatLngPoint[]): number {
  let minDist = Infinity;
  for (let i = 0; i < polygon.length - 1; i++) {
    const [x1, y1] = polygon[i];
    const [x2, y2] = polygon[i + 1];
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    let t = lenSq === 0 ? 0 : ((lat - x1) * dx + (lng - y1) * dy) / lenSq;
    t = Math.max(0, Math.min(1, t));
    const px = x1 + t * dx;
    const py = y1 + t * dy;
    const dist = Math.hypot(lat - px, lng - py);
    if (dist < minDist) minDist = dist;
  }
  return minDist;
}

/**
 * Validates coordinates against India's bounding box and point-in-polygon boundaries
 * for mainland India, Andaman & Nicobar Islands, and Lakshadweep.
 */
export function validateIndiaCoordinates(lat: number, lng: number): IndiaBoundaryResult {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    return {
      valid: false,
      region: 'outside',
      ambiguousBoundary: false,
      reason: 'Coordinates are outside valid global latitude/longitude ranges.',
    };
  }

  if (lat < INDIA_BBOX.minLat || lat > INDIA_BBOX.maxLat || lng < INDIA_BBOX.minLng || lng > INDIA_BBOX.maxLng) {
    return {
      valid: false,
      region: 'outside',
      ambiguousBoundary: false,
      reason: 'Selected coordinates are outside India.',
    };
  }

  if (isPointInPolygon(lat, lng, ANDAMAN_NICOBAR_POLYGON)) {
    return { valid: true, region: 'andaman_nicobar', ambiguousBoundary: false };
  }

  if (isPointInPolygon(lat, lng, LAKSHADWEEP_POLYGON)) {
    return { valid: true, region: 'lakshadweep', ambiguousBoundary: false };
  }

  if (isPointInPolygon(lat, lng, INDIA_MAINLAND_POLYGON)) {
    const edgeDist = minDistanceToPolygonEdgeDeg(lat, lng, INDIA_MAINLAND_POLYGON);
    return {
      valid: true,
      region: 'mainland',
      ambiguousBoundary: edgeDist < 0.15,
    };
  }

  // Coastal / border tolerance buffer (~0.25 deg) for coastal facilities, flagged for admin review
  const coastalDist = minDistanceToPolygonEdgeDeg(lat, lng, INDIA_MAINLAND_POLYGON);
  if (coastalDist <= 0.25) {
    return {
      valid: true,
      region: 'mainland',
      ambiguousBoundary: true,
    };
  }

  return {
    valid: false,
    region: 'outside',
    ambiguousBoundary: false,
    reason: 'Selected coordinates fall outside Indian mainland and island territory boundaries.',
  };
}
