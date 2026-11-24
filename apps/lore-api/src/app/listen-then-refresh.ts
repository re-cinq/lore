/** Opens the port, then starts the refresh without awaiting it: the start finishes while GitHub has not answered (FR-051). */
export async function listenThenRefresh(
  startHttpServer: () => Promise<void>,
  refresh: () => Promise<void>,
): Promise<void> {
  await startHttpServer();
  void refresh();
}
