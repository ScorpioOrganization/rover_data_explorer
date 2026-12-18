import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./app/plugins";
import { Shell } from "./app/shell/Shell";
import "./app/theme.css";
import { mountToasts } from "./app/ui/Toast";
import { queryClient } from "./data/queryClient";
import "./i18n";

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root element");

// the toast region exists, empty, before the first toast (screen readers read what is added)
mountToasts();

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <Shell />
    </QueryClientProvider>
  </StrictMode>,
);
