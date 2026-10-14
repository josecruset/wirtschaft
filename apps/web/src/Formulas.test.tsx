import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { Formulas } from "./Formulas";
import { fixtureSeries } from "./test-fixtures";
vi.mock("./FormulaChart", () => ({
  FormulaChart: () => <div data-testid="formula-preview">Computed preview</div>,
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
test("structured formula editor sends only declared AST/bindings and invalidates preview/candidate on date change", async () => {
  const versionId = "00000000-0000-4000-8000-000000000201",
    formulaId = "00000000-0000-4000-8000-000000000202";
  const api = vi.fn(async (path: string, options?: RequestInit) => {
    const write = options?.body ? JSON.parse(options.body as string) : null;
    const body = path.endsWith("/preview")
      ? { kind: "derived" }
      : options?.method === "POST"
        ? {
            id: formulaId,
            name: write.name,
            version: 1,
            resultSharing: false,
            versions: [
              {
                id: versionId,
                formulaId,
                versionNo: 1,
                name: write.name,
                spec: write.spec,
              },
            ],
          }
        : {
            items: [],
            usage: { formulas: 0, formulaLimit: 20, versionLimit: 20 },
          };
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => body,
    };
  });
  vi.stubGlobal("fetch", api);
  const candidate = vi.fn(),
    props = {
      authenticated: true,
      series: fixtureSeries,
      from: "2024-01-01",
      to: "2024-03-01",
      onCandidate: candidate,
    };
  const view = render(<Formulas {...props} />);
  await waitFor(() => expect(api).toHaveBeenCalled());
  fireEvent.change(screen.getByLabelText("Formelname"), {
    target: { value: "My formula" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Variable hinzufügen" }));
  fireEvent.change(
    screen.getByRole("combobox", { name: "Operation Ebene 1" }),
    { target: { value: "multiply" } },
  );
  fireEvent.change(screen.getByLabelText("Dezimalzahl", { exact: true }), {
    target: { value: "2" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Formel erstellen" }));
  await screen.findByText("Formelversion gespeichert.");
  const write = JSON.parse(
    api.mock.calls.find(([, o]) => o?.method === "POST")![1]!.body as string,
  );
  expect(write).toEqual({
    name: "My formula",
    spec: {
      formatVersion: 1,
      ast: {
        op: "multiply",
        left: { op: "input", name: "x" },
        right: { op: "decimal", value: "2" },
      },
      bindings: { x: { seriesId: fixtureSeries[0]!.id } },
    },
  });
  fireEvent.click(screen.getByRole("button", { name: "Formel berechnen" }));
  await screen.findByTestId("formula-preview");
  expect(candidate).toHaveBeenLastCalledWith({
    kind: "formula",
    formulaVersionId: versionId,
    from: props.from,
    to: props.to,
  });
  view.rerender(<Formulas {...props} to="2024-04-01" />);
  await waitFor(() =>
    expect(screen.queryByTestId("formula-preview")).not.toBeInTheDocument(),
  );
  expect(candidate).toHaveBeenLastCalledWith(null);
});
test("formula errors stay text and unknown/nonallowed input is never executed by the UI", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_path: string, options?: RequestInit) => ({
      ok: !options?.body,
      status: options?.body ? 422 : 200,
      headers: new Headers(),
      json: async () =>
        options?.body
          ? {
              code: "invalid_population",
              detail: "<img src=x onerror=alert(1)> denominator rejected",
            }
          : { items: [], usage: { formulas: 0 } },
    })),
  );
  render(
    <Formulas
      authenticated
      series={fixtureSeries}
      from="2024-01-01"
      to="2024-03-01"
      onCandidate={() => {}}
    />,
  );
  fireEvent.change(screen.getByLabelText("Formelname"), {
    target: { value: "Safe" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Variable hinzufügen" }));
  fireEvent.click(screen.getByRole("button", { name: "Formel erstellen" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "<img src=x onerror=alert(1)> denominator rejected",
  );
  expect(screen.queryByRole("img")).not.toBeInTheDocument();
});
