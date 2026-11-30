import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import en from "./en.json";

// English only for now. Keys are "<area>.<key>"; every UI string goes through this catalog.
void i18n.use(initReactI18next).init({
  lng: "en",
  fallbackLng: "en",
  resources: { en: { translation: en } },
  returnNull: false,
  interpolation: { escapeValue: false }, // React already escapes
});

export default i18n;
