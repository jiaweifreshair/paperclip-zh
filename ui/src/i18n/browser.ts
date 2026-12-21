// First import in main.tsx, before any route evaluates its menu constants.
import { i18n } from "./index";
import { initializeLanguage } from "./workbench";

void i18n.changeLanguage(initializeLanguage());
