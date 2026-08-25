import { haversineMeters, type CoordinatePair } from "./location.ts";

export type RecallCoverage = {
  max_distance: number;
  distance_p50: number;
  distance_p90: number;
  ring_0_1_count: number;
  ring_1_2_count: number;
  ring_2_3_count: number;
  sector_coverage: number;
  covered_sectors: number[];
  complete_3km: boolean;
};

export type RecallCoordinate = CoordinatePair & {
  distance?: number | null;
};

function percentile(values: number[], percentileValue: number): number {
  if (!values.length) return 0;
  const index = Math.min(values.length - 1, Math.floor((values.length - 1) * percentileValue));
  return values[index] ?? 0;
}

function sectorIndex(origin: CoordinatePair, target: CoordinatePair): number {
  const latitudeScale = Math.cos(origin.lat * Math.PI / 180);
  const x = (target.lng - origin.lng) * latitudeScale;
  const y = target.lat - origin.lat;
  const bearing = (Math.atan2(x, y) * 180 / Math.PI + 360) % 360;
  return Math.floor((bearing + 22.5) % 360 / 45);
}

export function recallCoverage(origin: CoordinatePair, coordinates: RecallCoordinate[]): RecallCoverage {
  const measured = coordinates.map((coordinate) => ({
    coordinate,
    distance: coordinate.distance ?? haversineMeters(origin.lng, origin.lat, coordinate.lng, coordinate.lat),
  })).filter((item) => Number.isFinite(item.distance) && item.distance >= 0 && item.distance <= 3000);
  const distances = measured.map((item) => item.distance).sort((left, right) => left - right);
  const outerSectors = new Set(measured
    .filter((item) => item.distance >= 1000)
    .map((item) => sectorIndex(origin, item.coordinate)));
  const ringOuter = measured.filter((item) => item.distance > 2000 && item.distance <= 3000).length;
  const sectorCoverage = outerSectors.size / 8;
  return {
    max_distance: Math.round(distances.at(-1) ?? 0),
    distance_p50: Math.round(percentile(distances, 0.5)),
    distance_p90: Math.round(percentile(distances, 0.9)),
    ring_0_1_count: measured.filter((item) => item.distance <= 1000).length,
    ring_1_2_count: measured.filter((item) => item.distance > 1000 && item.distance <= 2000).length,
    ring_2_3_count: ringOuter,
    sector_coverage: Number(sectorCoverage.toFixed(3)),
    covered_sectors: [...outerSectors].sort((left, right) => left - right),
    complete_3km: ringOuter >= 8 && outerSectors.size >= 4 && (distances.at(-1) ?? 0) >= 2400,
  };
}

export function offsetCoordinate(origin: CoordinatePair, distanceMeters: number, bearingDegrees: number): CoordinatePair {
  const earthRadius = 6_371_000;
  const angularDistance = distanceMeters / earthRadius;
  const bearing = bearingDegrees * Math.PI / 180;
  const latitude = origin.lat * Math.PI / 180;
  const longitude = origin.lng * Math.PI / 180;
  const targetLat = Math.asin(
    Math.sin(latitude) * Math.cos(angularDistance)
    + Math.cos(latitude) * Math.sin(angularDistance) * Math.cos(bearing),
  );
  const targetLng = longitude + Math.atan2(
    Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(latitude),
    Math.cos(angularDistance) - Math.sin(latitude) * Math.sin(targetLat),
  );
  return {
    lng: targetLng * 180 / Math.PI,
    lat: targetLat * 180 / Math.PI,
  };
}

export function progressiveRecallSeeds(origin: CoordinatePair): Array<CoordinatePair & {
  stage: "center" | "ring_1" | "ring_2";
  bearing: number | null;
}> {
  return [
    { ...origin, stage: "center", bearing: null },
    ...[0, 90, 180, 270].map((bearing) => ({
      ...offsetCoordinate(origin, 1200, bearing),
      stage: "ring_1" as const,
      bearing,
    })),
    ...[0, 45, 90, 135, 180, 225, 270, 315].map((bearing) => ({
      ...offsetCoordinate(origin, 2400, bearing),
      stage: "ring_2" as const,
      bearing,
    })),
  ];
}

