# Walknorth Sheets local preview

Build with Node 22 and Yarn Classic. Start a fresh BicDB instance on loopback using the BicDB CLI.

```sh
mkdir -p .walknorth-local
bicdb serve .walknorth-local/bicdb --host 127.0.0.1 --port 55486
```

In a second terminal, build and start Grist Community Edition.

```sh
GRIST_EDITION=community yarn install --frozen-lockfile
make -C sandbox/pyodide setup
yarn build:prod
./walknorth-preview.sh
```

Open [Walknorth Sheets](http://127.0.0.1:8493/login). The loopback preview signs the browser in as Grist's local demo user. The formula engine runs in Grist's Deno/Pyodide sandbox.

Set `GRIST_BICDB_URL` to connect to a different BicDB instance. Grist creates the snapshot tables on startup. It writes versioned workbook content and snapshot metadata to BicDB over PostgreSQL wire, and can reopen a workbook from that store when the local working copy is missing. Individual unsnapshotted edits live in the local working copy until the next upload. Grist's workspace and account metadata use the local SQLite home database. BicDB 1.0.651 cannot currently run the home database's TypeORM migrations.

The preview stores the local working copies and home database under `.walknorth-local`. The workbook snapshots preserve the portable SQLite-based `.grist` format, including attachments stored in the workbook.
