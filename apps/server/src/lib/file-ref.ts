import { z } from "zod";

/** A file or folder of a location, as a request or a task names it. */
export const fileRefSchema = z.object({ rootSlug: z.string().min(1), path: z.string().min(1) });
