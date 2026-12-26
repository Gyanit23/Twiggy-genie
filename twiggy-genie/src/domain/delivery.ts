export interface Point {
  lat: number;
  lng: number;
}

const ROAD_FACTOR = 1.3; // roads are longer than a straight line
const SPEED_KMPH = 25;

export function distanceKm(a: Point, b: Point): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

export function travelMinutes(a: Point, b: Point): number {
  return Math.ceil(((distanceKm(a, b) * ROAD_FACTOR) / SPEED_KMPH) * 60);
}

export function etaMinutes(prepMinutes: number, restaurant: Point, user: Point): number {
  return prepMinutes + travelMinutes(restaurant, user);
}

/** True if `HH:MM-HH:MM` covers the given instant in India time. Handles windows that cross midnight. */
export function withinHours(openHours: string, epochMs: number): boolean {
  const ist = new Date(epochMs + 330 * 60_000);
  const minute = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  const [start, end] = openHours.split("-").map((t) => {
    const [h, m] = t.split(":").map(Number);
    return h * 60 + m;
  });
  return start <= end ? minute >= start && minute < end : minute >= start || minute < end;
}
