export function logStationServiceRefusal(
  status: number,
  reason: string,
  route: string,
): void {
  console.warn(`[station-service] refused ${status} ${reason} for ${route}`);
}
