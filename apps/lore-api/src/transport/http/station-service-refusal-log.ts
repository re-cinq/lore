export function logStationServiceRefusal(
  status: number,
  reason: string,
  route: string,
): void {
  console.warn(`[station-service] refused ${status} ${reason} for ${route}`);
}

/** Log a refusal naming the route's method and path template, never the caller or the repository. */
export function logRouteRefusal(
  request: { route: { method: string; path: string } },
  reason: string,
): void {
  const { method, path } = request.route;

  logStationServiceRefusal(404, reason, `${method.toUpperCase()} ${path}`);
}
