import { describe, expect, it } from "vitest";
import { ForbiddenError, ValidationError } from "../errors.js";
import { world } from "../test-world.js";

/** The insider and limited are both members of the public project and may log and delete time there. */
describe("what someone made", () => {
  it("is theirs: time logged in another member's name, or someone else's entry changed, is refused", async () => {
    const w = await world();
    const { b, pub, insider, limited } = w;
    const log = (actorId: string, userId: string) => b.createTimeEntry({ actorId, projectId: pub, userId, activityId: "dev", hours: 1, spentOn: "2026-03-01" });
    await expect(log(limited.id, insider.id)).rejects.toBeInstanceOf(ForbiddenError);
    const theirs = await log(insider.id, insider.id);
    await expect(b.updateTimeEntry({ actorId: limited.id, timeEntryId: theirs.id, hours: 9 })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(b.deleteTimeEntry({ actorId: limited.id, timeEntryId: theirs.id })).rejects.toBeInstanceOf(ForbiddenError);
    await b.updateTimeEntry({ actorId: insider.id, timeEntryId: theirs.id, hours: 2 });
    await w.db.destroy();
  });

  it("may be made by an admin in a member's name, never in an outsider's", async () => {
    const w = await world();
    const { b, A, pub, insider, outsider } = w;
    const log = (userId: string) => b.createTimeEntry({ actorId: A, projectId: pub, userId, activityId: "dev", hours: 1, spentOn: "2026-03-01" });
    await log(insider.id);
    await expect(log(outsider.id)).rejects.toBeInstanceOf(ValidationError);
    await w.db.destroy();
  });

  it("is an attachment only its uploader or an admin deletes", async () => {
    const w = await world();
    const { b, A, insider, limited } = w;
    const file = { targetType: "issue" as const, targetId: w.ofLimited.id, filename: "a.txt", contentType: "text/plain", sizeBytes: 1, storageKey: "k" };
    const theirs = await b.createAttachment({ actorId: insider.id, ...file });
    await expect(b.deleteAttachment({ actorId: limited.id, attachmentId: theirs.id })).rejects.toBeInstanceOf(ForbiddenError);
    await b.deleteAttachment({ actorId: A, attachmentId: theirs.id });
    await w.db.destroy();
  });
});
