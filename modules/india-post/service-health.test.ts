import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkIndiaPostHealth,
  indiaPostAnswers,
  loadIndiaPostNotice,
  nextServiceHealth,
  serviceNotice,
  type ServiceHealthRow,
} from "@/modules/india-post/service-health";

const START = Date.parse("2026-12-25T00:45:00.000Z");
const MINUTE = 60_000;
const at = (minutes: number) => new Date(START + minutes * MINUTE);
const iso = (minutes: number) => at(minutes).toISOString();

function run(answers: boolean[], row: ServiceHealthRow | null = null, from = 0) {
  return answers.reduce((current, answer, i) => nextServiceHealth(current, answer, at(from + i)), row)!;
}

describe("India Post up or down", () => {
  it("is down after three checks with no reply, counted from the first", () => {
    expect(run([true, false, false]).status).toBe("up");
    expect(run([true, false, false, false])).toMatchObject({ status: "down", since: iso(1), last_down_at: iso(1) });
  });

  it("does not add up single misses", () => {
    expect(run([false, false, true, false, false, true, false, false]).status).toBe("up");
  });

  it("is back after two replies, and remembers when the outage began", () => {
    const down = run([false, false, false]);
    expect(run([true], down, 60).status).toBe("down");
    expect(run([true, true], down, 60)).toMatchObject({ status: "up", since: iso(60), last_down_at: iso(0) });
  });

  it("shows a down notice, then a working-again notice for 2 hours", () => {
    const down = run([false, false, false]);
    expect(serviceNotice(down, at(3))).toEqual({ state: "down", since: iso(0) });
    const back = run([true, true], down, 60);
    expect(serviceNotice(back, at(62))).toEqual({ state: "recovered", since: iso(60), downSince: iso(0) });
    const later = nextServiceHealth(back, true, at(181));
    expect(serviceNotice(later, at(181))).toBeNull();
  });

  it("shows nothing when there was no outage, no row, or the checks stopped", () => {
    expect(serviceNotice(run([true, true]), at(2))).toBeNull();
    expect(serviceNotice(null, at(0))).toBeNull();
    expect(serviceNotice(run([false, false, false]), at(30))).toBeNull();
  });
});

describe("the check itself", () => {
  const fetchMock = vi.fn();
  let row: Record<string, unknown> | null;
  let readError: { message: string } | null;
  const db = {
    from: () => {
      const query = {
        select: () => query,
        eq: () => query,
        maybeSingle: async () => ({ data: readError ? null : row, error: readError }),
        upsert: async (value: Record<string, unknown>) => ((row = value), { error: null }),
      };
      return query;
    },
  } as never;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(START);
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
    row = null;
    readError = null;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([200, 400, 401, 404, 405, 500])("counts a %s reply as working", async (status) => {
    fetchMock.mockResolvedValue(new Response(null, { status }));
    await expect(indiaPostAnswers()).resolves.toBe(true);
  });

  it.each([502, 503, 504])("counts a %s from its gateway as down", async (status) => {
    fetchMock.mockResolvedValue(new Response(null, { status }));
    await expect(indiaPostAnswers()).resolves.toBe(false);
  });

  it("sends no login details", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 405 }));
    await indiaPostAnswers();
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect(init.method ?? "GET").toBe("GET");
    expect(init.body).toBeUndefined();
    expect(init.headers).toBeUndefined();
  });

  it("saves the outage across cron runs, once a minute at most", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    for (let i = 0; i < 3; i += 1) {
      vi.setSystemTime(at(i));
      await checkIndiaPostHealth(db);
      await checkIndiaPostHealth(db);
    }
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await expect(loadIndiaPostNotice(db)).resolves.toEqual({ state: "down", since: iso(0) });
  });

  it("does not break the cron or the dashboard when the table cannot be read", async () => {
    readError = { message: "relation service_health does not exist" };
    await expect(checkIndiaPostHealth(db)).resolves.toBeUndefined();
    await expect(loadIndiaPostNotice(db)).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
