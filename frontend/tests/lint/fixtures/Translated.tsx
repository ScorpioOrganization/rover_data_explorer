import { useTranslation } from "react-i18next";

export function Translated() {
  const { t } = useTranslation();
  return <h1>{t("app.title")}</h1>;
}
