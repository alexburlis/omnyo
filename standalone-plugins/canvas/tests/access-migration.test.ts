import { createHash } from "node:crypto";
import { createFakePluginHost, type FakePluginHost } from "@omnyo/plugin-sdk/testing";
import { afterEach, describe, expect, it } from "vitest";
import { canvasMigrations } from "../lib/storage";

const statementHashes = [
  "038f597800ccfaec840c1eb261c4f623524152b1c72717ba997b02945bfee5dc",
  "e43fbac1f938ed02639a9f110b1c8f25177fe0f6690a0f4acbf67817f4895aa9",
  "35297c497e1bc8523cae117b864c34613e365d193609b59e1017dfbe5441bed2",
  "7621ae96321e92b1c93edf75cef9852b1f9119d504bad1ecc718d7a23beb8f41",
  "99358b71200f3774f325d04cd99ff9999923ac8f621f64b8282fb2045b36a03e",
  "6613b2da5032857160029597a23ff54921149bb477a086691fda464b9acdb8ef",
  "225f798013b2f03c4943842bc149322ac737a59a2a65098286dcb758fdf134c2",
  "d0809375f55086aa2fcec02da1306d2aab535f75ed28f3ddc1f374ce47e35e24",
  "865bb7daf04e05af19435e1378e8b2103c3d818df0fd3f87a2a78c809201fafc",
  "e1dd42a8249a191b5c63858399c6e20bed58b3cab56df2674b2a25f9a237b908",
  "38c5690e178c0ffed09e5112e28bd692f7c8240a7d751901eafa7de74d401638",
  "fb191fa4e3d19a197d3983418fe667b73954c9f54742b4e07a7e21e793b88358",
  "a7cd040ebf7d882bc0221227b4f57789c99cbe05b3df00ff613448964eaa8c07",
  "2d8b8d7e2ba6af27ebb6e9d61253471c38bb3201bc25d4b0cbc135a152a100d3",
  "16658ebc12d0278f28711821035776c83aca9c7cbb6ec919e2da9865166bbd04",
  "d2ba3a44a64b9bccbe458243dc3b3bbb1631bd6c5bdd2d9ea269cc0c355c04be",
  "a9534c6a5aa5db1eef7663a4a75608ea44a398be0ef3db4313d83a962c1e5b0e",
  "d0e1ddb3a591608ad34aecb17d6851265a774a0ffe8160639724dd98aa076601",
  "92f117e2a3c8602672ccdc0e6a3735345648995db7a31b9d3fc9f7d86b0fb4c3",
  "72c97d249fa45416b5258a21b39b50091a6c8ff555041269ef37088a2d16daee",
  "84cd2b77eaee4b8199aa9c97d369122fcb9b8ac8b075b582b9b2794552c4264f",
  "456a4218620ec1c36fd6c81e9db2c59cb4181be80a280a2af6d898489deaf873",
  "174f5c3d0ecbf71e9ffad608e90d92dfe965135ccc053d325f199a1b860cd11b",
  "df594bba8f00f18e86d975c117cad999cdbe16cdd39b8b865a9e9a38915220f5",
  "6c227610e308a263924ab10755af408c8eb1344abf61aae0b2cd5aeba18087bc",
  "a27f8e9162f8162920428839fe2a881cbc350f9957f7ee8a1c0607386c1459a7",
  "9675e4f944c3bddf216b6e8a6398bba6436140df4992122f7fd9d53a00bc9146",
  "27e5f6d4af8e7158907b1bc356ea10c8a71efea3bbdb8264ae5360f07f771c04",
  "7e4ca46763939f6354d4af21a0a149cd4fa735c5d10a85fa2ce644789c6bd509",
  "f4b8c506fe4d3773b7b568bf978acb027ac040bb663e7c9d6fcb3c162ded2e28",
  "f9dc1e46613df72d7217dc3a814f867d5dda79112033906b48e55914225574c8",
  "23bc5bec3a74030974edcb19b61434bdac87376a85bb47a9365c8f996300a4c4",
  "90d65ec8dda90f519c65618995d19a06adebc7a03ec4bbffbd4ad7f14f8ab7b8",
  "43ae0a8a5c9147f1a2f2dad2066604afa1607045bc53c79ab703322833363489",
  "27214687592ac7076bab2f2904092358e6c0083e41c194a81ba56d1a4c068f48",
  "a7a54a8f27f866120df3132d040f0e95fc89cf2f999f957b6ca48fea53b2dac1",
  "fc81a2e1003cfc06ee661b183d13d3964489c00ab076b7662c9bae69ea9ef0dc",
  "acb9bd32893b40aeb4710605776869dd86266b9f7c866186b508d26ed6462d15",
  "e1b0466dc419e3d8edadbef0d0c26f3d4d759373cf2cde0f06831db6e6fcae97",
  "46c06371d2d40a42b772820aa472d6799689cb98327452f94fdfec076845d58c",
  "ec9984d7d13bba32044b01d5452f61847f5a325adeca3d7c85555cf1e326cd85",
  "3700b0f89e5324c1f2fd9d62623e9eb4db668c71aaef5d90c47bb57960f001d8",
  "d12e83649ef313e83ca78517341ce77c2a26d9364be23273201b1ca854bb9326",
  "10974164eca9d31357925f50fdf51081310b486a09120134d846a891f176109d",
  "899fe53745074c3e1d8ed1c8ab609c448a52de89cd5d3e7890f83bc33e98e9b6",
  "a03c7474f1d8bdd21aebccf21039515b1e13812a14fe8414c9aa66614643710f",
  "ffaeb3226d38a3d6821eded979352e05fd8ae0fefb851ff7fffb3dae1092958b",
  "76bf394a19ac6de1b09f9efb7bdd7efb92620e9e3bf440c1e0fc43e3a5ca2fd2",
  "14bdc098a90b868ea10599a7ab68065d4919efa8c35bd14377ed4c06e729b709",
  "b56a64b47617b0a003b00051e0e18108b17154f1b8a21d44d10d894a2474069f",
  "1508bc0e7e58ade4f636b1f3e14f9c5927521f3767db602af78457c6c1c460fd",
  "1b3290a476401d006ae46fd275c2190e7449f34d75fdd593ea32585f5db9c97e",
  "7af7fa4ffb45d85d104b13b4d1febe252b6d249fa97646557f1c8112b12d7ef9",
  "32d706e3e3876eb64583283ebc83150394a52dd812093cb9619b28f8bee09957",
  "98a8fbe19b6f2f6c54312d4bbab3f7d94f78ff54d1a064c48c78fbd153c17bd3",
  "a7da92d34fb7053f46ee5e672eef1704e88db81c16d1533a277e447ad98999cb",
  "474c55eb7d2d389dc123f5b58bb444c4c4542fd44d748ee14cb040ee882ef71f",
  "a12fab139cd8ab722a19901e3a2e7fb3825608ceed87b4b57c8c7891919cfe93",
  "df79d89a4ca1490a654bdd37d91d93509406034df3966cacab8e39af818769e0",
  "0d45683c989494827f1b586fd35f18985ba60f84d1acff65594b3a108da7dd67",
  "04453fb77a00ffc45df8bc7173cb5fb8ab086ca7fdfbcb967503051c6d4af8d5",
];

