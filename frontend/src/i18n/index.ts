import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { englishCatalog } from "./catalog";

// English only for now. Keys are "<area>.<key>"; every UI string goes through this catalog:
// src/i18n/en.json merged with the area files src/i18n/en/<area>.json (see catalog.ts).
void i18n.use(initReactI18next).init({
  lng: "en",
  fallbackLng: "en",
  resources: { en: { translation: englishCatalog() } },
  returnNull: false,
  interpolation: { escapeValue: false }, // React already escapes
});

export default i18n;
