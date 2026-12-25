// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { takeRefused } from "./network-guard";

const refused = () => takeRefused().map((error) => error.message.match(/request: (.*)\. Tests/)![1]);

it("the page is not on an address that can exist", () => {
  expect(window.location.hostname).toMatch(/\.invalid$/);
});

it("refuses fetch, sendBeacon and XMLHttpRequest, also when nobody looks at the error", async () => {
  await fetch("/a", { method: "POST" }).catch(() => undefined);
  expect(navigator.sendBeacon("/b")).toBe(false);
  const request = new XMLHttpRequest();
  request.open("PUT", "http://localhost:3000/c");
  const failed = new Promise((resolve) => request.addEventListener("error", resolve));
  request.send();
  await failed;
  const inline = new XMLHttpRequest();
  inline.open("GET", "http://localhost:3000/d", false);
  inline.send();
  expect(refused()).toEqual([`POST ${window.location.origin}/a`, `POST ${window.location.origin}/b`, "PUT http://localhost:3000/c", "GET http://localhost:3000/d"]);
});