const hosts: FakePluginHost[] = [];

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.harness.dispose()));
});

function fixture(statements = canvasMigrations) {
  const host = createFakePluginHost({ pluginId: "canvas" });
  hosts.push(host);
  const db = host.api.storage.database();
  host.api.storage.migrate(db, statements);

  return { ...host, db };
}

const legacyInsert =
  "INSERT OR IGNORE INTO canvas_projects(project_id,created_at,home_view_id) VALUES(?,?,?)";

const legacySelect =
  "SELECT project_id,created_at,revision,home_view_id,archived_at FROM canvas_projects ORDER BY project_id";

const accessSelect =
  "SELECT project_id,owner_user_id,visibility,team_level FROM canvas_projects ORDER BY project_id";

const defaults = { owner_user_id: "local-owner", visibility: "private", team_level: "edit" };

describe("Canvas access migrations", () => {
  it("pins the original statements and exact appended sharing migrations", () => {
    expect(canvasMigrations).toHaveLength(61);

    const hashes = canvasMigrations.map((statement) =>
      createHash("sha256").update(statement).digest("hex"),
    );

    expect(hashes.slice(0, 40)).toEqual(statementHashes.slice(0, 40));
    expect(hashes.slice(40)).toEqual(statementHashes.slice(40));
  });
  it("creates access columns, membership and indexes with the real SDK runner", () => {
    const { db } = fixture();
    expect(db.prepare("PRAGMA table_info(canvas_projects)").all()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "owner_user_id", notnull: 1, dflt_value: "'local-owner'" }),
        expect.objectContaining({ name: "visibility", notnull: 1, dflt_value: "'private'" }),
        expect.objectContaining({ name: "team_level", notnull: 1, dflt_value: "'edit'" }),
      ]),
    );
    expect(
      db
        .prepare<[], { name: string }>("PRAGMA table_info(canvas_members)")
        .all()
        .map((row) => row.name),
    ).toEqual(["project_id", "user_id", "level", "created_at", "membership_generation"]);
    expect(
      db
        .prepare(
          "SELECT name,tbl_name FROM sqlite_master WHERE type='index' AND name IN ('canvas_members_user','canvas_projects_owner','nodes_asset') ORDER BY name",
        )
        .all(),
    ).toEqual([
      { name: "canvas_members_user", tbl_name: "canvas_members" },
      { name: "canvas_projects_owner", tbl_name: "canvas_projects" },
      { name: "nodes_asset", tbl_name: "nodes" },
    ]);
    db.prepare(legacyInsert).run("fresh", 1, "home");
    expect(db.prepare(accessSelect).all()).toEqual([{ project_id: "fresh", ...defaults }]);
    expect(
      db.prepare("SELECT id,statement_hash FROM _plugin_migrations ORDER BY id").all(),
    ).toEqual(statementHashes.map((statement_hash, id) => ({ id, statement_hash })));
  });
  it("backfills every old row without changing project data", () => {
    const { api, db } = fixture(canvasMigrations.slice(0, 40));
    db.prepare(legacyInsert).run("active", 10, "home-active");
    db.prepare(legacyInsert).run("archived", 20, "home-archived");
    db.prepare(
      "UPDATE canvas_projects SET revision=8,archived_at=30 WHERE project_id='archived'",
    ).run();
    const before = db.prepare(legacySelect).all();
    expect(before).toHaveLength(2);
    api.storage.migrate(db, canvasMigrations);
    expect(db.prepare(accessSelect).all()).toEqual([
      { project_id: "active", ...defaults },
      { project_id: "archived", ...defaults },
    ]);
    expect(db.prepare(legacySelect).all()).toEqual(before);
  });
  it("accepts rollback and runs START insert and explicit select shapes", () => {
    const { api, db } = fixture();
    db.prepare(legacyInsert).run("before", 100, "before-home");
    db.prepare(
      "UPDATE canvas_projects SET visibility='people',team_level='view' WHERE project_id='before'",
    ).run();
    db.prepare(
      "INSERT INTO canvas_members(project_id,user_id,level,created_at) VALUES(?,?,?,?)",
    ).run("before", "u_priya", "edit", 200);
    expect(() => api.storage.migrate(db, canvasMigrations.slice(0, 40))).not.toThrow();
    expect(db.prepare("SELECT id FROM _plugin_migrations").all()).toHaveLength(61);
    expect(
      db
        .prepare("SELECT revision,home_view_id,archived_at FROM canvas_projects WHERE project_id=?")
        .get("before"),
    ).toEqual({ revision: 0, home_view_id: "before-home", archived_at: null });
    db.prepare(legacyInsert).run("after", 300, "after-home");
    db.prepare(legacyInsert).run("before", 999, "ignored-home");
    expect(db.prepare(legacySelect).all()).toEqual([
      {
        project_id: "after",
        created_at: 300,
        revision: 0,
        home_view_id: "after-home",
        archived_at: null,
      },
      {
        project_id: "before",
        created_at: 100,
        revision: 0,
        home_view_id: "before-home",
        archived_at: null,
      },
    ]);
    expect(db.prepare(accessSelect).all()).toEqual([
      { project_id: "after", ...defaults },
      {
        project_id: "before",
        owner_user_id: "local-owner",
        visibility: "people",
        team_level: "view",
      },
    ]);
    expect(
      db.prepare("SELECT user_id,level FROM canvas_members WHERE project_id='before'").all(),
    ).toEqual([{ user_id: "u_priya", level: "edit" }]);
  });
  it("reapplies the full list without resetting the ledger or sharing state", () => {
    const { api, db } = fixture();
    db.prepare(legacyInsert).run("project", 1, "home");
    db.prepare("UPDATE canvas_projects SET visibility='team',team_level='view'").run();
    const before = db.prepare("SELECT * FROM _plugin_migrations ORDER BY id").all();
    api.storage.migrate(db, canvasMigrations);
    api.storage.migrate(db, canvasMigrations);
    expect(db.prepare("SELECT * FROM _plugin_migrations ORDER BY id").all()).toEqual(before);
    expect(db.prepare(accessSelect).all()).toEqual([
      {
        project_id: "project",
        owner_user_id: "local-owner",
        visibility: "team",
        team_level: "view",
      },
    ]);
  });
  it("constrains access levels and member uniqueness while allowing future visibility values", () => {
    const { db } = fixture();
    db.prepare(legacyInsert).run("project", 1, "home");
    expect(() => db.prepare("UPDATE canvas_projects SET team_level='admin'").run()).toThrow(
      /CHECK constraint/,
    );
    expect(() =>
      db.prepare("UPDATE canvas_projects SET visibility='future-tier'").run(),
    ).not.toThrow();

    const insert = db.prepare(
      "INSERT INTO canvas_members(project_id,user_id,level,created_at) VALUES(?,?,?,?)",
    );

    expect(() => insert.run("project", "u_priya", "admin", 1)).toThrow(/CHECK constraint/);
    insert.run("project", "u_priya", "view", 1);
    expect(() => insert.run("project", "u_priya", "edit", 2)).toThrow(/UNIQUE constraint/);
  });
});
