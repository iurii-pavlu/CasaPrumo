/**
 * What Reports reads (B-06c): the records the report builder sums (Orders,
 * Finance, Team, Marketing campaigns), loaded on the server from a repository
 * and handed to the screen and the print page through `ReportsDataProvider`.
 * The journal and backups tab moves with B-39 and AI usage with Phase E, so
 * they stay on the demo set until then.
 */
import type { ReportSources } from "./builder-logic";

export type ReportsData = ReportSources;
