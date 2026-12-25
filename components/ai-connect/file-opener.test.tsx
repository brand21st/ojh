/**
 * @vitest-environment happy-dom
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FileOpener, SwitchWorkspace } from "@/components/ai-connect/file-opener";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let box: HTMLElement;
let saved: string[];
const fetchMock = vi.fn();

async function show(element: React.ReactElement) {
  await act(async () => root.render(element));
  await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
}
const press = async (label: string) => {
  const button = [...box.querySelectorAll("button, a")].find((item) => item.textContent?.includes(label)) as HTMLElement;
  await act(async () => { button.click(); await new Promise((done) => setTimeout(done, 0)); });
};

beforeEach(() => {
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
  saved = [];
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  URL.createObjectURL = () => "blob:file";
  URL.revokeObjectURL = () => undefined;
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { saved.push(this.download); });
});
afterEach(async () => {
  await act(async () => root.unmount());
  box.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("saves the file once under the server's name", async () => {
  fetchMock.mockResolvedValue(new Response("pdf", { headers: { "Content-Disposition": 'inline; filename="INV-1.pdf"', "Content-Type": "application/pdf" } }));
  await show(<FileOpener label="Sales invoice" url="/api/v1/sales-invoices/i1/download" />);
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(["/api/v1/sales-invoices/i1/download"]);
  expect(saved).toEqual(["INV-1.pdf"]);
  expect(box.textContent).toContain("INV-1.pdf");
});

it("shows PostBus's own reason when the file is refused, and can try again", async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ message: "Fix the listed shipments before downloading this handover file." }, { status: 409 }));
  await show(<FileOpener label="Manifest Excel" url="/api/v1/manifests/m1/export?format=xlsx" />);
  expect(box.textContent).toContain("Fix the listed shipments");
  expect(saved).toEqual([]);
  fetchMock.mockResolvedValueOnce(new Response("x", { headers: { "Content-Disposition": 'attachment; filename="m.xlsx"' } }));
  await press("Try again");
  expect(saved).toEqual(["m.xlsx"]);
});

it("does not save an error page as a file", async () => {
  fetchMock.mockResolvedValue(new Response("<html>", { status: 502 }));
  await show(<FileOpener label="Label" url="/api/v1/labels/l1/latest" />);
  expect(saved).toEqual([]);
  expect(box.textContent).toContain("Could not open the file");
});

it("switches workspace only when asked", async () => {
  const onSwitched = vi.fn();
  fetchMock.mockResolvedValue(Response.json({ success: true, message: "", data: { switched: true }, errors: [] }));
  await show(<SwitchWorkspace organizationId="org-b" name="Second Shop" onSwitched={onSwitched} />);
  expect(fetchMock).not.toHaveBeenCalled();
  await press("Switch to Second Shop");
  expect(fetchMock.mock.calls[0][0]).toBe("/api/v1/organizations/switch");
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ organizationId: "org-b" });
  expect(onSwitched).toHaveBeenCalledOnce();
});
