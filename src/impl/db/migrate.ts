import type { Kysely } from "kysely";
import { Migrator, type Migration, type MigrationProvider } from "kysely/migration";
import * as init0001 from "./migrations/0001_init.js";
import * as issues0002 from "./migrations/0002_issues.js";
import * as planning0003 from "./migrations/0003_planning.js";
import * as time0004 from "./migrations/0004_time.js";
import * as notifications0005 from "./migrations/0005_notifications.js";
import * as credentials0006 from "./migrations/0006_user_credentials.js";
import * as workspace0007 from "./migrations/0007_workspace.js";
import * as changeEvents0008 from "./migrations/0008_change_events.js";
import * as customFields0009 from "./migrations/0009_custom_fields.js";
import * as indexes0010 from "./migrations/0010_indexes.js";
import * as credentialScope0011 from "./migrations/0011_credential_scope.js";
import * as userLoginUnique0012 from "./migrations/0012_user_login_unique.js";
import * as projectCoc0013 from "./migrations/0013_project_code_of_conduct.js";
import * as completeHistory0014 from "./migrations/0014_complete_issue_history.js";
import * as foreignKeys0015 from "./migrations/0015_foreign_keys.js";
import * as idLists0016 from "./migrations/0016_id_lists.js";
import * as mirrors0017 from "./migrations/0017_mirrors.js";
import * as githubImport0018 from "./migrations/0018_github_import_to_mirror.js";
import * as externalLabels0019 from "./migrations/0019_external_labels_milestones.js";
import * as activitySequence0020 from "./migrations/0020_activity_sequence.js";

/** All migrations in order, keyed by a sortable name. */
const MIGRATIONS: Record<string, Migration> = {
  "0001_init": init0001,
  "0002_issues": issues0002,
  "0003_planning": planning0003,
  "0004_time": time0004,
  "0005_notifications": notifications0005,
  "0006_user_credentials": credentials0006,
  "0007_workspace": workspace0007,
  "0008_change_events": changeEvents0008,
  "0009_custom_fields": customFields0009,
  "0010_indexes": indexes0010,
  "0011_credential_scope": credentialScope0011,
  "0012_user_login_unique": userLoginUnique0012,
  "0013_project_code_of_conduct": projectCoc0013,
  "0014_complete_issue_history": completeHistory0014,
  "0015_foreign_keys": foreignKeys0015,
  "0016_id_lists": idLists0016,
  "0017_mirrors": mirrors0017,
  "0018_github_import_to_mirror": githubImport0018,
  "0019_external_labels_milestones": externalLabels0019,
  "0020_activity_sequence": activitySequence0020,
};

class StaticMigrationProvider implements MigrationProvider {
  async getMigrations(): Promise<Record<string, Migration>> {
    return MIGRATIONS;
  }
}

export const migratorFor = (db: Kysely<any>): Migrator => new Migrator({ db, provider: new StaticMigrationProvider() });

/** Apply all pending migrations. Throws on the first failure. */
export async function migrateToLatest(db: Kysely<any>): Promise<void> {
  const { error } = await migratorFor(db).migrateToLatest();
  if (error) throw error instanceof Error ? error : new Error(String(error));
}
