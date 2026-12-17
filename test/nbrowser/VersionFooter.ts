import { GristDeploymentType } from "app/common/gristUrls";
import * as gu from "test/nbrowser/gristUtils";
import { server, setupTestSuite } from "test/nbrowser/testUtils";
import * as testUtils from "test/server/testUtils";

import { assert, driver } from "mocha-webdriver";

describe("VersionFooter", function() {
  this.timeout("20s");
  const cleanup = setupTestSuite();

  let oldEnv: testUtils.EnvironmentSnapshot;
  let mainSession: gu.Session;
  let docId: string;

  before(async function() {
    oldEnv = new testUtils.EnvironmentSnapshot();
    mainSession = await gu.session().teamSite.user("user1").login();
    docId = await mainSession.tempNewDoc(cleanup, "VersionFooter.grist", { load: false });
  });

  after(async function() {
    oldEnv.restore();
    await server.restart();
  });

  afterEach(() => gu.checkForErrors());

  async function restartWithDeploymentType(deploymentType: GristDeploymentType) {
    process.env.GRIST_TEST_SERVER_DEPLOYMENT_TYPE = deploymentType;
    await server.restart();
    mainSession = await gu.session().teamSite.user("user1").login();
  }

  describe("in the community edition", function() {
    before(async function() {
      await restartWithDeploymentType("core");
    });

    it("omits the community banner from the doc page in both panel states", async function() {
      await mainSession.loadDoc(`/doc/${docId}`);
      await gu.toggleSidePanel("left", "open");
      assert.isFalse(await driver.find(".test-version-footer").isPresent());

      await gu.toggleSidePanel("left", "close");
      assert.isFalse(await driver.find(".test-version-footer").isPresent());
    });

    it("omits the community banner from the home page", async function() {
      await mainSession.loadDocMenu("/");
      assert.isFalse(await driver.find(".test-version-footer").isPresent());
    });
  });

  describe("in the full edition", function() {
    before(async function() {
      await restartWithDeploymentType("enterprise");
    });

    it("shows a plain version footer with a release notes link", async function() {
      await mainSession.loadDocMenu("/");
      assert.match(await driver.find(".test-version-footer").getText(), /^Grist v\d+\./);

      await driver.find(".test-version-footer").mouseMove();
      const popup = await driver.findWait(".test-version-footer-popup", 2000);
      assert.equal(await popup.find(".test-version-footer-popup-title").getText(), "Grist");
      const links = await popup.findAll(".test-version-footer-popup-link", l => l.getAttribute("href"));
      assert.lengthOf(links, 1);
      assert.match(links[0], /grist-core\/releases\/tag/);
    });
  });

  describe("on getgrist.com", function() {
    before(async function() {
      await restartWithDeploymentType("saas");
    });

    it("shows a plain version footer without links", async function() {
      await mainSession.loadDocMenu("/");
      assert.match(await driver.find(".test-version-footer").getText(), /^Grist v\d+\./);

      await driver.find(".test-version-footer").mouseMove();
      const popup = await driver.findWait(".test-version-footer-popup", 2000);
      assert.equal(await popup.find(".test-version-footer-popup-title").getText(), "Grist");
      assert.isFalse(await popup.find(".test-version-footer-popup-link").isPresent());
    });
  });
});
