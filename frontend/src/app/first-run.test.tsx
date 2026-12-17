import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import "./plugins";
import { hasSeenTour, markTourSeen } from "../help/firstRun";
import { useHelpStore } from "../help/store";
import { sendIngestEvent } from "../test/fakeSocket";
import { OTHER, SAMPLE, openPicker, openWorkspace, resetApp, server } from "../test/appHarness";
import { useWorkspaceStore } from "./stores/workspaceStore";

beforeEach(resetApp);

const TOUR = "Open the sample session and take the tour";
const card = () => screen.queryByRole("region", { name: "Welcome to Rover Data Explorer" });
const atSample = () => expect(window.location.hash).toBe(`#/session/${SAMPLE}`);

describe("first run", () => {
  it("shows the welcome card with the sample session", async () => {
    await openPicker();
    const welcome = card() as HTMLElement;
    expect(within(welcome).getByText("synthetic sample")).toBeInTheDocument();
    expect(within(welcome).getByRole("button", { name: TOUR })).toBeInTheDocument();
  });

  it("opening the sample starts the tour", async () => {
    await openPicker();
    fireEvent.click(screen.getByRole("button", { name: TOUR }));
    await waitFor(atSample);
    expect(await screen.findByText("1 / 7")).toBeInTheDocument();
    expect(server.ingests).toEqual([]);
  });

  it("ingests the sample first when it is not ingested, then opens it", async () => {
    server.sampleStatus = { type: "not_ingested" };
    await openPicker();
    fireEvent.click(screen.getByRole("button", { name: TOUR }));
    fireEvent.click(screen.getByRole("button", { name: TOUR }));
    await waitFor(() => expect(server.ingests).toEqual([SAMPLE]));
    expect(useHelpStore.getState().tourStep).toBeNull();
    server.sampleStatus = { type: "ingested" };
    sendIngestEvent(SAMPLE, { type: "finished", ok: true });
    await waitFor(atSample);
    expect(useHelpStore.getState().tourStep).toBe(0);
  });

  it("a failed ingest of the sample says so and starts no tour", async () => {
    server.sampleStatus = { type: "not_ingested" };
    await openPicker();
    fireEvent.click(screen.getByRole("button", { name: TOUR }));
    await waitFor(() => expect(server.ingests).toEqual([SAMPLE]));
    server.sampleStatus = { type: "failed", code: "ingest_corrupt", reason: "x" };
    sendIngestEvent(SAMPLE, { type: "finished", ok: false });
    expect(await screen.findByText(/The sample session could not be opened/)).toBeInTheDocument();
    expect(window.location.hash).toBe("#/sessions");
    expect(useHelpStore.getState().tourStep).toBeNull();
  });

  it("does not pull the user out of another session opened meanwhile", async () => {
    server.sampleStatus = { type: "not_ingested" };
    await openPicker();
    fireEvent.click(screen.getByRole("button", { name: TOUR }));
    await waitFor(() => expect(server.ingests).toEqual([SAMPLE]));
    await openWorkspace();
    server.sampleStatus = { type: "ingested" };
    sendIngestEvent(SAMPLE, { type: "finished", ok: true });
    await new Promise((r) => setTimeout(r, 50));
    expect(window.location.hash).toBe(`#/session/${OTHER}`);
    expect(useHelpStore.getState().tourStep).toBeNull();
  });

  it("Skip hides the card for good", async () => {
    await openPicker();
    fireEvent.click(within(card() as HTMLElement).getByRole("button", { name: "Skip" }));
    expect(card()).toBeNull();
    expect(hasSeenTour()).toBe(true);
  });

  it("after the first run the sample button only opens the sample", async () => {
    markTourSeen();
    await openPicker();
    expect(card()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open sample session" }));
    await waitFor(atSample);
    expect(useHelpStore.getState().tourStep).toBeNull();
  });

  it("lists the sample session with the synthetic badge", async () => {
    markTourSeen();
    await openPicker();
    const row = (name: string) => screen.getByText(name).closest("tr") as HTMLElement;
    expect(within(row("sample_drive")).getByText("synthetic sample")).toBeInTheDocument();
    expect(within(row("drive_shell")).queryByText("synthetic sample")).toBeNull();
  });

  it("no sample configured hides the sample button, the card starts the tour here", async () => {
    server.sample = false;
    await openPicker();
    expect(screen.queryByRole("button", { name: "Open sample session" })).toBeNull();
    expect(screen.queryByRole("button", { name: TOUR })).toBeNull();
    fireEvent.click(within(card() as HTMLElement).getByRole("button", { name: "Take the tour" }));
    expect(await screen.findByText("1 / 7")).toBeInTheDocument();
    expect(window.location.hash).toBe("#/sessions");
  });

  it("empty workspace shows the start panel", async () => {
    await openWorkspace();
    await screen.findByText(/No views yet/);
    const panel = document.querySelector<HTMLElement>(".rde-empty-hint") as HTMLElement;
    const button = (name: string) => within(panel).getByRole("button", { name });
    expect(await within(panel).findByText("2 views")).toBeInTheDocument();
    expect(within(panel).getByText("1 view left out")).toBeInTheDocument();
    // the reasons are for the dialog
    expect(within(panel).queryByText(/No topic for/)).toBeNull();
    for (const name of ["Guided setup", "Empty view", "Take the tour"]) button(name);
    fireEvent.click(button("Apply Radio coverage"));
    expect(Object.keys(useWorkspaceStore.getState().views)).toEqual(["v_heat", "v_ping"]);
    expect(document.querySelector(".rde-empty-hint")).toBeNull();
  });

  it("the start panel waits for the saved workspace", async () => {
    server.holdWorkspace();
    await openWorkspace();
    expect(document.querySelector(".rde-empty-hint")).toBeNull();
    expect(server.binds).toEqual([]);
    server.releaseWorkspace();
    expect(await screen.findByText(/No views yet/)).toBeInTheDocument();
  });
});
