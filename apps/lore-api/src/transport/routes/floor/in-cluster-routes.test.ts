import { describe, expect, it } from "vitest";
import { answerRequest } from "../../../work/assembly-line-station/socket-request.js";
import { inClusterRoutes } from "./in-cluster-routes.js";

function pathOf(routePath: string): string {
  return routePath.replace(/\{[^}]+\}/g, "x");
}

describe("the routes served only inside the cluster", () => {
  it("are each answered 404 on the browser's live socket, which injects without the proxy's headers those routes refuse on", async () => {
    const paths = inClusterRoutes(() => null).map((route) => route.path);
    const reached: string[] = [];
    const answers = await Promise.all(
      paths.map((path) =>
        answerRequest(
          { type: "request", id: "q1", method: "POST", path: pathOf(path) },
          "ana-session",
          async (options) => {
            reached.push(options.url);

            return { statusCode: 200, payload: "{}" };
          },
        ),
      ),
    );

    expect({
      paths: paths.length > 0,
      statuses: answers.map((answer) => answer.status),
      reached,
    }).toEqual({
      paths: true,
      statuses: paths.map(() => 404),
      reached: [],
    });
  });
});
