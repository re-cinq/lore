import { z } from "zod";

/** The platform-owned execution images (specs/lore-agents FR-BASE-IMAGES) a repo may pick as its base image. OpenAPI publishes them as the `base_image` enum, which web-ui's labels are keyed by. */
export const APPROVED_IMAGE_IDS = [
  "ghcr.io/re-cinq/lore-agent:latest",
  "ghcr.io/re-cinq/lore-agent-node:latest",
  "ghcr.io/re-cinq/lore-agent-python:latest",
  "ghcr.io/re-cinq/lore-agent-go:latest",
] as const;

export const BaseImageSchema = z.enum(APPROVED_IMAGE_IDS);
