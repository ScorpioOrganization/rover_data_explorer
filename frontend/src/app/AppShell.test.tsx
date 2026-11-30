import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import en from "../i18n/en.json";
import { AppShell } from "./AppShell";

function stubFetch(impl: () => Promise<Response>) {
  vi.stubGlobal("fetch", vi.fn(impl));
}

describe("AppShell", () => {
  it("renders the app title from the English catalog", async () => {
    stubFetch(() => Promise.resolve(Response.json({ status: "ok", version: "0.1.0" })));
    render(<AppShell />);
    expect(screen.getByRole("heading", { name: en.app.title })).toBeInTheDocument();
    expect(await screen.findByText("Server 0.1.0")).toBeInTheDocument();
  });

  it("shows the server version from /api/v1/health", async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(Response.json({ status: "ok", version: "0.1.0" })),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(<AppShell />);
    expect(await screen.findByText("Server 0.1.0")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/health");
  });

  it("says the server is unreachable when health fails", async () => {
    stubFetch(() => Promise.reject(new TypeError("network down")));
    render(<AppShell />);
    expect(await screen.findByText(en.app.serverUnreachable)).toBeInTheDocument();
  });
});
