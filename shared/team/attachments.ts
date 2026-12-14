import { z } from "zod";

/** Images attached to a team goal. The client checks them before sending; the server checks the
 * same limits again because the RPC input is untrusted. */
export const TEAM_GOAL_IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export type TeamGoalImageMimeType = typeof TEAM_GOAL_IMAGE_MIME_TYPES[number];
export const TEAM_GOAL_IMAGE_MAX_COUNT = 5;
/** Per image, decoded bytes. */
export const TEAM_GOAL_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
/** All images together, decoded bytes. The images travel in one plugin RPC message (and in the
 * planner's agent.create) as JSON. A path that does not split messages has two ceilings: a 32 MiB
 * relay frame, and with relay end-to-end encryption the ciphertext is base64-wrapped again, so the
 * plaintext may be at most maxSecuredPlaintextByteLength(32 MiB) = 25,156,584 bytes
 * (@getpaseo/relay secure-channel.js, daemon-client-relay-e2ee-transport.js). 16 MiB is ~22.4 MB of
 * base64, which leaves room for the rest of the request under both. */
export const TEAM_GOAL_IMAGES_MAX_TOTAL_BYTES = 16 * 1024 * 1024;
export const TEAM_GOAL_IMAGE_NAME_MAX = 200;
/** Base64 length of the largest allowed image; anything longer is rejected before decoding. */
const MAX_BASE64_LENGTH = Math.ceil(TEAM_GOAL_IMAGE_MAX_BYTES / 3) * 4;

export const TeamGoalImageMimeTypeSchema = z.enum(TEAM_GOAL_IMAGE_MIME_TYPES);

/** Wire form in `team.create`. `data` is plain base64 without a `data:` prefix. */
export const TeamGoalImageSchema = z.strictObject({
  name: z.string().trim().min(1).max(TEAM_GOAL_IMAGE_NAME_MAX),
  mimeType: TeamGoalImageMimeTypeSchema,
  data: z.string().min(1).max(MAX_BASE64_LENGTH),
});
export type TeamGoalImage = z.infer<typeof TeamGoalImageSchema>;

/** Stored form on the team record: a file the server wrote, never the base64 itself. */
export const TeamGoalImageRefSchema = z.strictObject({
  name: z.string().min(1).max(TEAM_GOAL_IMAGE_NAME_MAX),
  mimeType: TeamGoalImageMimeTypeSchema,
  /** Absolute path of the saved file on the team's host. */
  path: z.string().min(1).max(4096),
  bytes: z.number().int().positive().max(TEAM_GOAL_IMAGE_MAX_BYTES),
});
export type TeamGoalImageRef = z.infer<typeof TeamGoalImageRefSchema>;

export type TeamGoalImageProblem = "too-many" | "too-large" | "total-too-large" | "unsupported-type" | "invalid-data";

export function isTeamGoalImageMimeType(value: string): value is TeamGoalImageMimeType {
  return (TEAM_GOAL_IMAGE_MIME_TYPES as readonly string[]).includes(value);
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** Decoded byte length of strict base64, or null when it is not strict base64. */
export function base64ByteLength(data: string): number | null {
  if (data.length === 0 || data.length % 4 !== 0 || !BASE64.test(data)) return null;
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return (data.length / 4) * 3 - padding;
}

/** Checks one file before it is read (client) using the browser-reported type and size. */
export function checkTeamGoalImageFile(file: { type: string; size: number }): TeamGoalImageProblem | null {
  if (!isTeamGoalImageMimeType(file.type)) return "unsupported-type";
  if (file.size <= 0) return "invalid-data";
  if (file.size > TEAM_GOAL_IMAGE_MAX_BYTES) return "too-large";
  return null;
}

/** Checks a whole list (client before send, server again on receipt). First problem wins. */
export function checkTeamGoalImages(images: readonly { mimeType: string; data: string }[]): { problem: TeamGoalImageProblem; index: number } | null {
  if (images.length > TEAM_GOAL_IMAGE_MAX_COUNT) return { problem: "too-many", index: TEAM_GOAL_IMAGE_MAX_COUNT };
  let total = 0;
  for (const [index, image] of images.entries()) {
    if (!isTeamGoalImageMimeType(image.mimeType)) return { problem: "unsupported-type", index };
    const bytes = base64ByteLength(image.data);
    if (bytes === null || bytes === 0) return { problem: "invalid-data", index };
    if (bytes > TEAM_GOAL_IMAGE_MAX_BYTES) return { problem: "too-large", index };
    total += bytes;
    if (total > TEAM_GOAL_IMAGES_MAX_TOTAL_BYTES) return { problem: "total-too-large", index };
  }
  return null;
}
