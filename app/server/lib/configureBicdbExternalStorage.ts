import { appSettings } from "app/server/lib/AppSettings";
import { BicdbExternalStorage } from "app/server/lib/BicdbExternalStorage";
import { wrapWithKeyMappedStorage } from "app/server/lib/ExternalStorage";
import { ICreateStorageOptions } from "app/server/lib/ICreate";

export function getBicdbStorageOption(): ICreateStorageOptions {
  return {
    name: "bicdb",
    check: () => Boolean(getConnectionString()),
    checkBackend: async () => {
      const connectionString = getConnectionString();
      if (!connectionString) { return; }
      const store = new BicdbExternalStorage(connectionString);
      try {
        await store.initialize();
      } finally {
        await store.close();
      }
    },
    create: (purpose, extraPrefix) => {
      const connectionString = getConnectionString();
      if (!connectionString || purpose === "attachments") { return undefined; }
      return wrapWithKeyMappedStorage(new BicdbExternalStorage(connectionString), {
        basePrefix: "docs/",
        extraPrefix,
        purpose,
      });
    },
  };
}

function getConnectionString(): string | undefined {
  const settings = appSettings.section("externalStorage").section("bicdb");
  const connectionString = settings.flag("connectionString").readString({
    envVar: "GRIST_BICDB_URL",
    censor: true,
  });
  if (connectionString) {
    settings.flag("url").set("bicdb://snapshots");
    settings.flag("active").set(true);
  }
  return connectionString;
}
