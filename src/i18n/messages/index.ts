import ptBlocks from "./pt-BR/blocks.json";
import ptCommon from "./pt-BR/common.json";
import ptGoals from "./pt-BR/goals.json";
import ptShell from "./pt-BR/shell.json";
import ruBlocks from "./ru/blocks.json";
import ruCommon from "./ru/common.json";
import ruGoals from "./ru/goals.json";
import ruShell from "./ru/shell.json";

/**
 * Message catalogs, one file per namespace and locale so that parallel screen
 * tasks do not edit the same file. A new screen adds its own
 * `<locale>/<namespace>.json` and spreads it here. `npm run i18n:check`
 * verifies that both locales have the same keys and that every key is used.
 */
export const messages = {
  ru: { ...ruCommon, ...ruShell, ...ruBlocks, ...ruGoals },
  "pt-BR": { ...ptCommon, ...ptShell, ...ptBlocks, ...ptGoals },
};

export type Messages = (typeof messages)["ru"];
