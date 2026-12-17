import { makeT } from "app/client/lib/localization";
import { hoverTooltip } from "app/client/ui/tooltips";
import { testId, vars } from "app/client/ui2018/cssVars";
import { colorIcon } from "app/client/ui2018/icons";
import { cssLink } from "app/client/ui2018/links";
import { commonUrls, isFullEditionDeployment } from "app/common/gristUrls";
import { components } from "app/common/ThemePrefs";
import { getGristConfig } from "app/common/urlUtils";
import * as version from "app/common/version";

import { dom, DomContents, Observable, styled } from "grainjs";

const t = makeT("VersionFooter");

/**
 * Shows the version footer in full editions.
 */
export function createVersionFooter(panelOpen: Observable<boolean>): DomContents {
  const { deploymentType } = getGristConfig();
  if (!isFullEditionDeployment(deploymentType)) { return null; }

  // Show the version without any build suffix. (The hover popup shows the full version.)
  const shortVersion = version.version.split("-")[0];

  return cssVersionFooter(
    cssVersionFooter.cls("-collapsed", use => !use(panelOpen)),
    cssLogo("GristLogo"),
    cssFooterText(
      cssFooterTitle("Grist ", cssFooterVersion(`v${shortVersion}`)),
    ),
    hoverTooltip(() => buildVersionPopup(), {
      closeDelay: 220,
      placement: "top-start",
      cssClass: cssVersionPopup.className,
    }),
    testId("version-footer"),
  );
}

function buildVersionPopup(): DomContents {
  const { deploymentType } = getGristConfig();

  // Cast version.gitcommit since, depending on how Grist is compiled, tsc may believe it to be
  // a constant and believe that testing it is unnecessary.
  const fullVersion = version.version +
    ((version.gitcommit as string) !== "unknown" ? ` (${version.gitcommit})` : "");

  return dom("div",
    cssPopupTitle("Grist", testId("version-footer-popup-title")),
    cssPopupVersion(
      t("Version {{- version}}", { version: fullVersion }),
      testId("version-footer-popup-version"),
    ),
    deploymentType === "enterprise" ? cssPopupLinks(buildReleaseNotesLink()) : null,
    testId("version-footer-popup"),
  );
}

function buildReleaseNotesLink(): DomContents {
  return cssPopupLink(
    t("Release notes") + " →",
    {
      href: `${commonUrls.githubGristCore}/releases/tag/v${version.version}`,
      target: "_blank",
      rel: "noopener noreferrer",
    },
    testId("version-footer-popup-link"),
  );
}

const cssVersionFooter = styled("div", `
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: auto;
  padding: 8px 16px 8px 24px;
  border-top: 1px solid ${components.pagePanelsBorder};
  cursor: default;

  &-collapsed {
    padding: 8px 0;
    justify-content: center;
  }
`);

const cssLogo = styled(colorIcon, `
  flex: none;
  width: 16px;
  height: 16px;
`);

const cssFooterText = styled("div", `
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;

  .${cssVersionFooter.className}-collapsed & {
    display: none;
  }
`);

const cssFooterTitle = styled("span", `
  font-size: ${vars.smallFontSize};
  font-weight: 600;
  color: ${components.mediumText};
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
`);

const cssFooterVersion = styled("span", `
  font-weight: 400;
  color: ${components.lightText};
`);

const cssVersionPopup = styled("div", `
  width: 250px;
  padding: 12px 14px;
  text-align: left;
  background-color: ${components.popupBg};
  color: ${components.text};
  font-family: ${vars.fontFamily};
  font-size: ${vars.smallFontSize};
  border: 1px solid ${components.menuBorder};
  border-radius: 6px;
  box-shadow: 0 2px 20px 0 ${components.menuShadow};
`);

const cssPopupTitle = styled("div", `
  font-size: ${vars.mediumFontSize};
  font-weight: 600;
  color: ${components.darkText};
`);

const cssPopupVersion = styled("div", `
  font-size: ${vars.xsmallFontSize};
  color: ${components.lightText};
  margin-top: 2px;
  word-break: break-all;
`);

const cssPopupLinks = styled("div", `
  display: flex;
  flex-direction: column;
  gap: 8px;
  align-items: flex-start;
  margin-top: 8px;
`);

const cssPopupLink = styled(cssLink, `
  font-size: ${vars.smallFontSize};
  font-weight: 600;
`);
