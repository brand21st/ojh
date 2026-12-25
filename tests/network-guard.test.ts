import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import { takeRefused } from "./network-guard";

const servers: http.Server[] = [];
afterEach(() => servers.splice(0).forEach((server) => server.close()));
const refused = () => takeRefused().map((error) => error.message.match(/request: (.*)\. Tests/)![1]);
const failure = (request: http.ClientRequest) => new Promise<Error>((resolve) => request.on("error", resolve).end());

it("refuses fetch, and remembers it when the app swallows the error", async () => {
  await expect(fetch("http://localhost:3000/api", { method: "POST" })).rejects.toThrow("Blocked network request: POST http://localhost:3000/api");
  await fetch(new Request("https://shop.invalid/a", { method: "PUT" })).catch(() => undefined);
  expect(refused()).toEqual(["POST http://localhost:3000/api", "PUT https://shop.invalid/a"]);
});

it("refuses node:http and node:https", async () => {
  expect((await failure(http.request("http://127.0.0.1:3000/x"))).message).toContain("Blocked network request");
  expect((await failure(https.request({ hostname: "shop.invalid", method: "POST" }))).message).toContain("Blocked network request");
  expect(refused()).toEqual(["GET http://127.0.0.1:3000/x", "POST https://shop.invalid:443"]);
});

it("lets a test reach a server it started itself, until that closes", async () => {
  const server = http.createServer((_, response) => response.end("mine"));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  expect(await (await fetch(address, { headers: { connection: "close" } })).text()).toBe("mine");
  expect(refused()).toEqual([]);
  servers.length = 0;
  await new Promise((resolve) => server.close(resolve));
  await expect(fetch(address)).rejects.toThrow("Blocked");
  expect(refused()).toEqual([`GET ${address}`]);
});
