import { beforeEach, expect, it, vi } from "vitest";
import { FakeSocket } from "../../test/fakeSocket";
import { mockFetch } from "../../test/fetchMock";
import { ingestToEnd } from "./ingestToEnd";

beforeEach(() => FakeSocket.install());

it("does not start an ingest when the signal is aborted already", async () => {
  mockFetch({});
  const start = vi.fn(async () => {});
  await expect(ingestToEnd("a-1", AbortSignal.abort(), start)).resolves.toBeUndefined();
  expect(start).not.toHaveBeenCalled();
  expect(FakeSocket.instances).toHaveLength(0);
});
