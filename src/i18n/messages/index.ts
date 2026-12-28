import ptAiVisibility from "./pt-BR/aiVisibility.json";
import ptBackupSettings from "./pt-BR/backupSettings.json";
import ptBackups from "./pt-BR/backups.json";
import ptBlocks from "./pt-BR/blocks.json";
import ptClientArchives from "./pt-BR/clientArchives.json";
import ptCommon from "./pt-BR/common.json";
import ptCompanySettings from "./pt-BR/companySettings.json";
import ptContractorPanel from "./pt-BR/contractorPanel.json";
import ptFinance from "./pt-BR/finance.json";
import ptGoals from "./pt-BR/goals.json";
import ptInstaller from "./pt-BR/installer.json";
import ptJobs from "./pt-BR/jobs.json";
import ptMailing from "./pt-BR/mailing.json";
import ptMarketing from "./pt-BR/marketing.json";
import ptMeasurements from "./pt-BR/measurements.json";
import ptMetrics from "./pt-BR/metrics.json";
import ptOrders from "./pt-BR/orders.json";
import ptPartners from "./pt-BR/partners.json";
import ptPortfolio from "./pt-BR/portfolio.json";
import ptSocial from "./pt-BR/social.json";
import ptQuote from "./pt-BR/quote.json";
import ptReports from "./pt-BR/reports.json";
import ptServer from "./pt-BR/server.json";
import ptSettings from "./pt-BR/settings.json";
import ptShell from "./pt-BR/shell.json";
import ptStock from "./pt-BR/stock.json";
import ptTeam from "./pt-BR/team.json";
import ptUsersSettings from "./pt-BR/usersSettings.json";
import ptIntegrationSettings from "./pt-BR/integrationSettings.json";
import ptAuth from "./pt-BR/auth.json";
import ptPwa from "./pt-BR/pwa.json";
import ptAccount from "./pt-BR/account.json";
import ruAiVisibility from "./ru/aiVisibility.json";
import ruBackupSettings from "./ru/backupSettings.json";
import ruBackups from "./ru/backups.json";
import ruBlocks from "./ru/blocks.json";
import ruClientArchives from "./ru/clientArchives.json";
import ruCommon from "./ru/common.json";
import ruCompanySettings from "./ru/companySettings.json";
import ruContractorPanel from "./ru/contractorPanel.json";
import ruFinance from "./ru/finance.json";
import ruGoals from "./ru/goals.json";
import ruInstaller from "./ru/installer.json";
import ruJobs from "./ru/jobs.json";
import ruMailing from "./ru/mailing.json";
import ruMarketing from "./ru/marketing.json";
import ruMeasurements from "./ru/measurements.json";
import ruMetrics from "./ru/metrics.json";
import ruOrders from "./ru/orders.json";
import ruPartners from "./ru/partners.json";
import ruPortfolio from "./ru/portfolio.json";
import ruSocial from "./ru/social.json";
import ruQuote from "./ru/quote.json";
import ruReports from "./ru/reports.json";
import ruServer from "./ru/server.json";
import ruSettings from "./ru/settings.json";
import ruShell from "./ru/shell.json";
import ruStock from "./ru/stock.json";
import ruTeam from "./ru/team.json";
import ruUsersSettings from "./ru/usersSettings.json";
import ruIntegrationSettings from "./ru/integrationSettings.json";
import ruAuth from "./ru/auth.json";
import ruPwa from "./ru/pwa.json";
import ruAccount from "./ru/account.json";

/**
 * Message catalogs, one file per namespace and locale so that parallel screen
 * tasks do not edit the same file. A new screen adds its own
 * `<locale>/<namespace>.json` and spreads it here. `npm run i18n:check`
 * verifies that both locales have the same keys and that every key is used.
 * One namespace per line, so that parallel branches merge without conflicts.
 */
export const messages = {
  ru: {
    ...ruClientArchives,
    ...ruCommon,
    ...ruShell,
    ...ruBlocks,
    ...ruInstaller,
    ...ruQuote,
    ...ruOrders,
    ...ruGoals,
    ...ruMarketing,
    ...ruMeasurements,
    ...ruMetrics,
    ...ruAiVisibility,
    ...ruJobs,
    ...ruStock,
    ...ruFinance,
    ...ruReports,
    ...ruBackups,
    ...ruSettings,
    ...ruTeam,
    ...ruServer,
    ...ruBackupSettings,
    ...ruCompanySettings,
    ...ruMailing,
    ...ruUsersSettings,
    ...ruIntegrationSettings,
    ...ruPartners,
    ...ruPortfolio,
    ...ruSocial,
    ...ruContractorPanel,
    ...ruAuth,
    ...ruPwa,
    ...ruAccount,
  },
  "pt-BR": {
    ...ptClientArchives,
    ...ptCommon,
    ...ptShell,
    ...ptBlocks,
    ...ptInstaller,
    ...ptQuote,
    ...ptOrders,
    ...ptGoals,
    ...ptMarketing,
    ...ptMeasurements,
    ...ptMetrics,
    ...ptAiVisibility,
    ...ptJobs,
    ...ptStock,
    ...ptFinance,
    ...ptReports,
    ...ptBackups,
    ...ptSettings,
    ...ptTeam,
    ...ptServer,
    ...ptBackupSettings,
    ...ptCompanySettings,
    ...ptMailing,
    ...ptUsersSettings,
    ...ptIntegrationSettings,
    ...ptPartners,
    ...ptPortfolio,
    ...ptSocial,
    ...ptContractorPanel,
    ...ptAuth,
    ...ptPwa,
    ...ptAccount,
  },
};

export type Messages = (typeof messages)["ru"];
