import { z } from "zod";
import { taskInputSchema, transferCheckSchema } from "../services/task.service.js";
import { idParams } from "./schemas.js";
import { signedIn } from "./guards.js";
import { fileRefSchema } from "../lib/file-ref.js";

export const register = signedIn((app, s) => {
  app.get("/api/tasks", async (request) => s.queue.list(request.actor));
  app.post("/api/tasks", async (request) => s.tasks.create(request.actor, taskInputSchema.parse(request.body)));
  app.post("/api/tasks/conflicts", async (request) => s.tasks.transferConflicts(request.actor, transferCheckSchema.parse(request.body)));
  app.delete("/api/tasks", async (request) => s.queue.clearFinished(request.actor));
  app.get("/api/tasks/:id", async (request) => s.queue.getForActor(request.actor, idParams.parse(request.params).id));
  app.post("/api/tasks/:id/cancel", async (request) => s.queue.cancel(request.actor, idParams.parse(request.params).id));
  app.post("/api/tasks/:id/retry", async (request) => s.tasks.retry(request.actor, idParams.parse(request.params).id, [s.sync, s.convertJobs]));
  app.post("/api/tasks/:id/pause", async (request) => s.queue.pause(request.actor, idParams.parse(request.params).id));
  app.post("/api/tasks/:id/resume", async (request) => s.queue.resume(request.actor, idParams.parse(request.params).id));

  app.get("/api/trash", async (request) => s.trash.list(request.actor));
  app.delete("/api/trash", async (request) => s.tasks.emptyTrash(request.actor));
  app.post("/api/trash/cost", async (request) => s.trash.cost(request.actor, z.object({ sources: z.array(fileRefSchema) }).parse(request.body).sources));
  app.post("/api/trash/:id/restore", async (request) => {
    const params = idParams.parse(request.params);
    return s.tasks.createRestoreTrash(request.actor, params.id);
  });

  app.get("/api/shelves", async (request) => s.shelves.list(request.actor));
  app.post("/api/shelves", async (request) => {
    const body = z.object({ name: z.string().min(1).max(120) }).parse(request.body);
    return s.shelves.create(request.actor, body.name);
  });
  app.post("/api/shelves/:id/items", async (request) => {
    const params = idParams.parse(request.params);
    const body = fileRefSchema.parse(request.body);
    return s.shelves.addItem(request.actor, params.id, body.rootSlug, body.path);
  });
  app.delete("/api/shelves/:id/items/:itemId", async (request) => {
    const params = z.object({ id: z.string(), itemId: z.string() }).parse(request.params);
    s.shelves.removeItem(request.actor, params.id, params.itemId);
    return { ok: true };
  });
  app.post("/api/shelves/:id/tasks", async (request) => {
    const { actor } = request;
    const params = idParams.parse(request.params);
    const body = z.object({
      type: z.enum(["copy", "move", "compress"]),
      destination: fileRefSchema,
      options: taskInputSchema.shape.options
    }).parse(request.body);
    return s.tasks.create(actor, {
      type: body.type,
      sources: s.shelves.sourcesForTask(actor, params.id),
      destination: body.destination,
      options: body.options
    });
  });
});
