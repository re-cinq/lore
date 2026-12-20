import { isFloorProblem } from "@re-cinq/floor-client";

/** False when the floor refuses for the line's open runs. */
export async function archivedUnlessBusy(
  archive: () => Promise<void>,
): Promise<boolean> {
  try {
    await archive();

    return true;
  } catch (error) {
    if (isFloorProblem(error) && error.status === 409) {
      return false;
    }
    throw error;
  }
}
